import React, { useMemo, useState } from "react";
import { Download, Plus, Printer, Send, Trash2 } from "lucide-react";
import type { Dictionary, LocaleCode } from "../domain/i18n";
import {
  formatMinorBigInt,
  validateBalancedJournalLines,
  type DraftJournalLine,
} from "../domain/monetary";
import { buildSafeCsv, triggerCsvDownload } from "../domain/csvSanitizer";
import type { TrialBalanceRow } from "../api/mizanApiClient";
import type { ActiveTenantContext } from "../domain/onlineOnlyGuard";

interface JournalLedgerViewProps {
  readonly locale: LocaleCode;
  readonly dict: Dictionary;
  readonly isOnline: boolean;
  readonly tenantContext: ActiveTenantContext;
  readonly trialBalanceRows: readonly TrialBalanceRow[];
  readonly onPostJournal: (payload: Record<string, unknown>) => Promise<string>;
}

export const JournalLedgerView: React.FC<JournalLedgerViewProps> = ({
  locale,
  dict,
  isOnline,
  tenantContext,
  trialBalanceRows,
  onPostJournal,
}) => {
  const [entryDate, setEntryDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [journalId, setJournalId] = useState("");
  const [description, setDescription] = useState("");
  const [lines, setLines] = useState<DraftJournalLine[]>([
    { account_id: "", debit_minor: "0", credit_minor: "0", description: "" },
    { account_id: "", debit_minor: "0", credit_minor: "0", description: "" },
  ]);
  const [submitMessage, setSubmitMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const summary = useMemo(() => validateBalancedJournalLines(lines), [lines]);

  const updateLine = (idx: number, patch: Partial<DraftJournalLine>) => {
    setLines((prev) => prev.map((line, i) => (i === idx ? { ...line, ...patch } : line)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || !summary.isBalanced) return;
    if (!tenantContext.currencyCode || tenantContext.currencyScale === null) {
      setSubmitMessage("ENTITY_BASE_CURRENCY_REQUIRED: Sync /context before posting.");
      return;
    }
    setSubmitting(true);
    try {
      const result = await onPostJournal({
        journal_id: journalId.trim(),
        fiscal_period_id: tenantContext.fiscalPeriodId.trim(),
        entry_date: entryDate,
        currency_code: tenantContext.currencyCode,
        exchange_rate: "1",
        description: description.trim(),
        lines: lines.map((l) => ({
          account_id: l.account_id.trim(),
          debit_minor: l.debit_minor.trim() || "0",
          credit_minor: l.credit_minor.trim() || "0",
          description: l.description?.trim() || undefined,
        })),
      });
      setSubmitMessage(result);
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportTrialBalanceCsv = () => {
    const headers = [
      "Account Code",
      "Account Name",
      "Normal Side",
      "Total Debit (Minor)",
      "Total Credit (Minor)",
      "Net (Minor)",
    ];
    const rows = trialBalanceRows.map((r) => [
      r.account_code,
      r.account_name,
      r.normal_side,
      r.total_debit_minor,
      r.total_credit_minor,
      r.net_minor,
    ]);
    triggerCsvDownload("mizan-trial-balance.csv", buildSafeCsv(headers, rows));
  };

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
          {dict.journalHeading}
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          {dict.journalSubtitle}
        </p>
      </div>

      {/* Double-Entry Journal Composer */}
      <form
        onSubmit={handleSubmit}
        className="no-print bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4"
      >
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {locale === "ar" ? "معرّف اليومية (Journal UUID)" : "Journal UUID"}
            </label>
            <input
              type="text"
              dir="ltr"
              required
              value={journalId}
              onChange={(e) => setJournalId(e.target.value)}
              placeholder="00000000-0000-4000-8000-000000000010"
              className="w-full px-3 py-2 text-xs font-mono-tabular rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {locale === "ar" ? "تاريخ القيد" : "Entry Date"}
            </label>
            <input
              type="date"
              dir="ltr"
              required
              value={entryDate}
              onChange={(e) => setEntryDate(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono-tabular rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {locale === "ar" ? "البيان / الوصف" : "Description"}
            </label>
            <input
              type="text"
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={
                locale === "ar"
                  ? "تسوية قيد تشغيلي معتمد"
                  : "Authorized operational ledger entry"
              }
              className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                <th className="py-2 px-3 text-start">
                  {locale === "ar" ? "معرّف الحساب (UUID)" : "Account UUID"}
                </th>
                <th className="py-2 px-3 text-start">
                  {locale === "ar" ? "البيان" : "Memo"}
                </th>
                <th className="py-2 px-3 text-end w-40">
                  {locale === "ar" ? "مدين (وحدة صغرى)" : "Debit (Minor)"}
                </th>
                <th className="py-2 px-3 text-end w-40">
                  {locale === "ar" ? "دائن (وحدة صغرى)" : "Credit (Minor)"}
                </th>
                <th className="py-2 px-2 w-10" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {lines.map((line, idx) => (
                <tr key={idx}>
                  <td className="p-2">
                    <input
                      type="text"
                      dir="ltr"
                      value={line.account_id}
                      onChange={(e) => updateLine(idx, { account_id: e.target.value })}
                      placeholder="UUID"
                      className="w-full px-2 py-1.5 font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </td>
                  <td className="p-2">
                    <input
                      type="text"
                      value={line.description ?? ""}
                      onChange={(e) => updateLine(idx, { description: e.target.value })}
                      className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </td>
                  <td className="p-2">
                    <input
                      type="text"
                      dir="ltr"
                      inputMode="numeric"
                      value={line.debit_minor}
                      onChange={(e) => updateLine(idx, { debit_minor: e.target.value })}
                      className="w-full px-2 py-1.5 text-end font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </td>
                  <td className="p-2">
                    <input
                      type="text"
                      dir="ltr"
                      inputMode="numeric"
                      value={line.credit_minor}
                      onChange={(e) => updateLine(idx, { credit_minor: e.target.value })}
                      className="w-full px-2 py-1.5 text-end font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </td>
                  <td className="p-2 text-center">
                    {lines.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1 text-slate-400 hover:text-rose-600"
                        aria-label="Remove line"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
          <div className="flex flex-wrap items-center gap-4 text-xs font-mono-tabular">
            <button
              type="button"
              onClick={() =>
                setLines((prev) => [
                  ...prev,
                  { account_id: "", debit_minor: "0", credit_minor: "0", description: "" },
                ])
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 font-sans font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{dict.addLineBtn}</span>
            </button>

            <span>
              DR:{" "}
              {tenantContext.currencyScale !== null && tenantContext.currencyCode
                ? formatMinorBigInt(
                    summary.totalDebitMinor,
                    tenantContext.currencyScale,
                    tenantContext.currencyCode
                  )
                : `${summary.totalDebitMinor.toString()} minor`}
            </span>
            <span>
              CR:{" "}
              {tenantContext.currencyScale !== null && tenantContext.currencyCode
                ? formatMinorBigInt(
                    summary.totalCreditMinor,
                    tenantContext.currencyScale,
                    tenantContext.currencyCode
                  )
                : `${summary.totalCreditMinor.toString()} minor`}
            </span>
            <span
              className={`font-sans font-semibold ${
                summary.isBalanced
                  ? "text-emerald-700 dark:text-emerald-400"
                  : "text-amber-700 dark:text-amber-400"
              }`}
            >
              {summary.isBalanced ? dict.balancedLabel : dict.unbalancedLabel}
            </span>
          </div>

          <button
            type="submit"
            disabled={!isOnline || !summary.isBalanced || submitting}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#155E59] hover:bg-[#0F4C48] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{dict.postJournalBtn}</span>
          </button>
        </div>

        {submitMessage && (
          <div className="p-3 rounded-md bg-slate-100 dark:bg-slate-800 text-xs font-mono-tabular text-slate-800 dark:text-slate-200">
            {submitMessage}
          </div>
        )}
      </form>

      {/* Live Trial Balance Table */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            {dict.trialBalanceHeading}
          </h2>
          <div className="no-print flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportTrialBalanceCsv}
              disabled={trialBalanceRows.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{dict.exportCsvBtn}</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>{dict.printBtn}</span>
            </button>
          </div>
        </div>

        {trialBalanceRows.length === 0 ? (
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
                    {locale === "ar" ? "الرمز" : "Code"}
                  </th>
                  <th className="py-2.5 px-4 text-start">
                    {locale === "ar" ? "الحساب" : "Account"}
                  </th>
                  <th className="py-2.5 px-4 text-end">
                    {locale === "ar" ? "إجمالي مدين" : "Total Debit"}
                  </th>
                  <th className="py-2.5 px-4 text-end">
                    {locale === "ar" ? "إجمالي دائن" : "Total Credit"}
                  </th>
                  <th className="py-2.5 px-4 text-end">
                    {locale === "ar" ? "الصافي" : "Net Balance"}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {trialBalanceRows.map((row) => (
                  <tr key={row.account_id}>
                    <td className="py-2.5 px-4 font-mono-tabular font-semibold">
                      {row.account_code}
                    </td>
                    <td className="py-2.5 px-4">{row.account_name}</td>
                    <td className="py-2.5 px-4 text-end font-mono-tabular">
                      {tenantContext.currencyScale !== null
                        ? formatMinorBigInt(row.total_debit_minor, tenantContext.currencyScale)
                        : row.total_debit_minor}
                    </td>
                    <td className="py-2.5 px-4 text-end font-mono-tabular">
                      {tenantContext.currencyScale !== null
                        ? formatMinorBigInt(row.total_credit_minor, tenantContext.currencyScale)
                        : row.total_credit_minor}
                    </td>
                    <td className="py-2.5 px-4 text-end font-mono-tabular font-semibold">
                      {tenantContext.currencyScale !== null && tenantContext.currencyCode
                        ? formatMinorBigInt(
                            row.net_minor,
                            tenantContext.currencyScale,
                            tenantContext.currencyCode
                          )
                        : `${row.net_minor} minor`}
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
