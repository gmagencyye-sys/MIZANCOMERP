import { buildSafeCsv } from "../accounting/csv-export.js";
import { MizanApiError } from "../contracts/error-catalog.js";
import type { MizanBatch3PersistencePort } from "./batch3-port.js";
import { appendAuditLog, getBaseCurrency, mapBatch3PgError, normalizeDate } from "./pg-batch3-shared.js";
import { withTenantAppTransaction, type PgSessionRunner } from "./pg-repository.js";

export function createPgBatch3ReportsRepo(
  runner: PgSessionRunner
): Pick<
  MizanBatch3PersistencePort,
  | "getExtendedTrialBalance"
  | "getIncomeStatement"
  | "getBalanceSheet"
  | "getGeneralLedgerStatement"
  | "getCashFlowStatement"
  | "exportFinancialReportCsv"
> {
  async function resolveDateFilter(
    tx: { query: <R = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => Promise<{ rows: readonly R[] }> },
    aeId: string,
    opts: { fiscalPeriodId?: string; startDate?: string; endDate?: string; asOfDate?: string }
  ): Promise<{ startDate: string | null; endDate: string | null; asOfDate: string | null }> {
    if (opts.fiscalPeriodId) {
      const res = await tx.query<{ start_date: string; end_date: string }>(
        `SELECT start_date::text, end_date::text FROM public.fiscal_periods
         WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
        [aeId, opts.fiscalPeriodId]
      );
      if (!res.rows[0]) {
        throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fiscal period not found.");
      }
      return {
        startDate: opts.startDate ?? normalizeDate(res.rows[0].start_date),
        endDate: opts.endDate ?? normalizeDate(res.rows[0].end_date),
        asOfDate: opts.asOfDate ?? normalizeDate(res.rows[0].end_date),
      };
    }
    return {
      startDate: opts.startDate ?? null,
      endDate: opts.endDate ?? null,
      asOfDate: opts.asOfDate ?? opts.endDate ?? null,
    };
  }

  async function computeExtendedTrialBalance(params: {
    readonly aeId: string;
    readonly fiscalPeriodId?: string;
    readonly startDate?: string;
    readonly endDate?: string;
    readonly asOfDate?: string;
  }) {
    return withTenantAppTransaction(runner, params.aeId, async (tx) => {
      const range = await resolveDateFilter(tx, params.aeId, params);
      const baseCurr = await getBaseCurrency(tx, params.aeId);

      const res = await tx.query<{
        account_id: string;
        account_code: string;
        account_name: string;
        account_class: string;
        normal_side: string;
        currency_code: string;
        opening_base_minor: string;
        period_debit_base_minor: string;
        period_credit_base_minor: string;
        closing_base_minor: string;
      }>(
        `SELECT la.id AS account_id, la.code AS account_code, la.name AS account_name,
                la.account_class, la.normal_side, la.currency_code,
                COALESCE(SUM(CASE
                  WHEN $2::date IS NOT NULL AND je.entry_date < $2::date THEN p.base_amount_minor
                  ELSE 0
                END), 0)::BIGINT::text AS opening_base_minor,
                COALESCE(SUM(CASE
                  WHEN ($2::date IS NULL OR je.entry_date >= $2::date)
                   AND ($3::date IS NULL OR je.entry_date <= $3::date)
                   AND p.base_amount_minor > 0
                  THEN p.base_amount_minor ELSE 0
                END), 0)::BIGINT::text AS period_debit_base_minor,
                COALESCE(SUM(CASE
                  WHEN ($2::date IS NULL OR je.entry_date >= $2::date)
                   AND ($3::date IS NULL OR je.entry_date <= $3::date)
                   AND p.base_amount_minor < 0
                  THEN ABS(p.base_amount_minor) ELSE 0
                END), 0)::BIGINT::text AS period_credit_base_minor,
                COALESCE(SUM(CASE
                  WHEN ($3::date IS NULL OR je.entry_date <= $3::date)
                  THEN p.base_amount_minor ELSE 0
                END), 0)::BIGINT::text AS closing_base_minor
         FROM public.ledger_accounts la
         LEFT JOIN public.postings p
           ON p.accounting_entity_id = la.accounting_entity_id AND p.account_id = la.id
         LEFT JOIN public.journal_entries je
           ON je.accounting_entity_id = p.accounting_entity_id AND je.id = p.journal_entry_id
         WHERE la.accounting_entity_id = $1
         GROUP BY la.id, la.code, la.name, la.account_class, la.normal_side, la.currency_code
         HAVING COALESCE(SUM(CASE WHEN ($3::date IS NULL OR je.entry_date <= $3::date) THEN ABS(p.base_amount_minor) ELSE 0 END), 0) > 0
         ORDER BY la.code ASC`,
        [params.aeId, range.startDate, range.asOfDate ?? range.endDate]
      );

      let totalDebit = 0n;
      let totalCredit = 0n;
      let totalClosing = 0n;
      for (const r of res.rows) {
        totalDebit += BigInt(r.period_debit_base_minor);
        totalCredit += BigInt(r.period_credit_base_minor);
        totalClosing += BigInt(r.closing_base_minor);
      }

      return {
        accounting_entity_id: params.aeId,
        base_currency_code: baseCurr.code,
        start_date: range.startDate,
        end_date: range.asOfDate ?? range.endDate,
        total_period_debit_base_minor: totalDebit.toString(),
        total_period_credit_base_minor: totalCredit.toString(),
        closing_net_base_minor: totalClosing.toString(),
        is_balanced: totalClosing === 0n && totalDebit === totalCredit,
        rows: res.rows,
      };
    });
  }

  async function computeIncomeStatement(params: {
    readonly aeId: string;
    readonly fiscalPeriodId?: string;
    readonly startDate?: string;
    readonly endDate?: string;
  }) {
    return withTenantAppTransaction(runner, params.aeId, async (tx) => {
      const range = await resolveDateFilter(tx, params.aeId, params);
      const baseCurr = await getBaseCurrency(tx, params.aeId);

      // Explicitly surface revenue, expense, AND any unclassified (e.g. fx_position / unmapped) P&L postings
      const res = await tx.query<{
        account_id: string;
        account_code: string;
        account_name: string;
        account_class: string;
        net_base_minor: string;
      }>(
        `SELECT la.id AS account_id, la.code AS account_code, la.name AS account_name, la.account_class,
                COALESCE(SUM(p.base_amount_minor), 0)::BIGINT::text AS net_base_minor
         FROM public.ledger_accounts la
         JOIN public.postings p
           ON p.accounting_entity_id = la.accounting_entity_id AND p.account_id = la.id
         JOIN public.journal_entries je
           ON je.accounting_entity_id = p.accounting_entity_id AND je.id = p.journal_entry_id
         WHERE la.accounting_entity_id = $1
           AND ($2::date IS NULL OR je.entry_date >= $2::date)
           AND ($3::date IS NULL OR je.entry_date <= $3::date)
           AND la.account_class NOT IN ('asset', 'liability', 'equity')
         GROUP BY la.id, la.code, la.name, la.account_class
         HAVING COALESCE(SUM(p.base_amount_minor), 0) <> 0
         ORDER BY la.code ASC`,
        [params.aeId, range.startDate, range.endDate]
      );

      const revenueRows: Array<Record<string, unknown>> = [];
      const expenseRows: Array<Record<string, unknown>> = [];
      const unclassifiedRows: Array<Record<string, unknown>> = [];
      let totalRevenueMinor = 0n;
      let totalExpenseMinor = 0n;
      let totalUnclassifiedMinor = 0n;

      for (const r of res.rows) {
        const raw = BigInt(r.net_base_minor);
        if (r.account_class === "revenue") {
          const revAmt = -raw; // revenue credits are negative -> positive revenue
          totalRevenueMinor += revAmt;
          revenueRows.push({ ...r, amount_base_minor: revAmt.toString() });
        } else if (r.account_class === "expense") {
          const expAmt = raw; // expense debits are positive
          totalExpenseMinor += expAmt;
          expenseRows.push({ ...r, amount_base_minor: expAmt.toString() });
        } else {
          const unclassAmt = -raw;
          totalUnclassifiedMinor += unclassAmt;
          unclassifiedRows.push({ ...r, amount_base_minor: unclassAmt.toString() });
        }
      }

      const netIncomeMinor = totalRevenueMinor - totalExpenseMinor + totalUnclassifiedMinor;
      return {
        accounting_entity_id: params.aeId,
        base_currency_code: baseCurr.code,
        start_date: range.startDate,
        end_date: range.endDate,
        revenue_accounts: revenueRows,
        expense_accounts: expenseRows,
        unclassified_accounts: unclassifiedRows,
        has_unclassified_accounts: unclassifiedRows.length > 0,
        total_revenue_minor: totalRevenueMinor.toString(),
        total_expense_minor: totalExpenseMinor.toString(),
        total_unclassified_minor: totalUnclassifiedMinor.toString(),
        net_income_minor: netIncomeMinor.toString(),
      };
    });
  }

  async function computeBalanceSheet(params: {
    readonly aeId: string;
    readonly asOfDate?: string;
    readonly fiscalPeriodId?: string;
  }) {
    return withTenantAppTransaction(runner, params.aeId, async (tx) => {
      const range = await resolveDateFilter(tx, params.aeId, params);
      const asOf = range.asOfDate;
      const baseCurr = await getBaseCurrency(tx, params.aeId);

      const res = await tx.query<{
        account_id: string;
        account_code: string;
        account_name: string;
        account_class: string;
        net_base_minor: string;
      }>(
        `SELECT la.id AS account_id, la.code AS account_code, la.name AS account_name, la.account_class,
                COALESCE(SUM(p.base_amount_minor), 0)::BIGINT::text AS net_base_minor
         FROM public.ledger_accounts la
         JOIN public.postings p
           ON p.accounting_entity_id = la.accounting_entity_id AND p.account_id = la.id
         JOIN public.journal_entries je
           ON je.accounting_entity_id = p.accounting_entity_id AND je.id = p.journal_entry_id
         WHERE la.accounting_entity_id = $1
           AND ($2::date IS NULL OR je.entry_date <= $2::date)
         GROUP BY la.id, la.code, la.name, la.account_class
         HAVING COALESCE(SUM(p.base_amount_minor), 0) <> 0
         ORDER BY la.code ASC`,
        [params.aeId, asOf]
      );

      const assets: Array<Record<string, unknown>> = [];
      const liabilities: Array<Record<string, unknown>> = [];
      const equity: Array<Record<string, unknown>> = [];
      const unclassified: Array<Record<string, unknown>> = [];

      let totalAssets = 0n;
      let totalLiabilities = 0n;
      let totalEquityAccounts = 0n;
      let unclosedEarnings = 0n; // Revenue (-raw) - Expense (raw) = -SUM(raw) across revenue/expense
      let totalUnclassifiedCreditNorm = 0n;

      for (const r of res.rows) {
        const raw = BigInt(r.net_base_minor);
        if (r.account_class === "asset") {
          totalAssets += raw;
          assets.push({ ...r, amount_base_minor: raw.toString() });
        } else if (r.account_class === "liability") {
          const liab = -raw;
          totalLiabilities += liab;
          liabilities.push({ ...r, amount_base_minor: liab.toString() });
        } else if (r.account_class === "equity") {
          const eq = -raw;
          totalEquityAccounts += eq;
          equity.push({ ...r, amount_base_minor: eq.toString() });
        } else if (r.account_class === "revenue" || r.account_class === "expense") {
          // Since Annual Closing zeros closed revenue/expense into Retained Earnings (`equity`),
          // summing `-raw` over all `revenue` + `expense` up to `asOf` NEVER double-counts!
          unclosedEarnings += -raw;
        } else {
          totalUnclassifiedCreditNorm += -raw;
          unclassified.push({ ...r, amount_base_minor: (-raw).toString() });
        }
      }

      const totalEquity = totalEquityAccounts + unclosedEarnings;
      const totalLiabilitiesAndEquity = totalLiabilities + totalEquity + totalUnclassifiedCreditNorm;
      const equationDifference = totalAssets - totalLiabilitiesAndEquity;

      return {
        accounting_entity_id: params.aeId,
        base_currency_code: baseCurr.code,
        as_of_date: asOf,
        assets,
        liabilities,
        equity,
        unclassified_accounts: unclassified,
        total_assets_minor: totalAssets.toString(),
        total_liabilities_minor: totalLiabilities.toString(),
        total_equity_accounts_minor: totalEquityAccounts.toString(),
        current_period_unclosed_earnings_minor: unclosedEarnings.toString(),
        total_equity_minor: totalEquity.toString(),
        total_liabilities_and_equity_minor: totalLiabilitiesAndEquity.toString(),
        equation_difference_minor: equationDifference.toString(),
        is_balanced: equationDifference === 0n,
      };
    });
  }

  async function computeGeneralLedger(params: {
    readonly aeId: string;
    readonly accountId?: string;
    readonly startDate?: string;
    readonly endDate?: string;
  }) {
    return withTenantAppTransaction(runner, params.aeId, async (tx) => {
      const baseCurr = await getBaseCurrency(tx, params.aeId);
      const start = params.startDate ?? null;
      const end = params.endDate ?? null;

      let openingMinor = 0n;
      if (params.accountId && start) {
        const openRes = await tx.query<{ sum: string }>(
          `SELECT COALESCE(SUM(p.base_amount_minor), 0)::BIGINT::text AS sum
           FROM public.postings p
           JOIN public.journal_entries je
             ON je.accounting_entity_id = p.accounting_entity_id AND je.id = p.journal_entry_id
           WHERE p.accounting_entity_id = $1 AND p.account_id = $2 AND je.entry_date < $3::date`,
          [params.aeId, params.accountId, start]
        );
        openingMinor = BigInt(openRes.rows[0]?.sum ?? "0");
      }

      const rowsRes = await tx.query<{
        posting_id: string;
        journal_entry_id: string;
        je_document_number: string;
        entry_number: string;
        entry_date: string;
        je_description: string;
        account_id: string;
        account_code: string;
        account_name: string;
        currency_code: string;
        amount_minor: string;
        exchange_rate: string;
        base_amount_minor: string;
        memo: string;
      }>(
        `SELECT p.id AS posting_id, p.journal_entry_id, je.document_number AS je_document_number,
                je.entry_number::text, je.entry_date::text, je.description AS je_description,
                p.account_id, la.code AS account_code, la.name AS account_name,
                p.currency_code, p.amount_minor::text, p.exchange_rate::text,
                p.base_amount_minor::text, p.memo
         FROM public.postings p
         JOIN public.journal_entries je
           ON je.accounting_entity_id = p.accounting_entity_id AND je.id = p.journal_entry_id
         JOIN public.ledger_accounts la
           ON la.accounting_entity_id = p.accounting_entity_id AND la.id = p.account_id
         WHERE p.accounting_entity_id = $1
           AND ($2::uuid IS NULL OR p.account_id = $2::uuid)
           AND ($3::date IS NULL OR je.entry_date >= $3::date)
           AND ($4::date IS NULL OR je.entry_date <= $4::date)
         ORDER BY je.entry_date ASC, je.entry_number ASC, p.line_no ASC`,
        [params.aeId, params.accountId ?? null, start, end]
      );

      let running = openingMinor;
      const lines = rowsRes.rows.map((r) => {
        const baseAmt = BigInt(r.base_amount_minor);
        running += baseAmt;
        return {
          ...r,
          entry_date: normalizeDate(r.entry_date),
          debit_base_minor: baseAmt > 0n ? baseAmt.toString() : "0",
          credit_base_minor: baseAmt < 0n ? (-baseAmt).toString() : "0",
          running_balance_base_minor: running.toString(),
        };
      });

      return {
        accounting_entity_id: params.aeId,
        base_currency_code: baseCurr.code,
        account_id: params.accountId ?? null,
        start_date: start,
        end_date: end,
        opening_balance_base_minor: openingMinor.toString(),
        closing_balance_base_minor: running.toString(),
        lines,
      };
    });
  }

  async function computeCashFlowStatement(params: {
    readonly aeId: string;
    readonly startDate?: string;
    readonly endDate?: string;
    readonly fiscalPeriodId?: string;
  }) {
    return withTenantAppTransaction(runner, params.aeId, async (tx) => {
      const range = await resolveDateFilter(tx, params.aeId, params);
      const baseCurr = await getBaseCurrency(tx, params.aeId);
      const start = range.startDate;
      const end = range.endDate;

      // Identify all Treasury Cash & Bank ledger accounts
      const treasuryAccRes = await tx.query<{ account_id: string }>(
        `SELECT DISTINCT account_id FROM (
           SELECT ledger_account_id AS account_id FROM public.cash_accounts WHERE accounting_entity_id = $1
           UNION ALL
           SELECT ledger_account_id AS account_id FROM public.bank_accounts WHERE accounting_entity_id = $1
           UNION ALL
           SELECT account_id FROM public.posting_maps
           WHERE accounting_entity_id = $1 AND mapping_key IN ('cash_control', 'bank_control') AND is_active = true
         ) t`,
        [params.aeId]
      );
      const treasuryAccountIds = new Set(treasuryAccRes.rows.map((r) => r.account_id));

      if (treasuryAccountIds.size === 0) {
        return {
          accounting_entity_id: params.aeId,
          base_currency_code: baseCurr.code,
          start_date: start,
          end_date: end,
          opening_cash_minor: "0",
          operating_cash_flow_minor: "0",
          investing_cash_flow_minor: "0",
          financing_cash_flow_minor: "0",
          fx_effect_on_cash_minor: "0",
          net_change_in_cash_minor: "0",
          closing_cash_minor: "0",
          closing_gl_cash_balance_minor: "0",
          is_reconciled_to_gl: true,
          internal_transfers_excluded_count: 0,
          lines: [],
        };
      }

      const accList = [...treasuryAccountIds];

      // Opening cash strictly before start_date
      let openingCash = 0n;
      if (start) {
        const openRes = await tx.query<{ sum: string }>(
          `SELECT COALESCE(SUM(p.base_amount_minor), 0)::BIGINT::text AS sum
           FROM public.postings p
           JOIN public.journal_entries je
             ON je.accounting_entity_id = p.accounting_entity_id AND je.id = p.journal_entry_id
           WHERE p.accounting_entity_id = $1
             AND p.account_id = ANY($2::uuid[])
             AND je.entry_date < $3::date`,
          [params.aeId, accList, start]
        );
        openingCash = BigInt(openRes.rows[0]?.sum ?? "0");
      }

      // Period cash postings grouped by Journal Entry
      const jeRows = await tx.query<{
        journal_entry_id: string;
        document_number: string;
        entry_date: string;
        description: string;
        cash_delta_minor: string;
        is_treasury_transfer: boolean;
        is_investing: boolean;
        is_fx_reval: boolean;
        has_equity_contra: boolean;
      }>(
        `SELECT je.id AS journal_entry_id, je.document_number, je.entry_date::text, je.description,
                SUM(p.base_amount_minor)::BIGINT::text AS cash_delta_minor,
                EXISTS (
                  SELECT 1 FROM public.treasury_transfers tt
                  WHERE tt.accounting_entity_id = je.accounting_entity_id AND tt.journal_entry_id = je.id
                ) AS is_treasury_transfer,
                (
                  EXISTS (SELECT 1 FROM public.fixed_assets fa WHERE fa.accounting_entity_id = je.accounting_entity_id AND fa.capitalization_je_id = je.id)
                  OR EXISTS (SELECT 1 FROM public.fixed_asset_disposals fd WHERE fd.accounting_entity_id = je.accounting_entity_id AND fd.journal_entry_id = je.id)
                ) AS is_investing,
                EXISTS (
                  SELECT 1 FROM public.fx_revaluation_batches fb
                  WHERE fb.accounting_entity_id = je.accounting_entity_id AND fb.journal_entry_id = je.id
                ) AS is_fx_reval,
                EXISTS (
                  SELECT 1 FROM public.postings cp
                  JOIN public.ledger_accounts cla
                    ON cla.accounting_entity_id = cp.accounting_entity_id AND cla.id = cp.account_id
                  WHERE cp.accounting_entity_id = je.accounting_entity_id
                    AND cp.journal_entry_id = je.id
                    AND cp.account_id <> ALL($2::uuid[])
                    AND cla.account_class = 'equity'
                ) AS has_equity_contra
         FROM public.postings p
         JOIN public.journal_entries je
           ON je.accounting_entity_id = p.accounting_entity_id AND je.id = p.journal_entry_id
         WHERE p.accounting_entity_id = $1
           AND p.account_id = ANY($2::uuid[])
           AND ($3::date IS NULL OR je.entry_date >= $3::date)
           AND ($4::date IS NULL OR je.entry_date <= $4::date)
         GROUP BY je.id, je.document_number, je.entry_date, je.description
         ORDER BY je.entry_date ASC, je.document_number ASC`,
        [params.aeId, accList, start, end]
      );

      let operating = 0n;
      let investing = 0n;
      let financing = 0n;
      let fxEffect = 0n;
      let internalTransfersExcluded = 0;

      const lines: Array<Record<string, unknown>> = [];

      for (const r of jeRows.rows) {
        const delta = BigInt(r.cash_delta_minor);
        if (r.is_treasury_transfer) {
          internalTransfersExcluded += 1;
          if (delta !== 0n) {
            fxEffect += delta;
            lines.push({
              journal_entry_id: r.journal_entry_id,
              document_number: r.document_number,
              entry_date: normalizeDate(r.entry_date),
              description: r.description,
              category: "fx_effect",
              amount_base_minor: delta.toString(),
            });
          }
          continue;
        }
        if (delta === 0n) continue;

        let category: "operating" | "investing" | "financing" | "fx_effect" = "operating";
        if (r.is_fx_reval) {
          category = "fx_effect";
          fxEffect += delta;
        } else if (r.is_investing) {
          category = "investing";
          investing += delta;
        } else if (r.has_equity_contra) {
          category = "financing";
          financing += delta;
        } else {
          category = "operating";
          operating += delta;
        }

        lines.push({
          journal_entry_id: r.journal_entry_id,
          document_number: r.document_number,
          entry_date: normalizeDate(r.entry_date),
          description: r.description,
          category,
          amount_base_minor: delta.toString(),
        });
      }

      const netChange = operating + investing + financing + fxEffect;
      const closingCash = openingCash + netChange;

      const glClosingRes = await tx.query<{ sum: string }>(
        `SELECT COALESCE(SUM(p.base_amount_minor), 0)::BIGINT::text AS sum
         FROM public.postings p
         JOIN public.journal_entries je
           ON je.accounting_entity_id = p.accounting_entity_id AND je.id = p.journal_entry_id
         WHERE p.accounting_entity_id = $1
           AND p.account_id = ANY($2::uuid[])
           AND ($3::date IS NULL OR je.entry_date <= $3::date)`,
        [params.aeId, accList, end]
      );
      const closingGlCash = BigInt(glClosingRes.rows[0]?.sum ?? "0");

      return {
        accounting_entity_id: params.aeId,
        base_currency_code: baseCurr.code,
        start_date: start,
        end_date: end,
        opening_cash_minor: openingCash.toString(),
        operating_cash_flow_minor: operating.toString(),
        investing_cash_flow_minor: investing.toString(),
        financing_cash_flow_minor: financing.toString(),
        fx_effect_on_cash_minor: fxEffect.toString(),
        net_change_in_cash_minor: netChange.toString(),
        closing_cash_minor: closingCash.toString(),
        closing_gl_cash_balance_minor: closingGlCash.toString(),
        is_reconciled_to_gl: closingCash === closingGlCash,
        internal_transfers_excluded_count: internalTransfersExcluded,
        lines,
      };
    });
  }

  return {
    async getExtendedTrialBalance({ ctx, fiscalPeriodId, startDate, endDate, asOfDate }) {
      try {
        return await computeExtendedTrialBalance({
          aeId: ctx.entity.accounting_entity_id,
          ...(fiscalPeriodId !== undefined ? { fiscalPeriodId } : {}),
          ...(startDate !== undefined ? { startDate } : {}),
          ...(endDate !== undefined ? { endDate } : {}),
          ...(asOfDate !== undefined ? { asOfDate } : {}),
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async getIncomeStatement({ ctx, fiscalPeriodId, startDate, endDate }) {
      try {
        return await computeIncomeStatement({
          aeId: ctx.entity.accounting_entity_id,
          ...(fiscalPeriodId !== undefined ? { fiscalPeriodId } : {}),
          ...(startDate !== undefined ? { startDate } : {}),
          ...(endDate !== undefined ? { endDate } : {}),
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async getBalanceSheet({ ctx, asOfDate, fiscalPeriodId }) {
      try {
        return await computeBalanceSheet({
          aeId: ctx.entity.accounting_entity_id,
          ...(asOfDate !== undefined ? { asOfDate } : {}),
          ...(fiscalPeriodId !== undefined ? { fiscalPeriodId } : {}),
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async getGeneralLedgerStatement({ ctx, accountId, startDate, endDate }) {
      try {
        return await computeGeneralLedger({
          aeId: ctx.entity.accounting_entity_id,
          ...(accountId !== undefined ? { accountId } : {}),
          ...(startDate !== undefined ? { startDate } : {}),
          ...(endDate !== undefined ? { endDate } : {}),
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async getCashFlowStatement({ ctx, startDate, endDate, fiscalPeriodId }) {
      try {
        return await computeCashFlowStatement({
          aeId: ctx.entity.accounting_entity_id,
          ...(startDate !== undefined ? { startDate } : {}),
          ...(endDate !== undefined ? { endDate } : {}),
          ...(fiscalPeriodId !== undefined ? { fiscalPeriodId } : {}),
        });
      } catch (err) {
        mapBatch3PgError(err);
      }
    },

    async exportFinancialReportCsv({ ctx, query, requestId }) {
      const aeId = ctx.entity.accounting_entity_id;
      const isAr = query.locale === "ar";
      let headers: string[] = [];
      let rows: string[][] = [];

      try {
        if (query.report_type === "trial_balance") {
          const tb = await computeExtendedTrialBalance({
            aeId,
            ...(query.fiscal_period_id !== undefined ? { fiscalPeriodId: query.fiscal_period_id } : {}),
            ...(query.start_date !== undefined ? { startDate: query.start_date } : {}),
            ...(query.end_date !== undefined ? { endDate: query.end_date } : {}),
            ...(query.as_of_date !== undefined ? { asOfDate: query.as_of_date } : {}),
          });
          headers = isAr
            ? ["رمز الحساب", "اسم الحساب", "الفئة", "العملة", "الرصيد الافتتاحي", "حركة مدينة", "حركة دائنة", "الرصيد الختامي"]
            : ["Account Code", "Account Name", "Class", "Currency", "Opening Minor", "Period Debit Minor", "Period Credit Minor", "Closing Minor"];
          rows = tb.rows.map((r) => [
            r.account_code,
            r.account_name,
            r.account_class,
            r.currency_code,
            r.opening_base_minor,
            r.period_debit_base_minor,
            r.period_credit_base_minor,
            r.closing_base_minor,
          ]);
        } else if (query.report_type === "income_statement") {
          const pl = await computeIncomeStatement({
            aeId,
            ...(query.fiscal_period_id !== undefined ? { fiscalPeriodId: query.fiscal_period_id } : {}),
            ...(query.start_date !== undefined ? { startDate: query.start_date } : {}),
            ...(query.end_date !== undefined ? { endDate: query.end_date } : {}),
          });
          headers = isAr
            ? ["القسم", "رمز الحساب", "اسم الحساب", "المبلغ الأساسي"]
            : ["Section", "Account Code", "Account Name", "Amount Base Minor"];
          rows = [
            ...pl.revenue_accounts.map((r) => [
              isAr ? "الإيرادات" : "Revenue",
              String(r["account_code"]),
              String(r["account_name"]),
              String(r["amount_base_minor"]),
            ]),
            ...pl.expense_accounts.map((r) => [
              isAr ? "المصروفات" : "Expense",
              String(r["account_code"]),
              String(r["account_name"]),
              String(r["amount_base_minor"]),
            ]),
            ...pl.unclassified_accounts.map((r) => [
              isAr ? "غير مصنف" : "Unclassified",
              String(r["account_code"]),
              String(r["account_name"]),
              String(r["amount_base_minor"]),
            ]),
            [isAr ? "صافي الربح/الخسارة" : "Net Income", "", "", pl.net_income_minor],
          ];
        } else if (query.report_type === "balance_sheet") {
          const bs = await computeBalanceSheet({
            aeId,
            ...(query.as_of_date !== undefined ? { asOfDate: query.as_of_date } : {}),
            ...(query.fiscal_period_id !== undefined ? { fiscalPeriodId: query.fiscal_period_id } : {}),
          });
          headers = isAr
            ? ["القسم", "رمز الحساب", "اسم الحساب", "المبلغ الأساسي"]
            : ["Section", "Account Code", "Account Name", "Amount Base Minor"];
          rows = [
            ...bs.assets.map((r) => [isAr ? "الأصول" : "Assets", String(r["account_code"]), String(r["account_name"]), String(r["amount_base_minor"])]),
            ...bs.liabilities.map((r) => [isAr ? "الالتزامات" : "Liabilities", String(r["account_code"]), String(r["account_name"]), String(r["amount_base_minor"])]),
            ...bs.equity.map((r) => [isAr ? "حقوق الملكية" : "Equity", String(r["account_code"]), String(r["account_name"]), String(r["amount_base_minor"])]),
            [isAr ? "أرباح الفترة غير المقفلة" : "Unclosed Current Earnings", "", "", bs.current_period_unclosed_earnings_minor],
            [isAr ? "إجمالي الأصول" : "Total Assets", "", "", bs.total_assets_minor],
            [isAr ? "إجمالي الالتزامات وحقوق الملكية" : "Total Liabilities & Equity", "", "", bs.total_liabilities_and_equity_minor],
          ];
        } else if (query.report_type === "general_ledger") {
          const gl = await computeGeneralLedger({
            aeId,
            ...(query.account_id !== undefined ? { accountId: query.account_id } : {}),
            ...(query.start_date !== undefined ? { startDate: query.start_date } : {}),
            ...(query.end_date !== undefined ? { endDate: query.end_date } : {}),
          });
          headers = isAr
            ? ["التاريخ", "رقم القيد", "الحساب", "البيان", "مدين", "دائن", "الرصيد التراكمي"]
            : ["Date", "JE Number", "Account", "Description", "Debit Minor", "Credit Minor", "Running Balance Minor"];
          rows = gl.lines.map((l) => [
            l.entry_date,
            l.je_document_number,
            `${l.account_code} - ${l.account_name}`,
            `${l.je_description}${l.memo ? ` | ${l.memo}` : ""}`,
            l.debit_base_minor,
            l.credit_base_minor,
            l.running_balance_base_minor,
          ]);
        } else {
          const cf = await computeCashFlowStatement({
            aeId,
            ...(query.start_date !== undefined ? { startDate: query.start_date } : {}),
            ...(query.end_date !== undefined ? { endDate: query.end_date } : {}),
            ...(query.fiscal_period_id !== undefined ? { fiscalPeriodId: query.fiscal_period_id } : {}),
          });
          headers = isAr
            ? ["التاريخ", "رقم القيد", "التصنيف", "البيان", "المبلغ الأساسي"]
            : ["Date", "JE Number", "Category", "Description", "Amount Base Minor"];
          rows = [
            ...cf.lines.map((l) => [
              String(l["entry_date"]),
              String(l["document_number"]),
              String(l["category"]),
              String(l["description"]),
              String(l["amount_base_minor"]),
            ]),
            [isAr ? "الرصيد الافتتاحي" : "Opening Cash", "", "", "", cf.opening_cash_minor],
            [isAr ? "الرصيد الختامي" : "Closing Cash", "", "", "", cf.closing_cash_minor],
          ];
        }

        const csvContent = buildSafeCsv(headers, rows);
        await withTenantAppTransaction(runner, aeId, async (tx) => {
          await appendAuditLog(tx, ctx, {
            action: "export.csv",
            table: "audit_logs",
            entityId: aeId,
            documentNumber: `CSV-${query.report_type.toUpperCase()}`,
            summary: `Exported safe CSV report '${query.report_type}' (${rows.length} rows, locale=${query.locale})`,
            requestId,
          });
        });

        return {
          filename: `mizan-${query.report_type}-${query.locale}.csv`,
          csvContent,
          rowCount: rows.length,
        };
      } catch (err) {
        mapBatch3PgError(err);
      }
    },
  };
}
