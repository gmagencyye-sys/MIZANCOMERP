import { randomUUID } from "node:crypto";
import { convertMinorToBase, normalizeExchangeRate, parseBigIntMinorString } from "../accounting/money-engine.js";
import { MizanApiError } from "../contracts/error-catalog.js";
import type { MizanBatch3PersistencePort } from "./batch3-port.js";
import {
  allocateSequence,
  appendAuditLog,
  buildAttribution,
  buildReplayResult,
  commitIdempotency,
  computeBaseAmount,
  divideRoundHalfAway,
  getBaseCurrency,
  getCurrencyScale,
  getPostingMapAccountId,
  mapBatch3PgError,
  normalizeDate,
  postBalancedJournalEntry,
  verifyPostableAccount,
  wrapResponse,
} from "./pg-batch3-shared.js";
import { formatDocumentNumber } from "./persistence-port.js";
import type { SqlExecutor } from "./pg-migrator.js";
import { withTenantAppTransaction, type PgSessionRunner } from "./pg-repository.js";

export function createPgBatch3AssetsFxPeriodRepo(
  runner: PgSessionRunner
): Omit<
  MizanBatch3PersistencePort,
  | "listCashAccounts"
  | "createCashAccount"
  | "listBankAccounts"
  | "createBankAccount"
  | "listTreasuryTransfers"
  | "createTreasuryTransfer"
  | "postTreasuryTransfer"
  | "reverseTreasuryTransfer"
  | "listBankStatementImports"
  | "importBankStatement"
  | "listBankReconciliations"
  | "getBankReconciliation"
  | "createBankReconciliationSession"
  | "matchBankStatementLine"
  | "unmatchBankStatementLine"
  | "createBankReconciliationAdjustment"
  | "transitionBankReconciliation"
  | "getExtendedTrialBalance"
  | "getIncomeStatement"
  | "getBalanceSheet"
  | "getGeneralLedgerStatement"
  | "getCashFlowStatement"
  | "exportFinancialReportCsv"
> {
  async function resolveTreasuryLedgerAccount(
    tx: SqlExecutor,
    aeId: string,
    sourceType: "cash" | "bank",
    cashAccountId: string | null,
    bankAccountId: string | null,
    expectedCurrency: string
  ): Promise<string> {
    if (sourceType === "cash") {
      if (!cashAccountId || bankAccountId) {
        throw new MizanApiError("VALIDATION_FAILED", "cash_account_id is required when payment_source_type='cash'.");
      }
      const res = await tx.query<{ ledger_account_id: string; currency_code: string; is_active: boolean }>(
        `SELECT ledger_account_id, currency_code, is_active FROM public.cash_accounts
         WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
        [aeId, cashAccountId]
      );
      const row = res.rows[0];
      if (!row || !row.is_active) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Active cash account not found.");
      if (row.currency_code !== expectedCurrency) {
        throw new MizanApiError("VALIDATION_FAILED", `Cash account currency '${row.currency_code}' != '${expectedCurrency}'.`);
      }
      return row.ledger_account_id;
    } else {
      if (!bankAccountId || cashAccountId) {
        throw new MizanApiError("VALIDATION_FAILED", "bank_account_id is required when payment_source_type='bank'.");
      }
      const res = await tx.query<{ ledger_account_id: string; currency_code: string; is_active: boolean }>(
        `SELECT ledger_account_id, currency_code, is_active FROM public.bank_accounts
         WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
        [aeId, bankAccountId]
      );
      const row = res.rows[0];
      if (!row || !row.is_active) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Active bank account not found.");
      if (row.currency_code !== expectedCurrency) {
        throw new MizanApiError("VALIDATION_FAILED", `Bank account currency '${row.currency_code}' != '${expectedCurrency}'.`);
      }
      return row.ledger_account_id;
    }
  }

  async function evaluatePeriodCloseChecklist(tx: SqlExecutor, aeId: string, periodId: string) {
    const pRes = await tx.query<{
      id: string;
      code: string;
      name: string;
      start_date: string;
      end_date: string;
      status: string;
      close_version: number;
    }>(
      `SELECT id, code, name, start_date::text, end_date::text, status, close_version
       FROM public.fiscal_periods
       WHERE accounting_entity_id = $1 AND id = $2
       FOR UPDATE`,
      [aeId, periodId]
    );
    const period = pRes.rows[0];
    if (!period) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fiscal period not found.");

    const startDate = normalizeDate(period.start_date);
    const endDate = normalizeDate(period.end_date);

    // 1. Unbalanced JE check inside period
    const unbalRes = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM (
         SELECT je.id
         FROM public.journal_entries je
         LEFT JOIN public.postings p
           ON p.accounting_entity_id = je.accounting_entity_id AND p.journal_entry_id = je.id
         WHERE je.accounting_entity_id = $1 AND je.fiscal_period_id = $2
         GROUP BY je.id
         HAVING COUNT(p.id) < 2 OR COALESCE(SUM(p.base_amount_minor), 0) <> 0
       ) sub`,
      [aeId, periodId]
    );
    const unbalancedEntriesCount = Number(unbalRes.rows[0]?.cnt ?? "0");

    // 2. Trial Balance check up to period end
    const tbRes = await tx.query<{ net_sum: string }>(
      `SELECT COALESCE(SUM(p.base_amount_minor), 0)::BIGINT::text AS net_sum
       FROM public.postings p
       JOIN public.journal_entries je
         ON je.accounting_entity_id = p.accounting_entity_id AND je.id = p.journal_entry_id
       WHERE p.accounting_entity_id = $1 AND je.entry_date <= $2::date`,
      [aeId, endDate]
    );
    const tbNetMinor = BigInt(tbRes.rows[0]?.net_sum ?? "0");
    const trialBalanceBalanced = tbNetMinor === 0n;

    // 3. Subledger-to-GL reconciliations (AR, AP, INVENTORY, CASH, FIXED_ASSETS)
    const reconRes = await tx.query<{
      subledger_code: string;
      control_account_mapped: boolean;
      subledger_minor: string;
      gl_minor: string;
      variance_minor: string;
      reconciled: boolean;
      fail_closed_reason: string | null;
    }>(
      `SELECT subledger_code, control_account_mapped, subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason FROM public.v_reconciliation_ar
       UNION ALL
       SELECT subledger_code, control_account_mapped, subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason FROM public.v_reconciliation_ap
       UNION ALL
       SELECT subledger_code, control_account_mapped, subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason FROM public.v_reconciliation_inventory
       UNION ALL
       SELECT subledger_code, control_account_mapped, subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason FROM public.v_reconciliation_cash
       UNION ALL
       SELECT subledger_code, control_account_mapped, subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason FROM public.v_reconciliation_fixed_assets`
    );

    const variances: Array<Record<string, unknown>> = [];
    for (const r of reconRes.rows) {
      if (!r.reconciled && r.control_account_mapped) {
        variances.push({
          category: `SUBLEDGER_${r.subledger_code}`,
          variance_minor: r.variance_minor,
          reason: r.fail_closed_reason ?? "SUBLEDGER_GL_VARIANCE_MISMATCH",
        });
      } else if (!r.control_account_mapped && BigInt(r.subledger_minor) !== 0n) {
        variances.push({
          category: `SUBLEDGER_${r.subledger_code}_UNMAPPED`,
          variance_minor: r.subledger_minor,
          reason: r.fail_closed_reason ?? "CONTROL_ACCOUNT_UNMAPPED",
        });
      }
    }

    // 4. Unresolved Bank Recon sessions in this period
    const bankReconPending = await tx.query<{ id: string; document_number: string; status: string; variance_minor: string }>(
      `SELECT id, document_number, status, variance_minor::text
       FROM public.bank_reconciliation_sessions
       WHERE accounting_entity_id = $1 AND fiscal_period_id = $2
         AND (status IN ('open', 'reviewed', 'reopened') OR variance_minor <> 0)`,
      [aeId, periodId]
    );
    for (const br of bankReconPending.rows) {
      variances.push({
        category: "BANK_RECONCILIATION_INCOMPLETE",
        document_number: br.document_number,
        status: br.status,
        variance_minor: br.variance_minor,
      });
    }

    // 5. Blocking unposted documents / pending approvals in period
    const unpostedQueries = [
      { label: "journal_drafts", sql: `SELECT id, document_number, status FROM public.journal_drafts WHERE accounting_entity_id = $1 AND fiscal_period_id = $2 AND status IN ('draft', 'validated')` },
      { label: "treasury_transfers", sql: `SELECT id, document_number, status FROM public.treasury_transfers WHERE accounting_entity_id = $1 AND fiscal_period_id = $2 AND status = 'draft'` },
      { label: "expenses", sql: `SELECT id, document_number, status FROM public.expenses WHERE accounting_entity_id = $1 AND fiscal_period_id = $2 AND status IN ('draft', 'submitted', 'approved')` },
      { label: "depreciation_runs", sql: `SELECT id, COALESCE(document_number, id::text) AS document_number, workflow_status AS status FROM public.depreciation_runs WHERE accounting_entity_id = $1 AND fiscal_period_id = $2 AND status = 'preview'` },
      { label: "fx_revaluation_batches", sql: `SELECT id, document_number, status FROM public.fx_revaluation_batches WHERE accounting_entity_id = $1 AND fiscal_period_id = $2 AND status <> 'posted'` },
    ];
    const blockingDocs: Array<Record<string, unknown>> = [];
    for (const q of unpostedQueries) {
      const r = await tx.query<{ id: string; document_number: string; status: string }>(q.sql, [aeId, periodId]);
      for (const row of r.rows) {
        blockingDocs.push({ type: q.label, id: row.id, document_number: row.document_number, status: row.status });
      }
    }

    // Pending FX rate proposals on or before period end
    const pendingFxRes = await tx.query<{ id: string; document_number: string }>(
      `SELECT id, document_number FROM public.exchange_rate_proposals
       WHERE accounting_entity_id = $1 AND status = 'pending' AND effective_date <= $2::date`,
      [aeId, endDate]
    );
    for (const fx of pendingFxRes.rows) {
      blockingDocs.push({ type: "exchange_rate_proposals", id: fx.id, document_number: fx.document_number, status: "pending" });
    }

    // 6. Depreciation applicability check: any active asset in-service <= end_date with remaining depreciable base > 0 without an active posted run line in this period
    const pendingDeprRes = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM public.fixed_assets fa
       WHERE fa.accounting_entity_id = $1
         AND fa.status IN ('capitalized', 'active', 'impaired')
         AND fa.capitalization_je_id IS NOT NULL
         AND fa.in_service_date IS NOT NULL
         AND fa.in_service_date <= $3::date
         AND (fa.acquisition_cost_minor - fa.salvage_value_minor - fa.impairment_minor - fa.accumulated_depreciation_minor) > 0
         AND NOT EXISTS (
           SELECT 1 FROM public.depreciation_run_lines drl
           JOIN public.depreciation_runs dr
             ON dr.accounting_entity_id = drl.accounting_entity_id AND dr.id = drl.depreciation_run_id
           WHERE drl.accounting_entity_id = fa.accounting_entity_id
             AND drl.fixed_asset_id = fa.id
             AND drl.fiscal_period_id = $2
             AND drl.is_reversal = false
             AND drl.is_active = true
             AND dr.status = 'posted'
         )`,
      [aeId, periodId, endDate]
    );
    const pendingDepreciationAssetsCount = Number(pendingDeprRes.rows[0]?.cnt ?? "0");
    if (pendingDepreciationAssetsCount > 0) {
      variances.push({
        category: "DEPRECIATION_PENDING",
        pending_assets_count: pendingDepreciationAssetsCount,
        reason: "Eligible in-service fixed assets have not been depreciated in this period.",
      });
    }

    // 7. Monetary foreign-currency balance check -> FX revaluation required if non-zero FC monetary balance exists and no posted FX revaluation batch in this period
    const baseCurr = await getBaseCurrency(tx, aeId);
    const fcBalRes = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM (
         SELECT la.id
         FROM public.ledger_accounts la
         JOIN public.postings p
           ON p.accounting_entity_id = la.accounting_entity_id AND p.account_id = la.id
         JOIN public.journal_entries je
           ON je.accounting_entity_id = p.accounting_entity_id AND je.id = p.journal_entry_id
         WHERE la.accounting_entity_id = $1
           AND la.is_active = true
           AND la.is_fx_position = false
           AND la.account_class IN ('asset', 'liability')
           AND la.currency_code <> $2
           AND je.entry_date <= $3::date
         GROUP BY la.id, la.currency_code
         HAVING COALESCE(SUM(CASE WHEN p.currency_code = la.currency_code THEN p.amount_minor ELSE 0 END), 0) <> 0
       ) sub`,
      [aeId, baseCurr.code, endDate]
    );
    const activeFcMonetaryCount = Number(fcBalRes.rows[0]?.cnt ?? "0");
    let fxRevalMissing = false;
    if (activeFcMonetaryCount > 0) {
      const postedFxRes = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM public.fx_revaluation_batches
         WHERE accounting_entity_id = $1 AND fiscal_period_id = $2 AND status = 'posted' AND reversal_of_id IS NULL`,
        [aeId, periodId]
      );
      if (Number(postedFxRes.rows[0]?.cnt ?? "0") === 0) {
        fxRevalMissing = true;
        variances.push({
          category: "FX_REVALUATION_PENDING",
          foreign_monetary_accounts_count: activeFcMonetaryCount,
          reason: "Foreign-currency monetary balances require a posted FX revaluation batch for this period.",
        });
      }
    }

    const readyToClose =
      unbalancedEntriesCount === 0 &&
      trialBalanceBalanced &&
      variances.length === 0 &&
      blockingDocs.length === 0;

    return {
      period,
      startDate,
      endDate,
      checklist: {
        unbalanced_entries_count: unbalancedEntriesCount,
        trial_balance_balanced: trialBalanceBalanced,
        trial_balance_net_minor: tbNetMinor.toString(),
        subledger_reconciliations: reconRes.rows,
        pending_depreciation_assets_count: pendingDepreciationAssetsCount,
        foreign_monetary_accounts_count: activeFcMonetaryCount,
        fx_revaluation_complete: !fxRevalMissing,
        blocking_documents: blockingDocs,
      },
      variances,
      ready_to_close: readyToClose,
    };
  }

  return {
    // =========================================================================
    // 2. OPERATING EXPENSES
    // =========================================================================
    async listExpenses({ ctx, status }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT id, document_number, fiscal_period_id, expense_date::text, payee_name,
                  payment_source_type, cash_account_id, bank_account_id,
                  currency_code, exchange_rate::text, amount_minor::text, tax_minor::text,
                  recoverable_tax_minor::text, non_recoverable_tax_minor::text, total_base_minor::text,
                  status, duplicate_warning_flag, description, journal_entry_id, reversal_of_id,
                  version::text, created_by_name, approved_by_name, rejected_by_name, rejection_reason,
                  EXISTS (
                    SELECT 1 FROM public.expense_reimbursements er
                    WHERE er.accounting_entity_id = expenses.accounting_entity_id
                      AND er.expense_id = expenses.id AND er.reversal_of_id IS NULL
                  ) AS is_reimbursed
           FROM public.expenses
           WHERE ($1::text IS NULL OR status = $1::text)
           ORDER BY expense_date DESC, created_at_utc DESC`,
          [status ?? null]
        );
        return res.rows;
      });
    },

    async getExpense({ ctx, expenseId }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT * FROM public.expenses WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
          [ctx.entity.accounting_entity_id, expenseId]
        );
        const exp = res.rows[0];
        if (!exp) return null;
        const lines = await tx.query<Record<string, unknown>>(
          `SELECT id, line_no, expense_account_id, description, receipt_reference,
                  amount_minor::text, tax_rate_id, tax_minor::text, is_tax_recoverable,
                  recoverable_tax_minor::text, non_recoverable_tax_minor::text
           FROM public.expense_claim_lines
           WHERE accounting_entity_id = $1 AND expense_id = $2
           ORDER BY line_no ASC`,
          [ctx.entity.accounting_entity_id, expenseId]
        );
        const reimbursements = await tx.query<Record<string, unknown>>(
          `SELECT id, document_number, reimbursement_date::text, payment_source_type,
                  amount_minor::text, base_amount_minor::text, journal_entry_id, reversal_of_id, created_by_name
           FROM public.expense_reimbursements
           WHERE accounting_entity_id = $1 AND expense_id = $2
           ORDER BY created_at_utc DESC`,
          [ctx.entity.accounting_entity_id, expenseId]
        );
        return {
          ...exp,
          expense_date: normalizeDate(exp["expense_date"]),
          lines: lines.rows,
          reimbursements: reimbursements.rows,
        };
      });
    },

    async createExpenseClaim({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          if (payload.payment_source_type === "cash" || payload.payment_source_type === "bank") {
            await resolveTreasuryLedgerAccount(
              tx,
              aeId,
              payload.payment_source_type,
              payload.cash_account_id ?? null,
              payload.bank_account_id ?? null,
              payload.currency_code
            );
          }

          const baseCurr = await getBaseCurrency(tx, aeId);
          const txnScale = await getCurrencyScale(tx, aeId, payload.currency_code);

          let netSum = 0n;
          let totalTax = 0n;
          let recoverableTax = 0n;
          let nonRecoverableTax = 0n;

          const resolvedLines: Array<{
            expense_account_id: string;
            description: string;
            receipt_reference: string | null;
            amount_minor: bigint;
            tax_rate_id: string | null;
            tax_minor: bigint;
            is_tax_recoverable: boolean;
            recoverable_tax_minor: bigint;
            non_recoverable_tax_minor: bigint;
          }> = [];

          for (const line of payload.lines) {
            await verifyPostableAccount(tx, aeId, line.expense_account_id);
            const amt = parseBigIntMinorString(line.amount_minor, "line.amount_minor");
            const tax = parseBigIntMinorString(line["tax_minor"] ?? "0", "line.tax_minor");
            let isRecov = false;
            if (line.tax_rate_id) {
              const tRes = await tx.query<{ is_input_recoverable: boolean; is_active: boolean }>(
                `SELECT is_input_recoverable, is_active FROM public.tax_rates
                 WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
                [aeId, line.tax_rate_id]
              );
              const tRow = tRes.rows[0];
              if (!tRow || !tRow.is_active) {
                throw new MizanApiError("VALIDATION_FAILED", "Referenced tax rate is missing or inactive.");
              }
              isRecov = tRow.is_input_recoverable;
            }
            const recTax = isRecov ? tax : 0n;
            const nonRecTax = isRecov ? 0n : tax;
            netSum += amt;
            totalTax += tax;
            recoverableTax += recTax;
            nonRecoverableTax += nonRecTax;
            resolvedLines.push({
              expense_account_id: line.expense_account_id,
              description: line.description,
              receipt_reference: line.receipt_reference ?? null,
              amount_minor: amt,
              tax_rate_id: line.tax_rate_id ?? null,
              tax_minor: tax,
              is_tax_recoverable: isRecov,
              recoverable_tax_minor: recTax,
              non_recoverable_tax_minor: nonRecTax,
            });
          }

          const grossTotal = netSum + totalTax;
          const totalBase = computeBaseAmount(
            grossTotal,
            payload.exchange_rate,
            payload.currency_code,
            txnScale,
            baseCurr.code,
            baseCurr.minorUnitScale
          );

          // Duplicate expense warning detection
          const dupRes = await tx.query<{ id: string; document_number: string }>(
            `SELECT id, document_number FROM public.expenses
             WHERE accounting_entity_id = $1
               AND expense_date = $2::date
               AND amount_minor = $3
               AND COALESCE(payee_name, '') = $4
               AND status <> 'rejected'
               AND reversal_of_id IS NULL
             LIMIT 5`,
            [aeId, payload.expense_date, netSum.toString(), payload.payee_name]
          );
          const duplicateWarning = dupRes.rows.length > 0;

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "EXP");
          const docNum = formatDocumentNumber("EXP", ctx.entity.site_code, seq);
          const expId = randomUUID();
          const initialStatus = payload.submit_immediately ? "submitted" : "draft";

          await tx.query(
            `INSERT INTO public.expenses (
               id, accounting_entity_id, site_id, document_number, fiscal_period_id, expense_date,
               expense_account_id, payee_name, payment_source_type, cash_account_id, bank_account_id,
               currency_code, exchange_rate, amount_minor, tax_minor, base_amount_minor,
               recoverable_tax_minor, non_recoverable_tax_minor, total_base_minor,
               status, duplicate_warning_flag, description,
               submitted_by_user_id, submitted_by_name, submitted_at_utc,
               idempotency_key, request_hash,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1, $2, $3, $4, $5, $6,
               $7, $8, $9, $10, $11,
               $12, $13, $14, $15, $16,
               $17, $18, $16,
               $19, $20, $21,
               $22, $23, $24,
               $25, $26,
               $27, $28, $29,
               $30, $31,
               $32, $33, $34, $35,
               $32, $33, $35
             )`,
            [
              expId,
              aeId,
              payload.site_id ?? ctx.entity.site_id,
              docNum,
              payload.fiscal_period_id,
              payload.expense_date,
              resolvedLines[0]!.expense_account_id,
              payload.payee_name,
              payload.payment_source_type,
              payload.cash_account_id ?? null,
              payload.bank_account_id ?? null,
              payload.currency_code,
              normalizeExchangeRate(payload.exchange_rate),
              netSum.toString(),
              totalTax.toString(),
              totalBase.toString(),
              recoverableTax.toString(),
              nonRecoverableTax.toString(),
              initialStatus,
              duplicateWarning,
              payload.description,
              payload.submit_immediately ? ctx.actor.user_id : null,
              payload.submit_immediately ? ctx.actor.display_name : null,
              payload.submit_immediately ? nowUtcIso : null,
              idempotencyKey,
              requestHash,
              ctx.entity.accounting_entity_name,
              ctx.entity.legal_entity_id,
              ctx.entity.legal_entity_name,
              ctx.entity.site_code,
              ctx.entity.site_name,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
            ]
          );

          for (let i = 0; i < resolvedLines.length; i++) {
            const l = resolvedLines[i]!;
            await tx.query(
              `INSERT INTO public.expense_claim_lines (
                 id, accounting_entity_id, expense_id, line_no, expense_account_id,
                 description, receipt_reference, amount_minor, tax_rate_id, tax_minor,
                 is_tax_recoverable, recoverable_tax_minor, non_recoverable_tax_minor
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
              [
                randomUUID(),
                aeId,
                expId,
                i + 1,
                l.expense_account_id,
                l.description,
                l.receipt_reference,
                l.amount_minor.toString(),
                l.tax_rate_id,
                l.tax_minor.toString(),
                l.is_tax_recoverable,
                l.recoverable_tax_minor.toString(),
                l.non_recoverable_tax_minor.toString(),
              ]
            );
          }

          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: expId,
            document_number: docNum,
            status: initialStatus,
            amount_minor: netSum.toString(),
            tax_minor: totalTax.toString(),
            recoverable_tax_minor: recoverableTax.toString(),
            non_recoverable_tax_minor: nonRecoverableTax.toString(),
            total_base_minor: totalBase.toString(),
            duplicate_warning: duplicateWarning,
            duplicate_matches: dupRes.rows,
            version: "1",
          };
          const body = wrapResponse({ commandId, resourceId: expId, operationState: "CLOUD_DRAFT", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, expId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "expense_claim.create",
            table: "expenses",
            entityId: expId,
            documentNumber: docNum,
            summary: `Created expense claim ${docNum} (${initialStatus}, payee=${payload.payee_name}, gross=${grossTotal.toString()} ${payload.currency_code})`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async transitionExpenseClaim({ ctx, commandId, idempotencyKey, requestHash, expectedVersion, expenseId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const eRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.expenses WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, expenseId]
          );
          const exp = eRes.rows[0];
          if (!exp) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Expense claim not found.");
          if (expectedVersion !== undefined && Number(exp["version"]) !== expectedVersion) {
            throw new MizanApiError("STALE_VERSION", "Expense claim version conflict.");
          }

          const status = String(exp["status"]);
          const docNum = String(exp["document_number"]);
          let newStatus = status;
          let jeId: string | null = exp["journal_entry_id"] ? String(exp["journal_entry_id"]) : null;

          if (payload.action === "submit") {
            if (status !== "draft") throw new MizanApiError("CONFLICT", `Cannot submit expense in status '${status}'.`);
            await tx.query(
              `UPDATE public.expenses
               SET status = 'submitted', submitted_by_user_id = $3, submitted_by_name = $4, submitted_at_utc = $5,
                   version = version + 1, updated_by_user_id = $3, updated_by_name = $4, updated_at_utc = $5
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, expenseId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
            newStatus = "submitted";
          } else if (payload.action === "approve") {
            if (status !== "submitted") throw new MizanApiError("CONFLICT", `Expense must be 'submitted' to approve (status='${status}').`);
            if (String(exp["created_by_user_id"]) === ctx.actor.user_id) {
              throw new MizanApiError("FORBIDDEN", "Maker-Checker policy forbids approving your own expense claim.");
            }
            await tx.query(
              `UPDATE public.expenses
               SET status = 'approved', approved_by_user_id = $3, approved_by_name = $4, approved_at_utc = $5,
                   version = version + 1, updated_by_user_id = $3, updated_by_name = $4, updated_at_utc = $5
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, expenseId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
            newStatus = "approved";
          } else if (payload.action === "reject") {
            if (status !== "submitted" && status !== "approved") {
              throw new MizanApiError("CONFLICT", `Cannot reject expense in status '${status}'.`);
            }
            if (!payload.reason || payload.reason.trim().length < 3) {
              throw new MizanApiError("VALIDATION_FAILED", "Rejection reason is required.");
            }
            await tx.query(
              `UPDATE public.expenses
               SET status = 'rejected', rejected_by_user_id = $3, rejected_by_name = $4, rejected_at_utc = $5,
                   rejection_reason = $6, version = version + 1, updated_by_user_id = $3, updated_by_name = $4, updated_at_utc = $5
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, expenseId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso, payload.reason]
            );
            newStatus = "rejected";
          } else if (payload.action === "post") {
            if (status !== "approved") {
              throw new MizanApiError("CONFLICT", `Expense must be 'approved' before GL posting (status='${status}').`);
            }
            if (!payload.confirm_post) {
              throw new MizanApiError("VALIDATION_FAILED", "confirm_post=true is required to post expense claim.");
            }
            const linesRes = await tx.query<{
              expense_account_id: string;
              description: string;
              amount_minor: string;
              recoverable_tax_minor: string;
              non_recoverable_tax_minor: string;
            }>(
              `SELECT expense_account_id, description, amount_minor::text, recoverable_tax_minor::text, non_recoverable_tax_minor::text
               FROM public.expense_claim_lines
               WHERE accounting_entity_id = $1 AND expense_id = $2
               ORDER BY line_no ASC`,
              [aeId, expenseId]
            );
            const currency = String(exp["currency_code"]);
            const rate = normalizeExchangeRate(String(exp["exchange_rate"]));
            const baseCurr = await getBaseCurrency(tx, aeId);
            const txnScale = await getCurrencyScale(tx, aeId, currency);

            const postingLines: Array<{
              accountId: string;
              currencyCode: string;
              amountMinor: bigint;
              exchangeRate: string;
              baseAmountMinor: bigint;
              memo: string;
            }> = [];

            let totalTxnCredit = 0n;
            let totalBaseDebit = 0n;
            let totalRecTax = 0n;

            for (const l of linesRes.rows) {
              const lineExpense = BigInt(l.amount_minor) + BigInt(l.non_recoverable_tax_minor);
              const lineBase = computeBaseAmount(lineExpense, rate, currency, txnScale, baseCurr.code, baseCurr.minorUnitScale);
              totalTxnCredit += lineExpense;
              totalBaseDebit += lineBase;
              totalRecTax += BigInt(l.recoverable_tax_minor);
              postingLines.push({
                accountId: l.expense_account_id,
                currencyCode: currency,
                amountMinor: lineExpense,
                exchangeRate: rate,
                baseAmountMinor: lineBase,
                memo: `${docNum}: ${l.description}`,
              });
            }

            if (totalRecTax > 0n) {
              const taxInputAccId = await getPostingMapAccountId(tx, aeId, "tax_input");
              const taxBase = computeBaseAmount(totalRecTax, rate, currency, txnScale, baseCurr.code, baseCurr.minorUnitScale);
              totalTxnCredit += totalRecTax;
              totalBaseDebit += taxBase;
              postingLines.push({
                accountId: taxInputAccId,
                currencyCode: currency,
                amountMinor: totalRecTax,
                exchangeRate: rate,
                baseAmountMinor: taxBase,
                memo: `${docNum} Recoverable Input Tax`,
              });
            }

            const srcType = String(exp["payment_source_type"]);
            let creditAccountId: string;
            if (srcType === "cash" || srcType === "bank") {
              creditAccountId = await resolveTreasuryLedgerAccount(
                tx,
                aeId,
                srcType,
                exp["cash_account_id"] ? String(exp["cash_account_id"]) : null,
                exp["bank_account_id"] ? String(exp["bank_account_id"]) : null,
                currency
              );
            } else {
              creditAccountId = await getPostingMapAccountId(tx, aeId, "expense_payable");
            }

            postingLines.push({
              accountId: creditAccountId,
              currencyCode: currency,
              amountMinor: -totalTxnCredit,
              exchangeRate: rate,
              baseAmountMinor: -totalBaseDebit,
              memo: `${docNum} Credit (${srcType})`,
            });

            const je = await postBalancedJournalEntry({
              tx,
              ctx,
              fiscalPeriodId: String(exp["fiscal_period_id"]),
              entryDate: normalizeDate(exp["expense_date"]),
              description: `Expense Claim ${docNum} (${String(exp["payee_name"] ?? "")}): ${String(exp["description"])}`,
              idempotencyKey: `exp-je:${idempotencyKey}`,
              requestHash,
              nowUtcIso,
              lines: postingLines,
            });
            jeId = je.journalEntryId;
            await tx.query(
              `UPDATE public.expenses
               SET status = 'posted', journal_entry_id = $3, total_base_minor = $4, base_amount_minor = $4,
                   posted_by_user_id = $5, posted_by_name = $6, posted_at_utc = $7,
                   version = version + 1, updated_by_user_id = $5, updated_by_name = $6, updated_at_utc = $7
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, expenseId, jeId, totalBaseDebit.toString(), ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
            newStatus = "posted";
          }

          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: expenseId,
            document_number: docNum,
            status: newStatus,
            journal_entry_id: jeId,
            version: String(Number(exp["version"]) + 1),
          };
          const body = wrapResponse({
            commandId,
            resourceId: expenseId,
            operationState: newStatus === "posted" ? "CLOUD_POSTED" : "CLOUD_DRAFT",
            data,
            attribution,
            meta,
          });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, expenseId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: `expense_claim.${payload.action}`,
            table: "expenses",
            entityId: expenseId,
            documentNumber: docNum,
            summary: `Expense claim ${docNum} -> ${newStatus}`,
            requestId: meta.request_id,
          });
          return { statusCode: 200 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async reimburseExpenseClaim({ ctx, commandId, idempotencyKey, requestHash, expenseId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const eRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.expenses WHERE accounting_entity_id = $1 AND id = $2 FOR SHARE`,
            [aeId, expenseId]
          );
          const exp = eRes.rows[0];
          if (!exp) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Expense claim not found.");
          if (exp["status"] !== "posted" || exp["reversal_of_id"] !== null) {
            throw new MizanApiError("CONFLICT", "Only non-reversal posted expense claims can be reimbursed.");
          }
          if (exp["payment_source_type"] !== "payable") {
            throw new MizanApiError("CONFLICT", "Expense claim was already paid directly from Cash/Bank.");
          }

          const revCheck = await tx.query<{ id: string }>(
            `SELECT id FROM public.expenses WHERE accounting_entity_id = $1 AND reversal_of_id = $2 LIMIT 1`,
            [aeId, expenseId]
          );
          if (revCheck.rows[0]) {
            throw new MizanApiError("CONFLICT", "Reversed expense claims cannot be reimbursed.");
          }

          const currency = String(exp["currency_code"]);
          const treasuryLedgerId = await resolveTreasuryLedgerAccount(
            tx,
            aeId,
            payload.payment_source_type,
            payload.cash_account_id ?? null,
            payload.bank_account_id ?? null,
            currency
          );
          const payableAccId = await getPostingMapAccountId(tx, aeId, "expense_payable");
          const baseCurr = await getBaseCurrency(tx, aeId);
          const txnScale = await getCurrencyScale(tx, aeId, currency);
          const grossAmt = BigInt(String(exp["amount_minor"])) + BigInt(String(exp["tax_minor"]));
          const rate = normalizeExchangeRate(payload.exchange_rate);
          const payBase = computeBaseAmount(grossAmt, rate, currency, txnScale, baseCurr.code, baseCurr.minorUnitScale);
          const originalBase = BigInt(String(exp["total_base_minor"]));

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "EXR");
          const docNum = formatDocumentNumber("EXR", ctx.entity.site_code, seq);
          const reimbId = randomUUID();

          const lines: Array<{
            accountId: string;
            currencyCode: string;
            amountMinor: bigint;
            exchangeRate: string;
            baseAmountMinor: bigint;
            memo: string;
          }> = [
            {
              accountId: payableAccId,
              currencyCode: currency,
              amountMinor: grossAmt,
              exchangeRate: normalizeExchangeRate(String(exp["exchange_rate"])),
              baseAmountMinor: originalBase,
              memo: `${docNum} Clear Expense Payable (${String(exp["document_number"])})`,
            },
            {
              accountId: treasuryLedgerId,
              currencyCode: currency,
              amountMinor: -grossAmt,
              exchangeRate: rate,
              baseAmountMinor: -payBase,
              memo: `${docNum} Reimbursement Payout`,
            },
          ];

          const fxDiff = payBase - originalBase;
          if (fxDiff !== 0n) {
            const fxAcc = await getPostingMapAccountId(tx, aeId, "realized_fx_gain_loss").catch(() =>
              getPostingMapAccountId(tx, aeId, "fx_gain_loss")
            );
            lines.push({
              accountId: fxAcc,
              currencyCode: baseCurr.code,
              amountMinor: fxDiff,
              exchangeRate: "1.000000",
              baseAmountMinor: fxDiff,
              memo: `${docNum} Realized FX on Expense Reimbursement`,
            });
          }

          const je = await postBalancedJournalEntry({
            tx,
            ctx,
            fiscalPeriodId: payload.fiscal_period_id,
            entryDate: payload.reimbursement_date,
            description: `Expense Reimbursement ${docNum} for ${String(exp["document_number"])}`,
            idempotencyKey: `exr-je:${idempotencyKey}`,
            requestHash,
            nowUtcIso,
            lines,
          });

          await tx.query(
            `INSERT INTO public.expense_reimbursements (
               id, accounting_entity_id, expense_id, document_number, fiscal_period_id,
               reimbursement_date, payment_source_type, cash_account_id, bank_account_id,
               currency_code, exchange_rate, amount_minor, base_amount_minor, status, journal_entry_id,
               idempotency_key, request_hash,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8, $9,
               $10, $11, $12, $13, 'posted', $14,
               $15, $16,
               $17, $18, $19,
               $20, $21,
               $22, $23, $24, $25
             )`,
            [
              reimbId,
              aeId,
              expenseId,
              docNum,
              payload.fiscal_period_id,
              payload.reimbursement_date,
              payload.payment_source_type,
              payload.cash_account_id ?? null,
              payload.bank_account_id ?? null,
              currency,
              rate,
              grossAmt.toString(),
              payBase.toString(),
              je.journalEntryId,
              idempotencyKey,
              requestHash,
              ctx.entity.accounting_entity_name,
              ctx.entity.legal_entity_id,
              ctx.entity.legal_entity_name,
              ctx.entity.site_code,
              ctx.entity.site_name,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
            ]
          );

          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: reimbId,
            document_number: docNum,
            expense_id: expenseId,
            amount_minor: grossAmt.toString(),
            base_amount_minor: payBase.toString(),
            journal_entry_id: je.journalEntryId,
          };
          const body = wrapResponse({ commandId, resourceId: reimbId, operationState: "CLOUD_POSTED", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, reimbId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "expense_claim.reimburse",
            table: "expense_reimbursements",
            entityId: reimbId,
            documentNumber: docNum,
            summary: `Reimbursed expense ${String(exp["document_number"])} via ${docNum}`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async reverseExpenseClaim({ ctx, commandId, idempotencyKey, requestHash, expenseId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const eRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.expenses WHERE accounting_entity_id = $1 AND id = $2 FOR SHARE`,
            [aeId, expenseId]
          );
          const orig = eRes.rows[0];
          if (!orig) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Expense claim not found.");
          if (orig["status"] !== "posted") {
            throw new MizanApiError("CONFLICT", "Only posted expense claims can be reversed.");
          }

          const origJeId = String(orig["journal_entry_id"]);
          const origPostings = await tx.query<{
            account_id: string;
            currency_code: string;
            amount_minor: string;
            exchange_rate: string;
            base_amount_minor: string;
            memo: string;
          }>(
            `SELECT account_id, currency_code, amount_minor::text, exchange_rate::text, base_amount_minor::text, memo
             FROM public.postings WHERE accounting_entity_id = $1 AND journal_entry_id = $2 ORDER BY line_no ASC`,
            [aeId, origJeId]
          );

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "EXP");
          const revDocNum = formatDocumentNumber("EXP", ctx.entity.site_code, seq);
          const revId = randomUUID();

          const je = await postBalancedJournalEntry({
            tx,
            ctx,
            fiscalPeriodId: String(orig["fiscal_period_id"]),
            entryDate: payload.reversal_date,
            description: `Reversal of Expense ${String(orig["document_number"])} (${revDocNum}): ${payload.reason}`,
            idempotencyKey: `exp-rev-je:${idempotencyKey}`,
            requestHash,
            nowUtcIso,
            lines: origPostings.rows.map((p) => ({
              accountId: p.account_id,
              currencyCode: p.currency_code,
              amountMinor: -BigInt(p.amount_minor),
              exchangeRate: p.exchange_rate,
              baseAmountMinor: -BigInt(p.base_amount_minor),
              memo: `Reversal: ${p.memo}`,
            })),
          });

          await tx.query(
            `INSERT INTO public.expenses (
               id, accounting_entity_id, site_id, document_number, fiscal_period_id, expense_date,
               expense_account_id, payee_name, payment_source_type, cash_account_id, bank_account_id,
               currency_code, exchange_rate, amount_minor, tax_minor, base_amount_minor,
               recoverable_tax_minor, non_recoverable_tax_minor, total_base_minor,
               status, duplicate_warning_flag, description, journal_entry_id, reversal_of_id,
               posted_by_user_id, posted_by_name, posted_at_utc,
               idempotency_key, request_hash,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1, $2, $3, $4, $5, $6,
               $7, $8, $9, $10, $11,
               $12, $13, $14, $15, $16,
               $17, $18, $19,
               'posted', false, $20, $21, $22,
               $23, $24, $25,
               $26, $27,
               $28, $29, $30,
               $31, $32,
               $23, $24, $33, $25,
               $23, $24, $25
             )`,
            [
              revId,
              aeId,
              ctx.entity.site_id,
              revDocNum,
              orig["fiscal_period_id"],
              payload.reversal_date,
              orig["expense_account_id"],
              orig["payee_name"],
              orig["payment_source_type"],
              orig["cash_account_id"],
              orig["bank_account_id"],
              orig["currency_code"],
              orig["exchange_rate"],
              orig["amount_minor"],
              orig["tax_minor"],
              orig["base_amount_minor"],
              orig["recoverable_tax_minor"],
              orig["non_recoverable_tax_minor"],
              orig["total_base_minor"],
              `Reversal of ${String(orig["document_number"])}: ${payload.reason}`,
              je.journalEntryId,
              expenseId,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
              idempotencyKey,
              requestHash,
              ctx.entity.accounting_entity_name,
              ctx.entity.legal_entity_id,
              ctx.entity.legal_entity_name,
              ctx.entity.site_code,
              ctx.entity.site_name,
              ctx.actor.role_code,
            ]
          );

          const attribution = buildAttribution(revDocNum, ctx, nowUtcIso);
          const data = {
            id: revId,
            document_number: revDocNum,
            reversal_of_id: expenseId,
            status: "posted",
            journal_entry_id: je.journalEntryId,
          };
          const body = wrapResponse({ commandId, resourceId: revId, operationState: "CLOUD_POSTED", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, revId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "expense_claim.reverse",
            table: "expenses",
            entityId: revId,
            documentNumber: revDocNum,
            summary: `Reversed expense claim ${String(orig["document_number"])} via ${revDocNum}: ${payload.reason}`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    // =========================================================================
    // 3. FIXED ASSETS & DEPRECIATION
    // =========================================================================
    async listFixedAssetCategories({ ctx }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT id, code, name, default_useful_life_months, depreciation_method,
                  asset_account_id, accum_depr_account_id, depr_expense_account_id,
                  disposal_gain_loss_account_id, is_active
           FROM public.fixed_asset_categories
           ORDER BY code ASC`
        );
        return res.rows;
      });
    },

    async createFixedAssetCategory({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          await verifyPostableAccount(tx, aeId, payload.asset_account_id);
          await verifyPostableAccount(tx, aeId, payload.accum_depr_account_id);
          await verifyPostableAccount(tx, aeId, payload.depr_expense_account_id);
          await verifyPostableAccount(tx, aeId, payload.disposal_gain_loss_account_id);

          const id = randomUUID();
          await tx.query(
            `INSERT INTO public.fixed_asset_categories (
               id, accounting_entity_id, code, name, default_useful_life_months, depreciation_method,
               asset_account_id, accum_depr_account_id, depr_expense_account_id, disposal_gain_loss_account_id,
               created_by_user_id, created_at_utc
             ) VALUES ($1, $2, $3, $4, $5, 'straight_line', $6, $7, $8, $9, $10, $11)`,
            [
              id,
              aeId,
              payload.code,
              payload.name,
              payload.default_useful_life_months,
              payload.asset_account_id,
              payload.accum_depr_account_id,
              payload.depr_expense_account_id,
              payload.disposal_gain_loss_account_id,
              ctx.actor.user_id,
              nowUtcIso,
            ]
          );
          const data = { id, ...payload, depreciation_method: "straight_line" };
          const body = wrapResponse({ commandId, resourceId: id, operationState: "CLOUD_POSTED", data, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, id, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "fixed_asset_category.create",
            table: "fixed_asset_categories",
            entityId: id,
            documentNumber: payload.code,
            summary: `Created fixed asset category ${payload.code} - ${payload.name}`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async listFixedAssets({ ctx }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT id, asset_code, name, category_id, acquisition_date::text,
                  capitalization_date::text, in_service_date::text,
                  currency_code, exchange_rate::text,
                  acquisition_cost_minor::text, acquisition_cost_base_minor::text,
                  salvage_value_minor::text, salvage_value_base_minor::text,
                  accumulated_depreciation_minor::text, accumulated_depreciation_base_minor::text,
                  impairment_minor::text,
                  (acquisition_cost_minor - accumulated_depreciation_minor - impairment_minor)::BIGINT::text AS nbv_minor,
                  useful_life_months, depreciation_method, status, source_type, source_id,
                  capitalization_je_id, version::text
           FROM public.fixed_assets
           ORDER BY asset_code ASC`
        );
        return res.rows;
      });
    },

    async getFixedAsset({ ctx, assetId }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT * FROM public.fixed_assets WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
          [ctx.entity.accounting_entity_id, assetId]
        );
        const asset = res.rows[0];
        if (!asset) return null;
        const comps = await tx.query<Record<string, unknown>>(
          `SELECT id, component_code, name, cost_minor::text, salvage_value_minor::text, useful_life_months
           FROM public.fixed_asset_components WHERE accounting_entity_id = $1 AND fixed_asset_id = $2`,
          [ctx.entity.accounting_entity_id, assetId]
        );
        const deprLines = await tx.query<Record<string, unknown>>(
          `SELECT drl.id, drl.depreciation_run_id, dr.fiscal_period_id, dr.run_date::text,
                  drl.depreciation_amount_minor::text, drl.depreciation_base_minor::text,
                  drl.accum_after_minor::text, drl.nbv_after_minor::text, drl.is_reversal, drl.is_active
           FROM public.depreciation_run_lines drl
           JOIN public.depreciation_runs dr
             ON dr.accounting_entity_id = drl.accounting_entity_id AND dr.id = drl.depreciation_run_id
           WHERE drl.accounting_entity_id = $1 AND drl.fixed_asset_id = $2
           ORDER BY dr.run_date DESC`,
          [ctx.entity.accounting_entity_id, assetId]
        );
        const disposalRes = await tx.query<Record<string, unknown>>(
          `SELECT * FROM public.fixed_asset_disposals WHERE accounting_entity_id = $1 AND fixed_asset_id = $2 LIMIT 1`,
          [ctx.entity.accounting_entity_id, assetId]
        );
        return {
          ...asset,
          acquisition_date: normalizeDate(asset["acquisition_date"]),
          in_service_date: asset["in_service_date"] ? normalizeDate(asset["in_service_date"]) : null,
          components: comps.rows,
          depreciation_history: deprLines.rows,
          disposal: disposalRes.rows[0] ?? null,
        };
      });
    },

    async createFixedAsset({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const cost = parseBigIntMinorString(payload.acquisition_cost_minor, "acquisition_cost_minor");
          const salvage = parseBigIntMinorString(payload["salvage_value_minor"] ?? "0", "salvage_value_minor");
          if (salvage > cost) {
            throw new MizanApiError("VALIDATION_FAILED", "salvage_value_minor cannot exceed acquisition_cost_minor.");
          }

          let assetAccId = payload.asset_account_id ?? null;
          let accumAccId = payload.accum_depr_account_id ?? null;
          let deprExpAccId = payload.depr_expense_account_id ?? null;
          let dispAccId = payload.disposal_gain_loss_account_id ?? null;

          if (payload.category_id) {
            const catRes = await tx.query<{
              asset_account_id: string;
              accum_depr_account_id: string;
              depr_expense_account_id: string;
              disposal_gain_loss_account_id: string;
            }>(
              `SELECT asset_account_id, accum_depr_account_id, depr_expense_account_id, disposal_gain_loss_account_id
               FROM public.fixed_asset_categories WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
              [aeId, payload.category_id]
            );
            const cat = catRes.rows[0];
            if (!cat) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fixed asset category not found.");
            assetAccId = assetAccId ?? cat.asset_account_id;
            accumAccId = accumAccId ?? cat.accum_depr_account_id;
            deprExpAccId = deprExpAccId ?? cat.depr_expense_account_id;
            dispAccId = dispAccId ?? cat.disposal_gain_loss_account_id;
          }

          const baseCurr = await getBaseCurrency(tx, aeId);
          const txnScale = await getCurrencyScale(tx, aeId, payload.currency_code);
          const costBase = computeBaseAmount(cost, payload.exchange_rate, payload.currency_code, txnScale, baseCurr.code, baseCurr.minorUnitScale);
          const salvageBase = computeBaseAmount(salvage, payload.exchange_rate, payload.currency_code, txnScale, baseCurr.code, baseCurr.minorUnitScale);

          const assetId = randomUUID();
          await tx.query(
            `INSERT INTO public.fixed_assets (
               id, accounting_entity_id, site_id, asset_code, name, category_id,
               acquisition_date, in_service_date, currency_code, exchange_rate,
               acquisition_cost_minor, acquisition_cost_base_minor,
               salvage_value_minor, salvage_value_base_minor,
               useful_life_months, depreciation_method, status,
               source_type, source_id,
               asset_account_id, accum_depr_account_id, depr_expense_account_id, disposal_gain_loss_account_id,
               created_by_user_id, created_at_utc, idempotency_key, request_hash
             ) VALUES (
               $1, $2, $3, $4, $5, $6,
               $7, $8, $9, $10,
               $11, $12,
               $13, $14,
               $15, 'straight_line', 'proposed',
               $16, $17,
               $18, $19, $20, $21,
               $22, $23, $24, $25
             )`,
            [
              assetId,
              aeId,
              payload.site_id ?? ctx.entity.site_id,
              payload.asset_code,
              payload.name,
              payload.category_id ?? null,
              payload.acquisition_date,
              payload.in_service_date ?? null,
              payload.currency_code,
              normalizeExchangeRate(payload.exchange_rate),
              cost.toString(),
              costBase.toString(),
              salvage.toString(),
              salvageBase.toString(),
              payload.useful_life_months,
              payload.source_type,
              payload.source_id ?? null,
              assetAccId,
              accumAccId,
              deprExpAccId,
              dispAccId,
              ctx.actor.user_id,
              nowUtcIso,
              idempotencyKey,
              requestHash,
            ]
          );

          if (payload.components && payload.components.length > 0) {
            for (const comp of payload.components) {
              await tx.query(
                `INSERT INTO public.fixed_asset_components (
                   id, accounting_entity_id, fixed_asset_id, component_code, name,
                   cost_minor, salvage_value_minor, useful_life_months
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [
                  randomUUID(),
                  aeId,
                  assetId,
                  comp.component_code,
                  comp.name,
                  comp.cost_minor,
                  comp["salvage_value_minor"] ?? "0",
                  comp.useful_life_months,
                ]
              );
            }
          }

          const attribution = buildAttribution(payload.asset_code, ctx, nowUtcIso);
          const data = {
            id: assetId,
            asset_code: payload.asset_code,
            name: payload.name,
            status: "proposed",
            acquisition_cost_minor: cost.toString(),
            acquisition_cost_base_minor: costBase.toString(),
            salvage_value_minor: salvage.toString(),
            version: "1",
          };
          const body = wrapResponse({ commandId, resourceId: assetId, operationState: "CLOUD_DRAFT", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, assetId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "fixed_asset.create",
            table: "fixed_assets",
            entityId: assetId,
            documentNumber: payload.asset_code,
            summary: `Registered fixed asset proposal ${payload.asset_code} (${payload.name})`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async capitalizeFixedAsset({ ctx, commandId, idempotencyKey, requestHash, expectedVersion, assetId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const res = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.fixed_assets WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, assetId]
          );
          const asset = res.rows[0];
          if (!asset) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fixed asset not found.");
          if (expectedVersion !== undefined && Number(asset["version"]) !== expectedVersion) {
            throw new MizanApiError("STALE_VERSION", "Fixed asset version conflict.");
          }
          if (asset["capitalization_je_id"] !== null || (asset["status"] !== "proposed" && asset["status"] !== "draft")) {
            throw new MizanApiError("CONFLICT", "Fixed asset is already capitalized.", {
              conflict_reason: "DUPLICATE_CAPITALIZATION",
            });
          }

          const assetAccId = (asset["asset_account_id"] ? String(asset["asset_account_id"]) : null) ??
            (await getPostingMapAccountId(tx, aeId, "fixed_asset_control"));
          const accumAccId = (asset["accum_depr_account_id"] ? String(asset["accum_depr_account_id"]) : null) ??
            (await getPostingMapAccountId(tx, aeId, "accumulated_depreciation"));
          const deprExpAccId = (asset["depr_expense_account_id"] ? String(asset["depr_expense_account_id"]) : null) ??
            (await getPostingMapAccountId(tx, aeId, "depreciation_expense"));
          const dispAccId = (asset["disposal_gain_loss_account_id"] ? String(asset["disposal_gain_loss_account_id"]) : null) ??
            (await getPostingMapAccountId(tx, aeId, "asset_disposal_gain_loss"));

          const currency = String(asset["currency_code"]);
          const rate = normalizeExchangeRate(String(asset["exchange_rate"]));
          const costMinor = BigInt(String(asset["acquisition_cost_minor"]));
          const costBase = BigInt(String(asset["acquisition_cost_base_minor"]));

          let creditAccountId: string;
          if (payload.payment_source === "cash" || payload.payment_source === "bank") {
            creditAccountId = await resolveTreasuryLedgerAccount(
              tx,
              aeId,
              payload.payment_source,
              payload.cash_account_id ?? null,
              payload.bank_account_id ?? null,
              currency
            );
          } else if (payload.payment_source === "ap_or_cip") {
            creditAccountId = payload.offset_account_id ?? (await getPostingMapAccountId(tx, aeId, "cip_control"));
          } else {
            creditAccountId = payload.offset_account_id ?? (await getPostingMapAccountId(tx, aeId, "retained_earnings"));
          }

          await verifyPostableAccount(tx, aeId, assetAccId);
          await verifyPostableAccount(tx, aeId, creditAccountId);

          const je = await postBalancedJournalEntry({
            tx,
            ctx,
            fiscalPeriodId: payload.fiscal_period_id,
            entryDate: payload.capitalization_date,
            description: `Capitalize Fixed Asset ${String(asset["asset_code"])} - ${String(asset["name"])}`,
            idempotencyKey: `fa-cap-je:${idempotencyKey}`,
            requestHash,
            nowUtcIso,
            lines: [
              {
                accountId: assetAccId,
                currencyCode: currency,
                amountMinor: costMinor,
                exchangeRate: rate,
                baseAmountMinor: costBase,
                memo: `Capitalize ${String(asset["asset_code"])}`,
              },
              {
                accountId: creditAccountId,
                currencyCode: currency,
                amountMinor: -costMinor,
                exchangeRate: rate,
                baseAmountMinor: -costBase,
                memo: `Asset Source (${payload.payment_source})`,
              },
            ],
          });

          await tx.query(
            `UPDATE public.fixed_assets
             SET status = 'active',
                 capitalization_date = $3,
                 in_service_date = $4,
                 asset_account_id = $5,
                 accum_depr_account_id = $6,
                 depr_expense_account_id = $7,
                 disposal_gain_loss_account_id = $8,
                 capitalization_je_id = $9,
                 capitalization_fiscal_period_id = $10,
                 capitalization_payment_source = $11,
                 capitalization_cash_account_id = $12,
                 capitalization_bank_account_id = $13,
                 approved_by_user_id = $14,
                 approved_by_name = $15,
                 approved_at_utc = $16,
                 version = version + 1
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              assetId,
              payload.capitalization_date,
              payload.in_service_date,
              assetAccId,
              accumAccId,
              deprExpAccId,
              dispAccId,
              je.journalEntryId,
              payload.fiscal_period_id,
              payload.payment_source,
              payload.cash_account_id ?? null,
              payload.bank_account_id ?? null,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          const data = {
            id: assetId,
            asset_code: String(asset["asset_code"]),
            status: "active",
            capitalization_je_id: je.journalEntryId,
            in_service_date: payload.in_service_date,
            version: String(Number(asset["version"]) + 1),
          };
          const body = wrapResponse({ commandId, resourceId: assetId, operationState: "CLOUD_POSTED", data, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, assetId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "fixed_asset.capitalize",
            table: "fixed_assets",
            entityId: assetId,
            documentNumber: String(asset["asset_code"]),
            summary: `Capitalized fixed asset ${String(asset["asset_code"])} (${costMinor.toString()} ${currency})`,
            requestId: meta.request_id,
          });
          return { statusCode: 200 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async transitionFixedAssetStatus({ ctx, commandId, idempotencyKey, requestHash, expectedVersion, assetId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const res = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.fixed_assets WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, assetId]
          );
          const asset = res.rows[0];
          if (!asset) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fixed asset not found.");
          if (expectedVersion !== undefined && Number(asset["version"]) !== expectedVersion) {
            throw new MizanApiError("STALE_VERSION", "Fixed asset version conflict.");
          }
          if (asset["status"] === "disposed") {
            throw new MizanApiError("CONFLICT", "Disposed fixed assets cannot change status.");
          }

          const impairment = payload["impairment_minor"] !== undefined
            ? parseBigIntMinorString(payload["impairment_minor"], "impairment_minor")
            : BigInt(String(asset["impairment_minor"]));
          const maxImpairment =
            BigInt(String(asset["acquisition_cost_minor"])) -
            BigInt(String(asset["salvage_value_minor"])) -
            BigInt(String(asset["accumulated_depreciation_minor"]));
          if (impairment > maxImpairment) {
            throw new MizanApiError("VALIDATION_FAILED", "Impairment cannot reduce NBV below salvage value.");
          }

          await tx.query(
            `UPDATE public.fixed_assets SET status = $3, impairment_minor = $4, version = version + 1
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, assetId, payload.status, impairment.toString()]
          );
          const data = {
            id: assetId,
            asset_code: String(asset["asset_code"]),
            status: payload.status,
            impairment_minor: impairment.toString(),
            version: String(Number(asset["version"]) + 1),
          };
          const body = wrapResponse({ commandId, resourceId: assetId, operationState: "CLOUD_POSTED", data, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, assetId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "fixed_asset.status_change",
            table: "fixed_assets",
            entityId: assetId,
            documentNumber: String(asset["asset_code"]),
            summary: `Changed asset ${String(asset["asset_code"])} status -> ${payload.status}`,
            requestId: meta.request_id,
          });
          return { statusCode: 200 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async disposeFixedAsset({ ctx, commandId, idempotencyKey, requestHash, expectedVersion, assetId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const res = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.fixed_assets WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, assetId]
          );
          const asset = res.rows[0];
          if (!asset) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fixed asset not found.");
          if (expectedVersion !== undefined && Number(asset["version"]) !== expectedVersion) {
            throw new MizanApiError("STALE_VERSION", "Fixed asset version conflict.");
          }
          if (asset["status"] === "disposed") {
            throw new MizanApiError("CONFLICT", "Fixed asset has already been disposed.", { conflict_reason: "ALREADY_DISPOSED" });
          }
          if (asset["capitalization_je_id"] === null) {
            throw new MizanApiError("CONFLICT", "Asset must be capitalized before disposal.");
          }

          const assetAccId = (asset["asset_account_id"] ? String(asset["asset_account_id"]) : null) ??
            (await getPostingMapAccountId(tx, aeId, "fixed_asset_control"));
          const accumAccId = (asset["accum_depr_account_id"] ? String(asset["accum_depr_account_id"]) : null) ??
            (await getPostingMapAccountId(tx, aeId, "accumulated_depreciation"));
          const gainLossAccId = (asset["disposal_gain_loss_account_id"] ? String(asset["disposal_gain_loss_account_id"]) : null) ??
            (await getPostingMapAccountId(tx, aeId, "asset_disposal_gain_loss"));

          const baseCurr = await getBaseCurrency(tx, aeId);
          const txnScale = await getCurrencyScale(tx, aeId, payload.currency_code);
          const proceedsMinor = parseBigIntMinorString(payload["proceeds_minor"] ?? "0", "proceeds_minor");
          const proceedsBase = proceedsMinor > 0n
            ? computeBaseAmount(proceedsMinor, payload.exchange_rate, payload.currency_code, txnScale, baseCurr.code, baseCurr.minorUnitScale)
            : 0n;

          let proceedsLedgerAccId: string | null = null;
          if (proceedsMinor > 0n) {
            if (payload.proceeds_account_type === "cash" || payload.proceeds_account_type === "bank") {
              proceedsLedgerAccId = await resolveTreasuryLedgerAccount(
                tx,
                aeId,
                payload.proceeds_account_type,
                payload.cash_account_id ?? null,
                payload.bank_account_id ?? null,
                payload.currency_code
              );
            } else {
              proceedsLedgerAccId =
                payload.proceeds_ledger_account_id ?? (await getPostingMapAccountId(tx, aeId, "ar_control"));
            }
          }

          const costBase = BigInt(String(asset["acquisition_cost_base_minor"]));
          const accumBase = BigInt(String(asset["accumulated_depreciation_base_minor"]));
          const nbvBase = costBase - accumBase;
          const gainLossBase = proceedsBase - nbvBase;

          const lines: Array<{
            accountId: string;
            currencyCode: string;
            amountMinor: bigint;
            exchangeRate: string;
            baseAmountMinor: bigint;
            memo: string;
          }> = [
            {
              accountId: assetAccId,
              currencyCode: baseCurr.code,
              amountMinor: -costBase,
              exchangeRate: "1.000000",
              baseAmountMinor: -costBase,
              memo: `Remove Asset Cost (${String(asset["asset_code"])})`,
            },
          ];

          if (accumBase > 0n) {
            lines.push({
              accountId: accumAccId,
              currencyCode: baseCurr.code,
              amountMinor: accumBase,
              exchangeRate: "1.000000",
              baseAmountMinor: accumBase,
              memo: `Clear Accumulated Depreciation (${String(asset["asset_code"])})`,
            });
          }

          if (proceedsBase > 0n && proceedsLedgerAccId) {
            lines.push({
              accountId: proceedsLedgerAccId,
              currencyCode: baseCurr.code,
              amountMinor: proceedsBase,
              exchangeRate: "1.000000",
              baseAmountMinor: proceedsBase,
              memo: `Disposal Proceeds (${payload.disposal_type})`,
            });
          }

          if (gainLossBase !== 0n) {
            // Gain (>0) is Credit (-gainLossBase); Loss (<0) is Debit (-gainLossBase > 0)
            lines.push({
              accountId: gainLossAccId,
              currencyCode: baseCurr.code,
              amountMinor: -gainLossBase,
              exchangeRate: "1.000000",
              baseAmountMinor: -gainLossBase,
              memo: gainLossBase > 0n ? `Gain on Asset Disposal` : `Loss on Asset Disposal`,
            });
          }

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "FAD");
          const docNum = formatDocumentNumber("FAD", ctx.entity.site_code, seq);
          const je = await postBalancedJournalEntry({
            tx,
            ctx,
            fiscalPeriodId: payload.fiscal_period_id,
            entryDate: payload.disposal_date,
            description: `Dispose Asset ${String(asset["asset_code"])} (${payload.disposal_type}) ${docNum}`,
            idempotencyKey: `fad-je:${idempotencyKey}`,
            requestHash,
            nowUtcIso,
            lines,
          });

          const dispId = randomUUID();
          await tx.query(
            `INSERT INTO public.fixed_asset_disposals (
               id, accounting_entity_id, fixed_asset_id, document_number, fiscal_period_id,
               disposal_date, disposal_type, currency_code, exchange_rate, proceeds_minor, proceeds_base_minor,
               proceeds_account_type, cash_account_id, bank_account_id, proceeds_ledger_account_id,
               cost_base_minor, accum_depr_base_minor, nbv_base_minor, gain_loss_base_minor,
               status, journal_entry_id, idempotency_key, request_hash,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8, $9, $10, $11,
               $12, $13, $14, $15,
               $16, $17, $18, $19,
               'posted', $20, $21, $22,
               $23, $24, $25,
               $26, $27,
               $28, $29, $30, $31
             )`,
            [
              dispId,
              aeId,
              assetId,
              docNum,
              payload.fiscal_period_id,
              payload.disposal_date,
              payload.disposal_type,
              payload.currency_code,
              normalizeExchangeRate(payload.exchange_rate),
              proceedsMinor.toString(),
              proceedsBase.toString(),
              payload.proceeds_account_type ?? null,
              payload.cash_account_id ?? null,
              payload.bank_account_id ?? null,
              proceedsLedgerAccId,
              costBase.toString(),
              accumBase.toString(),
              nbvBase.toString(),
              gainLossBase.toString(),
              je.journalEntryId,
              idempotencyKey,
              requestHash,
              ctx.entity.accounting_entity_name,
              ctx.entity.legal_entity_id,
              ctx.entity.legal_entity_name,
              ctx.entity.site_code,
              ctx.entity.site_name,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
            ]
          );

          await tx.query(
            `UPDATE public.fixed_assets
             SET status = 'disposed', disposed_at_date = $3, version = version + 1
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, assetId, payload.disposal_date]
          );

          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: dispId,
            document_number: docNum,
            fixed_asset_id: assetId,
            cost_base_minor: costBase.toString(),
            accum_depr_base_minor: accumBase.toString(),
            nbv_base_minor: nbvBase.toString(),
            proceeds_base_minor: proceedsBase.toString(),
            gain_loss_base_minor: gainLossBase.toString(),
            journal_entry_id: je.journalEntryId,
          };
          const body = wrapResponse({ commandId, resourceId: dispId, operationState: "CLOUD_POSTED", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, dispId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "fixed_asset.dispose",
            table: "fixed_asset_disposals",
            entityId: dispId,
            documentNumber: docNum,
            summary: `Disposed asset ${String(asset["asset_code"])} (${payload.disposal_type}): NBV=${nbvBase.toString()}, Proceeds=${proceedsBase.toString()}, GainLoss=${gainLossBase.toString()}`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async getFixedAssetsReconciliation({ ctx }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT subledger_code, control_account_mapped, gross_cost_minor::text, accum_depr_minor::text,
                  subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason
           FROM public.v_reconciliation_fixed_assets LIMIT 1`
        );
        return res.rows[0] ?? {
          subledger_code: "FIXED_ASSETS",
          control_account_mapped: false,
          gross_cost_minor: "0",
          accum_depr_minor: "0",
          subledger_minor: "0",
          gl_minor: "0",
          variance_minor: "0",
          reconciled: false,
          fail_closed_reason: "CONTROL_ACCOUNT_UNMAPPED",
        };
      });
    },

    async listDepreciationRuns({ ctx }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT dr.id, dr.document_number, dr.fiscal_period_id, fp.code AS period_code,
                  dr.run_date::text, dr.total_depreciation_minor::text, dr.status, dr.workflow_status,
                  dr.journal_entry_id, dr.reversal_of_id, dr.version::text,
                  dr.created_by_name, dr.approved_by_name
           FROM public.depreciation_runs dr
           JOIN public.fiscal_periods fp
             ON fp.accounting_entity_id = dr.accounting_entity_id AND fp.id = dr.fiscal_period_id
           ORDER BY dr.run_date DESC, dr.created_at_utc DESC`
        );
        return res.rows;
      });
    },

    async getDepreciationRun({ ctx, runId }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT * FROM public.depreciation_runs WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
          [ctx.entity.accounting_entity_id, runId]
        );
        const run = res.rows[0];
        if (!run) return null;
        const lines = await tx.query<Record<string, unknown>>(
          `SELECT drl.id, drl.fixed_asset_id, fa.asset_code, fa.name AS asset_name,
                  drl.depreciation_amount_minor::text, drl.depreciation_base_minor::text,
                  drl.accum_before_minor::text, drl.accum_after_minor::text, drl.nbv_after_minor::text,
                  drl.is_reversal, drl.is_active
           FROM public.depreciation_run_lines drl
           JOIN public.fixed_assets fa
             ON fa.accounting_entity_id = drl.accounting_entity_id AND fa.id = drl.fixed_asset_id
           WHERE drl.accounting_entity_id = $1 AND drl.depreciation_run_id = $2
           ORDER BY fa.asset_code ASC`,
          [ctx.entity.accounting_entity_id, runId]
        );
        return { ...run, run_date: normalizeDate(run["run_date"]), lines: lines.rows };
      });
    },

    async createDepreciationRun({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const pRes = await tx.query<{ id: string; start_date: string; end_date: string; status: string }>(
            `SELECT id, start_date::text, end_date::text, status FROM public.fiscal_periods
             WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, payload.fiscal_period_id]
          );
          const period = pRes.rows[0];
          if (!period) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fiscal period not found.");
          if (period.status !== "open") {
            throw new MizanApiError("PERIOD_CLOSED", "Cannot calculate depreciation for a non-open fiscal period.");
          }
          const periodEnd = normalizeDate(period.end_date);

          const assetsRes = await tx.query<{
            id: string;
            asset_code: string;
            in_service_date: string;
            currency_code: string;
            exchange_rate: string;
            acquisition_cost_minor: string;
            salvage_value_minor: string;
            accumulated_depreciation_minor: string;
            impairment_minor: string;
            useful_life_months: number;
          }>(
            `SELECT id, asset_code, in_service_date::text, currency_code, exchange_rate::text,
                    acquisition_cost_minor::text, salvage_value_minor::text,
                    accumulated_depreciation_minor::text, impairment_minor::text, useful_life_months
             FROM public.fixed_assets
             WHERE accounting_entity_id = $1
               AND status IN ('capitalized', 'active', 'impaired')
               AND capitalization_je_id IS NOT NULL
               AND in_service_date IS NOT NULL
               AND in_service_date <= $2::date
             ORDER BY asset_code ASC`,
            [aeId, periodEnd]
          );

          const baseCurr = await getBaseCurrency(tx, aeId);
          let totalDeprBase = 0n;
          const computedLines: Array<{
            fixed_asset_id: string;
            asset_code: string;
            depreciation_amount_minor: bigint;
            depreciation_base_minor: bigint;
            accum_before_minor: bigint;
            accum_after_minor: bigint;
            nbv_after_minor: bigint;
          }> = [];

          for (const a of assetsRes.rows) {
            const cost = BigInt(a.acquisition_cost_minor);
            const salvage = BigInt(a.salvage_value_minor);
            const accum = BigInt(a.accumulated_depreciation_minor);
            const impairment = BigInt(a.impairment_minor);
            const depreciableTotal = cost - salvage - impairment;
            const remaining = depreciableTotal - accum;
            if (remaining <= 0n) continue;

            // Check prior active posted runs for this asset to distribute rounding cleanly on final period
            const priorCountRes = await tx.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM public.depreciation_run_lines drl
               JOIN public.depreciation_runs dr
                 ON dr.accounting_entity_id = drl.accounting_entity_id AND dr.id = drl.depreciation_run_id
               WHERE drl.accounting_entity_id = $1 AND drl.fixed_asset_id = $2
                 AND drl.is_reversal = false AND drl.is_active = true AND dr.status = 'posted'`,
              [aeId, a.id]
            );
            const priorCount = Number(priorCountRes.rows[0]?.cnt ?? "0");
            const monthly = divideRoundHalfAway(depreciableTotal, BigInt(a.useful_life_months));
            const deprMinor =
              priorCount + 1 >= a.useful_life_months
                ? remaining
                : monthly > remaining
                  ? remaining
                  : monthly;
            if (deprMinor <= 0n) continue;

            const txnScale = await getCurrencyScale(tx, aeId, a.currency_code);
            const deprBase = computeBaseAmount(
              deprMinor,
              a.exchange_rate,
              a.currency_code,
              txnScale,
              baseCurr.code,
              baseCurr.minorUnitScale
            );
            const newAccum = accum + deprMinor;
            const newNbv = cost - impairment - newAccum;
            totalDeprBase += deprBase;
            computedLines.push({
              fixed_asset_id: a.id,
              asset_code: a.asset_code,
              depreciation_amount_minor: deprMinor,
              depreciation_base_minor: deprBase,
              accum_before_minor: accum,
              accum_after_minor: newAccum,
              nbv_after_minor: newNbv,
            });
          }

          if (computedLines.length === 0) {
            throw new MizanApiError(
              "CONFLICT",
              "No eligible active in-service fixed assets have remaining depreciable balance for this period.",
              { conflict_reason: "NO_DEPRECIABLE_ASSETS" }
            );
          }

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "DEP");
          const docNum = formatDocumentNumber("DEP", ctx.entity.site_code, seq);
          const runId = randomUUID();

          await tx.query(
            `INSERT INTO public.depreciation_runs (
               id, accounting_entity_id, document_number, fiscal_period_id, run_date,
               total_depreciation_minor, status, workflow_status,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               idempotency_key, request_hash
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, 'preview', 'calculated',
               $7, $8, $9, $10,
               $11, $12
             )`,
            [
              runId,
              aeId,
              docNum,
              payload.fiscal_period_id,
              payload.run_date,
              totalDeprBase.toString(),
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
              idempotencyKey,
              requestHash,
            ]
          );

          for (const l of computedLines) {
            await tx.query(
              `INSERT INTO public.depreciation_run_lines (
                 id, accounting_entity_id, depreciation_run_id, fixed_asset_id, fiscal_period_id,
                 depreciation_amount_minor, depreciation_base_minor, accum_before_minor, accum_after_minor, nbv_after_minor,
                 is_reversal, is_active
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, false, true)`,
              [
                randomUUID(),
                aeId,
                runId,
                l.fixed_asset_id,
                payload.fiscal_period_id,
                l.depreciation_amount_minor.toString(),
                l.depreciation_base_minor.toString(),
                l.accum_before_minor.toString(),
                l.accum_after_minor.toString(),
                l.nbv_after_minor.toString(),
              ]
            );
          }

          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: runId,
            document_number: docNum,
            status: "preview",
            workflow_status: "calculated",
            total_depreciation_minor: totalDeprBase.toString(),
            line_count: computedLines.length,
            lines: computedLines.map((l) => ({
              fixed_asset_id: l.fixed_asset_id,
              asset_code: l.asset_code,
              depreciation_amount_minor: l.depreciation_amount_minor.toString(),
              depreciation_base_minor: l.depreciation_base_minor.toString(),
              accum_after_minor: l.accum_after_minor.toString(),
              nbv_after_minor: l.nbv_after_minor.toString(),
            })),
            version: "1",
          };
          const body = wrapResponse({ commandId, resourceId: runId, operationState: "CLOUD_DRAFT", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, runId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "depreciation_run.calculate",
            table: "depreciation_runs",
            entityId: runId,
            documentNumber: docNum,
            summary: `Calculated depreciation run ${docNum} (${computedLines.length} assets, total=${totalDeprBase.toString()})`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async transitionDepreciationRun({ ctx, commandId, idempotencyKey, requestHash, expectedVersion, runId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const rRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.depreciation_runs WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, runId]
          );
          const run = rRes.rows[0];
          if (!run) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Depreciation run not found.");
          if (expectedVersion !== undefined && Number(run["version"]) !== expectedVersion) {
            throw new MizanApiError("STALE_VERSION", "Depreciation run version conflict.");
          }

          const wf = String(run["workflow_status"]);
          const docNum = String(run["document_number"] ?? runId);
          let nextWf = wf;
          let jeId: string | null = run["journal_entry_id"] ? String(run["journal_entry_id"]) : null;

          if (payload.action === "review") {
            if (wf !== "calculated") throw new MizanApiError("CONFLICT", `Cannot review depreciation run in state '${wf}'.`);
            await tx.query(
              `UPDATE public.depreciation_runs
               SET workflow_status = 'reviewed', reviewed_by_user_id = $3, reviewed_by_name = $4, reviewed_at_utc = $5,
                   version = version + 1
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, runId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
            nextWf = "reviewed";
          } else if (payload.action === "approve") {
            if (wf !== "calculated" && wf !== "reviewed") {
              throw new MizanApiError("CONFLICT", `Cannot approve depreciation run in state '${wf}'.`);
            }
            if (String(run["created_by_user_id"]) === ctx.actor.user_id) {
              throw new MizanApiError("FORBIDDEN", "Maker-Checker policy forbids approving your own depreciation run.");
            }
            await tx.query(
              `UPDATE public.depreciation_runs
               SET workflow_status = 'approved', approved_by_user_id = $3, approved_by_name = $4, approved_at_utc = $5,
                   version = version + 1
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, runId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
            nextWf = "approved";
          } else if (payload.action === "post") {
            if (wf !== "approved") {
              throw new MizanApiError("CONFLICT", `Depreciation run must be 'approved' before GL posting (state='${wf}').`);
            }
            if (!payload.confirm_post) {
              throw new MizanApiError("VALIDATION_FAILED", "confirm_post=true is required to post depreciation run.");
            }
            const linesRes = await tx.query<{
              fixed_asset_id: string;
              asset_code: string;
              depreciation_amount_minor: string;
              depreciation_base_minor: string;
              depr_expense_account_id: string | null;
              accum_depr_account_id: string | null;
            }>(
              `SELECT drl.fixed_asset_id, fa.asset_code, drl.depreciation_amount_minor::text,
                      drl.depreciation_base_minor::text, fa.depr_expense_account_id, fa.accum_depr_account_id
               FROM public.depreciation_run_lines drl
               JOIN public.fixed_assets fa
                 ON fa.accounting_entity_id = drl.accounting_entity_id AND fa.id = drl.fixed_asset_id
               WHERE drl.accounting_entity_id = $1 AND drl.depreciation_run_id = $2
               FOR UPDATE OF fa`,
              [aeId, runId]
            );

            const baseCurr = await getBaseCurrency(tx, aeId);
            const fallbackExpAcc = await getPostingMapAccountId(tx, aeId, "depreciation_expense").catch(() => null);
            const fallbackAccumAcc = await getPostingMapAccountId(tx, aeId, "accumulated_depreciation").catch(() => null);

            const postings: Array<{
              accountId: string;
              currencyCode: string;
              amountMinor: bigint;
              exchangeRate: string;
              baseAmountMinor: bigint;
              memo: string;
            }> = [];

            for (const l of linesRes.rows) {
              const expAcc = l.depr_expense_account_id ?? fallbackExpAcc;
              const accAcc = l.accum_depr_account_id ?? fallbackAccumAcc;
              if (!expAcc || !accAcc) {
                throw new MizanApiError("VALIDATION_FAILED", `Depreciation accounts not configured for asset ${l.asset_code}.`);
              }
              const amtMinor = BigInt(l.depreciation_amount_minor);
              const amtBase = BigInt(l.depreciation_base_minor);
              postings.push(
                {
                  accountId: expAcc,
                  currencyCode: baseCurr.code,
                  amountMinor: amtBase,
                  exchangeRate: "1.000000",
                  baseAmountMinor: amtBase,
                  memo: `${docNum} Depreciation Expense (${l.asset_code})`,
                },
                {
                  accountId: accAcc,
                  currencyCode: baseCurr.code,
                  amountMinor: -amtBase,
                  exchangeRate: "1.000000",
                  baseAmountMinor: -amtBase,
                  memo: `${docNum} Accumulated Depreciation (${l.asset_code})`,
                }
              );

              await tx.query(
                `UPDATE public.fixed_assets
                 SET accumulated_depreciation_minor = accumulated_depreciation_minor + $3,
                     accumulated_depreciation_base_minor = accumulated_depreciation_base_minor + $4,
                     last_depreciated_period_id = $5,
                     version = version + 1
                 WHERE accounting_entity_id = $1 AND id = $2`,
                [aeId, l.fixed_asset_id, amtMinor.toString(), amtBase.toString(), String(run["fiscal_period_id"])]
              );
            }

            const je = await postBalancedJournalEntry({
              tx,
              ctx,
              fiscalPeriodId: String(run["fiscal_period_id"]),
              entryDate: normalizeDate(run["run_date"]),
              description: `Depreciation Run ${docNum}`,
              idempotencyKey: `dep-je:${idempotencyKey}`,
              requestHash,
              nowUtcIso,
              lines: postings,
            });
            jeId = je.journalEntryId;

            await tx.query(
              `UPDATE public.depreciation_runs
               SET status = 'posted', workflow_status = 'posted', journal_entry_id = $3,
                   posted_by_user_id = $4, posted_by_name = $5, posted_at_utc = $6,
                   version = version + 1
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, runId, jeId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
            nextWf = "posted";
          } else if (payload.action === "close") {
            throw new MizanApiError("CONFLICT", "Posted depreciation runs are immutable; close occurs via Fiscal Period Close.");
          }

          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: runId,
            document_number: docNum,
            status: nextWf === "posted" ? "posted" : "preview",
            workflow_status: nextWf,
            journal_entry_id: jeId,
            version: String(Number(run["version"]) + 1),
          };
          const body = wrapResponse({
            commandId,
            resourceId: runId,
            operationState: nextWf === "posted" ? "CLOUD_POSTED" : "CLOUD_DRAFT",
            data,
            attribution,
            meta,
          });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, runId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: `depreciation_run.${payload.action}`,
            table: "depreciation_runs",
            entityId: runId,
            documentNumber: docNum,
            summary: `Depreciation run ${docNum} -> ${nextWf}`,
            requestId: meta.request_id,
          });
          return { statusCode: 200 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async reverseDepreciationRun({ ctx, commandId, idempotencyKey, requestHash, runId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const rRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.depreciation_runs WHERE accounting_entity_id = $1 AND id = $2 FOR SHARE`,
            [aeId, runId]
          );
          const orig = rRes.rows[0];
          if (!orig) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Depreciation run not found.");
          if (orig["status"] !== "posted") {
            throw new MizanApiError("CONFLICT", "Only posted depreciation runs can be reversed.");
          }

          const origLines = await tx.query<{
            fixed_asset_id: string;
            depreciation_amount_minor: string;
            depreciation_base_minor: string;
            accum_before_minor: string;
            accum_after_minor: string;
          }>(
            `SELECT fixed_asset_id, depreciation_amount_minor::text, depreciation_base_minor::text,
                    accum_before_minor::text, accum_after_minor::text
             FROM public.depreciation_run_lines
             WHERE accounting_entity_id = $1 AND depreciation_run_id = $2`,
            [aeId, runId]
          );

          const origPostings = await tx.query<{
            account_id: string;
            currency_code: string;
            amount_minor: string;
            exchange_rate: string;
            base_amount_minor: string;
            memo: string;
          }>(
            `SELECT account_id, currency_code, amount_minor::text, exchange_rate::text, base_amount_minor::text, memo
             FROM public.postings WHERE accounting_entity_id = $1 AND journal_entry_id = $2 ORDER BY line_no ASC`,
            [aeId, String(orig["journal_entry_id"])]
          );

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "DEP");
          const revDocNum = formatDocumentNumber("DEP", ctx.entity.site_code, seq);
          const revId = randomUUID();

          const je = await postBalancedJournalEntry({
            tx,
            ctx,
            fiscalPeriodId: String(orig["fiscal_period_id"]),
            entryDate: payload.reversal_date,
            description: `Reversal of Depreciation ${String(orig["document_number"] ?? runId)} (${revDocNum}): ${payload.reason}`,
            idempotencyKey: `dep-rev-je:${idempotencyKey}`,
            requestHash,
            nowUtcIso,
            lines: origPostings.rows.map((p) => ({
              accountId: p.account_id,
              currencyCode: p.currency_code,
              amountMinor: -BigInt(p.amount_minor),
              exchangeRate: p.exchange_rate,
              baseAmountMinor: -BigInt(p.base_amount_minor),
              memo: `Reversal: ${p.memo}`,
            })),
          });

          await tx.query(
            `INSERT INTO public.depreciation_runs (
               id, accounting_entity_id, document_number, fiscal_period_id, run_date,
               total_depreciation_minor, journal_entry_id, status, workflow_status, reversal_of_id,
               posted_by_user_id, posted_by_name, posted_at_utc,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               idempotency_key, request_hash
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, 'posted', 'posted', $8,
               $9, $10, $11,
               $9, $10, $12, $11,
               $13, $14
             )`,
            [
              revId,
              aeId,
              revDocNum,
              orig["fiscal_period_id"],
              payload.reversal_date,
              orig["total_depreciation_minor"],
              je.journalEntryId,
              runId,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
              ctx.actor.role_code,
              idempotencyKey,
              requestHash,
            ]
          );

          await tx.query(`SELECT public.fn_deactivate_reversed_depreciation_lines($1, $2)`, [aeId, runId]);

          for (const l of origLines.rows) {
            const amt = BigInt(l.depreciation_amount_minor);
            const amtBase = BigInt(l.depreciation_base_minor);
            await tx.query(
              `UPDATE public.fixed_assets
               SET accumulated_depreciation_minor = accumulated_depreciation_minor - $3,
                   accumulated_depreciation_base_minor = accumulated_depreciation_base_minor - $4,
                   version = version + 1
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, l.fixed_asset_id, amt.toString(), amtBase.toString()]
            );

            await tx.query(
              `INSERT INTO public.depreciation_run_lines (
                 id, accounting_entity_id, depreciation_run_id, fixed_asset_id, fiscal_period_id,
                 depreciation_amount_minor, depreciation_base_minor, accum_before_minor, accum_after_minor, nbv_after_minor,
                 is_reversal, is_active
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, true, false)`,
              [
                randomUUID(),
                aeId,
                revId,
                l.fixed_asset_id,
                orig["fiscal_period_id"],
                (-amt).toString(),
                (-amtBase).toString(),
                l.accum_after_minor,
                l.accum_before_minor,
              ]
            );
          }

          const attribution = buildAttribution(revDocNum, ctx, nowUtcIso);
          const data = {
            id: revId,
            document_number: revDocNum,
            reversal_of_id: runId,
            status: "posted",
            journal_entry_id: je.journalEntryId,
          };
          const body = wrapResponse({ commandId, resourceId: revId, operationState: "CLOUD_POSTED", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, revId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "depreciation_run.reverse",
            table: "depreciation_runs",
            entityId: revId,
            documentNumber: revDocNum,
            summary: `Reversed depreciation run ${String(orig["document_number"] ?? runId)} via ${revDocNum}: ${payload.reason}`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    // =========================================================================
    // 4. FX RATES & MONETARY-ONLY FX REVALUATION
    // =========================================================================
    async listExchangeRates({ ctx }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT id, document_number, from_currency, to_currency, effective_date::text,
                  rate::text, source, revision, supersedes_id, created_by_name, created_at_utc
           FROM public.exchange_rates
           ORDER BY effective_date DESC, revision DESC`
        );
        return res.rows;
      });
    },

    async listExchangeRateProposals({ ctx }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT id, document_number, from_currency, to_currency, effective_date::text,
                  proposed_rate::text, source, status, approved_exchange_rate_id,
                  proposed_by_name, proposed_at_utc, reviewed_by_name, reviewed_at_utc, review_note
           FROM public.exchange_rate_proposals
           ORDER BY proposed_at_utc DESC`
        );
        return res.rows;
      });
    },

    async proposeExchangeRate({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          if (payload.from_currency === payload.to_currency) {
            throw new MizanApiError("VALIDATION_FAILED", "from_currency and to_currency must differ.");
          }
          await getCurrencyScale(tx, aeId, payload.from_currency);
          await getCurrencyScale(tx, aeId, payload.to_currency);

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "FXP");
          const docNum = formatDocumentNumber("FXP", ctx.entity.site_code, seq);
          const id = randomUUID();
          const normRate = normalizeExchangeRate(payload.proposed_rate);

          await tx.query(
            `INSERT INTO public.exchange_rate_proposals (
               id, accounting_entity_id, document_number, from_currency, to_currency,
               effective_date, proposed_rate, source, status,
               proposed_by_user_id, proposed_by_name, proposed_at_utc,
               idempotency_key, request_hash
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9, $10, $11, $12, $13)`,
            [
              id,
              aeId,
              docNum,
              payload.from_currency,
              payload.to_currency,
              payload.effective_date,
              normRate,
              payload.source,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
              idempotencyKey,
              requestHash,
            ]
          );

          const data = {
            id,
            document_number: docNum,
            from_currency: payload.from_currency,
            to_currency: payload.to_currency,
            effective_date: payload.effective_date,
            proposed_rate: normRate,
            status: "pending",
          };
          const body = wrapResponse({ commandId, resourceId: id, operationState: "CLOUD_DRAFT", data, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, id, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "exchange_rate_proposal.create",
            table: "exchange_rate_proposals",
            entityId: id,
            documentNumber: docNum,
            summary: `Proposed FX rate ${payload.from_currency}->${payload.to_currency} = ${normRate} (${payload.effective_date})`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async reviewExchangeRateProposal({ ctx, commandId, idempotencyKey, requestHash, proposalId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const pRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.exchange_rate_proposals WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, proposalId]
          );
          const prop = pRes.rows[0];
          if (!prop) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Exchange rate proposal not found.");
          if (prop["status"] !== "pending") {
            throw new MizanApiError("CONFLICT", `Proposal is already '${String(prop["status"])}'.`);
          }
          if (String(prop["proposed_by_user_id"]) === ctx.actor.user_id) {
            throw new MizanApiError("FORBIDDEN", "Maker-Checker policy forbids approving your own FX rate proposal.");
          }

          let approvedRateId: string | null = null;
          if (payload.decision === "approved") {
            const latestRes = await tx.query<{ id: string; revision: number }>(
              `SELECT id, revision FROM public.exchange_rates
               WHERE accounting_entity_id = $1 AND from_currency = $2 AND to_currency = $3 AND effective_date = $4::date
               ORDER BY revision DESC LIMIT 1`,
              [aeId, String(prop["from_currency"]), String(prop["to_currency"]), normalizeDate(prop["effective_date"])]
            );
            const latest = latestRes.rows[0] ?? null;
            const nextRevision = (latest?.revision ?? 0) + 1;
            const fxSeq = await allocateSequence(tx, aeId, ctx.entity.site_code, "FXR");
            const fxDocNum = formatDocumentNumber("FXR", ctx.entity.site_code, fxSeq);
            approvedRateId = randomUUID();

            await tx.query(
              `INSERT INTO public.exchange_rates (
                 id, accounting_entity_id, document_number, from_currency, to_currency,
                 effective_date, rate, source, revision, supersedes_id,
                 created_by_user_id, created_by_name, created_by_role, created_at_utc
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
              [
                approvedRateId,
                aeId,
                fxDocNum,
                prop["from_currency"],
                prop["to_currency"],
                normalizeDate(prop["effective_date"]),
                prop["proposed_rate"],
                prop["source"],
                nextRevision,
                latest?.id ?? null,
                ctx.actor.user_id,
                ctx.actor.display_name,
                ctx.actor.role_code,
                nowUtcIso,
              ]
            );
          }

          await tx.query(
            `UPDATE public.exchange_rate_proposals
             SET status = $3, approved_exchange_rate_id = $4,
                 reviewed_by_user_id = $5, reviewed_by_name = $6, reviewed_at_utc = $7, review_note = $8
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, proposalId, payload.decision, approvedRateId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso, payload.review_note ?? null]
          );

          const data = {
            id: proposalId,
            status: payload.decision,
            approved_exchange_rate_id: approvedRateId,
          };
          const body = wrapResponse({ commandId, resourceId: proposalId, operationState: "CLOUD_POSTED", data, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, proposalId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: `exchange_rate_proposal.${payload.decision}`,
            table: "exchange_rate_proposals",
            entityId: proposalId,
            documentNumber: String(prop["document_number"]),
            summary: `FX rate proposal ${String(prop["document_number"])} -> ${payload.decision}`,
            requestId: meta.request_id,
          });
          return { statusCode: 200 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async listFxRevaluationBatches({ ctx }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT b.id, b.document_number, b.fiscal_period_id, fp.code AS period_code,
                  b.revaluation_date::text, b.exchange_rate_date::text, b.status, b.reversal_policy,
                  b.total_gain_loss_base_minor::text, b.journal_entry_id, b.reversal_of_id,
                  b.version::text, b.created_by_name, b.approved_by_name
           FROM public.fx_revaluation_batches b
           JOIN public.fiscal_periods fp
             ON fp.accounting_entity_id = b.accounting_entity_id AND fp.id = b.fiscal_period_id
           ORDER BY b.revaluation_date DESC, b.created_at_utc DESC`
        );
        return res.rows;
      });
    },

    async getFxRevaluationBatch({ ctx, batchId }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT * FROM public.fx_revaluation_batches WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
          [ctx.entity.accounting_entity_id, batchId]
        );
        const batch = res.rows[0];
        if (!batch) return null;
        const lines = await tx.query<Record<string, unknown>>(
          `SELECT id, account_id, account_code, account_name, account_class, currency_code,
                  foreign_balance_minor::text, carrying_base_minor::text, closing_rate::text,
                  revalued_base_minor::text, unrealized_delta_base_minor::text
           FROM public.fx_revaluation_lines
           WHERE accounting_entity_id = $1 AND batch_id = $2
           ORDER BY account_code ASC`,
          [ctx.entity.accounting_entity_id, batchId]
        );
        return {
          ...batch,
          revaluation_date: normalizeDate(batch["revaluation_date"]),
          exchange_rate_date: normalizeDate(batch["exchange_rate_date"]),
          lines: lines.rows,
        };
      });
    },

    async createFxRevaluationBatch({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const baseCurr = await getBaseCurrency(tx, aeId);

          // Eligible MONETARY accounts ONLY:
          //  - account_class IN ('asset', 'liability')
          //  - currency_code <> baseCurr.code
          //  - NOT is_fx_position
          //  - NEVER Inventory, Fixed Assets, Accum Depr, CIP, or Equity
          const acctBalRes = await tx.query<{
            account_id: string;
            account_code: string;
            account_name: string;
            account_class: "asset" | "liability";
            currency_code: string;
            foreign_balance_minor: string;
            carrying_base_minor: string;
          }>(
            `SELECT la.id AS account_id, la.code AS account_code, la.name AS account_name,
                    la.account_class, la.currency_code,
                    COALESCE(SUM(CASE WHEN p.currency_code = la.currency_code THEN p.amount_minor ELSE 0 END), 0)::BIGINT::text AS foreign_balance_minor,
                    COALESCE(SUM(p.base_amount_minor), 0)::BIGINT::text AS carrying_base_minor
             FROM public.ledger_accounts la
             JOIN public.postings p
               ON p.accounting_entity_id = la.accounting_entity_id AND p.account_id = la.id
             JOIN public.journal_entries je
               ON je.accounting_entity_id = p.accounting_entity_id AND je.id = p.journal_entry_id
             WHERE la.accounting_entity_id = $1
               AND la.is_active = true
               AND la.is_fx_position = false
               AND la.account_class IN ('asset', 'liability')
               AND la.currency_code <> $2
               AND je.entry_date <= $3::date
               AND NOT EXISTS (
                 SELECT 1 FROM public.posting_maps pm
                 WHERE pm.accounting_entity_id = la.accounting_entity_id
                   AND pm.account_id = la.id
                   AND pm.is_active = true
                   AND pm.mapping_key IN ('inventory_control', 'grni_control', 'fixed_asset_control', 'accumulated_depreciation', 'cip_control')
               )
             GROUP BY la.id, la.code, la.name, la.account_class, la.currency_code
             HAVING COALESCE(SUM(CASE WHEN p.currency_code = la.currency_code THEN p.amount_minor ELSE 0 END), 0) <> 0`,
            [aeId, baseCurr.code, payload.revaluation_date]
          );

          if (acctBalRes.rows.length === 0) {
            throw new MizanApiError(
              "CONFLICT",
              "No eligible non-zero foreign-currency monetary asset/liability balances found for FX revaluation.",
              { conflict_reason: "NO_ELIGIBLE_MONETARY_BALANCES" }
            );
          }

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "FXB");
          const docNum = formatDocumentNumber("FXB", ctx.entity.site_code, seq);
          const batchId = randomUUID();

          const lines: Array<{
            account_id: string;
            account_code: string;
            account_name: string;
            account_class: "asset" | "liability";
            currency_code: string;
            foreign_balance_minor: bigint;
            carrying_base_minor: bigint;
            closing_rate: string;
            exchange_rate_revision_id: string;
            revalued_base_minor: bigint;
            unrealized_delta_base_minor: bigint;
          }> = [];
          let totalGainLoss = 0n;

          for (const row of acctBalRes.rows) {
            const rateRes = await tx.query<{ id: string; rate: string }>(
              `SELECT id, rate::text FROM public.exchange_rates
               WHERE accounting_entity_id = $1
                 AND from_currency = $2
                 AND to_currency = $3
                 AND effective_date <= $4::date
               ORDER BY effective_date DESC, revision DESC
               LIMIT 1`,
              [aeId, row.currency_code, baseCurr.code, payload.exchange_rate_date]
            );
            const rateRow = rateRes.rows[0];
            if (!rateRow) {
              throw new MizanApiError(
                "VALIDATION_FAILED",
                `No approved exchange rate found for ${row.currency_code}->${baseCurr.code} on or before ${payload.exchange_rate_date} (CON-13 no default rate).`
              );
            }
            const closingRate = normalizeExchangeRate(rateRow.rate);
            const foreignScale = await getCurrencyScale(tx, aeId, row.currency_code);
            const fBal = BigInt(row.foreign_balance_minor);
            const carryBase = BigInt(row.carrying_base_minor);
            const sign = fBal < 0n ? -1n : 1n;
            const absFBal = fBal < 0n ? -fBal : fBal;
            const revalAbs = convertMinorToBase(absFBal, closingRate, foreignScale, baseCurr.minorUnitScale);
            const revaluedBase = sign * revalAbs;
            const delta = revaluedBase - carryBase;
            totalGainLoss += delta;
            lines.push({
              account_id: row.account_id,
              account_code: row.account_code,
              account_name: row.account_name,
              account_class: row.account_class,
              currency_code: row.currency_code,
              foreign_balance_minor: fBal,
              carrying_base_minor: carryBase,
              closing_rate: closingRate,
              exchange_rate_revision_id: rateRow.id,
              revalued_base_minor: revaluedBase,
              unrealized_delta_base_minor: delta,
            });
          }

          await tx.query(
            `INSERT INTO public.fx_revaluation_batches (
               id, accounting_entity_id, document_number, fiscal_period_id,
               revaluation_date, exchange_rate_date, status, reversal_policy, total_gain_loss_base_minor,
               idempotency_key, request_hash,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc
             ) VALUES (
               $1, $2, $3, $4,
               $5, $6, 'calculated', $7, $8,
               $9, $10,
               $11, $12, $13,
               $14, $15,
               $16, $17, $18, $19
             )`,
            [
              batchId,
              aeId,
              docNum,
              payload.fiscal_period_id,
              payload.revaluation_date,
              payload.exchange_rate_date,
              payload.reversal_policy,
              totalGainLoss.toString(),
              idempotencyKey,
              requestHash,
              ctx.entity.accounting_entity_name,
              ctx.entity.legal_entity_id,
              ctx.entity.legal_entity_name,
              ctx.entity.site_code,
              ctx.entity.site_name,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
            ]
          );

          for (const l of lines) {
            await tx.query(
              `INSERT INTO public.fx_revaluation_lines (
                 id, accounting_entity_id, batch_id, account_id, account_code, account_name,
                 account_class, currency_code, foreign_balance_minor, carrying_base_minor,
                 closing_rate, exchange_rate_revision_id, revalued_base_minor, unrealized_delta_base_minor
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
              [
                randomUUID(),
                aeId,
                batchId,
                l.account_id,
                l.account_code,
                l.account_name,
                l.account_class,
                l.currency_code,
                l.foreign_balance_minor.toString(),
                l.carrying_base_minor.toString(),
                l.closing_rate,
                l.exchange_rate_revision_id,
                l.revalued_base_minor.toString(),
                l.unrealized_delta_base_minor.toString(),
              ]
            );
          }

          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: batchId,
            document_number: docNum,
            status: "calculated",
            total_gain_loss_base_minor: totalGainLoss.toString(),
            lines: lines.map((l) => ({
              account_id: l.account_id,
              account_code: l.account_code,
              account_class: l.account_class,
              currency_code: l.currency_code,
              foreign_balance_minor: l.foreign_balance_minor.toString(),
              carrying_base_minor: l.carrying_base_minor.toString(),
              closing_rate: l.closing_rate,
              revalued_base_minor: l.revalued_base_minor.toString(),
              unrealized_delta_base_minor: l.unrealized_delta_base_minor.toString(),
            })),
            version: "1",
          };
          const body = wrapResponse({ commandId, resourceId: batchId, operationState: "CLOUD_DRAFT", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, batchId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "fx_revaluation.calculate",
            table: "fx_revaluation_batches",
            entityId: batchId,
            documentNumber: docNum,
            summary: `Calculated FX revaluation ${docNum} (${lines.length} monetary accounts, net delta=${totalGainLoss.toString()})`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async transitionFxRevaluationBatch({ ctx, commandId, idempotencyKey, requestHash, expectedVersion, batchId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const bRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.fx_revaluation_batches WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, batchId]
          );
          const batch = bRes.rows[0];
          if (!batch) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "FX revaluation batch not found.");
          if (expectedVersion !== undefined && Number(batch["version"]) !== expectedVersion) {
            throw new MizanApiError("STALE_VERSION", "FX revaluation batch version conflict.");
          }

          const status = String(batch["status"]);
          const docNum = String(batch["document_number"]);
          let nextStatus = status;
          let jeId: string | null = batch["journal_entry_id"] ? String(batch["journal_entry_id"]) : null;

          if (payload.action === "review") {
            if (status !== "calculated") throw new MizanApiError("CONFLICT", `Cannot review batch in status '${status}'.`);
            await tx.query(
              `UPDATE public.fx_revaluation_batches
               SET status = 'reviewed', reviewed_by_user_id = $3, reviewed_by_name = $4, reviewed_at_utc = $5, version = version + 1
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, batchId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
            nextStatus = "reviewed";
          } else if (payload.action === "approve") {
            if (status !== "calculated" && status !== "reviewed") {
              throw new MizanApiError("CONFLICT", `Cannot approve batch in status '${status}'.`);
            }
            if (String(batch["created_by_user_id"]) === ctx.actor.user_id) {
              throw new MizanApiError("FORBIDDEN", "Maker-Checker policy forbids approving your own FX revaluation batch.");
            }
            await tx.query(
              `UPDATE public.fx_revaluation_batches
               SET status = 'approved', approved_by_user_id = $3, approved_by_name = $4, approved_at_utc = $5, version = version + 1
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, batchId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
            nextStatus = "approved";
          } else if (payload.action === "post") {
            if (status !== "approved") {
              throw new MizanApiError("CONFLICT", `FX revaluation batch must be 'approved' before GL posting (status='${status}').`);
            }
            if (!payload.confirm_post) {
              throw new MizanApiError("VALIDATION_FAILED", "confirm_post=true is required to post FX revaluation.");
            }
            const linesRes = await tx.query<{
              account_id: string;
              account_code: string;
              unrealized_delta_base_minor: string;
              exchange_rate_revision_id: string | null;
            }>(
              `SELECT account_id, account_code, unrealized_delta_base_minor::text, exchange_rate_revision_id
               FROM public.fx_revaluation_lines
               WHERE accounting_entity_id = $1 AND batch_id = $2`,
              [aeId, batchId]
            );

            const baseCurr = await getBaseCurrency(tx, aeId);
            const unrealAccId = await getPostingMapAccountId(tx, aeId, "unrealized_fx_gain_loss").catch(() =>
              getPostingMapAccountId(tx, aeId, "fx_gain_loss")
            );

            const postings: Array<{
              accountId: string;
              currencyCode: string;
              amountMinor: bigint;
              exchangeRate: string;
              baseAmountMinor: bigint;
              exchangeRateRevisionId?: string | null;
              memo: string;
            }> = [];

            let netDelta = 0n;
            for (const l of linesRes.rows) {
              const delta = BigInt(l.unrealized_delta_base_minor);
              if (delta === 0n) continue;
              netDelta += delta;
              postings.push({
                accountId: l.account_id,
                currencyCode: baseCurr.code,
                amountMinor: delta,
                exchangeRate: "1.000000",
                baseAmountMinor: delta,
                exchangeRateRevisionId: l.exchange_rate_revision_id,
                memo: `${docNum} Unrealized FX Adjustment (${l.account_code})`,
              });
            }

            if (netDelta !== 0n && postings.length > 0) {
              postings.push({
                accountId: unrealAccId,
                currencyCode: baseCurr.code,
                amountMinor: -netDelta,
                exchangeRate: "1.000000",
                baseAmountMinor: -netDelta,
                memo: `${docNum} Unrealized FX Gain/Loss`,
              });

              const je = await postBalancedJournalEntry({
                tx,
                ctx,
                fiscalPeriodId: String(batch["fiscal_period_id"]),
                entryDate: normalizeDate(batch["revaluation_date"]),
                description: `Unrealized FX Revaluation ${docNum}`,
                idempotencyKey: `fxb-je:${idempotencyKey}`,
                requestHash,
                nowUtcIso,
                lines: postings,
              });
              jeId = je.journalEntryId;
            }

            const runId = randomUUID();
            await tx.query(
              `INSERT INTO public.fx_revaluation_runs (
                 id, accounting_entity_id, fiscal_period_id, revaluation_date,
                 gain_loss_base_minor, journal_entry_id, created_by_user_id, created_by_name, created_at_utc
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
              [
                runId,
                aeId,
                batch["fiscal_period_id"],
                normalizeDate(batch["revaluation_date"]),
                netDelta.toString(),
                jeId,
                ctx.actor.user_id,
                ctx.actor.display_name,
                nowUtcIso,
              ]
            );

            await tx.query(
              `UPDATE public.fx_revaluation_batches
               SET status = 'posted', journal_entry_id = $3, fx_revaluation_run_id = $4,
                   posted_by_user_id = $5, posted_by_name = $6, posted_at_utc = $7, version = version + 1
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, batchId, jeId, runId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
            nextStatus = "posted";
          }

          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: batchId,
            document_number: docNum,
            status: nextStatus,
            journal_entry_id: jeId,
            version: String(Number(batch["version"]) + 1),
          };
          const body = wrapResponse({
            commandId,
            resourceId: batchId,
            operationState: nextStatus === "posted" ? "CLOUD_POSTED" : "CLOUD_DRAFT",
            data,
            attribution,
            meta,
          });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, batchId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: `fx_revaluation.${payload.action}`,
            table: "fx_revaluation_batches",
            entityId: batchId,
            documentNumber: docNum,
            summary: `FX revaluation batch ${docNum} -> ${nextStatus}`,
            requestId: meta.request_id,
          });
          return { statusCode: 200 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async reverseFxRevaluationBatch({ ctx, commandId, idempotencyKey, requestHash, batchId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const bRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.fx_revaluation_batches WHERE accounting_entity_id = $1 AND id = $2 FOR SHARE`,
            [aeId, batchId]
          );
          const orig = bRes.rows[0];
          if (!orig) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "FX revaluation batch not found.");
          if (orig["status"] !== "posted") {
            throw new MizanApiError("CONFLICT", "Only posted FX revaluation batches can be reversed.");
          }

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "FXB");
          const revDocNum = formatDocumentNumber("FXB", ctx.entity.site_code, seq);
          const revId = randomUUID();

          let jeId: string | null = null;
          if (orig["journal_entry_id"]) {
            const origPostings = await tx.query<{
              account_id: string;
              currency_code: string;
              amount_minor: string;
              exchange_rate: string;
              base_amount_minor: string;
              memo: string;
            }>(
              `SELECT account_id, currency_code, amount_minor::text, exchange_rate::text, base_amount_minor::text, memo
               FROM public.postings WHERE accounting_entity_id = $1 AND journal_entry_id = $2 ORDER BY line_no ASC`,
              [aeId, String(orig["journal_entry_id"])]
            );
            const je = await postBalancedJournalEntry({
              tx,
              ctx,
              fiscalPeriodId: String(orig["fiscal_period_id"]),
              entryDate: payload.reversal_date,
              description: `Reversal of FX Revaluation ${String(orig["document_number"])} (${revDocNum}): ${payload.reason}`,
              idempotencyKey: `fxb-rev-je:${idempotencyKey}`,
              requestHash,
              nowUtcIso,
              lines: origPostings.rows.map((p) => ({
                accountId: p.account_id,
                currencyCode: p.currency_code,
                amountMinor: -BigInt(p.amount_minor),
                exchangeRate: p.exchange_rate,
                baseAmountMinor: -BigInt(p.base_amount_minor),
                memo: `Reversal: ${p.memo}`,
              })),
            });
            jeId = je.journalEntryId;
          }

          const origGainLoss = BigInt(String(orig["total_gain_loss_base_minor"]));
          await tx.query(
            `INSERT INTO public.fx_revaluation_batches (
               id, accounting_entity_id, document_number, fiscal_period_id,
               revaluation_date, exchange_rate_date, status, reversal_policy, total_gain_loss_base_minor,
               journal_entry_id, reversal_of_id, idempotency_key, request_hash,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               posted_by_user_id, posted_by_name, posted_at_utc
             ) VALUES (
               $1, $2, $3, $4,
               $5, $6, 'posted', $7, $8,
               $9, $10, $11, $12,
               $13, $14, $15,
               $16, $17,
               $18, $19, $20, $21,
               $18, $19, $21
             )`,
            [
              revId,
              aeId,
              revDocNum,
              orig["fiscal_period_id"],
              payload.reversal_date,
              normalizeDate(orig["exchange_rate_date"]),
              orig["reversal_policy"],
              (-origGainLoss).toString(),
              jeId,
              batchId,
              idempotencyKey,
              requestHash,
              ctx.entity.accounting_entity_name,
              ctx.entity.legal_entity_id,
              ctx.entity.legal_entity_name,
              ctx.entity.site_code,
              ctx.entity.site_name,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
            ]
          );

          const attribution = buildAttribution(revDocNum, ctx, nowUtcIso);
          const data = {
            id: revId,
            document_number: revDocNum,
            reversal_of_id: batchId,
            status: "posted",
            journal_entry_id: jeId,
          };
          const body = wrapResponse({ commandId, resourceId: revId, operationState: "CLOUD_POSTED", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, revId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "fx_revaluation.reverse",
            table: "fx_revaluation_batches",
            entityId: revId,
            documentNumber: revDocNum,
            summary: `Reversed FX revaluation ${String(orig["document_number"])} via ${revDocNum}: ${payload.reason}`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    // =========================================================================
    // 5. FISCAL PERIOD CLOSE, ANNUAL CLOSE, LOCK & AUDITED REOPEN
    // =========================================================================
    async listFiscalPeriodsDetail({ ctx }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT fp.id, fp.code, fp.name, fp.start_date::text, fp.end_date::text,
                  fp.status, fp.close_type, fp.close_version, fp.closed_at_utc, fp.version::text,
                  (
                    SELECT jsonb_agg(jsonb_build_object(
                      'id', rr.id, 'reason', rr.reason, 'status', rr.status,
                      'requested_by_name', rr.requested_by_name, 'requested_at_utc', rr.requested_at_utc
                    ) ORDER BY rr.requested_at_utc DESC)
                    FROM public.fiscal_period_reopen_requests rr
                    WHERE rr.accounting_entity_id = fp.accounting_entity_id AND rr.fiscal_period_id = fp.id AND rr.status = 'pending'
                  ) AS pending_reopen_requests,
                  (
                    SELECT jsonb_agg(jsonb_build_object(
                      'id', rl.id, 'reason', rl.reason, 'approved_by_name', rl.approved_by_name, 'reopened_at_utc', rl.reopened_at_utc
                    ) ORDER BY rl.reopened_at_utc DESC)
                    FROM public.fiscal_period_reopen_logs rl
                    WHERE rl.accounting_entity_id = fp.accounting_entity_id AND rl.fiscal_period_id = fp.id
                  ) AS reopen_logs
           FROM public.fiscal_periods fp
           ORDER BY fp.start_date ASC`
        );
        return res.rows;
      });
    },

    async previewFiscalPeriodClose({ ctx, periodId }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        return evaluatePeriodCloseChecklist(tx, ctx.entity.accounting_entity_id, periodId);
      });
    },

    async closeFiscalPeriod({ ctx, commandId, idempotencyKey, requestHash, expectedVersion, periodId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          // Evaluates checklist INSIDE the same transaction AFTER taking FOR UPDATE lock on fiscal_periods
          const evalResult = await evaluatePeriodCloseChecklist(tx, aeId, periodId);
          const period = evalResult.period;

          if (expectedVersion !== undefined && Number(period.close_version) !== expectedVersion) {
            throw new MizanApiError("STALE_VERSION", "Fiscal period version conflict.");
          }
          if (period.status !== "open") {
            throw new MizanApiError("CONFLICT", `Fiscal period is already in status '${period.status}'.`, {
              conflict_reason: "PERIOD_NOT_OPEN",
            });
          }

          let overrideRecord: Record<string, unknown> | null = null;
          if (!evalResult.ready_to_close) {
            if (!payload.exception_override) {
              throw new MizanApiError(
                "CONFLICT",
                `Fiscal period ${period.code} failed closing checklist (${evalResult.variances.length} variance(s), ${evalResult.checklist.blocking_documents.length} blocking doc(s)).`,
                {
                  conflict_reason: "PERIOD_CLOSE_CHECKLIST_FAILED",
                  checklist: evalResult.checklist,
                  variances: evalResult.variances,
                }
              );
            }
            if (ctx.actor.role_code !== "owner" && ctx.actor.role_code !== "admin") {
              throw new MizanApiError("FORBIDDEN", "Only owner/admin can authorize an explicit period-close exception override.");
            }
            if (new Date(payload.exception_override.expires_at_utc).getTime() <= new Date(nowUtcIso).getTime()) {
              throw new MizanApiError("VALIDATION_FAILED", "Exception override expiry must be in the future.");
            }
            overrideRecord = {
              approver_user_id: ctx.actor.user_id,
              approver_name: ctx.actor.display_name,
              approver_role: ctx.actor.role_code,
              reason: payload.exception_override.reason,
              expires_at_utc: payload.exception_override.expires_at_utc,
              approved_at_utc: nowUtcIso,
            };
          }

          const newCloseVersion = period.close_version + 1;
          await tx.query(
            `UPDATE public.fiscal_periods
             SET status = 'closed', close_type = 'operational', close_version = $3,
                 closed_at_utc = $4, version = version + 1
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, periodId, newCloseVersion, nowUtcIso]
          );

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "FPC");
          const docNum = formatDocumentNumber("FPC", ctx.entity.site_code, seq);
          const closeRunId = randomUUID();

          await tx.query(
            `INSERT INTO public.fiscal_period_close_runs (
               id, accounting_entity_id, fiscal_period_id, document_number, close_type,
               close_version, status, checklist_json, variances_json, exception_override_json,
               closed_by_user_id, closed_by_name, closed_by_role, closed_at_utc,
               idempotency_key, request_hash
             ) VALUES (
               $1, $2, $3, $4, 'operational',
               $5, 'completed', $6::jsonb, $7::jsonb, $8::jsonb,
               $9, $10, $11, $12,
               $13, $14
             )`,
            [
              closeRunId,
              aeId,
              periodId,
              docNum,
              newCloseVersion,
              JSON.stringify(evalResult.checklist),
              JSON.stringify(evalResult.variances),
              overrideRecord ? JSON.stringify(overrideRecord) : null,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
              idempotencyKey,
              requestHash,
            ]
          );

          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: closeRunId,
            document_number: docNum,
            fiscal_period_id: periodId,
            period_code: period.code,
            status: "closed",
            close_type: "operational",
            close_version: newCloseVersion,
            checklist: evalResult.checklist,
            variances: evalResult.variances,
            exception_override: overrideRecord,
          };
          const body = wrapResponse({ commandId, resourceId: closeRunId, operationState: "CLOUD_POSTED", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, closeRunId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "fiscal_period.close",
            table: "fiscal_period_close_runs",
            entityId: closeRunId,
            documentNumber: docNum,
            summary: `Closed fiscal period ${period.code} (v${newCloseVersion}, override=${overrideRecord ? "yes" : "no"})`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async annualCloseFiscalPeriod({ ctx, commandId, idempotencyKey, requestHash, periodId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          // Annual closing MUST run while period is open (to post P&L -> Retained Earnings JE) after checklist passes, then closes period with close_type='annual_closing'
          const evalResult = await evaluatePeriodCloseChecklist(tx, aeId, periodId);
          if (evalResult.period.status !== "open") {
            throw new MizanApiError("CONFLICT", "Annual closing requires an open closing period (reopen first if operationally closed).");
          }
          if (!evalResult.ready_to_close) {
            throw new MizanApiError(
              "CONFLICT",
              `Annual closing blocked by failed checklist (${evalResult.variances.length} variance(s)).`,
              { conflict_reason: "PERIOD_CLOSE_CHECKLIST_FAILED", checklist: evalResult.checklist, variances: evalResult.variances }
            );
          }

          const baseCurr = await getBaseCurrency(tx, aeId);
          const retEarnAccId = await getPostingMapAccountId(tx, aeId, "retained_earnings");
          const endDate = evalResult.endDate;

          // Zero out all revenue and expense accounts up to endDate into retained_earnings
          const pnlAccRes = await tx.query<{
            account_id: string;
            account_code: string;
            net_base_minor: string;
          }>(
            `SELECT la.id AS account_id, la.code AS account_code,
                    COALESCE(SUM(p.base_amount_minor), 0)::BIGINT::text AS net_base_minor
             FROM public.ledger_accounts la
             JOIN public.postings p
               ON p.accounting_entity_id = la.accounting_entity_id AND p.account_id = la.id
             JOIN public.journal_entries je
               ON je.accounting_entity_id = p.accounting_entity_id AND je.id = p.journal_entry_id
             WHERE la.accounting_entity_id = $1
               AND la.account_class IN ('revenue', 'expense')
               AND je.entry_date <= $2::date
             GROUP BY la.id, la.code
             HAVING COALESCE(SUM(p.base_amount_minor), 0) <> 0`,
            [aeId, endDate]
          );

          let annualJeId: string | null = null;
          let netIncomeMinor = 0n;
          if (pnlAccRes.rows.length > 0) {
            const lines: Array<{
              accountId: string;
              currencyCode: string;
              amountMinor: bigint;
              exchangeRate: string;
              baseAmountMinor: bigint;
              memo: string;
            }> = [];
            let sumClose = 0n;
            for (const row of pnlAccRes.rows) {
              const bal = BigInt(row.net_base_minor);
              const closeAmt = -bal;
              sumClose += closeAmt;
              lines.push({
                accountId: row.account_id,
                currencyCode: baseCurr.code,
                amountMinor: closeAmt,
                exchangeRate: "1.000000",
                baseAmountMinor: closeAmt,
                memo: `Annual Closing Transfer (${row.account_code})`,
              });
            }
            if (sumClose !== 0n) {
              netIncomeMinor = -sumClose; // revenue credits are negative -> sumClose positive -> net income positive
              lines.push({
                accountId: retEarnAccId,
                currencyCode: baseCurr.code,
                amountMinor: -sumClose,
                exchangeRate: "1.000000",
                baseAmountMinor: -sumClose,
                memo: `Annual Net Income to Retained Earnings`,
              });
              const je = await postBalancedJournalEntry({
                tx,
                ctx,
                fiscalPeriodId: periodId,
                entryDate: payload.closing_date,
                description: payload.description ?? `Annual Closing Entry for ${evalResult.period.code}`,
                idempotencyKey: `fpa-je:${idempotencyKey}`,
                requestHash,
                nowUtcIso,
                lines,
              });
              annualJeId = je.journalEntryId;
            }
          }

          const newCloseVersion = evalResult.period.close_version + 1;
          await tx.query(
            `UPDATE public.fiscal_periods
             SET status = 'closed', close_type = 'annual_closing', close_version = $3,
                 closed_at_utc = $4, version = version + 1
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, periodId, newCloseVersion, nowUtcIso]
          );

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "FPC");
          const docNum = formatDocumentNumber("FPC", ctx.entity.site_code, seq);
          const closeRunId = randomUUID();
          await tx.query(
            `INSERT INTO public.fiscal_period_close_runs (
               id, accounting_entity_id, fiscal_period_id, document_number, close_type,
               close_version, status, checklist_json, variances_json, annual_closing_je_id,
               closed_by_user_id, closed_by_name, closed_by_role, closed_at_utc,
               idempotency_key, request_hash
             ) VALUES (
               $1, $2, $3, $4, 'annual_closing',
               $5, 'completed', $6::jsonb, '[]'::jsonb, $7,
               $8, $9, $10, $11,
               $12, $13
             )`,
            [
              closeRunId,
              aeId,
              periodId,
              docNum,
              newCloseVersion,
              JSON.stringify(evalResult.checklist),
              annualJeId,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
              idempotencyKey,
              requestHash,
            ]
          );

          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: closeRunId,
            document_number: docNum,
            fiscal_period_id: periodId,
            period_code: evalResult.period.code,
            status: "closed",
            close_type: "annual_closing",
            annual_closing_je_id: annualJeId,
            net_income_transferred_minor: netIncomeMinor.toString(),
          };
          const body = wrapResponse({ commandId, resourceId: closeRunId, operationState: "CLOUD_POSTED", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, closeRunId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "fiscal_period.annual_close",
            table: "fiscal_period_close_runs",
            entityId: closeRunId,
            documentNumber: docNum,
            summary: `Executed annual closing entry for ${evalResult.period.code} (Net Income=${netIncomeMinor.toString()})`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async requestReopenFiscalPeriod({ ctx, commandId, idempotencyKey, requestHash, periodId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const pRes = await tx.query<{ status: string; code: string }>(
            `SELECT status, code FROM public.fiscal_periods WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, periodId]
          );
          const period = pRes.rows[0];
          if (!period) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fiscal period not found.");
          if (period.status !== "closed") {
            throw new MizanApiError("CONFLICT", `Only closed fiscal periods can be requested for reopen (status='${period.status}').`);
          }

          const crRes = await tx.query<{ id: string }>(
            `SELECT id FROM public.fiscal_period_close_runs
             WHERE accounting_entity_id = $1 AND fiscal_period_id = $2 AND status = 'completed'
             ORDER BY close_version DESC LIMIT 1`,
            [aeId, periodId]
          );
          if (!crRes.rows[0]) {
            throw new MizanApiError("CONFLICT", "No completed close run snapshot found for this period.");
          }

          const reqId = randomUUID();
          await tx.query(
            `INSERT INTO public.fiscal_period_reopen_requests (
               id, accounting_entity_id, fiscal_period_id, close_run_id, reason, status,
               requested_by_user_id, requested_by_name, requested_at_utc, idempotency_key, request_hash
             ) VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7, $8, $9, $10)`,
            [
              reqId,
              aeId,
              periodId,
              crRes.rows[0].id,
              payload.reason,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
              idempotencyKey,
              requestHash,
            ]
          );

          const data = {
            id: reqId,
            fiscal_period_id: periodId,
            period_code: period.code,
            close_run_id: crRes.rows[0].id,
            reason: payload.reason,
            status: "pending",
          };
          const body = wrapResponse({ commandId, resourceId: reqId, operationState: "CLOUD_DRAFT", data, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, reqId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "fiscal_period.reopen_request",
            table: "fiscal_period_reopen_requests",
            entityId: reqId,
            documentNumber: period.code,
            summary: `Requested reopen of period ${period.code}: ${payload.reason}`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async reopenFiscalPeriod({ ctx, commandId, idempotencyKey, requestHash, periodId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const pRes = await tx.query<{ status: string; code: string }>(
            `SELECT status, code FROM public.fiscal_periods WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, periodId]
          );
          const period = pRes.rows[0];
          if (!period) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fiscal period not found.");
          if (period.status === "locked") {
            throw new MizanApiError("CONFLICT", "Locked fiscal periods cannot be reopened.", { conflict_reason: "PERIOD_LOCKED" });
          }
          if (period.status !== "closed") {
            throw new MizanApiError("CONFLICT", `Period is not closed (status='${period.status}').`);
          }

          const crRes = await tx.query<{
            id: string;
            close_version: number;
            closed_by_user_id: string;
            closed_by_name: string;
            checklist_json: Record<string, unknown>;
            variances_json: unknown[];
          }>(
            `SELECT id, close_version, closed_by_user_id, closed_by_name, checklist_json, variances_json
             FROM public.fiscal_period_close_runs
             WHERE accounting_entity_id = $1 AND fiscal_period_id = $2 AND status = 'completed'
             ORDER BY close_version DESC LIMIT 1`,
            [aeId, periodId]
          );
          const closeRun = crRes.rows[0];
          if (!closeRun) {
            throw new MizanApiError("CONFLICT", "No completed close run snapshot found to preserve.");
          }

          let reqUserId = closeRun.closed_by_user_id;
          let reqUserName = closeRun.closed_by_name;
          let reopenRequestId: string | null = payload.reopen_request_id ?? null;

          if (reopenRequestId) {
            const rrRes = await tx.query<{
              id: string;
              status: string;
              requested_by_user_id: string;
              requested_by_name: string;
              reason: string;
            }>(
              `SELECT id, status, requested_by_user_id, requested_by_name, reason
               FROM public.fiscal_period_reopen_requests
               WHERE accounting_entity_id = $1 AND fiscal_period_id = $2 AND id = $3 FOR UPDATE`,
              [aeId, periodId, reopenRequestId]
            );
            const rr = rrRes.rows[0];
            if (!rr || rr.status !== "pending") {
              throw new MizanApiError("CONFLICT", "Pending reopen request not found.");
            }
            if (rr.requested_by_user_id === ctx.actor.user_id) {
              throw new MizanApiError("FORBIDDEN", "Maker-Checker violation: reopen requester cannot approve their own reopen request.");
            }
            reqUserId = rr.requested_by_user_id;
            reqUserName = rr.requested_by_name;
            await tx.query(
              `UPDATE public.fiscal_period_reopen_requests
               SET status = 'approved', reviewed_by_user_id = $3, reviewed_by_name = $4, reviewed_at_utc = $5
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, reopenRequestId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
          } else {
            if (reqUserId === ctx.actor.user_id) {
              throw new MizanApiError(
                "FORBIDDEN",
                "Separate approval required: submit a reopen request or have a different authorized admin/owner approve reopening."
              );
            }
          }

          // Preserve old snapshot in close_runs (marked superseded_by_reopen) & append-only reopen_logs
          await tx.query(
            `UPDATE public.fiscal_period_close_runs
             SET status = 'superseded_by_reopen'
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, closeRun.id]
          );

          const logId = randomUUID();
          await tx.query(
            `INSERT INTO public.fiscal_period_reopen_logs (
               id, accounting_entity_id, fiscal_period_id, close_run_id, reopen_request_id,
               reason, prior_close_snapshot, requested_by_user_id, requested_by_name,
               approved_by_user_id, approved_by_name, reopened_at_utc
             ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12)`,
            [
              logId,
              aeId,
              periodId,
              closeRun.id,
              reopenRequestId,
              payload.reason,
              JSON.stringify({
                close_run_id: closeRun.id,
                close_version: closeRun.close_version,
                checklist: closeRun.checklist_json,
                variances: closeRun.variances_json,
              }),
              reqUserId,
              reqUserName,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          await tx.query(
            `UPDATE public.fiscal_periods
             SET status = 'open', close_type = NULL, closed_at_utc = NULL, version = version + 1
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, periodId]
          );

          const data = {
            reopen_log_id: logId,
            fiscal_period_id: periodId,
            period_code: period.code,
            status: "open",
            preserved_close_run_id: closeRun.id,
            reason: payload.reason,
          };
          const body = wrapResponse({ commandId, resourceId: logId, operationState: "CLOUD_POSTED", data, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, logId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "fiscal_period.reopen",
            table: "fiscal_period_reopen_logs",
            entityId: logId,
            documentNumber: period.code,
            summary: `Reopened closed fiscal period ${period.code} (preserved snapshot v${closeRun.close_version}): ${payload.reason}`,
            requestId: meta.request_id,
          });
          return { statusCode: 200 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async lockFiscalPeriod({ ctx, commandId, idempotencyKey, requestHash, periodId, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const pRes = await tx.query<{ status: string; code: string }>(
            `SELECT status, code FROM public.fiscal_periods WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, periodId]
          );
          const period = pRes.rows[0];
          if (!period) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fiscal period not found.");
          if (period.status !== "closed") {
            throw new MizanApiError("CONFLICT", "Fiscal period must be 'closed' before permanent lock.");
          }

          await tx.query(
            `UPDATE public.fiscal_periods SET status = 'locked', version = version + 1
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, periodId]
          );

          const data = { id: periodId, code: period.code, status: "locked" };
          const body = wrapResponse({ commandId, resourceId: periodId, operationState: "CLOUD_POSTED", data, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, periodId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "fiscal_period.lock",
            table: "fiscal_periods",
            entityId: periodId,
            documentNumber: period.code,
            summary: `Permanently locked fiscal period ${period.code}`,
            requestId: meta.request_id,
          });
          return { statusCode: 200 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },
  };
}
