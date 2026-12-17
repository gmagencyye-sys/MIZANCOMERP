import { createHash, randomUUID } from "node:crypto";
import { normalizeExchangeRate, parseBigIntMinorString } from "../accounting/money-engine.js";
import { MizanApiError } from "../contracts/error-catalog.js";
import type { MizanBatch3PersistencePort } from "./batch3-port.js";
import {
  allocateSequence,
  appendAuditLog,
  buildAttribution,
  buildReplayResult,
  commitIdempotency,
  computeBaseAmount,
  getBaseCurrency,
  getCurrencyScale,
  getPostingMapAccountId,
  mapBatch3PgError,
  normalizeDate,
  normalizeIsoTs,
  postBalancedJournalEntry,
  verifyPostableAccount,
  wrapResponse,
} from "./pg-batch3-shared.js";
import { formatDocumentNumber } from "./persistence-port.js";
import type { SqlExecutor } from "./pg-migrator.js";
import { withTenantAppTransaction, type PgSessionRunner } from "./pg-repository.js";

function parseBankCsvLines(rawCsv: string): Array<{
  txn_date: string;
  value_date?: string;
  reference?: string;
  description: string;
  amount_minor: string;
  running_balance_minor?: string;
}> {
  const lines = rawCsv
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) {
    throw new MizanApiError("VALIDATION_FAILED", "Bank statement CSV contains no rows.");
  }
  const result: Array<{
    txn_date: string;
    value_date?: string;
    reference?: string;
    description: string;
    amount_minor: string;
    running_balance_minor?: string;
  }> = [];

  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i]!.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    if (i === 0 && /date/i.test(cols[0] ?? "")) continue;
    if (cols.length < 3) {
      throw new MizanApiError("VALIDATION_FAILED", `CSV line ${i + 1} must have at least txn_date, description, amount_minor.`);
    }
    const txnDate = cols[0]!;
    const description = cols[1]!;
    const amountMinor = cols[2]!;
    const reference = cols[3] || undefined;
    const runningBal = cols[4] || undefined;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(txnDate)) {
      throw new MizanApiError("VALIDATION_FAILED", `CSV line ${i + 1} invalid ISO date '${txnDate}'.`);
    }
    parseBigIntMinorString(amountMinor, `csv[${i + 1}].amount_minor`);
    result.push({
      txn_date: txnDate,
      description,
      amount_minor: amountMinor,
      ...(reference ? { reference } : {}),
      ...(runningBal ? { running_balance_minor: runningBal } : {}),
    });
  }
  if (result.length === 0) {
    throw new MizanApiError("VALIDATION_FAILED", "Bank statement CSV contains no transaction data rows.");
  }
  return result;
}

export function createPgBatch3TreasuryRepo(
  runner: PgSessionRunner
): Pick<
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
> {
  async function resolveTreasuryAccount(
    tx: SqlExecutor,
    aeId: string,
    accountType: "cash" | "bank",
    accountId: string
  ): Promise<{ id: string; code: string; name: string; ledgerAccountId: string; currencyCode: string }> {
    const tbl = accountType === "cash" ? "cash_accounts" : "bank_accounts";
    const res = await tx.query<{
      id: string;
      code: string;
      name: string;
      ledger_account_id: string;
      currency_code: string;
      is_active: boolean;
    }>(
      `SELECT id, code, name, ledger_account_id, currency_code, is_active
       FROM public.${tbl}
       WHERE accounting_entity_id = $1 AND id = $2
       LIMIT 1`,
      [aeId, accountId]
    );
    const row = res.rows[0];
    if (!row || !row.is_active) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", `Active ${accountType} account '${accountId}' not found.`);
    }
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      ledgerAccountId: row.ledger_account_id,
      currencyCode: row.currency_code,
    };
  }

  async function postTreasuryTransferInternal(params: {
    readonly tx: SqlExecutor;
    readonly ctx: Parameters<MizanBatch3PersistencePort["createTreasuryTransfer"]>[0]["ctx"];
    readonly transferRow: Record<string, unknown>;
    readonly idempotencyKey: string;
    readonly requestHash: string;
    readonly nowUtcIso: string;
    readonly isReversal: boolean;
  }): Promise<{ journalEntryId: string; fxGainLossBaseMinor: bigint }> {
    const { tx, ctx, transferRow } = params;
    const aeId = ctx.entity.accounting_entity_id;
    const baseCurr = await getBaseCurrency(tx, aeId);

    const fromType = String(transferRow["from_account_type"]) as "cash" | "bank";
    const toType = String(transferRow["to_account_type"]) as "cash" | "bank";
    const fromId = String(fromType === "cash" ? transferRow["from_cash_account_id"] : transferRow["from_bank_account_id"]);
    const toId = String(toType === "cash" ? transferRow["to_cash_account_id"] : transferRow["to_bank_account_id"]);
    const fromAcct = await resolveTreasuryAccount(tx, aeId, fromType, fromId);
    const toAcct = await resolveTreasuryAccount(tx, aeId, toType, toId);

    const fromCurrency = String(transferRow["from_currency_code"]);
    const toCurrency = String(transferRow["to_currency_code"]);
    const fromAmt = BigInt(String(transferRow["from_amount_minor"]));
    const toAmt = BigInt(String(transferRow["to_amount_minor"]));
    const fromRate = normalizeExchangeRate(String(transferRow["from_exchange_rate"]));
    const toRate = normalizeExchangeRate(String(transferRow["to_exchange_rate"]));
    const fromBase = BigInt(String(transferRow["from_base_amount_minor"]));
    const toBase = BigInt(String(transferRow["to_base_amount_minor"]));
    const docNum = String(transferRow["document_number"]);
    const transferDate = normalizeDate(transferRow["transfer_date"]);
    const periodId = String(transferRow["fiscal_period_id"]);
    const sign = params.isReversal ? -1n : 1n;

    const lines: Array<{
      accountId: string;
      currencyCode: string;
      amountMinor: bigint;
      exchangeRate: string;
      baseAmountMinor: bigint;
      memo: string;
    }> = [];

    let fxGainLossBase = 0n;

    if (fromCurrency === toCurrency) {
      lines.push(
        {
          accountId: toAcct.ledgerAccountId,
          currencyCode: toCurrency,
          amountMinor: sign * toAmt,
          exchangeRate: toRate,
          baseAmountMinor: sign * toBase,
          memo: `${docNum} Transfer In (${toAcct.code})`,
        },
        {
          accountId: fromAcct.ledgerAccountId,
          currencyCode: fromCurrency,
          amountMinor: -sign * fromAmt,
          exchangeRate: fromRate,
          baseAmountMinor: -sign * fromBase,
          memo: `${docNum} Transfer Out (${fromAcct.code})`,
        }
      );
    } else {
      const fxClearingAccountId = await getPostingMapAccountId(tx, aeId, "fx_clearing");
      lines.push(
        {
          accountId: fromAcct.ledgerAccountId,
          currencyCode: fromCurrency,
          amountMinor: -sign * fromAmt,
          exchangeRate: fromRate,
          baseAmountMinor: -sign * fromBase,
          memo: `${docNum} FX Transfer Out (${fromAcct.code})`,
        },
        {
          accountId: fxClearingAccountId,
          currencyCode: fromCurrency,
          amountMinor: sign * fromAmt,
          exchangeRate: fromRate,
          baseAmountMinor: sign * fromBase,
          memo: `${docNum} FX Clearing Out`,
        },
        {
          accountId: toAcct.ledgerAccountId,
          currencyCode: toCurrency,
          amountMinor: sign * toAmt,
          exchangeRate: toRate,
          baseAmountMinor: sign * toBase,
          memo: `${docNum} FX Transfer In (${toAcct.code})`,
        },
        {
          accountId: fxClearingAccountId,
          currencyCode: toCurrency,
          amountMinor: -sign * toAmt,
          exchangeRate: toRate,
          baseAmountMinor: -sign * toBase,
          memo: `${docNum} FX Clearing In`,
        }
      );
      // Realized FX Gain/Loss in base currency when converted base values differ
      const rawDiff = toBase - fromBase;
      fxGainLossBase = sign * rawDiff;
      if (fxGainLossBase !== 0n) {
        const fxGainLossAccountId = await getPostingMapAccountId(tx, aeId, "realized_fx_gain_loss").catch(() =>
          getPostingMapAccountId(tx, aeId, "fx_gain_loss")
        );
        lines.push(
          {
            accountId: fxClearingAccountId,
            currencyCode: baseCurr.code,
            amountMinor: fxGainLossBase,
            exchangeRate: "1.000000",
            baseAmountMinor: fxGainLossBase,
            memo: `${docNum} FX Clearing Settlement`,
          },
          {
            accountId: fxGainLossAccountId,
            currencyCode: baseCurr.code,
            amountMinor: -fxGainLossBase,
            exchangeRate: "1.000000",
            baseAmountMinor: -fxGainLossBase,
            memo: `${docNum} Realized FX Gain/Loss`,
          }
        );
      }
    }

    const posted = await postBalancedJournalEntry({
      tx,
      ctx,
      fiscalPeriodId: periodId,
      entryDate: transferDate,
      description: `Treasury Transfer ${docNum} (${fromAcct.code} -> ${toAcct.code})`,
      idempotencyKey: `tt-je:${params.idempotencyKey}`,
      requestHash: params.requestHash,
      nowUtcIso: params.nowUtcIso,
      lines,
    });

    return { journalEntryId: posted.journalEntryId, fxGainLossBaseMinor: fxGainLossBase };
  }

  async function recomputeReconciliationSession(tx: SqlExecutor, aeId: string, sessionId: string) {
    const sessRes = await tx.query<Record<string, unknown>>(
      `SELECT * FROM public.bank_reconciliation_sessions
       WHERE accounting_entity_id = $1 AND id = $2
       FOR UPDATE`,
      [aeId, sessionId]
    );
    const sess = sessRes.rows[0];
    if (!sess) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Bank reconciliation session not found.");

    const bankId = String(sess["bank_account_id"]);
    const bankRes = await tx.query<{ ledger_account_id: string; currency_code: string; opening_balance_minor: string }>(
      `SELECT ledger_account_id, currency_code, opening_balance_minor::text
       FROM public.bank_accounts
       WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
      [aeId, bankId]
    );
    const bank = bankRes.rows[0]!;
    const endDate = normalizeDate(sess["statement_end_date"]);

    const ledgerRes = await tx.query<{ ledger_bal: string }>(
      `SELECT COALESCE(SUM(
         CASE
           WHEN p.currency_code = $3 THEN p.amount_minor::NUMERIC
           ELSE 0::NUMERIC
         END
       ), 0::NUMERIC)::BIGINT::text AS ledger_bal
       FROM public.postings p
       JOIN public.journal_entries je
         ON je.accounting_entity_id = p.accounting_entity_id
        AND je.id = p.journal_entry_id
       WHERE p.accounting_entity_id = $1
         AND p.account_id = $2
         AND je.entry_date <= $4::date`,
      [aeId, bank.ledger_account_id, bank.currency_code, endDate]
    );
    const ledgerBal = BigInt(bank.opening_balance_minor) + BigInt(ledgerRes.rows[0]?.ledger_bal ?? "0");

    // Matched statement & ledger totals inside session
    const stmtUnmatchedRes = await tx.query<{ unmatched_stmt: string }>(
      `SELECT COALESCE(SUM(
         ABS(bsl.amount_minor) - COALESCE((
           SELECT SUM(brm.matched_amount_minor)
           FROM public.bank_reconciliation_matches brm
           WHERE brm.accounting_entity_id = $1
             AND brm.session_id = $2
             AND brm.statement_line_id = bsl.id
             AND brm.is_active = true
         ), 0)
       ), 0)::BIGINT::text AS unmatched_stmt
       FROM public.bank_statement_lines bsl
       WHERE bsl.accounting_entity_id = $1
         AND bsl.bank_account_id = $3
         AND bsl.txn_date BETWEEN $4::date AND $5::date`,
      [aeId, sessionId, bankId, normalizeDate(sess["statement_start_date"]), endDate]
    );

    const closingStmtBal = BigInt(String(sess["closing_statement_balance_minor"]));
    const varianceMinor = closingStmtBal - ledgerBal;
    const unmatchedStmt = BigInt(stmtUnmatchedRes.rows[0]?.unmatched_stmt ?? "0");

    const ledgerEntriesRes = await tx.query<{ total_abs: string }>(
      `SELECT COALESCE(SUM(
         ABS(p.amount_minor) - COALESCE((
           SELECT SUM(brm.matched_amount_minor)
           FROM public.bank_reconciliation_matches brm
           WHERE brm.accounting_entity_id = $1
             AND brm.session_id = $2
             AND brm.posting_id = p.id
             AND brm.is_active = true
         ), 0)
       ), 0)::BIGINT::text AS total_abs
       FROM public.postings p
       JOIN public.journal_entries je
         ON je.accounting_entity_id = p.accounting_entity_id
        AND je.id = p.journal_entry_id
       WHERE p.accounting_entity_id = $1
         AND p.account_id = $3
         AND p.currency_code = $4
         AND je.entry_date BETWEEN $5::date AND $6::date`,
      [aeId, sessionId, bank.ledger_account_id, bank.currency_code, normalizeDate(sess["statement_start_date"]), endDate]
    );
    const unmatchedLedger = BigInt(ledgerEntriesRes.rows[0]?.total_abs ?? "0");

    await tx.query(
      `UPDATE public.bank_reconciliation_sessions
       SET ledger_balance_minor = $3,
           unmatched_statement_minor = $4,
           unmatched_ledger_minor = $5,
           variance_minor = $6,
           updated_at_utc = now()
       WHERE accounting_entity_id = $1 AND id = $2`,
      [aeId, sessionId, ledgerBal.toString(), unmatchedStmt.toString(), unmatchedLedger.toString(), varianceMinor.toString()]
    );

    return {
      ledgerBalanceMinor: ledgerBal,
      closingStatementBalanceMinor: closingStmtBal,
      unmatchedStatementMinor: unmatchedStmt,
      unmatchedLedgerMinor: unmatchedLedger,
      varianceMinor,
    };
  }

  return {
    async listCashAccounts({ ctx }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT ca.id, ca.code, ca.name, ca.ledger_account_id, la.code AS ledger_account_code,
                  la.name AS ledger_account_name, ca.currency_code, ca.site_id,
                  ca.opening_balance_minor::text, ca.is_active, ca.version::text,
                  (ca.opening_balance_minor + COALESCE((
                    SELECT SUM(p.amount_minor) FROM public.postings p
                    WHERE p.accounting_entity_id = ca.accounting_entity_id
                      AND p.account_id = ca.ledger_account_id
                      AND p.currency_code = ca.currency_code
                  ), 0))::BIGINT::text AS current_balance_minor
           FROM public.cash_accounts ca
           JOIN public.ledger_accounts la
             ON la.accounting_entity_id = ca.accounting_entity_id AND la.id = ca.ledger_account_id
           ORDER BY ca.code ASC`
        );
        return res.rows;
      });
    },

    async createCashAccount({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          await verifyPostableAccount(tx, aeId, payload.ledger_account_id, payload.currency_code);
          await getCurrencyScale(tx, aeId, payload.currency_code);
          const id = randomUUID();
          await tx.query(
            `INSERT INTO public.cash_accounts (
               id, accounting_entity_id, code, name, ledger_account_id, currency_code,
               site_id, opening_balance_minor, is_active, created_by_user_id, created_at_utc
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, $9, $10)`,
            [
              id,
              aeId,
              payload.code,
              payload.name,
              payload.ledger_account_id,
              payload.currency_code,
              payload.site_id ?? ctx.entity.site_id,
              payload["opening_balance_minor"] ?? "0",
              ctx.actor.user_id,
              nowUtcIso,
            ]
          );
          const data = {
            id,
            code: payload.code,
            name: payload.name,
            ledger_account_id: payload.ledger_account_id,
            currency_code: payload.currency_code,
            opening_balance_minor: payload["opening_balance_minor"] ?? "0",
            is_active: true,
          };
          const body = wrapResponse({
            commandId,
            resourceId: id,
            operationState: "CLOUD_POSTED",
            data,
            attribution: buildAttribution(payload.code, ctx, nowUtcIso),
            meta,
          });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, id, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "cash_account.create",
            table: "cash_accounts",
            entityId: id,
            documentNumber: payload.code,
            summary: `Created cash account ${payload.code} (${payload.currency_code})`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async listBankAccounts({ ctx }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT ba.id, ba.code, ba.name, ba.bank_name, ba.iban_masked, ba.ledger_account_id,
                  la.code AS ledger_account_code, la.name AS ledger_account_name,
                  ba.currency_code, ba.site_id, ba.opening_balance_minor::text,
                  ba.is_active, ba.version::text,
                  (ba.opening_balance_minor + COALESCE((
                    SELECT SUM(p.amount_minor) FROM public.postings p
                    WHERE p.accounting_entity_id = ba.accounting_entity_id
                      AND p.account_id = ba.ledger_account_id
                      AND p.currency_code = ba.currency_code
                  ), 0))::BIGINT::text AS current_balance_minor
           FROM public.bank_accounts ba
           JOIN public.ledger_accounts la
             ON la.accounting_entity_id = ba.accounting_entity_id AND la.id = ba.ledger_account_id
           ORDER BY ba.code ASC`
        );
        return res.rows;
      });
    },

    async createBankAccount({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          await verifyPostableAccount(tx, aeId, payload.ledger_account_id, payload.currency_code);
          await getCurrencyScale(tx, aeId, payload.currency_code);
          const id = randomUUID();
          await tx.query(
            `INSERT INTO public.bank_accounts (
               id, accounting_entity_id, code, name, bank_name, iban_masked, ledger_account_id,
               currency_code, site_id, opening_balance_minor, is_active, created_by_user_id, created_at_utc
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true, $11, $12)`,
            [
              id,
              aeId,
              payload.code,
              payload.name,
              payload.bank_name,
              payload.iban_masked ?? null,
              payload.ledger_account_id,
              payload.currency_code,
              payload.site_id ?? ctx.entity.site_id,
              payload["opening_balance_minor"] ?? "0",
              ctx.actor.user_id,
              nowUtcIso,
            ]
          );
          const data = {
            id,
            code: payload.code,
            name: payload.name,
            bank_name: payload.bank_name,
            iban_masked: payload.iban_masked ?? null,
            ledger_account_id: payload.ledger_account_id,
            currency_code: payload.currency_code,
            opening_balance_minor: payload["opening_balance_minor"] ?? "0",
            is_active: true,
          };
          const body = wrapResponse({
            commandId,
            resourceId: id,
            operationState: "CLOUD_POSTED",
            data,
            attribution: buildAttribution(payload.code, ctx, nowUtcIso),
            meta,
          });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, id, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "bank_account.create",
            table: "bank_accounts",
            entityId: id,
            documentNumber: payload.code,
            summary: `Created bank account ${payload.code} - ${payload.bank_name} (${payload.currency_code})`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async listTreasuryTransfers({ ctx }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT id, document_number, fiscal_period_id, transfer_date::text, status,
                  from_account_type, from_cash_account_id, from_bank_account_id,
                  from_currency_code, from_amount_minor::text, from_exchange_rate::text, from_base_amount_minor::text,
                  to_account_type, to_cash_account_id, to_bank_account_id,
                  to_currency_code, to_amount_minor::text, to_exchange_rate::text, to_base_amount_minor::text,
                  fx_gain_loss_base_minor::text, reference, notes, journal_entry_id, reversal_of_id,
                  version::text, created_by_name, created_at_utc
           FROM public.treasury_transfers
           ORDER BY transfer_date DESC, created_at_utc DESC`
        );
        return res.rows;
      });
    },

    async createTreasuryTransfer({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          if (payload.from_account_type === payload.to_account_type && payload.from_account_id === payload.to_account_id) {
            throw new MizanApiError("VALIDATION_FAILED", "Source and destination treasury accounts must be different.");
          }

          const fromAcct = await resolveTreasuryAccount(tx, aeId, payload.from_account_type, payload.from_account_id);
          const toAcct = await resolveTreasuryAccount(tx, aeId, payload.to_account_type, payload.to_account_id);

          const baseCurr = await getBaseCurrency(tx, aeId);
          const fromScale = await getCurrencyScale(tx, aeId, fromAcct.currencyCode);
          const toScale = await getCurrencyScale(tx, aeId, toAcct.currencyCode);

          const fromAmt = parseBigIntMinorString(payload.from_amount_minor, "from_amount_minor");
          if (fromAmt <= 0n) throw new MizanApiError("VALIDATION_FAILED", "from_amount_minor must be positive.");

          const sameCurrency = fromAcct.currencyCode === toAcct.currencyCode;
          const toAmt = sameCurrency
            ? fromAmt
            : parseBigIntMinorString(payload.to_amount_minor ?? "0", "to_amount_minor");
          if (!sameCurrency && toAmt <= 0n) {
            throw new MizanApiError("VALIDATION_FAILED", "Cross-currency treasury transfer requires explicit positive to_amount_minor.");
          }
          if (!sameCurrency && (!payload.from_exchange_rate || !payload.to_exchange_rate)) {
            throw new MizanApiError(
              "VALIDATION_FAILED",
              "Cross-currency treasury transfer requires explicit from_exchange_rate and to_exchange_rate (CON-13 no silent defaults)."
            );
          }

          const fromRate =
            payload.from_exchange_rate ??
            (fromAcct.currencyCode === baseCurr.code ? "1.000000" : (() => {
              throw new MizanApiError("VALIDATION_FAILED", `Explicit from_exchange_rate is required for ${fromAcct.currencyCode}.`);
            })());
          const toRate = sameCurrency
            ? fromRate
            : payload.to_exchange_rate ??
              (toAcct.currencyCode === baseCurr.code ? "1.000000" : (() => {
                throw new MizanApiError("VALIDATION_FAILED", `Explicit to_exchange_rate is required for ${toAcct.currencyCode}.`);
              })());

          const fromBase = computeBaseAmount(fromAmt, fromRate, fromAcct.currencyCode, fromScale, baseCurr.code, baseCurr.minorUnitScale);
          const toBase = sameCurrency
            ? fromBase
            : computeBaseAmount(toAmt, toRate, toAcct.currencyCode, toScale, baseCurr.code, baseCurr.minorUnitScale);
          const fxGainLoss = toBase - fromBase;

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "TTR");
          const docNum = formatDocumentNumber("TTR", ctx.entity.site_code, seq);
          const ttId = randomUUID();

          const initialStatus = "draft";
          await tx.query(
            `INSERT INTO public.treasury_transfers (
               id, accounting_entity_id, site_id, document_number, fiscal_period_id, transfer_date, status,
               from_account_type, from_cash_account_id, from_bank_account_id,
               from_currency_code, from_amount_minor, from_exchange_rate, from_base_amount_minor,
               to_account_type, to_cash_account_id, to_bank_account_id,
               to_currency_code, to_amount_minor, to_exchange_rate, to_base_amount_minor,
               fx_gain_loss_base_minor, reference, notes, journal_entry_id, reversal_of_id,
               idempotency_key, request_hash,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7,
               $8, $9, $10,
               $11, $12, $13, $14,
               $15, $16, $17,
               $18, $19, $20, $21,
               $22, $23, $24, NULL, NULL,
               $25, $26,
               $27, $28, $29,
               $30, $31,
               $32, $33, $34, $35,
               $32, $33, $35
             )`,
            [
              ttId,
              aeId,
              payload.site_id ?? ctx.entity.site_id,
              docNum,
              payload.fiscal_period_id,
              payload.transfer_date,
              initialStatus,
              payload.from_account_type,
              payload.from_account_type === "cash" ? payload.from_account_id : null,
              payload.from_account_type === "bank" ? payload.from_account_id : null,
              fromAcct.currencyCode,
              fromAmt.toString(),
              normalizeExchangeRate(fromRate),
              fromBase.toString(),
              payload.to_account_type,
              payload.to_account_type === "cash" ? payload.to_account_id : null,
              payload.to_account_type === "bank" ? payload.to_account_id : null,
              toAcct.currencyCode,
              toAmt.toString(),
              normalizeExchangeRate(toRate),
              toBase.toString(),
              fxGainLoss.toString(),
              payload.reference ?? null,
              payload.notes ?? null,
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

          let finalStatus = "draft";
          let jeId: string | null = null;
          if (payload.post_immediately) {
            const fetched = await tx.query<Record<string, unknown>>(
              `SELECT * FROM public.treasury_transfers WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
              [aeId, ttId]
            );
            const posted = await postTreasuryTransferInternal({
              tx,
              ctx,
              transferRow: fetched.rows[0]!,
              idempotencyKey,
              requestHash,
              nowUtcIso,
              isReversal: false,
            });
            jeId = posted.journalEntryId;
            finalStatus = "posted";
            await tx.query(
              `UPDATE public.treasury_transfers
               SET status = 'posted', journal_entry_id = $3, fx_gain_loss_base_minor = $4,
                   version = version + 1, updated_by_user_id = $5, updated_by_name = $6, updated_at_utc = $7
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, ttId, jeId, posted.fxGainLossBaseMinor.toString(), ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
          }

          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: ttId,
            document_number: docNum,
            status: finalStatus,
            from_currency_code: fromAcct.currencyCode,
            from_amount_minor: fromAmt.toString(),
            from_base_amount_minor: fromBase.toString(),
            to_currency_code: toAcct.currencyCode,
            to_amount_minor: toAmt.toString(),
            to_base_amount_minor: toBase.toString(),
            fx_gain_loss_base_minor: fxGainLoss.toString(),
            journal_entry_id: jeId,
            version: finalStatus === "posted" ? "2" : "1",
            replayed: false,
            attribution,
          };
          const body = wrapResponse({
            commandId,
            resourceId: ttId,
            operationState: finalStatus === "posted" ? "CLOUD_POSTED" : "CLOUD_DRAFT",
            data,
            attribution,
            meta,
          });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, ttId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: finalStatus === "posted" ? "treasury_transfer.post" : "treasury_transfer.create",
            table: "treasury_transfers",
            entityId: ttId,
            documentNumber: docNum,
            summary: `Treasury transfer ${docNum}: ${fromAmt.toString()} ${fromAcct.currencyCode} -> ${toAmt.toString()} ${toAcct.currencyCode}`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async postTreasuryTransfer({ ctx, commandId, idempotencyKey, requestHash, expectedVersion, transferId, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const res = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.treasury_transfers WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, transferId]
          );
          const row = res.rows[0];
          if (!row) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Treasury transfer not found.");
          if (expectedVersion !== undefined && Number(row["version"]) !== expectedVersion) {
            throw new MizanApiError("STALE_VERSION", "Treasury transfer version conflict.");
          }
          if (row["status"] !== "draft") {
            throw new MizanApiError("CONFLICT", `Treasury transfer is already in status '${String(row["status"])}'.`, {
              conflict_reason: "INVALID_STATE_TRANSITION",
            });
          }
          const posted = await postTreasuryTransferInternal({
            tx,
            ctx,
            transferRow: row,
            idempotencyKey,
            requestHash,
            nowUtcIso,
            isReversal: false,
          });
          await tx.query(
            `UPDATE public.treasury_transfers
             SET status = 'posted', journal_entry_id = $3, fx_gain_loss_base_minor = $4,
                 version = version + 1, updated_by_user_id = $5, updated_by_name = $6, updated_at_utc = $7
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, transferId, posted.journalEntryId, posted.fxGainLossBaseMinor.toString(), ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
          );
          const docNum = String(row["document_number"]);
          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: transferId,
            document_number: docNum,
            status: "posted",
            journal_entry_id: posted.journalEntryId,
            fx_gain_loss_base_minor: posted.fxGainLossBaseMinor.toString(),
            version: String(Number(row["version"]) + 1),
          };
          const body = wrapResponse({ commandId, resourceId: transferId, operationState: "CLOUD_POSTED", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, transferId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "treasury_transfer.post",
            table: "treasury_transfers",
            entityId: transferId,
            documentNumber: docNum,
            summary: `Posted treasury transfer ${docNum}`,
            requestId: meta.request_id,
          });
          return { statusCode: 200 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async reverseTreasuryTransfer({ ctx, commandId, idempotencyKey, requestHash, transferId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const res = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.treasury_transfers WHERE accounting_entity_id = $1 AND id = $2 FOR SHARE`,
            [aeId, transferId]
          );
          const orig = res.rows[0];
          if (!orig) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Treasury transfer not found.");
          if (orig["status"] !== "posted") {
            throw new MizanApiError("CONFLICT", "Only posted treasury transfers can be reversed.", {
              conflict_reason: "INVALID_STATE_TRANSITION",
            });
          }

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "TTR");
          const revDocNum = formatDocumentNumber("TTR", ctx.entity.site_code, seq);
          const revId = randomUUID();

          const reversalRow: Record<string, unknown> = {
            ...orig,
            id: revId,
            document_number: revDocNum,
            transfer_date: payload.reversal_date,
          };

          const posted = await postTreasuryTransferInternal({
            tx,
            ctx,
            transferRow: reversalRow,
            idempotencyKey,
            requestHash,
            nowUtcIso,
            isReversal: true,
          });

          await tx.query(
            `INSERT INTO public.treasury_transfers (
               id, accounting_entity_id, site_id, document_number, fiscal_period_id, transfer_date, status,
               from_account_type, from_cash_account_id, from_bank_account_id,
               from_currency_code, from_amount_minor, from_exchange_rate, from_base_amount_minor,
               to_account_type, to_cash_account_id, to_bank_account_id,
               to_currency_code, to_amount_minor, to_exchange_rate, to_base_amount_minor,
               fx_gain_loss_base_minor, reference, notes, journal_entry_id, reversal_of_id,
               idempotency_key, request_hash,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1, $2, $3, $4, $5, $6, 'posted',
               $7, $8, $9,
               $10, $11, $12, $13,
               $14, $15, $16,
               $17, $18, $19, $20,
               $21, $22, $23, $24, $25,
               $26, $27,
               $28, $29, $30,
               $31, $32,
               $33, $34, $35, $36,
               $33, $34, $36
             )`,
            [
              revId,
              aeId,
              ctx.entity.site_id,
              revDocNum,
              orig["fiscal_period_id"],
              payload.reversal_date,
              orig["from_account_type"],
              orig["from_cash_account_id"],
              orig["from_bank_account_id"],
              orig["from_currency_code"],
              orig["from_amount_minor"],
              orig["from_exchange_rate"],
              orig["from_base_amount_minor"],
              orig["to_account_type"],
              orig["to_cash_account_id"],
              orig["to_bank_account_id"],
              orig["to_currency_code"],
              orig["to_amount_minor"],
              orig["to_exchange_rate"],
              orig["to_base_amount_minor"],
              posted.fxGainLossBaseMinor.toString(),
              orig["reference"],
              `Reversal of ${String(orig["document_number"])}: ${payload.reason}`,
              posted.journalEntryId,
              transferId,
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
            reversal_of_id: transferId,
            status: "posted",
            journal_entry_id: posted.journalEntryId,
            attribution,
          };
          const body = wrapResponse({ commandId, resourceId: revId, operationState: "CLOUD_POSTED", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, revId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "treasury_transfer.reverse",
            table: "treasury_transfers",
            entityId: revId,
            documentNumber: revDocNum,
            summary: `Reversed treasury transfer ${String(orig["document_number"])} via ${revDocNum}: ${payload.reason}`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async listBankStatementImports({ ctx, bankAccountId }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT id, bank_account_id, document_number, file_name, file_sha256, line_count,
                  statement_start_date::text, statement_end_date::text, imported_by_name, imported_at_utc
           FROM public.bank_statement_imports
           WHERE ($1::uuid IS NULL OR bank_account_id = $1::uuid)
           ORDER BY imported_at_utc DESC`,
          [bankAccountId ?? null]
        );
        return res.rows;
      });
    },

    async importBankStatement({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const bank = await resolveTreasuryAccount(tx, aeId, "bank", payload.bank_account_id);
          const parsedLines = payload.lines ?? (payload.raw_csv_text ? parseBankCsvLines(payload.raw_csv_text) : null);
          if (!parsedLines || parsedLines.length === 0) {
            throw new MizanApiError("VALIDATION_FAILED", "Provide either lines[] or raw_csv_text.");
          }

          const canonicalContent =
            payload.raw_csv_text ??
            JSON.stringify(parsedLines.map((l) => [l.txn_date, l.description, l.amount_minor, l.reference ?? ""]));
          const fileSha256 = createHash("sha256").update(canonicalContent, "utf8").digest("hex");

          const dates = parsedLines.map((l) => l.txn_date).sort();
          const startDate = dates[0]!;
          const endDate = dates[dates.length - 1]!;

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "BSI");
          const docNum = formatDocumentNumber("BSI", ctx.entity.site_code, seq);
          const importId = randomUUID();

          await tx.query(
            `INSERT INTO public.bank_statement_imports (
               id, accounting_entity_id, bank_account_id, document_number, file_name,
               file_sha256, line_count, statement_start_date, statement_end_date,
               imported_by_user_id, imported_by_name, imported_at_utc
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [
              importId,
              aeId,
              bank.id,
              docNum,
              payload.file_name,
              fileSha256,
              parsedLines.length,
              startDate,
              endDate,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          const insertedLines: Array<Record<string, unknown>> = [];
          for (let i = 0; i < parsedLines.length; i++) {
            const line = parsedLines[i]!;
            const lineId = randomUUID();
            const lineHash = createHash("sha256")
              .update(`${bank.id}|${i + 1}|${line.txn_date}|${line.amount_minor}|${line.reference ?? ""}|${line.description}`)
              .digest("hex");
            await tx.query(
              `INSERT INTO public.bank_statement_lines (
                 id, accounting_entity_id, statement_import_id, bank_account_id, line_no,
                 txn_date, value_date, reference, description, amount_minor,
                 running_balance_minor, currency_code, line_hash, matched_status
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'unmatched')`,
              [
                lineId,
                aeId,
                importId,
                bank.id,
                i + 1,
                line.txn_date,
                line.value_date ?? null,
                line.reference ?? null,
                line.description,
                line.amount_minor,
                line.running_balance_minor ?? null,
                bank.currencyCode,
                lineHash,
              ]
            );
            insertedLines.push({
              id: lineId,
              line_no: i + 1,
              txn_date: line.txn_date,
              description: line.description,
              amount_minor: line.amount_minor,
              matched_status: "unmatched",
            });
          }

          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: importId,
            document_number: docNum,
            bank_account_id: bank.id,
            file_name: payload.file_name,
            file_sha256: fileSha256,
            line_count: parsedLines.length,
            lines: insertedLines,
          };
          const body = wrapResponse({ commandId, resourceId: importId, operationState: "CLOUD_POSTED", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, importId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "bank_statement.import",
            table: "bank_statement_imports",
            entityId: importId,
            documentNumber: docNum,
            summary: `Imported bank statement ${payload.file_name} (${parsedLines.length} lines, sha256=${fileSha256.slice(0, 12)})`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async listBankReconciliations({ ctx }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT s.id, s.document_number, s.bank_account_id, ba.code AS bank_account_code,
                  ba.name AS bank_account_name, ba.currency_code, s.fiscal_period_id,
                  s.statement_start_date::text, s.statement_end_date::text,
                  s.opening_statement_balance_minor::text, s.closing_statement_balance_minor::text,
                  s.ledger_balance_minor::text, s.unmatched_statement_minor::text,
                  s.unmatched_ledger_minor::text, s.variance_minor::text,
                  s.status, s.version::text, s.created_by_name, s.reviewed_by_name, s.closed_by_name
           FROM public.bank_reconciliation_sessions s
           JOIN public.bank_accounts ba
             ON ba.accounting_entity_id = s.accounting_entity_id AND ba.id = s.bank_account_id
           ORDER BY s.statement_end_date DESC, s.created_at_utc DESC`
        );
        return res.rows;
      });
    },

    async getBankReconciliation({ ctx, sessionId }) {
      return withTenantAppTransaction(runner, ctx.entity.accounting_entity_id, async (tx) => {
        const sRes = await tx.query<Record<string, unknown>>(
          `SELECT s.id, s.document_number, s.bank_account_id, ba.code AS bank_account_code,
                  ba.name AS bank_account_name, ba.ledger_account_id, ba.currency_code,
                  s.fiscal_period_id, s.statement_start_date::text, s.statement_end_date::text,
                  s.opening_statement_balance_minor::text, s.closing_statement_balance_minor::text,
                  s.ledger_balance_minor::text, s.unmatched_statement_minor::text,
                  s.unmatched_ledger_minor::text, s.variance_minor::text,
                  s.status, s.version::text, s.notes,
                  s.created_by_name, s.reviewed_by_name, s.closed_by_name,
                  s.reopened_by_name, s.reopen_reason,
                  s.created_at_utc, s.updated_at_utc
           FROM public.bank_reconciliation_sessions s
           JOIN public.bank_accounts ba
             ON ba.accounting_entity_id = s.accounting_entity_id AND ba.id = s.bank_account_id
           WHERE s.accounting_entity_id = $1 AND s.id = $2
           LIMIT 1`,
          [ctx.entity.accounting_entity_id, sessionId]
        );
        const sess = sRes.rows[0];
        if (!sess) return null;

        const bankId = String(sess["bank_account_id"]);
        const ledgerAccountId = String(sess["ledger_account_id"]);
        const currencyCode = String(sess["currency_code"]);
        const startDate = normalizeDate(sess["statement_start_date"]);
        const endDate = normalizeDate(sess["statement_end_date"]);

        const stmtLines = await tx.query<Record<string, unknown>>(
          `SELECT bsl.id, bsl.line_no, bsl.txn_date::text, bsl.reference, bsl.description,
                  bsl.amount_minor::text, bsl.matched_status,
                  COALESCE((
                    SELECT SUM(brm.matched_amount_minor) FROM public.bank_reconciliation_matches brm
                    WHERE brm.accounting_entity_id = $1 AND brm.session_id = $2
                      AND brm.statement_line_id = bsl.id AND brm.is_active = true
                  ), 0)::BIGINT::text AS matched_minor
           FROM public.bank_statement_lines bsl
           WHERE bsl.accounting_entity_id = $1 AND bsl.bank_account_id = $3
             AND bsl.txn_date BETWEEN $4::date AND $5::date
           ORDER BY bsl.txn_date ASC, bsl.line_no ASC`,
          [ctx.entity.accounting_entity_id, sessionId, bankId, startDate, endDate]
        );

        const ledgerPostings = await tx.query<Record<string, unknown>>(
          `SELECT p.id AS posting_id, p.journal_entry_id, je.document_number AS je_document_number,
                  je.entry_date::text, je.description, p.amount_minor::text, p.memo,
                  COALESCE((
                    SELECT SUM(brm.matched_amount_minor) FROM public.bank_reconciliation_matches brm
                    WHERE brm.accounting_entity_id = $1 AND brm.session_id = $2
                      AND brm.posting_id = p.id AND brm.is_active = true
                  ), 0)::BIGINT::text AS matched_minor
           FROM public.postings p
           JOIN public.journal_entries je
             ON je.accounting_entity_id = p.accounting_entity_id AND je.id = p.journal_entry_id
           WHERE p.accounting_entity_id = $1 AND p.account_id = $3 AND p.currency_code = $4
             AND je.entry_date BETWEEN $5::date AND $6::date
           ORDER BY je.entry_date ASC, je.entry_number ASC`,
          [ctx.entity.accounting_entity_id, sessionId, ledgerAccountId, currencyCode, startDate, endDate]
        );

        const matches = await tx.query<Record<string, unknown>>(
          `SELECT id, statement_line_id, journal_entry_id, posting_id, matched_amount_minor::text,
                  is_active, matched_by_name, matched_at_utc, unmatched_by_name, unmatch_reason
           FROM public.bank_reconciliation_matches
           WHERE accounting_entity_id = $1 AND session_id = $2
           ORDER BY matched_at_utc DESC`,
          [ctx.entity.accounting_entity_id, sessionId]
        );

        const adjustments = await tx.query<Record<string, unknown>>(
          `SELECT id, document_number, adjustment_date::text, adjustment_type, amount_minor::text,
                  base_amount_minor::text, offset_account_id, description, journal_entry_id, created_by_name
           FROM public.bank_reconciliation_adjustments
           WHERE accounting_entity_id = $1 AND session_id = $2
           ORDER BY created_at_utc DESC`,
          [ctx.entity.accounting_entity_id, sessionId]
        );

        return {
          session: {
            id: String(sess["id"]),
            document_number: String(sess["document_number"]),
            bank_account_id: bankId,
            bank_account_code: String(sess["bank_account_code"]),
            bank_account_name: String(sess["bank_account_name"]),
            ledger_account_id: ledgerAccountId,
            currency_code: currencyCode,
            fiscal_period_id: String(sess["fiscal_period_id"]),
            statement_start_date: startDate,
            statement_end_date: endDate,
            opening_statement_balance_minor: String(sess["opening_statement_balance_minor"]),
            closing_statement_balance_minor: String(sess["closing_statement_balance_minor"]),
            ledger_balance_minor: String(sess["ledger_balance_minor"]),
            unmatched_statement_minor: String(sess["unmatched_statement_minor"]),
            unmatched_ledger_minor: String(sess["unmatched_ledger_minor"]),
            variance_minor: String(sess["variance_minor"]),
            status: String(sess["status"]),
            version: String(sess["version"]),
            notes: sess["notes"] ?? null,
            created_by_name: sess["created_by_name"] ?? null,
            reviewed_by_name: sess["reviewed_by_name"] ?? null,
            closed_by_name: sess["closed_by_name"] ?? null,
            reopened_by_name: sess["reopened_by_name"] ?? null,
            reopen_reason: sess["reopen_reason"] ?? null,
            created_at_utc: sess["created_at_utc"] ? normalizeIsoTs(sess["created_at_utc"]) : null,
            updated_at_utc: sess["updated_at_utc"] ? normalizeIsoTs(sess["updated_at_utc"]) : null,
          },
          statement_lines: stmtLines.rows,
          ledger_postings: ledgerPostings.rows,
          matches: matches.rows,
          adjustments: adjustments.rows,
        };
      });
    },

    async createBankReconciliationSession({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          if (payload.statement_start_date > payload.statement_end_date) {
            throw new MizanApiError("VALIDATION_FAILED", "statement_start_date cannot exceed statement_end_date.");
          }
          await resolveTreasuryAccount(tx, aeId, "bank", payload.bank_account_id);

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "BRS");
          const docNum = formatDocumentNumber("BRS", ctx.entity.site_code, seq);
          const sessionId = randomUUID();

          await tx.query(
            `INSERT INTO public.bank_reconciliation_sessions (
               id, accounting_entity_id, site_id, document_number, bank_account_id, fiscal_period_id,
               statement_start_date, statement_end_date, opening_statement_balance_minor,
               closing_statement_balance_minor, status, notes,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc,
               idempotency_key, request_hash
             ) VALUES (
               $1, $2, $3, $4, $5, $6,
               $7, $8, $9,
               $10, 'open', $11,
               $12, $13, $14,
               $15, $16,
               $17, $18, $19, $20,
               $17, $18, $20,
               $21, $22
             )`,
            [
              sessionId,
              aeId,
              payload.site_id ?? ctx.entity.site_id,
              docNum,
              payload.bank_account_id,
              payload.fiscal_period_id,
              payload.statement_start_date,
              payload.statement_end_date,
              payload.opening_statement_balance_minor,
              payload.closing_statement_balance_minor,
              payload.notes ?? null,
              ctx.entity.accounting_entity_name,
              ctx.entity.legal_entity_id,
              ctx.entity.legal_entity_name,
              ctx.entity.site_code,
              ctx.entity.site_name,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
              idempotencyKey,
              requestHash,
            ]
          );

          const summary = await recomputeReconciliationSession(tx, aeId, sessionId);
          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: sessionId,
            document_number: docNum,
            status: "open",
            ledger_balance_minor: summary.ledgerBalanceMinor.toString(),
            variance_minor: summary.varianceMinor.toString(),
            unmatched_statement_minor: summary.unmatchedStatementMinor.toString(),
            unmatched_ledger_minor: summary.unmatchedLedgerMinor.toString(),
            version: "1",
          };
          const body = wrapResponse({ commandId, resourceId: sessionId, operationState: "CLOUD_DRAFT", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, sessionId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "bank_reconciliation.create",
            table: "bank_reconciliation_sessions",
            entityId: sessionId,
            documentNumber: docNum,
            summary: `Opened bank reconciliation session ${docNum}`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async matchBankStatementLine({ ctx, commandId, idempotencyKey, requestHash, sessionId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const sRes = await tx.query<{ status: string; bank_account_id: string }>(
            `SELECT status, bank_account_id FROM public.bank_reconciliation_sessions
             WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, sessionId]
          );
          const sess = sRes.rows[0];
          if (!sess) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Bank reconciliation session not found.");
          if (sess.status !== "open" && sess.status !== "reopened") {
            throw new MizanApiError("CONFLICT", "Bank reconciliation session is not open for matching.", {
              conflict_reason: "SESSION_NOT_OPEN",
            });
          }

          const lineRes = await tx.query<{ id: string; bank_account_id: string; amount_minor: string }>(
            `SELECT id, bank_account_id, amount_minor::text
             FROM public.bank_statement_lines
             WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, payload.statement_line_id]
          );
          const line = lineRes.rows[0];
          if (!line || line.bank_account_id !== sess.bank_account_id) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Statement line not found for this bank account.");
          }

          const lineAbs = BigInt(line.amount_minor) < 0n ? -BigInt(line.amount_minor) : BigInt(line.amount_minor);
          const existingMatchedRes = await tx.query<{ sum: string }>(
            `SELECT COALESCE(SUM(matched_amount_minor), 0)::BIGINT::text AS sum
             FROM public.bank_reconciliation_matches
             WHERE accounting_entity_id = $1 AND session_id = $2
               AND statement_line_id = $3 AND is_active = true`,
            [aeId, sessionId, line.id]
          );
          const alreadyMatched = BigInt(existingMatchedRes.rows[0]?.sum ?? "0");
          const incomingSum = payload.allocations.reduce(
            (acc, a) => acc + parseBigIntMinorString(a.matched_amount_minor, "matched_amount_minor"),
            0n
          );
          if (alreadyMatched + incomingSum > lineAbs) {
            throw new MizanApiError(
              "CONFLICT",
              `Match total (${(alreadyMatched + incomingSum).toString()}) exceeds statement line amount (${lineAbs.toString()}).`,
              { conflict_reason: "OVER_MATCH_FORBIDDEN" }
            );
          }

          const matchIds: string[] = [];
          for (const alloc of payload.allocations) {
            const amt = parseBigIntMinorString(alloc.matched_amount_minor, "matched_amount_minor");
            const pRes = await tx.query<{ amount_minor: string; journal_entry_id: string }>(
              `SELECT amount_minor::text, journal_entry_id FROM public.postings
               WHERE accounting_entity_id = $1 AND id = $2 AND journal_entry_id = $3 LIMIT 1`,
              [aeId, alloc.posting_id, alloc.journal_entry_id]
            );
            const posting = pRes.rows[0];
            if (!posting) {
              throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", `Ledger posting '${alloc.posting_id}' not found.`);
            }
            const postingAbs = BigInt(posting.amount_minor) < 0n ? -BigInt(posting.amount_minor) : BigInt(posting.amount_minor);
            const postMatchedRes = await tx.query<{ sum: string }>(
              `SELECT COALESCE(SUM(matched_amount_minor), 0)::BIGINT::text AS sum
               FROM public.bank_reconciliation_matches
               WHERE accounting_entity_id = $1 AND posting_id = $2 AND is_active = true`,
              [aeId, alloc.posting_id]
            );
            const postAlready = BigInt(postMatchedRes.rows[0]?.sum ?? "0");
            if (postAlready + amt > postingAbs) {
              throw new MizanApiError("CONFLICT", "Match amount exceeds available ledger posting amount.", {
                conflict_reason: "OVER_MATCH_FORBIDDEN",
              });
            }

            const matchId = randomUUID();
            await tx.query(
              `INSERT INTO public.bank_reconciliation_matches (
                 id, accounting_entity_id, session_id, statement_line_id,
                 journal_entry_id, posting_id, matched_amount_minor, is_active,
                 matched_by_user_id, matched_by_name, matched_at_utc
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $9, $10)`,
              [
                matchId,
                aeId,
                sessionId,
                line.id,
                alloc.journal_entry_id,
                alloc.posting_id,
                amt.toString(),
                ctx.actor.user_id,
                ctx.actor.display_name,
                nowUtcIso,
              ]
            );
            matchIds.push(matchId);
          }

          const newTotalMatched = alreadyMatched + incomingSum;
          const newLineStatus = newTotalMatched === lineAbs ? "matched" : "partial";
          await tx.query(
            `UPDATE public.bank_statement_lines SET matched_status = $3
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, line.id, newLineStatus]
          );

          const summary = await recomputeReconciliationSession(tx, aeId, sessionId);
          const data = {
            session_id: sessionId,
            statement_line_id: line.id,
            line_matched_status: newLineStatus,
            match_ids: matchIds,
            variance_minor: summary.varianceMinor.toString(),
            unmatched_statement_minor: summary.unmatchedStatementMinor.toString(),
          };
          const body = wrapResponse({ commandId, resourceId: sessionId, operationState: "CLOUD_POSTED", data, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, sessionId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "bank_reconciliation.match",
            table: "bank_reconciliation_matches",
            entityId: sessionId,
            documentNumber: null,
            summary: `Matched ${incomingSum.toString()} minor on statement line ${line.id} (no GL auto-posted)`,
            requestId: meta.request_id,
          });
          return { statusCode: 200 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async unmatchBankStatementLine({ ctx, commandId, idempotencyKey, requestHash, sessionId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const sRes = await tx.query<{ status: string }>(
            `SELECT status FROM public.bank_reconciliation_sessions WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, sessionId]
          );
          if (!sRes.rows[0] || (sRes.rows[0].status !== "open" && sRes.rows[0].status !== "reopened")) {
            throw new MizanApiError("CONFLICT", "Session must be open or reopened to unmatch.");
          }

          const mRes = await tx.query<{ id: string; statement_line_id: string; is_active: boolean }>(
            `SELECT id, statement_line_id, is_active FROM public.bank_reconciliation_matches
             WHERE accounting_entity_id = $1 AND session_id = $2 AND id = $3 FOR UPDATE`,
            [aeId, sessionId, payload.match_id]
          );
          const matchRow = mRes.rows[0];
          if (!matchRow || !matchRow.is_active) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Active reconciliation match not found.");
          }

          await tx.query(
            `UPDATE public.bank_reconciliation_matches
             SET is_active = false, unmatched_by_user_id = $3, unmatched_by_name = $4,
                 unmatched_at_utc = $5, unmatch_reason = $6
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, matchRow.id, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso, payload.reason]
          );

          const remainingRes = await tx.query<{ sum: string }>(
            `SELECT COALESCE(SUM(matched_amount_minor), 0)::BIGINT::text AS sum
             FROM public.bank_reconciliation_matches
             WHERE accounting_entity_id = $1 AND statement_line_id = $2 AND is_active = true`,
            [aeId, matchRow.statement_line_id]
          );
          const remaining = BigInt(remainingRes.rows[0]?.sum ?? "0");
          const newStatus = remaining > 0n ? "partial" : "unmatched";
          await tx.query(
            `UPDATE public.bank_statement_lines SET matched_status = $3 WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, matchRow.statement_line_id, newStatus]
          );

          const summary = await recomputeReconciliationSession(tx, aeId, sessionId);
          const data = {
            session_id: sessionId,
            unmatched_match_id: matchRow.id,
            line_matched_status: newStatus,
            variance_minor: summary.varianceMinor.toString(),
          };
          const body = wrapResponse({ commandId, resourceId: matchRow.id, operationState: "CLOUD_POSTED", data, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, matchRow.id, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "bank_reconciliation.unmatch",
            table: "bank_reconciliation_matches",
            entityId: matchRow.id,
            documentNumber: null,
            summary: `Unmatched ${matchRow.id}: ${payload.reason}`,
            requestId: meta.request_id,
          });
          return { statusCode: 200 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async createBankReconciliationAdjustment({ ctx, commandId, idempotencyKey, requestHash, sessionId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const sRes = await tx.query<{ status: string; bank_account_id: string }>(
            `SELECT status, bank_account_id FROM public.bank_reconciliation_sessions
             WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, sessionId]
          );
          const sess = sRes.rows[0];
          if (!sess || (sess.status !== "open" && sess.status !== "reopened")) {
            throw new MizanApiError("CONFLICT", "Bank reconciliation session must be open to post adjustments.");
          }

          const bank = await resolveTreasuryAccount(tx, aeId, "bank", sess.bank_account_id);
          await verifyPostableAccount(tx, aeId, payload.offset_account_id);
          const baseCurr = await getBaseCurrency(tx, aeId);
          const bankScale = await getCurrencyScale(tx, aeId, bank.currencyCode);
          const rate =
            payload.exchange_rate ??
            (bank.currencyCode === baseCurr.code ? "1.000000" : (() => {
              throw new MizanApiError("VALIDATION_FAILED", `Explicit exchange_rate is required for ${bank.currencyCode} bank adjustment.`);
            })());

          const amt = parseBigIntMinorString(payload.amount_minor, "amount_minor");
          const baseAmt = computeBaseAmount(amt, rate, bank.currencyCode, bankScale, baseCurr.code, baseCurr.minorUnitScale);
          const isInterest = payload.adjustment_type === "interest_income";

          const seq = await allocateSequence(tx, aeId, ctx.entity.site_code, "BRA");
          const docNum = formatDocumentNumber("BRA", ctx.entity.site_code, seq);

          const je = await postBalancedJournalEntry({
            tx,
            ctx,
            fiscalPeriodId: payload.fiscal_period_id,
            entryDate: payload.adjustment_date,
            description: `Bank Reconciliation Adjustment ${docNum} (${payload.adjustment_type}): ${payload.description}`,
            idempotencyKey: `bra-je:${idempotencyKey}`,
            requestHash,
            nowUtcIso,
            lines: isInterest
              ? [
                  {
                    accountId: bank.ledgerAccountId,
                    currencyCode: bank.currencyCode,
                    amountMinor: amt,
                    exchangeRate: rate,
                    baseAmountMinor: baseAmt,
                    memo: `${docNum} Bank Interest Income`,
                  },
                  {
                    accountId: payload.offset_account_id,
                    currencyCode: bank.currencyCode,
                    amountMinor: -amt,
                    exchangeRate: rate,
                    baseAmountMinor: -baseAmt,
                    memo: payload.description,
                  },
                ]
              : [
                  {
                    accountId: payload.offset_account_id,
                    currencyCode: bank.currencyCode,
                    amountMinor: amt,
                    exchangeRate: rate,
                    baseAmountMinor: baseAmt,
                    memo: payload.description,
                  },
                  {
                    accountId: bank.ledgerAccountId,
                    currencyCode: bank.currencyCode,
                    amountMinor: -amt,
                    exchangeRate: rate,
                    baseAmountMinor: -baseAmt,
                    memo: `${docNum} Bank Fee / Charge`,
                  },
                ],
          });

          const adjId = randomUUID();
          await tx.query(
            `INSERT INTO public.bank_reconciliation_adjustments (
               id, accounting_entity_id, session_id, bank_account_id, statement_line_id,
               fiscal_period_id, document_number, adjustment_date, adjustment_type,
               currency_code, exchange_rate, amount_minor, base_amount_minor, offset_account_id,
               description, status, journal_entry_id, idempotency_key, request_hash,
               created_by_user_id, created_by_name, created_at_utc
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8, $9,
               $10, $11, $12, $13, $14,
               $15, 'posted', $16, $17, $18,
               $19, $20, $21
             )`,
            [
              adjId,
              aeId,
              sessionId,
              bank.id,
              payload.statement_line_id ?? null,
              payload.fiscal_period_id,
              docNum,
              payload.adjustment_date,
              payload.adjustment_type,
              bank.currencyCode,
              normalizeExchangeRate(rate),
              amt.toString(),
              baseAmt.toString(),
              payload.offset_account_id,
              payload.description,
              je.journalEntryId,
              idempotencyKey,
              requestHash,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          const summary = await recomputeReconciliationSession(tx, aeId, sessionId);
          const attribution = buildAttribution(docNum, ctx, nowUtcIso);
          const data = {
            id: adjId,
            document_number: docNum,
            journal_entry_id: je.journalEntryId,
            adjustment_type: payload.adjustment_type,
            amount_minor: amt.toString(),
            base_amount_minor: baseAmt.toString(),
            ledger_balance_minor: summary.ledgerBalanceMinor.toString(),
            variance_minor: summary.varianceMinor.toString(),
          };
          const body = wrapResponse({ commandId, resourceId: adjId, operationState: "CLOUD_POSTED", data, attribution, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, adjId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: "bank_reconciliation.adjustment",
            table: "bank_reconciliation_adjustments",
            entityId: adjId,
            documentNumber: docNum,
            summary: `Posted bank adjustment ${docNum} (${payload.adjustment_type}) for ${amt.toString()} ${bank.currencyCode}`,
            requestId: meta.request_id,
          });
          return { statusCode: 201 as const, body };
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async transitionBankReconciliation({ ctx, commandId, idempotencyKey, requestHash, expectedVersion, sessionId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await buildReplayResult(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const sRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.bank_reconciliation_sessions WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, sessionId]
          );
          const sess = sRes.rows[0];
          if (!sess) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Bank reconciliation session not found.");
          if (expectedVersion !== undefined && Number(sess["version"]) !== expectedVersion) {
            throw new MizanApiError("STALE_VERSION", "Bank reconciliation session version conflict.");
          }

          const currentStatus = String(sess["status"]);
          const summary = await recomputeReconciliationSession(tx, aeId, sessionId);

          if (payload.action === "review") {
            if (currentStatus !== "open" && currentStatus !== "reopened") {
              throw new MizanApiError("CONFLICT", `Cannot review session in status '${currentStatus}'.`);
            }
            if (String(sess["created_by_user_id"]) === ctx.actor.user_id) {
              throw new MizanApiError("FORBIDDEN", "Maker-Checker violation: session creator cannot review their own reconciliation.");
            }
            await tx.query(
              `UPDATE public.bank_reconciliation_sessions
               SET status = 'reviewed', reviewed_by_user_id = $3, reviewed_by_name = $4, reviewed_at_utc = $5,
                   version = version + 1, updated_by_user_id = $3, updated_by_name = $4, updated_at_utc = $5
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, sessionId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
          } else if (payload.action === "close") {
            if (currentStatus !== "reviewed" && currentStatus !== "open" && currentStatus !== "reopened") {
              throw new MizanApiError("CONFLICT", `Cannot close session in status '${currentStatus}'.`);
            }
            if (String(sess["created_by_user_id"]) === ctx.actor.user_id) {
              throw new MizanApiError("FORBIDDEN", "Maker-Checker violation: session creator cannot close their own reconciliation.");
            }
            if (summary.varianceMinor !== 0n) {
              throw new MizanApiError(
                "CONFLICT",
                `Cannot close bank reconciliation with non-zero variance (${summary.varianceMinor.toString()}). Post bank adjustments or reconcile items first.`,
                { conflict_reason: "BANK_RECONCILIATION_VARIANCE_NONZERO" }
              );
            }
            await tx.query(
              `UPDATE public.bank_reconciliation_sessions
               SET status = 'closed', closed_by_user_id = $3, closed_by_name = $4, closed_at_utc = $5,
                   version = version + 1, updated_by_user_id = $3, updated_by_name = $4, updated_at_utc = $5
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, sessionId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
          } else if (payload.action === "reopen") {
            if (currentStatus !== "closed") {
              throw new MizanApiError("CONFLICT", `Only closed bank reconciliations can be reopened (status='${currentStatus}').`);
            }
            if (!payload.reason || payload.reason.trim().length < 5) {
              throw new MizanApiError("VALIDATION_FAILED", "Reopening a closed bank reconciliation requires a clear reason (min 5 chars).");
            }
            await tx.query(
              `UPDATE public.bank_reconciliation_sessions
               SET status = 'reopened', reopened_by_user_id = $3, reopened_by_name = $4, reopened_at_utc = $5,
                   reopen_reason = $6, version = version + 1, updated_by_user_id = $3, updated_by_name = $4, updated_at_utc = $5
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, sessionId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso, payload.reason]
            );
          }

          const updatedRes = await tx.query<Record<string, unknown>>(
            `SELECT id, document_number, status, variance_minor::text, version::text
             FROM public.bank_reconciliation_sessions WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, sessionId]
          );
          const data = updatedRes.rows[0]!;
          const body = wrapResponse({ commandId, resourceId: sessionId, operationState: "CLOUD_POSTED", data, meta });
          await commitIdempotency(tx, aeId, idempotencyKey, requestHash, sessionId, body, ctx.actor.user_id);
          await appendAuditLog(tx, ctx, {
            action: `bank_reconciliation.${payload.action}`,
            table: "bank_reconciliation_sessions",
            entityId: sessionId,
            documentNumber: String(sess["document_number"]),
            summary: `Bank reconciliation ${String(sess["document_number"])} -> ${payload.action}${payload.reason ? `: ${payload.reason}` : ""}`,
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
