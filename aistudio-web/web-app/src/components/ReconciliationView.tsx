import React, { useState } from "react";
import { AlertTriangle, CheckCircle2, Download, Printer, RefreshCw } from "lucide-react";
import type { Dictionary, LocaleCode } from "../domain/i18n";
import { formatMinorBigInt } from "../domain/monetary";
import { buildSafeCsv, triggerCsvDownload } from "../domain/csvSanitizer";
import type { SubledgerReconciliationReport } from "../api/mizanApiClient";
import type { ActiveTenantContext } from "../domain/onlineOnlyGuard";

interface ReconciliationViewProps {
  readonly locale: LocaleCode;
  readonly dict: Dictionary;
  readonly isOnline: boolean;
  readonly tenantContext: ActiveTenantContext;
  readonly report: SubledgerReconciliationReport | null;
  readonly onRunReconciliation: (strict: boolean) => Promise<void>;
}

export const ReconciliationView: React.FC<ReconciliationViewProps> = ({
  locale,
  dict,
  isOnline,
  tenantContext,
  report,
  onRunReconciliation,
}) => {
  const [strictMode, setStrictMode] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleRun = async () => {
    setLoading(true);
    try {
      await onRunReconciliation(strictMode);
    } finally {
      setLoading(false);
    }
  };

  const handleExportCsv = () => {
    if (!report) return;
    const headers = [
      "Subledger",
      "Control Account Mapped",
      "Subledger Minor",
      "GL Minor",
      "Variance Minor",
      "Reconciled",
      "Fail-Closed Reason",
    ];
    const rows = report.rows.map((r) => [
      r.subledger_code,
      String(r.control_account_mapped),
      r.subledger_minor,
      r.gl_minor,
      r.variance_minor,
      String(r.reconciled),
      r.fail_closed_reason ?? "",
    ]);
    triggerCsvDownload("mizan-subledger-reconciliation.csv", buildSafeCsv(headers, rows));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
            {dict.reconciliationHeading}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            {dict.reconciliationSubtitle}
          </p>
        </div>

        <div className="no-print flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!report}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{dict.exportCsvBtn}</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>{dict.printBtn}</span>
          </button>
          <button
            type="button"
            data-testid="recon-refresh-btn"
            onClick={handleRun}
            disabled={!isOnline || loading}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#155E59] hover:bg-[#0F4C48] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>{dict.refreshReconciliationBtn}</span>
          </button>
        </div>
      </div>

      <div className="no-print bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex items-center justify-between gap-4">
        <label className="inline-flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={strictMode}
            onChange={(e) => setStrictMode(e.target.checked)}
            className="rounded border-slate-300 text-[#155E59] focus:ring-[#155E59]"
          />
          <span>{dict.strictModeLabel}</span>
        </label>

        {report && (
          <div data-testid="recon-overall-status" className="flex items-center gap-2 text-xs font-mono-tabular font-semibold">
            {report.overall_status === "RECONCILED" ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span className="text-emerald-700 dark:text-emerald-400">RECONCILED</span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-4 h-4 text-rose-600" />
                <span className="text-rose-700 dark:text-rose-400">
                  UNRECONCILED_FAIL_CLOSED
                </span>
              </>
            )}
          </div>
        )}
      </div>

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        {!report ? (
          <div className="p-8 text-center">
            <div className="text-sm font-semibold text-slate-800 dark:text-slate-200">
              {dict.noDataEmptyTitle}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {dict.noDataEmptyBody}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                  <th className="py-2.5 px-4 text-start">
                    {locale === "ar" ? "الأستاذ المساعد" : "Subledger"}
                  </th>
                  <th className="py-2.5 px-4 text-start">
                    {locale === "ar" ? "ربط حساب الرقابة" : "Control Account"}
                  </th>
                  <th className="py-2.5 px-4 text-end">
                    {locale === "ar" ? "رصيد الأستاذ المساعد" : "Subledger Balance"}
                  </th>
                  <th className="py-2.5 px-4 text-end">
                    {locale === "ar" ? "رصيد الأستاذ العام" : "GL Control Balance"}
                  </th>
                  <th className="py-2.5 px-4 text-end">
                    {locale === "ar" ? "الفرق (Variance)" : "Variance"}
                  </th>
                  <th className="py-2.5 px-4 text-start">
                    {locale === "ar" ? "الحالة / سبب الإغلاق" : "Status / Fail-Closed Reason"}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {report.rows.map((row) => (
                  <tr key={row.subledger_code} data-testid={`recon-row-${row.subledger_code}`}>
                    <td className="py-2.5 px-4 font-mono-tabular font-semibold">
                      {row.subledger_code}
                    </td>
                    <td className="py-2.5 px-4 font-mono-tabular">
                      {row.control_account_mapped
                        ? locale === "ar"
                          ? "مربوط"
                          : "Mapped"
                        : locale === "ar"
                          ? "غير مربوط"
                          : "Unmapped"}
                    </td>
                    <td className="py-2.5 px-4 text-end font-mono-tabular">
                      {tenantContext.currencyScale !== null
                        ? formatMinorBigInt(row.subledger_minor, tenantContext.currencyScale)
                        : row.subledger_minor}
                    </td>
                    <td className="py-2.5 px-4 text-end font-mono-tabular">
                      {tenantContext.currencyScale !== null
                        ? formatMinorBigInt(row.gl_minor, tenantContext.currencyScale)
                        : row.gl_minor}
                    </td>
                    <td
                      className={`py-2.5 px-4 text-end font-mono-tabular font-semibold ${
                        row.variance_minor === "0"
                          ? "text-emerald-700 dark:text-emerald-400"
                          : "text-rose-700 dark:text-rose-400"
                      }`}
                    >
                      {tenantContext.currencyScale !== null && tenantContext.currencyCode
                        ? formatMinorBigInt(
                            row.variance_minor,
                            tenantContext.currencyScale,
                            tenantContext.currencyCode
                          )
                        : `${row.variance_minor} minor`}
                    </td>
                    <td className="py-2.5 px-4 font-mono-tabular text-slate-600 dark:text-slate-300">
                      {row.reconciled
                        ? "RECONCILED"
                        : row.fail_closed_reason ?? "UNRECONCILED_FAIL_CLOSED"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
