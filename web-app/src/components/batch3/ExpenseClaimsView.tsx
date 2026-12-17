import React, { useMemo, useState } from "react";
import { AlertTriangle, Plus, Receipt, RotateCcw, Trash2 } from "lucide-react";
import type { LocaleCode } from "../../domain/i18n";
import type { ActiveTenantContext } from "../../domain/onlineOnlyGuard";
import type {
  Batch3BankAccount,
  Batch3CashAccount,
  Batch3ExpenseClaim,
  EntityContextData,
  MizanWebApiClient,
} from "../../api/mizanApiClient";
import {
  Batch3FeedbackBanner,
  formatMoneySafe,
  hasPerm,
  resolveCurrencyScale,
  resolveDefaultPeriodDate,
  useBusyAction,
  type Batch3Feedback,
} from "./Batch3Shared";

interface ExpenseClaimsViewProps {
  readonly locale: LocaleCode;
  readonly isOnline: boolean;
  readonly tenantContext: ActiveTenantContext;
  readonly entityContext: EntityContextData | null;
  readonly apiClient: MizanWebApiClient;
  readonly expenses: readonly Batch3ExpenseClaim[];
  readonly cashAccounts: readonly Batch3CashAccount[];
  readonly bankAccounts: readonly Batch3BankAccount[];
  readonly onRefreshAll: () => Promise<void>;
}

interface DraftExpenseLine {
  expense_account_id: string;
  description: string;
  receipt_reference: string;
  amount_minor: string;
  tax_rate_id: string;
  tax_minor: string;
}

export const ExpenseClaimsView: React.FC<ExpenseClaimsViewProps> = ({
  locale,
  isOnline,
  tenantContext,
  entityContext,
  apiClient,
  expenses,
  cashAccounts,
  bankAccounts,
  onRefreshAll,
}) => {
  const [feedback, setFeedback] = useState<Batch3Feedback | null>(null);
  const { busy, runAction } = useBusyAction(setFeedback, onRefreshAll, locale);

  const aeId = tenantContext.accountingEntityId.trim();
  const baseCurrency = entityContext?.base_currency?.code ?? tenantContext.currencyCode ?? "";
  const openPeriods = useMemo(
    () => (entityContext?.fiscal_periods ?? []).filter((p) => p.status === "open"),
    [entityContext]
  );
  const defaultPeriodId = tenantContext.fiscalPeriodId || openPeriods[0]?.id || "";
  const defaultDate = resolveDefaultPeriodDate(entityContext, defaultPeriodId);

  const expenseAccounts = useMemo(
    () => (entityContext?.ledger_accounts ?? []).filter((a) => a.is_postable && a.account_class === "expense"),
    [entityContext]
  );
  const taxRates = entityContext?.tax_rates ?? [];
  const currencies = entityContext?.currencies ?? [];

  const [periodId, setPeriodId] = useState("");
  const [expenseDate, setExpenseDate] = useState("");
  const [payeeName, setPayeeName] = useState("");
  const [paySource, setPaySource] = useState<"cash" | "bank" | "payable">("payable");
  const [cashAccId, setCashAccId] = useState("");
  const [bankAccId, setBankAccId] = useState("");
  const [currencyCode, setCurrencyCode] = useState("");
  const [exchangeRate, setExchangeRate] = useState("1.000000");
  const [description, setDescription] = useState("");
  const [submitNow, setSubmitNow] = useState(true);
  const [lines, setLines] = useState<DraftExpenseLine[]>([
    {
      expense_account_id: "",
      description: "",
      receipt_reference: "",
      amount_minor: "",
      tax_rate_id: "",
      tax_minor: "0",
    },
  ]);

  const [reimburseBankId, setReimburseBankId] = useState("");
  const [actionReason, setActionReason] = useState("");

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
          <Receipt className="w-5 h-5 text-[#155E59]" />
          <span>{locale === "ar" ? "المصروفات التشغيلية والمطالبات (M34)" : "Operating Expenses & Reimbursements (M34)"}</span>
        </h1>
        <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
          {locale === "ar"
            ? "دورة الاعتماد الثنائية، الضريبة المستردة وغير المستردة، كشف التكرار، السداد والاسترداد أو العكس المستقل."
            : "Multi-line claims, Maker-Checker approval, recoverable vs non-recoverable tax, duplicate warnings, reimbursement & reversal."}
        </p>
      </div>

      <Batch3FeedbackBanner feedback={feedback} />

      {hasPerm(tenantContext, "expense_claim.submit") && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const payload: Record<string, unknown> = {
              fiscal_period_id: periodId || defaultPeriodId,
              expense_date: expenseDate || defaultDate,
              payee_name: payeeName.trim(),
              payment_source_type: paySource,
              currency_code: currencyCode || baseCurrency,
              exchange_rate: exchangeRate.trim(),
              description: description.trim(),
              submit_immediately: submitNow,
              lines: lines.map((l) => ({
                expense_account_id: l.expense_account_id,
                description: l.description.trim(),
                receipt_reference: l.receipt_reference.trim() || undefined,
                amount_minor: l.amount_minor.trim(),
                tax_rate_id: l.tax_rate_id || undefined,
                tax_minor: l.tax_minor.trim() || "0",
              })),
            };
            if (paySource === "cash") payload.cash_account_id = cashAccId || cashAccounts[0]?.id;
            if (paySource === "bank") payload.bank_account_id = bankAccId || bankAccounts[0]?.id;

            const ok = await runAction(
              () => apiClient.createExpense(aeId, payload),
              locale === "ar" ? "تم حفظ مطالبة المصروف بنجاح" : "Expense claim created"
            );
            if (ok) {
              setPayeeName("");
              setDescription("");
              setLines([
                {
                  expense_account_id: expenseAccounts[0]?.id ?? "",
                  description: "",
                  receipt_reference: "",
                  amount_minor: "",
                  tax_rate_id: "",
                  tax_minor: "0",
                },
              ]);
            }
          }}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4"
        >
          <h2 className="text-sm font-semibold">{locale === "ar" ? "إنشاء مطالبة مصروف جديدة" : "New Expense Claim"}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <select
              data-testid="expense-period-select"
              value={periodId || defaultPeriodId}
              onChange={(e) => setPeriodId(e.target.value)}
              className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {openPeriods.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.period_code}
                </option>
              ))}
            </select>
            <input
              type="date"
              data-testid="expense-date-input"
              value={expenseDate || defaultDate}
              onChange={(e) => setExpenseDate(e.target.value)}
              className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <input
              data-testid="expense-payee-input"
              required
              value={payeeName}
              onChange={(e) => setPayeeName(e.target.value)}
              placeholder={locale === "ar" ? "اسم المستفيد" : "Payee Name"}
              className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <select
              data-testid="expense-source-select"
              value={paySource}
              onChange={(e) => setPaySource(e.target.value as typeof paySource)}
              className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              <option value="payable">payable (Reimburse later)</option>
              <option value="cash">cash</option>
              <option value="bank">bank</option>
            </select>

            {paySource === "cash" && (
              <select
                value={cashAccId || cashAccounts[0]?.id || ""}
                onChange={(e) => setCashAccId(e.target.value)}
                className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {cashAccounts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} - {c.name}
                  </option>
                ))}
              </select>
            )}
            {paySource === "bank" && (
              <select
                value={bankAccId || bankAccounts[0]?.id || ""}
                onChange={(e) => setBankAccId(e.target.value)}
                className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {bankAccounts.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} - {b.name}
                  </option>
                ))}
              </select>
            )}

            <select
              data-testid="expense-currency-select"
              value={currencyCode || baseCurrency}
              onChange={(e) => setCurrencyCode(e.target.value)}
              className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {currencies.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code}
                </option>
              ))}
            </select>
            <input
              data-testid="expense-rate-input"
              dir="ltr"
              value={exchangeRate}
              onChange={(e) => setExchangeRate(e.target.value)}
              className="px-3 py-2 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <input
              data-testid="expense-desc-input"
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={locale === "ar" ? "البيان العام للمصروف" : "Claim Description"}
              className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 sm:col-span-2"
            />
          </div>

          {/* Lines */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">{locale === "ar" ? "بنود المصروف" : "Expense Lines"}</span>
              <button
                type="button"
                data-testid="expense-add-line-btn"
                onClick={() =>
                  setLines((prev) => [
                    ...prev,
                    {
                      expense_account_id: expenseAccounts[0]?.id ?? "",
                      description: "",
                      receipt_reference: "",
                      amount_minor: "",
                      tax_rate_id: "",
                      tax_minor: "0",
                    },
                  ])
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{locale === "ar" ? "إضافة بند" : "Add Line"}</span>
              </button>
            </div>

            {lines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-1 sm:grid-cols-6 gap-2 items-center">
                <select
                  required
                  data-testid={`expense-line-account-${idx}`}
                  value={line.expense_account_id}
                  onChange={(e) =>
                    setLines((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, expense_account_id: e.target.value } : item))
                    )
                  }
                  className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">{locale === "ar" ? "حساب المصروف..." : "Expense Account..."}</option>
                  {expenseAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} - {a.name}
                    </option>
                  ))}
                </select>
                <input
                  required
                  data-testid={`expense-line-desc-${idx}`}
                  value={line.description}
                  onChange={(e) =>
                    setLines((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, description: e.target.value } : item))
                    )
                  }
                  placeholder={locale === "ar" ? "وصف البند" : "Line description"}
                  className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  data-testid={`expense-line-ref-${idx}`}
                  value={line.receipt_reference}
                  onChange={(e) =>
                    setLines((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, receipt_reference: e.target.value } : item))
                    )
                  }
                  placeholder="Receipt Ref"
                  className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  required
                  dir="ltr"
                  data-testid={`expense-line-amount-${idx}`}
                  value={line.amount_minor}
                  onChange={(e) =>
                    setLines((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, amount_minor: e.target.value } : item))
                    )
                  }
                  placeholder="Amount minor"
                  className="px-2.5 py-1.5 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <select
                  data-testid={`expense-line-taxrate-${idx}`}
                  value={line.tax_rate_id}
                  onChange={(e) =>
                    setLines((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, tax_rate_id: e.target.value } : item))
                    )
                  }
                  className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">{locale === "ar" ? "بدون ضريبة" : "No Tax Rate"}</option>
                  {taxRates.map((tr) => (
                    <option key={tr.id} value={tr.id}>
                      {tr.code} ({tr.is_input_recoverable ? "REC" : "NON-REC"})
                    </option>
                  ))}
                </select>
                <div className="flex gap-1.5">
                  <input
                    dir="ltr"
                    data-testid={`expense-line-tax-${idx}`}
                    value={line.tax_minor}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, tax_minor: e.target.value } : item))
                      )
                    }
                    placeholder="Tax minor"
                    className="flex-1 px-2.5 py-1.5 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  {lines.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1.5 rounded text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                data-testid="expense-submit-now"
                checked={submitNow}
                onChange={(e) => setSubmitNow(e.target.checked)}
              />
              <span>{locale === "ar" ? "إرسال للاعتماد مباشرة" : "Submit Immediately"}</span>
            </label>
            <button
              type="submit"
              data-testid="create-expense-btn"
              disabled={!isOnline || busy}
              className="px-4 py-2 rounded bg-[#155E59] hover:bg-[#0F4C48] disabled:opacity-40 text-white text-xs font-semibold"
            >
              {locale === "ar" ? "حفظ المطالبة" : "Save Expense Claim"}
            </button>
          </div>
        </form>
      )}

      {/* Claims Table */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{locale === "ar" ? "قائمة مطالبات المصروفات" : "Expense Claims Register"}</h3>
          <div className="flex items-center gap-2">
            <select
              data-testid="reimburse-bank-select"
              value={reimburseBankId || bankAccounts[0]?.id || ""}
              onChange={(e) => setReimburseBankId(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {bankAccounts.map((b) => (
                <option key={b.id} value={b.id}>
                  Reimburse Bank: {b.code}
                </option>
              ))}
            </select>
            <input
              value={actionReason}
              onChange={(e) => setActionReason(e.target.value)}
              placeholder={locale === "ar" ? "سبب الرفض أو العكس..." : "Reject / Reversal reason..."}
              className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                <th className="py-2 px-3 text-start">{locale === "ar" ? "الرقم" : "Doc #"}</th>
                <th className="py-2 px-3 text-start">{locale === "ar" ? "التاريخ" : "Date"}</th>
                <th className="py-2 px-3 text-start">{locale === "ar" ? "المستفيد" : "Payee"}</th>
                <th className="py-2 px-3 text-start">{locale === "ar" ? "الحالة" : "Status"}</th>
                <th className="py-2 px-3 text-end">{locale === "ar" ? "الإجمالي" : "Total"}</th>
                <th className="py-2 px-3 text-end">{locale === "ar" ? "ضريبة مستردة" : "Rec. Tax"}</th>
                <th className="py-2 px-3 text-end">{locale === "ar" ? "إجراءات" : "Actions"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {expenses.map((ex) => (
                <tr key={ex.id}>
                  <td className="py-2 px-3 font-mono-tabular font-semibold">
                    {ex.document_number}
                    {ex.duplicate_warning && (
                      <span className="ms-1.5 inline-flex items-center gap-0.5 text-amber-600" title="Potential Duplicate">
                        <AlertTriangle className="w-3.5 h-3.5" />
                      </span>
                    )}
                  </td>
                  <td className="py-2 px-3 font-mono-tabular">{ex.expense_date}</td>
                  <td className="py-2 px-3">{ex.payee_name}</td>
                  <td className="py-2 px-3 uppercase font-semibold">{ex.status}</td>
                  <td className="py-2 px-3 text-end font-mono-tabular">
                    {formatMoneySafe(
                      ex.total_minor,
                      resolveCurrencyScale(entityContext, tenantContext, ex.currency_code),
                      ex.currency_code
                    )}
                  </td>
                  <td className="py-2 px-3 text-end font-mono-tabular">
                    {formatMoneySafe(
                      ex.recoverable_tax_minor,
                      resolveCurrencyScale(entityContext, tenantContext, ex.currency_code),
                      ex.currency_code
                    )}
                  </td>
                  <td className="py-2 px-3 text-end space-x-1.5">
                    {ex.status === "draft" && hasPerm(tenantContext, "expense_claim.submit") && (
                      <button
                        type="button"
                        disabled={!isOnline || busy}
                        onClick={() =>
                          void runAction(
                            () => apiClient.transitionExpense(aeId, ex.id, { action: "submit" }),
                            `${ex.document_number} submitted`
                          )
                        }
                        className="px-2 py-1 rounded bg-slate-700 text-white text-[11px]"
                      >
                        Submit
                      </button>
                    )}
                    {ex.status === "submitted" && hasPerm(tenantContext, "expense_claim.approve") && (
                      <>
                        <button
                          type="button"
                          data-testid={`approve-expense-${ex.document_number}`}
                          disabled={!isOnline || busy}
                          onClick={() =>
                            void runAction(
                              () => apiClient.transitionExpense(aeId, ex.id, { action: "approve" }),
                              `${ex.document_number} approved`
                            )
                          }
                          className="px-2 py-1 rounded bg-[#155E59] text-white text-[11px]"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          data-testid={`reject-expense-${ex.document_number}`}
                          disabled={!isOnline || busy}
                          onClick={() =>
                            void runAction(
                              () =>
                                apiClient.transitionExpense(aeId, ex.id, {
                                  action: "reject",
                                  reason: actionReason.trim() || "Rejected",
                                }),
                              `${ex.document_number} rejected`
                            )
                          }
                          className="px-2 py-1 rounded border border-rose-300 text-rose-700 text-[11px]"
                        >
                          Reject
                        </button>
                      </>
                    )}
                    {ex.status === "approved" && hasPerm(tenantContext, "journal_entry.post") && (
                      <button
                        type="button"
                        data-testid={`post-expense-${ex.document_number}`}
                        disabled={!isOnline || busy}
                        onClick={() =>
                          void runAction(
                            () => apiClient.transitionExpense(aeId, ex.id, { action: "post", confirm_post: true }),
                            `${ex.document_number} posted`
                          )
                        }
                        className="px-2 py-1 rounded bg-indigo-700 text-white text-[11px]"
                      >
                        Post
                      </button>
                    )}
                    {ex.status === "posted" &&
                      ex.payment_source_type === "payable" &&
                      hasPerm(tenantContext, "expense_claim.reimburse") && (
                        <button
                          type="button"
                          data-testid={`reimburse-expense-${ex.document_number}`}
                          disabled={!isOnline || busy}
                          onClick={() =>
                            void runAction(
                              () =>
                                apiClient.reimburseExpense(aeId, ex.id, {
                                  fiscal_period_id: ex.fiscal_period_id,
                                  reimbursement_date: defaultDate,
                                  payment_source_type: "bank",
                                  bank_account_id: reimburseBankId || bankAccounts[0]?.id,
                                  exchange_rate: ex.exchange_rate,
                                }),
                              `${ex.document_number} reimbursed`
                            )
                          }
                          className="px-2 py-1 rounded bg-emerald-700 text-white text-[11px]"
                        >
                          Reimburse
                        </button>
                      )}
                    {(ex.status === "posted" || ex.status === "reimbursed") &&
                      !ex.reversal_of_id &&
                      hasPerm(tenantContext, "journal_entry.reverse") && (
                        <button
                          type="button"
                          data-testid={`reverse-expense-${ex.document_number}`}
                          disabled={!isOnline || busy}
                          onClick={() =>
                            void runAction(
                              () =>
                                apiClient.reverseExpense(aeId, ex.id, {
                                  reversal_date: defaultDate,
                                  reason: actionReason.trim() || "Expense reversal",
                                }),
                              `${ex.document_number} reversed`
                            )
                          }
                          className="inline-flex items-center gap-0.5 px-2 py-1 rounded border border-rose-300 text-rose-700 text-[11px]"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Reverse</span>
                        </button>
                      )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
