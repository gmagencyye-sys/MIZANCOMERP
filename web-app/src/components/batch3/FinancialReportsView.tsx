import React, { useMemo, useState } from "react";
import { AlertTriangle, BarChart3, CheckCircle2, Download, RefreshCw } from "lucide-react";
import type { LocaleCode } from "../../domain/i18n";
import { triggerCsvDownload } from "../../domain/csvSanitizer";
import type { ActiveTenantContext } from "../../domain/onlineOnlyGuard";
import type {
  Batch3BalanceSheetReport,
  Batch3CashFlowReport,
  Batch3ExtendedTrialBalanceReport,
  Batch3GeneralLedgerReport,
  Batch3IncomeStatementReport,
  EntityContextData,
  MizanWebApiClient,
} from "../../api/mizanApiClient";
import {
  Batch3FeedbackBanner,
  formatApiError,
  formatMoneySafe,
  hasPerm,
  resolveDefaultPeriodDate,
  type Batch3Feedback,
} from "./Batch3Shared";

type ReportTab = "trial_balance" | "income_statement" | "balance_sheet" | "general_ledger" | "cash_flow";

interface FinancialReportsViewProps {
  readonly locale: LocaleCode;
  readonly isOnline: boolean;
  readonly tenantContext: ActiveTenantContext;
  readonly entityContext: EntityContextData | null;
  readonly apiClient: MizanWebApiClient;
}

export const FinancialReportsView: React.FC<FinancialReportsViewProps> = ({
  locale,
  isOnline,
  tenantContext,
  entityContext,
  apiClient,
}) => {
  const [reportTab, setReportTab] = useState<ReportTab>("trial_balance");
  const [feedback, setFeedback] = useState<Batch3Feedback | null>(null);
  const [loading, setLoading] = useState(false);

  const aeId = tenantContext.accountingEntityId.trim();
  const baseCurrency = entityContext?.base_currency?.code ?? tenantContext.currencyCode ?? "";
  const baseScale = entityContext?.base_currency?.minor_unit_scale ?? tenantContext.currencyScale ?? 2;
  const periods = entityContext?.fiscal_periods ?? [];
  const defaultPeriod = periods.find((p) => p.id === tenantContext.fiscalPeriodId) ?? periods[0];

  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [asOfDate, setAsOfDate] = useState("");
  const [accountId, setAccountId] = useState("");

  const [tb, setTb] = useState<Batch3ExtendedTrialBalanceReport | null>(null);
  const [isRep, setIsRep] = useState<Batch3IncomeStatementReport | null>(null);
  const [bs, setBs] = useState<Batch3BalanceSheetReport | null>(null);
  const [gl, setGl] = useState<Batch3GeneralLedgerReport | null>(null);
  const [cf, setCf] = useState<Batch3CashFlowReport | null>(null);

  const effStart = startDate || defaultPeriod?.start_date || resolveDefaultPeriodDate(entityContext, defaultPeriod?.id ?? "");
  const effEnd = endDate || defaultPeriod?.end_date || resolveDefaultPeriodDate(entityContext, defaultPeriod?.id ?? "");
  const effAsOf = asOfDate || defaultPeriod?.end_date || resolveDefaultPeriodDate(entityContext, defaultPeriod?.id ?? "");
  const postableAccounts = useMemo(
    () => (entityContext?.ledger_accounts ?? []).filter((a) => a.is_postable),
    [entityContext]
  );
  const effAccountId = accountId || postableAccounts[0]?.id || "";

  const loadReport = async (tab: ReportTab) => {
    if (!aeId || !isOnline) return;
    setLoading(true);
    setFeedback(null);
    try {
      if (tab === "trial_balance") {
        const res = await apiClient.getExtendedTrialBalance(aeId, { startDate: effStart, endDate: effEnd });
        if (res.ok && res.data) setTb(res.data);
        else setFeedback({ kind: "error", text: formatApiError(res, locale) });
      } else if (tab === "income_statement") {
        const res = await apiClient.getIncomeStatement(aeId, { startDate: effStart, endDate: effEnd });
        if (res.ok && res.data) setIsRep(res.data);
        else setFeedback({ kind: "error", text: formatApiError(res, locale) });
      } else if (tab === "balance_sheet") {
        const res = await apiClient.getBalanceSheet(aeId, { asOfDate: effAsOf });
        if (res.ok && res.data) setBs(res.data);
        else setFeedback({ kind: "error", text: formatApiError(res, locale) });
      } else if (tab === "general_ledger") {
        const res = await apiClient.getGeneralLedgerStatement(aeId, {
          accountId: effAccountId,
          startDate: effStart,
          endDate: effEnd,
        });
        if (res.ok && res.data) setGl(res.data);
        else setFeedback({ kind: "error", text: formatApiError(res, locale) });
      } else if (tab === "cash_flow") {
        const res = await apiClient.getCashFlowStatement(aeId, { startDate: effStart, endDate: effEnd });
        if (res.ok && res.data) setCf(res.data);
        else setFeedback({ kind: "error", text: formatApiError(res, locale) });
      }
    } finally {
      setLoading(false);
    }
  };

  const handleExportCsv = async () => {
    if (!aeId || !isOnline) return;
    setLoading(true);
    setFeedback(null);
    try {
      const res = await apiClient.exportFinancialReportCsv(aeId, {
        report_type: reportTab,
        locale,
        ...(reportTab === "balance_sheet"
          ? { as_of_date: effAsOf }
          : { start_date: effStart, end_date: effEnd }),
        ...(reportTab === "general_ledger" && effAccountId ? { account_id: effAccountId } : {}),
      });
      if (res.ok && res.data) {
        triggerCsvDownload(res.data.filename, res.data.csv_content);
        setFeedback({
          kind: "success",
          text: `${res.data.filename} (${res.data.row_count} rows) exported safely with UTF-8 BOM & OWASP CWE-1236 neutralization`,
        });
      } else {
        setFeedback({ kind: "error", text: formatApiError(res, locale) });
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-[#155E59]" />
            <span>{locale === "ar" ? "التقارير المالية الأساسية وتصدير CSV (M52 / M58)" : "Core Financial Statements & Safe CSV (M52 / M58)"}</span>
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
            {locale === "ar"
              ? "ميزان المراجعة الموسّع، قائمة الدخل، الميزانية العمومية، كشف الأستاذ العام، والتدفقات النقدية."
              : "Extended Trial Balance, Income Statement, Balance Sheet, General Ledger Statement, and Cash Flow Statement."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ["trial_balance", locale === "ar" ? "ميزان المراجعة" : "Extended TB"],
              ["income_statement", locale === "ar" ? "قائمة الدخل" : "Income Stmt"],
              ["balance_sheet", locale === "ar" ? "الميزانية" : "Balance Sheet"],
              ["general_ledger", locale === "ar" ? "الأستاذ العام" : "GL Statement"],
              ["cash_flow", locale === "ar" ? "التدفقات النقدية" : "Cash Flow"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              data-testid={`report-tab-${id}`}
              onClick={() => setReportTab(id)}
              className={`px-2.5 py-1.5 rounded text-xs font-semibold ${
                reportTab === id
                  ? "bg-[#155E59] text-white"
                  : "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <Batch3FeedbackBanner feedback={feedback} />

      {/* Filter Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-wrap items-center gap-3">
        {reportTab === "balance_sheet" ? (
          <input
            type="date"
            data-testid="report-asof-date"
            value={effAsOf}
            onChange={(e) => setAsOfDate(e.target.value)}
            className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        ) : (
          <>
            <input
              type="date"
              data-testid="report-start-date"
              value={effStart}
              onChange={(e) => setStartDate(e.target.value)}
              className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <input
              type="date"
              data-testid="report-end-date"
              value={effEnd}
              onChange={(e) => setEndDate(e.target.value)}
              className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </>
        )}

        {reportTab === "general_ledger" && (
          <select
            data-testid="report-gl-account-select"
            value={effAccountId}
            onChange={(e) => setAccountId(e.target.value)}
            className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          >
            {postableAccounts.map((a) => (
              <option key={a.id} value={a.id}>{a.code} - {a.name}</option>
            ))}
          </select>
        )}

        <button
          type="button"
          data-testid="run-report-btn"
          disabled={!isOnline || loading}
          onClick={() => void loadReport(reportTab)}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-[#155E59] text-white text-xs font-semibold disabled:opacity-40"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>{locale === "ar" ? "تشغيل التقرير" : "Generate Report"}</span>
        </button>

        {hasPerm(tenantContext, "export.csv") && (
          <button
            type="button"
            data-testid="export-report-csv-btn"
            disabled={!isOnline || loading}
            onClick={() => void handleExportCsv()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 text-xs font-semibold disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{locale === "ar" ? "تصدير CSV آمن" : "Audited Safe CSV"}</span>
          </button>
        )}
      </div>

      {/* Report Tables */}
      {reportTab === "trial_balance" && tb && (
        <section data-testid="report-tb-section" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold">Extended Trial Balance ({tb.base_currency_code})</span>
            <span
              data-testid="report-tb-balance-status"
              className={`font-semibold ${tb.is_balanced ? "text-emerald-600" : "text-rose-600"}`}
            >
              {tb.is_balanced ? "BALANCED" : "UNBALANCED"}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                  <th className="py-2 px-2 text-start">Code</th>
                  <th className="py-2 px-2 text-start">Account</th>
                  <th className="py-2 px-2 text-end">Open Dr</th>
                  <th className="py-2 px-2 text-end">Open Cr</th>
                  <th className="py-2 px-2 text-end">Mov Dr</th>
                  <th className="py-2 px-2 text-end">Mov Cr</th>
                  <th className="py-2 px-2 text-end">Close Dr</th>
                  <th className="py-2 px-2 text-end">Close Cr</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {tb.rows.map((r) => {
                  const openSigned = BigInt(r.opening_base_minor ?? "0");
                  const closeSigned = BigInt(r.closing_base_minor ?? "0");
                  const openDr = r.opening_debit_minor ?? (openSigned > 0n ? openSigned.toString() : "0");
                  const openCr = r.opening_credit_minor ?? (openSigned < 0n ? (-openSigned).toString() : "0");
                  const movDr = r.movement_debit_minor ?? r.period_debit_base_minor ?? "0";
                  const movCr = r.movement_credit_minor ?? r.period_credit_base_minor ?? "0";
                  const closeDr = r.closing_debit_minor ?? (closeSigned > 0n ? closeSigned.toString() : "0");
                  const closeCr = r.closing_credit_minor ?? (closeSigned < 0n ? (-closeSigned).toString() : "0");
                  return (
                    <tr key={r.account_id}>
                      <td className="py-1.5 px-2 font-mono-tabular">{r.account_code}</td>
                      <td className="py-1.5 px-2">{r.account_name}</td>
                      <td className="py-1.5 px-2 text-end font-mono-tabular">{openDr}</td>
                      <td className="py-1.5 px-2 text-end font-mono-tabular">{openCr}</td>
                      <td className="py-1.5 px-2 text-end font-mono-tabular">{movDr}</td>
                      <td className="py-1.5 px-2 text-end font-mono-tabular">{movCr}</td>
                      <td className="py-1.5 px-2 text-end font-mono-tabular font-semibold">{closeDr}</td>
                      <td className="py-1.5 px-2 text-end font-mono-tabular font-semibold">{closeCr}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {reportTab === "income_statement" && isRep && (
        <section data-testid="report-is-section" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 text-xs">
          {isRep.unclassified_accounts.length > 0 && (
            <div className="p-3 rounded bg-amber-50 border border-amber-200 text-amber-900 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Unclassified accounts detected: {isRep.unclassified_accounts.length}</span>
            </div>
          )}
          <div className="grid grid-cols-3 gap-4">
            <div className="p-3 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-500">Total Revenue</div>
              <div className="font-mono-tabular font-bold text-sm">{formatMoneySafe(isRep.total_revenue_minor, baseScale, baseCurrency)}</div>
            </div>
            <div className="p-3 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-500">Total Expense</div>
              <div className="font-mono-tabular font-bold text-sm">{formatMoneySafe(isRep.total_expense_minor, baseScale, baseCurrency)}</div>
            </div>
            <div className="p-3 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-500">Net Income</div>
              <div className="font-mono-tabular font-bold text-sm">{formatMoneySafe(isRep.net_income_minor, baseScale, baseCurrency)}</div>
            </div>
          </div>
        </section>
      )}

      {reportTab === "balance_sheet" && bs && (
        <section data-testid="report-bs-section" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold">Balance Sheet as of {bs.as_of_date}</span>
            <span className="inline-flex items-center gap-1 font-semibold text-emerald-600">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span data-testid="report-bs-balance-status">{bs.is_balanced ? "Assets = Liabilities + Equity + Current P&L" : "UNBALANCED"}</span>
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-500">Total Assets</div>
              <div className="font-mono-tabular font-bold">{formatMoneySafe(bs.total_assets_minor, baseScale, baseCurrency)}</div>
            </div>
            <div className="p-3 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-500">Total Liabilities</div>
              <div className="font-mono-tabular font-bold">{formatMoneySafe(bs.total_liabilities_minor, baseScale, baseCurrency)}</div>
            </div>
            <div className="p-3 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-500">Current P&amp;L</div>
              <div className="font-mono-tabular font-bold">
                {formatMoneySafe(bs.current_period_earnings_minor ?? bs.current_period_unclosed_earnings_minor ?? "0", baseScale, baseCurrency)}
              </div>
            </div>
            <div className="p-3 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-500">Equity + P&amp;L</div>
              <div className="font-mono-tabular font-bold">
                {formatMoneySafe(bs.total_equity_including_current_pl_minor ?? bs.total_equity_minor ?? "0", baseScale, baseCurrency)}
              </div>
            </div>
          </div>
        </section>
      )}

      {reportTab === "general_ledger" && gl && (
        <section data-testid="report-gl-section" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3 text-xs">
          <div className="flex justify-between font-mono-tabular">
            <span>Opening: {formatMoneySafe(gl.opening_balance_minor ?? gl.opening_balance_base_minor ?? "0", baseScale, baseCurrency)}</span>
            <span>Closing: {formatMoneySafe(gl.closing_balance_minor ?? gl.closing_balance_base_minor ?? "0", baseScale, baseCurrency)}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                  <th className="py-1.5 px-2 text-start">Date</th>
                  <th className="py-1.5 px-2 text-start">JE #</th>
                  <th className="py-1.5 px-2 text-start">Memo</th>
                  <th className="py-1.5 px-2 text-end">Debit</th>
                  <th className="py-1.5 px-2 text-end">Credit</th>
                  <th className="py-1.5 px-2 text-end">Running Bal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {gl.lines.map((l, idx) => (
                  <tr key={idx}>
                    <td className="py-1.5 px-2 font-mono-tabular">{l.entry_date}</td>
                    <td className="py-1.5 px-2 font-mono-tabular">{l.document_number ?? l.je_document_number ?? "—"}</td>
                    <td className="py-1.5 px-2">{l.memo}</td>
                    <td className="py-1.5 px-2 text-end font-mono-tabular">{l.debit_minor ?? l.debit_base_minor ?? "0"}</td>
                    <td className="py-1.5 px-2 text-end font-mono-tabular">{l.credit_minor ?? l.credit_base_minor ?? "0"}</td>
                    <td className="py-1.5 px-2 text-end font-mono-tabular font-semibold">{l.running_balance_minor ?? l.running_balance_base_minor ?? "0"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {reportTab === "cash_flow" && cf && (
        <section data-testid="report-cf-section" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">
              Cash Flow Statement (Internal transfers excluded: {cf.internal_transfers_excluded_count})
            </span>
            <span
              data-testid="report-cf-reconciled-status"
              className={`font-semibold ${cf.is_reconciled_to_gl ? "text-emerald-600" : "text-rose-600"}`}
            >
              {cf.is_reconciled_to_gl ? "RECONCILED TO GL CASH" : "VARIANCE DETECTED"}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
            <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-500">Opening Cash</div>
              <div className="font-mono-tabular font-bold">{formatMoneySafe(cf.opening_cash_minor, baseScale, baseCurrency)}</div>
            </div>
            <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-500">Operating</div>
              <div className="font-mono-tabular font-bold">
                {formatMoneySafe(cf.operating_cash_minor ?? cf.operating_cash_flow_minor ?? "0", baseScale, baseCurrency)}
              </div>
            </div>
            <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-500">Investing</div>
              <div className="font-mono-tabular font-bold">
                {formatMoneySafe(cf.investing_cash_minor ?? cf.investing_cash_flow_minor ?? "0", baseScale, baseCurrency)}
              </div>
            </div>
            <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-500">Financing</div>
              <div className="font-mono-tabular font-bold">
                {formatMoneySafe(cf.financing_cash_minor ?? cf.financing_cash_flow_minor ?? "0", baseScale, baseCurrency)}
              </div>
            </div>
            <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-500">Closing Cash</div>
              <div className="font-mono-tabular font-bold">{formatMoneySafe(cf.closing_cash_minor, baseScale, baseCurrency)}</div>
            </div>
            <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-500">GL Cash Bal</div>
              <div className="font-mono-tabular font-bold">{formatMoneySafe(cf.closing_gl_cash_balance_minor, baseScale, baseCurrency)}</div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
