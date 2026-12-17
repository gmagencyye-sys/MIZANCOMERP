import React, { useState } from "react";
import { FileCheck2, Send } from "lucide-react";
import type { Dictionary, LocaleCode } from "../domain/i18n";
import { validatePureFinancialDebitNotePayload } from "../domain/monetary";
import type { ActiveTenantContext } from "../domain/onlineOnlyGuard";

interface DebitNoteViewProps {
  readonly locale: LocaleCode;
  readonly dict: Dictionary;
  readonly isOnline: boolean;
  readonly tenantContext: ActiveTenantContext;
  readonly onPostDebitNote: (payload: Record<string, unknown>) => Promise<string>;
}

export const DebitNoteView: React.FC<DebitNoteViewProps> = ({
  locale,
  dict,
  isOnline,
  tenantContext,
  onPostDebitNote,
}) => {
  const [partyLinkId, setPartyLinkId] = useState("");
  const [supplierInvoiceId, setSupplierInvoiceId] = useState("");
  const [apAccountId, setApAccountId] = useState("");
  const [offsetAccountId, setOffsetAccountId] = useState("");
  const [amountMinor, setAmountMinor] = useState("");
  const [issueDate, setIssueDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState("");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) return;

    if (!tenantContext.currencyCode) {
      setStatusMessage("ENTITY_BASE_CURRENCY_REQUIRED: Sync /context before posting.");
      return;
    }

    const raw = {
      party_link_id: partyLinkId,
      supplier_invoice_id: supplierInvoiceId || undefined,
      fiscal_period_id: tenantContext.fiscalPeriodId,
      issue_date: issueDate,
      currency_code: tenantContext.currencyCode,
      exchange_rate: "1",
      amount_minor: amountMinor,
      ap_account_id: apAccountId,
      offset_account_id: offsetAccountId,
      reason,
    };

    const validated = validatePureFinancialDebitNotePayload(raw);
    if (!validated.ok) {
      setStatusMessage(`422 Validation Error: ${validated.errors.join(", ")}`);
      return;
    }

    setSubmitting(true);
    try {
      const response = await onPostDebitNote(validated.payload as unknown as Record<string, unknown>);
      setStatusMessage(response);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
          {dict.debitNoteHeading}
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          {dict.debitNoteSubtitle}
        </p>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
        <div className="flex items-start gap-3 p-3 rounded-md bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300">
          <FileCheck2 className="w-4 h-4 text-[#155E59] shrink-0 mt-0.5" />
          <span>{dict.pureFinancialInvariantNote}</span>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {locale === "ar" ? "معرّف المورد (party_link_id UUID)" : "Supplier Party Link UUID"}
              </label>
              <input
                type="text"
                dir="ltr"
                required
                value={partyLinkId}
                onChange={(e) => setPartyLinkId(e.target.value)}
                placeholder="UUID"
                className="w-full px-3 py-2 text-xs font-mono-tabular rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {locale === "ar"
                  ? "معرّف فاتورة المورد (اختياري)"
                  : "Supplier Invoice UUID (Optional)"}
              </label>
              <input
                type="text"
                dir="ltr"
                value={supplierInvoiceId}
                onChange={(e) => setSupplierInvoiceId(e.target.value)}
                placeholder="UUID"
                className="w-full px-3 py-2 text-xs font-mono-tabular rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {locale === "ar" ? "تاريخ الإشعار" : "Issue Date"}
              </label>
              <input
                type="date"
                dir="ltr"
                required
                value={issueDate}
                onChange={(e) => setIssueDate(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono-tabular rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {locale === "ar" ? "حساب الذمم الدائنة (ap_account_id)" : "AP Control Account UUID"}
              </label>
              <input
                type="text"
                dir="ltr"
                required
                value={apAccountId}
                onChange={(e) => setApAccountId(e.target.value)}
                placeholder="UUID"
                className="w-full px-3 py-2 text-xs font-mono-tabular rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {locale === "ar"
                  ? "حساب التسوية المقابل (offset_account_id)"
                  : "Offset Account UUID"}
              </label>
              <input
                type="text"
                dir="ltr"
                required
                value={offsetAccountId}
                onChange={(e) => setOffsetAccountId(e.target.value)}
                placeholder="UUID"
                className="w-full px-3 py-2 text-xs font-mono-tabular rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {locale === "ar"
                  ? `المبلغ بالوحدات الصغرى (${tenantContext.currencyCode ?? "—"})`
                  : `Amount in Minor Units (${tenantContext.currencyCode ?? "—"})`}
              </label>
              <input
                type="text"
                dir="ltr"
                inputMode="numeric"
                required
                value={amountMinor}
                onChange={(e) => setAmountMinor(e.target.value)}
                placeholder="15000"
                className="w-full px-3 py-2 text-xs font-mono-tabular rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {locale === "ar" ? "سبب إشعار المدين المالي" : "Financial Adjustment Reason"}
            </label>
            <input
              type="text"
              required
              minLength={3}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                locale === "ar"
                  ? "خصم تجاري لاحق / تسوية فروقات أسعار بدون حركة مخزنية"
                  : "Post-invoice commercial rebate / price adjustment (no inventory movement)"
              }
              className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>

          <div className="flex items-center justify-end">
            <button
              type="submit"
              disabled={!isOnline || submitting}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#155E59] hover:bg-[#0F4C48] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{dict.postDebitNoteBtn}</span>
            </button>
          </div>
        </form>

        {statusMessage && (
          <div className="p-3 rounded-md bg-slate-100 dark:bg-slate-800 text-xs font-mono-tabular text-slate-800 dark:text-slate-200">
            {statusMessage}
          </div>
        )}
      </div>
    </div>
  );
};
