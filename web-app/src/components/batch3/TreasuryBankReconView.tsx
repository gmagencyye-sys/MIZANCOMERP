import React, { useMemo, useState } from "react";
import { ArrowLeftRight, Building2, CheckCircle2, FileSpreadsheet, Landmark, RefreshCw, RotateCcw } from "lucide-react";
import type { LocaleCode } from "../../domain/i18n";
import type { ActiveTenantContext } from "../../domain/onlineOnlyGuard";
import type {
  Batch3BankAccount,
  Batch3BankReconDetail,
  Batch3BankReconSession,
  Batch3BankStatementImport,
  Batch3CashAccount,
  Batch3TreasuryTransfer,
  EntityContextData,
  MizanWebApiClient,
} from "../../api/mizanApiClient";
import {
  Batch3FeedbackBanner,
  formatApiError,
  formatMoneySafe,
  hasPerm,
  resolveCurrencyScale,
  resolveDefaultPeriodDate,
  useBusyAction,
  type Batch3Feedback,
} from "./Batch3Shared";

export interface TreasuryBundle {
  readonly cashAccounts: readonly Batch3CashAccount[];
  readonly bankAccounts: readonly Batch3BankAccount[];
  readonly transfers: readonly Batch3TreasuryTransfer[];
  readonly statementImports: readonly Batch3BankStatementImport[];
  readonly reconSessions: readonly Batch3BankReconSession[];
}

export const EMPTY_TREASURY_BUNDLE: TreasuryBundle = {
  cashAccounts: [],
  bankAccounts: [],
  transfers: [],
  statementImports: [],
  reconSessions: [],
};

interface TreasuryBankReconViewProps {
  readonly locale: LocaleCode;
  readonly isOnline: boolean;
  readonly tenantContext: ActiveTenantContext;
  readonly entityContext: EntityContextData | null;
  readonly apiClient: MizanWebApiClient;
  readonly data: TreasuryBundle;
  readonly onRefreshAll: () => Promise<void>;
}

export const TreasuryBankReconView: React.FC<TreasuryBankReconViewProps> = ({
  locale,
  isOnline,
  tenantContext,
  entityContext,
  apiClient,
  data,
  onRefreshAll,
}) => {
  const [subTab, setSubTab] = useState<"accounts" | "transfers" | "recon">("accounts");
  const [feedback, setFeedback] = useState<Batch3Feedback | null>(null);
  const { busy, runAction } = useBusyAction(setFeedback, onRefreshAll, locale);

  const aeId = tenantContext.accountingEntityId.trim();
  const baseCurrency = entityContext?.base_currency?.code ?? tenantContext.currencyCode ?? "";
  const baseScale = entityContext?.base_currency?.minor_unit_scale ?? tenantContext.currencyScale ?? 2;
  const openPeriods = useMemo(
    () => (entityContext?.fiscal_periods ?? []).filter((p) => p.status === "open"),
    [entityContext]
  );
  const defaultPeriodId = tenantContext.fiscalPeriodId || openPeriods[0]?.id || "";
  const defaultDate = resolveDefaultPeriodDate(entityContext, defaultPeriodId);

  const currencies = entityContext?.currencies ?? [];
  const assetAccounts = useMemo(
    () => (entityContext?.ledger_accounts ?? []).filter((a) => a.is_postable && a.account_class === "asset"),
    [entityContext]
  );
  const offsetAccounts = useMemo(
    () =>
      (entityContext?.ledger_accounts ?? []).filter(
        (a) => a.is_postable && (a.account_class === "expense" || a.account_class === "revenue")
      ),
    [entityContext]
  );

  // Cash Account Form
  const [caCode, setCaCode] = useState("");
  const [caName, setCaName] = useState("");
  const [caLedgerId, setCaLedgerId] = useState("");
  const [caCurrency, setCaCurrency] = useState("");

  // Bank Account Form
  const [baCode, setBaCode] = useState("");
  const [baName, setBaName] = useState("");
  const [baBankName, setBaBankName] = useState("");
  const [baIban, setBaIban] = useState("");
  const [baLedgerId, setBaLedgerId] = useState("");
  const [baCurrency, setBaCurrency] = useState("");

  // Transfer Form
  const [trPeriodId, setTrPeriodId] = useState("");
  const [trDate, setTrDate] = useState("");
  const [trFromKey, setTrFromKey] = useState(""); // "cash:<id>" | "bank:<id>"
  const [trToKey, setTrToKey] = useState("");
  const [trFromAmt, setTrFromAmt] = useState("");
  const [trFromRate, setTrFromRate] = useState("1.000000");
  const [trToAmt, setTrToAmt] = useState("");
  const [trToRate, setTrToRate] = useState("1.000000");
  const [trRef, setTrRef] = useState("");
  const [trPostNow, setTrPostNow] = useState(true);
  const [revReason, setRevReason] = useState("");

  // Bank Statement Import & Recon Session
  const [impBankId, setImpBankId] = useState("");
  const [impFileName, setImpFileName] = useState("statement.csv");
  const [impCsvText, setImpCsvText] = useState(
    "txn_date,description,amount_minor,reference\n"
  );
  const [sessBankId, setSessBankId] = useState("");
  const [sessPeriodId, setSessPeriodId] = useState("");
  const [sessStart, setSessStart] = useState("");
  const [sessEnd, setSessEnd] = useState("");
  const [sessOpenBal, setSessOpenBal] = useState("0");
  const [sessCloseBal, setSessCloseBal] = useState("0");

  // Active Recon Detail
  const [selectedReconId, setSelectedReconId] = useState("");
  const [reconDetail, setReconDetail] = useState<Batch3BankReconDetail | null>(null);
  const [selectedStmtLineId, setSelectedStmtLineId] = useState("");
  const [selectedPostingId, setSelectedPostingId] = useState("");
  const [matchAmtMinor, setMatchAmtMinor] = useState("");
  const [adjType, setAdjType] = useState<"bank_fee" | "interest_income" | "other_bank_charge">("bank_fee");
  const [adjAmtMinor, setAdjAmtMinor] = useState("");
  const [adjOffsetAcctId, setAdjOffsetAcctId] = useState("");
  const [adjDesc, setAdjDesc] = useState("");
  const [reopenReason, setReopenReason] = useState("");

  const allTreasurySources = useMemo(
    () => [
      ...data.cashAccounts.map((c) => ({
        key: `cash:${c.id}`,
        type: "cash" as const,
        id: c.id,
        label: `[CASH] ${c.code} - ${c.name} (${c.currency_code})`,
        currency: c.currency_code,
      })),
      ...data.bankAccounts.map((b) => ({
        key: `bank:${b.id}`,
        type: "bank" as const,
        id: b.id,
        label: `[BANK] ${b.code} - ${b.name} (${b.currency_code})`,
        currency: b.currency_code,
      })),
    ],
    [data.cashAccounts, data.bankAccounts]
  );

  const selectedFromSrc = allTreasurySources.find((s) => s.key === trFromKey);
  const selectedToSrc = allTreasurySources.find((s) => s.key === trToKey);
  const isCrossCurrencyTransfer =
    Boolean(selectedFromSrc && selectedToSrc && selectedFromSrc.currency !== selectedToSrc.currency);

  const loadReconDetail = async (id: string) => {
    if (!aeId || !id) return;
    setSelectedReconId(id);
    const res = await apiClient.getBankReconciliationDetail(aeId, id);
    if (res.ok && res.data) {
      setReconDetail(res.data);
    } else {
      setFeedback({ kind: "error", text: formatApiError(res, locale) });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
            <Landmark className="w-5 h-5 text-[#155E59]" />
            <span>{locale === "ar" ? "الخزينة والتحويلات والتسوية البنكية" : "Treasury, Transfers & Bank Reconciliation"}</span>
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
            {locale === "ar"
              ? "حسابات الصندوق والبنك، التحويلات متعددة العملات، استيراد الكشوف البنكية، والمطابقة ثنائية الاعتماد."
              : "Cash & bank accounts, dual-leg & FX transfers, SHA-256 bank statement imports, and Maker-Checker reconciliation."}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="treasury-tab-accounts"
            onClick={() => setSubTab("accounts")}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold ${
              subTab === "accounts"
                ? "bg-[#155E59] text-white"
                : "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
            }`}
          >
            {locale === "ar" ? "الصناديق والبنوك" : "Cash & Bank Accounts"}
          </button>
          <button
            type="button"
            data-testid="treasury-tab-transfers"
            onClick={() => setSubTab("transfers")}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold ${
              subTab === "transfers"
                ? "bg-[#155E59] text-white"
                : "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
            }`}
          >
            {locale === "ar" ? "التحويلات المالية" : "Treasury Transfers"}
          </button>
          <button
            type="button"
            data-testid="treasury-tab-recon"
            onClick={() => setSubTab("recon")}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold ${
              subTab === "recon"
                ? "bg-[#155E59] text-white"
                : "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
            }`}
          >
            {locale === "ar" ? "التسوية البنكية" : "Bank Reconciliation"}
          </button>
        </div>
      </div>

      <Batch3FeedbackBanner feedback={feedback} />

      {subTab === "accounts" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Cash Accounts */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Building2 className="w-4 h-4 text-[#155E59]" />
                <span>{locale === "ar" ? "حسابات الصندوق (M25)" : "Cash Accounts (M25)"}</span>
              </h2>
              <span className="text-xs font-mono-tabular text-slate-500">{data.cashAccounts.length}</span>
            </div>

            {hasPerm(tenantContext, "cash_account.create") && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const curr = caCurrency || baseCurrency;
                  await runAction(
                    () =>
                      apiClient.createCashAccount(aeId, {
                        code: caCode.trim(),
                        name: caName.trim(),
                        ledger_account_id: caLedgerId,
                        currency_code: curr,
                        opening_balance_minor: "0",
                      }),
                    locale === "ar" ? "تم إنشاء حساب الصندوق بنجاح" : "Cash account created"
                  );
                  setCaCode("");
                  setCaName("");
                }}
                className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 border-b border-slate-100 dark:border-slate-800 pb-4"
              >
                <input
                  data-testid="cash-code-input"
                  required
                  value={caCode}
                  onChange={(e) => setCaCode(e.target.value)}
                  placeholder={locale === "ar" ? "رمز الصندوق" : "Cash Code"}
                  className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  data-testid="cash-name-input"
                  required
                  value={caName}
                  onChange={(e) => setCaName(e.target.value)}
                  placeholder={locale === "ar" ? "اسم الصندوق" : "Cash Name"}
                  className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <select
                  data-testid="cash-ledger-select"
                  required
                  value={caLedgerId}
                  onChange={(e) => setCaLedgerId(e.target.value)}
                  className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">{locale === "ar" ? "اختر حساب الأستاذ..." : "Select GL Account..."}</option>
                  {assetAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} - {a.name} ({a.currency_code})
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <select
                    data-testid="cash-currency-select"
                    value={caCurrency || baseCurrency}
                    onChange={(e) => setCaCurrency(e.target.value)}
                    className="flex-1 px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {currencies.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    data-testid="create-cash-btn"
                    disabled={!isOnline || busy}
                    className="px-3 py-1.5 rounded bg-[#155E59] hover:bg-[#0F4C48] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap"
                  >
                    {locale === "ar" ? "إضافة" : "Create"}
                  </button>
                </div>
              </form>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-2 px-3 text-start">{locale === "ar" ? "الرمز" : "Code"}</th>
                    <th className="py-2 px-3 text-start">{locale === "ar" ? "الاسم" : "Name"}</th>
                    <th className="py-2 px-3 text-start">{locale === "ar" ? "العملة" : "Currency"}</th>
                    <th className="py-2 px-3 text-end">{locale === "ar" ? "الرصيد" : "Balance"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.cashAccounts.map((ca) => (
                    <tr key={ca.id}>
                      <td className="py-2 px-3 font-mono-tabular font-semibold">{ca.code}</td>
                      <td className="py-2 px-3">{ca.name}</td>
                      <td className="py-2 px-3 font-mono-tabular">{ca.currency_code}</td>
                      <td className="py-2 px-3 text-end font-mono-tabular">
                        {formatMoneySafe(
                          ca.current_balance_minor ?? ca.opening_balance_minor,
                          resolveCurrencyScale(entityContext, tenantContext, ca.currency_code),
                          ca.currency_code
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Bank Accounts */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Landmark className="w-4 h-4 text-[#155E59]" />
                <span>{locale === "ar" ? "الحسابات البنكية (M27)" : "Bank Accounts (M27)"}</span>
              </h2>
              <span className="text-xs font-mono-tabular text-slate-500">{data.bankAccounts.length}</span>
            </div>

            {hasPerm(tenantContext, "bank_account.create") && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const curr = baCurrency || baseCurrency;
                  await runAction(
                    () =>
                      apiClient.createBankAccount(aeId, {
                        code: baCode.trim(),
                        name: baName.trim(),
                        bank_name: baBankName.trim(),
                        iban_masked: baIban.trim() || undefined,
                        ledger_account_id: baLedgerId,
                        currency_code: curr,
                        opening_balance_minor: "0",
                      }),
                    locale === "ar" ? "تم إنشاء الحساب البنكي بنجاح" : "Bank account created"
                  );
                  setBaCode("");
                  setBaName("");
                  setBaBankName("");
                  setBaIban("");
                }}
                className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 border-b border-slate-100 dark:border-slate-800 pb-4"
              >
                <input
                  data-testid="bank-code-input"
                  required
                  value={baCode}
                  onChange={(e) => setBaCode(e.target.value)}
                  placeholder={locale === "ar" ? "رمز الحساب" : "Bank Code"}
                  className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  data-testid="bank-name-input"
                  required
                  value={baName}
                  onChange={(e) => setBaName(e.target.value)}
                  placeholder={locale === "ar" ? "اسم الحساب البنكي" : "Account Name"}
                  className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  data-testid="bank-institution-input"
                  required
                  value={baBankName}
                  onChange={(e) => setBaBankName(e.target.value)}
                  placeholder={locale === "ar" ? "اسم البنك" : "Bank Institution"}
                  className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  data-testid="bank-iban-input"
                  value={baIban}
                  onChange={(e) => setBaIban(e.target.value)}
                  placeholder="IBAN (****4401)"
                  className="px-3 py-1.5 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <select
                  data-testid="bank-ledger-select"
                  required
                  value={baLedgerId}
                  onChange={(e) => setBaLedgerId(e.target.value)}
                  className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">{locale === "ar" ? "اختر حساب الأستاذ..." : "Select GL Account..."}</option>
                  {assetAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} - {a.name} ({a.currency_code})
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <select
                    data-testid="bank-currency-select"
                    value={baCurrency || baseCurrency}
                    onChange={(e) => setBaCurrency(e.target.value)}
                    className="flex-1 px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {currencies.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    data-testid="create-bank-btn"
                    disabled={!isOnline || busy}
                    className="px-3 py-1.5 rounded bg-[#155E59] hover:bg-[#0F4C48] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap"
                  >
                    {locale === "ar" ? "إضافة" : "Create"}
                  </button>
                </div>
              </form>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-2 px-3 text-start">{locale === "ar" ? "الرمز" : "Code"}</th>
                    <th className="py-2 px-3 text-start">{locale === "ar" ? "الحساب" : "Account"}</th>
                    <th className="py-2 px-3 text-start">IBAN</th>
                    <th className="py-2 px-3 text-end">{locale === "ar" ? "الرصيد" : "Balance"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.bankAccounts.map((ba) => (
                    <tr key={ba.id}>
                      <td className="py-2 px-3 font-mono-tabular font-semibold">{ba.code}</td>
                      <td className="py-2 px-3">
                        {ba.name} <span className="text-slate-500">({ba.bank_name})</span>
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-slate-500">{ba.iban_masked ?? "—"}</td>
                      <td className="py-2 px-3 text-end font-mono-tabular">
                        {formatMoneySafe(
                          ba.current_balance_minor ?? ba.opening_balance_minor,
                          resolveCurrencyScale(entityContext, tenantContext, ba.currency_code),
                          ba.currency_code
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {subTab === "transfers" && (
        <div className="space-y-6">
          {hasPerm(tenantContext, "treasury_transfer.create") && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!selectedFromSrc || !selectedToSrc) return;
                const payload: Record<string, unknown> = {
                  fiscal_period_id: trPeriodId || defaultPeriodId,
                  transfer_date: trDate || defaultDate,
                  from_account_type: selectedFromSrc.type,
                  from_account_id: selectedFromSrc.id,
                  to_account_type: selectedToSrc.type,
                  to_account_id: selectedToSrc.id,
                  from_amount_minor: trFromAmt.trim(),
                  reference: trRef.trim() || undefined,
                  post_immediately: trPostNow,
                };
                if (isCrossCurrencyTransfer) {
                  payload.from_exchange_rate = trFromRate.trim();
                  payload.to_amount_minor = trToAmt.trim();
                  payload.to_exchange_rate = trToRate.trim();
                } else if (selectedFromSrc.currency !== baseCurrency) {
                  payload.from_exchange_rate = trFromRate.trim();
                }
                await runAction(
                  () => apiClient.createTreasuryTransfer(aeId, payload),
                  locale === "ar" ? "تم تسجيل التحويل المالي بنجاح" : "Treasury transfer recorded"
                );
                setTrFromAmt("");
                setTrToAmt("");
                setTrRef("");
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4"
            >
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4 text-[#155E59]" />
                <span>{locale === "ar" ? "تحويل خزينة ثنائي الطرف (M26)" : "Dual-Leg Treasury Transfer (M26)"}</span>
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <select
                  data-testid="transfer-period-select"
                  value={trPeriodId || defaultPeriodId}
                  onChange={(e) => setTrPeriodId(e.target.value)}
                  className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {openPeriods.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.period_code} ({p.start_date}..{p.end_date})
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  data-testid="transfer-date-input"
                  value={trDate || defaultDate}
                  onChange={(e) => setTrDate(e.target.value)}
                  className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <select
                  data-testid="transfer-from-select"
                  required
                  value={trFromKey}
                  onChange={(e) => setTrFromKey(e.target.value)}
                  className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">{locale === "ar" ? "من حساب..." : "From Account..."}</option>
                  {allTreasurySources.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </select>
                <select
                  data-testid="transfer-to-select"
                  required
                  value={trToKey}
                  onChange={(e) => setTrToKey(e.target.value)}
                  className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">{locale === "ar" ? "إلى حساب..." : "To Account..."}</option>
                  {allTreasurySources.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </select>
                <input
                  data-testid="transfer-from-amount-input"
                  required
                  dir="ltr"
                  value={trFromAmt}
                  onChange={(e) => setTrFromAmt(e.target.value)}
                  placeholder={locale === "ar" ? "المبلغ الصادر (وحدات صغرى)" : "From Amount (minor units)"}
                  className="px-3 py-2 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  data-testid="transfer-from-rate-input"
                  dir="ltr"
                  value={trFromRate}
                  onChange={(e) => setTrFromRate(e.target.value)}
                  placeholder="From FX Rate (1.000000)"
                  className="px-3 py-2 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                {isCrossCurrencyTransfer && (
                  <>
                    <input
                      data-testid="transfer-to-amount-input"
                      required
                      dir="ltr"
                      value={trToAmt}
                      onChange={(e) => setTrToAmt(e.target.value)}
                      placeholder={locale === "ar" ? "المبلغ المستلم (وحدات صغرى)" : "To Amount (minor units)"}
                      className="px-3 py-2 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <input
                      data-testid="transfer-to-rate-input"
                      required
                      dir="ltr"
                      value={trToRate}
                      onChange={(e) => setTrToRate(e.target.value)}
                      placeholder="To FX Rate"
                      className="px-3 py-2 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </>
                )}
                <input
                  data-testid="transfer-ref-input"
                  value={trRef}
                  onChange={(e) => setTrRef(e.target.value)}
                  placeholder={locale === "ar" ? "المرجع البنكي" : "Transfer Reference"}
                  className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    data-testid="transfer-post-immediately"
                    checked={trPostNow}
                    onChange={(e) => setTrPostNow(e.target.checked)}
                  />
                  <span>{locale === "ar" ? "ترحيل فوري للأستاذ العام" : "Post Immediately"}</span>
                </label>
                <button
                  type="submit"
                  data-testid="submit-transfer-btn"
                  disabled={!isOnline || busy}
                  className="px-4 py-2 rounded bg-[#155E59] hover:bg-[#0F4C48] disabled:opacity-40 text-white text-xs font-semibold"
                >
                  {locale === "ar" ? "تنفيذ التحويل" : "Execute Transfer"}
                </button>
              </div>
            </form>
          )}

          {/* Transfers Table */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">{locale === "ar" ? "سجل التحويلات" : "Treasury Transfers Ledger"}</h3>
              <input
                value={revReason}
                onChange={(e) => setRevReason(e.target.value)}
                placeholder={locale === "ar" ? "سبب العكس عند الحاجة..." : "Reversal reason (min 3 chars)..."}
                className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-64"
              />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-2 px-3 text-start">{locale === "ar" ? "المستند" : "Doc #"}</th>
                    <th className="py-2 px-3 text-start">{locale === "ar" ? "التاريخ" : "Date"}</th>
                    <th className="py-2 px-3 text-start">{locale === "ar" ? "الحالة" : "Status"}</th>
                    <th className="py-2 px-3 text-end">{locale === "ar" ? "الصادر" : "From"}</th>
                    <th className="py-2 px-3 text-end">{locale === "ar" ? "الوارد" : "To"}</th>
                    <th className="py-2 px-3 text-end">{locale === "ar" ? "ربح/خسارة صرف" : "Realized FX"}</th>
                    <th className="py-2 px-3 text-end">{locale === "ar" ? "الإجراء" : "Actions"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.transfers.map((tr) => (
                    <tr key={tr.id}>
                      <td className="py-2 px-3 font-mono-tabular font-semibold">{tr.document_number}</td>
                      <td className="py-2 px-3 font-mono-tabular">{tr.transfer_date}</td>
                      <td className="py-2 px-3 uppercase font-semibold">{tr.status}</td>
                      <td className="py-2 px-3 text-end font-mono-tabular">
                        {formatMoneySafe(
                          tr.from_amount_minor,
                          resolveCurrencyScale(entityContext, tenantContext, tr.from_currency_code),
                          tr.from_currency_code
                        )}
                      </td>
                      <td className="py-2 px-3 text-end font-mono-tabular">
                        {formatMoneySafe(
                          tr.to_amount_minor,
                          resolveCurrencyScale(entityContext, tenantContext, tr.to_currency_code),
                          tr.to_currency_code
                        )}
                      </td>
                      <td className="py-2 px-3 text-end font-mono-tabular">
                        {formatMoneySafe(tr.fx_gain_loss_base_minor, baseScale, baseCurrency)}
                      </td>
                      <td className="py-2 px-3 text-end space-x-2">
                        {tr.status === "draft" && hasPerm(tenantContext, "treasury_transfer.post") && (
                          <button
                            type="button"
                            disabled={!isOnline || busy}
                            onClick={() =>
                              void runAction(
                                () => apiClient.postTreasuryTransfer(aeId, tr.id),
                                `${tr.document_number} posted`
                              )
                            }
                            className="px-2 py-1 rounded bg-[#155E59] text-white text-[11px]"
                          >
                            {locale === "ar" ? "ترحيل" : "Post"}
                          </button>
                        )}
                        {tr.status === "posted" &&
                          !tr.reversal_of_id &&
                          hasPerm(tenantContext, "treasury_transfer.reverse") && (
                            <button
                              type="button"
                              data-testid={`reverse-transfer-${tr.document_number}`}
                              disabled={!isOnline || busy}
                              onClick={() =>
                                void runAction(
                                  () =>
                                    apiClient.reverseTreasuryTransfer(aeId, tr.id, {
                                      reversal_date: trDate || defaultDate,
                                      reason: revReason.trim() || "Reversal requested",
                                    }),
                                  `${tr.document_number} reversed`
                                )
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-rose-300 text-rose-700 text-[11px]"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>{locale === "ar" ? "عكس" : "Reverse"}</span>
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
      )}

      {subTab === "recon" && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Import Bank Statement */}
            {hasPerm(tenantContext, "bank_reconciliation.import") && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await runAction(
                    () =>
                      apiClient.importBankStatement(aeId, {
                        bank_account_id: impBankId || data.bankAccounts[0]?.id,
                        file_name: impFileName.trim(),
                        raw_csv_text: impCsvText,
                      }),
                    locale === "ar" ? "تم استيراد كشف البنك ببصمة SHA-256" : "Bank statement imported"
                  );
                }}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3"
              >
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-[#155E59]" />
                  <span>{locale === "ar" ? "استيراد كشف بنكي (CSV + SHA-256)" : "Import Bank Statement (CSV + SHA-256)"}</span>
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <select
                    data-testid="import-bank-select"
                    value={impBankId || data.bankAccounts[0]?.id || ""}
                    onChange={(e) => setImpBankId(e.target.value)}
                    className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {data.bankAccounts.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.code} - {b.name} ({b.currency_code})
                      </option>
                    ))}
                  </select>
                  <input
                    data-testid="import-filename-input"
                    required
                    value={impFileName}
                    onChange={(e) => setImpFileName(e.target.value)}
                    className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <textarea
                  data-testid="import-csv-textarea"
                  rows={4}
                  dir="ltr"
                  value={impCsvText}
                  onChange={(e) => setImpCsvText(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <button
                  type="submit"
                  data-testid="import-statement-btn"
                  disabled={!isOnline || busy}
                  className="px-4 py-2 rounded bg-[#155E59] hover:bg-[#0F4C48] disabled:opacity-40 text-white text-xs font-semibold"
                >
                  {locale === "ar" ? "استيراد الكشف" : "Import Statement"}
                </button>
              </form>
            )}

            {/* Open Bank Recon Session */}
            {hasPerm(tenantContext, "bank_reconciliation.match") && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const period =
                    entityContext?.fiscal_periods.find((p) => p.id === (sessPeriodId || defaultPeriodId)) ??
                    openPeriods[0];
                  await runAction(
                    () =>
                      apiClient.createBankReconciliation(aeId, {
                        bank_account_id: sessBankId || data.bankAccounts[0]?.id,
                        fiscal_period_id: sessPeriodId || defaultPeriodId,
                        statement_start_date: sessStart || period?.start_date || defaultDate,
                        statement_end_date: sessEnd || period?.end_date || defaultDate,
                        opening_statement_balance_minor: sessOpenBal.trim(),
                        closing_statement_balance_minor: sessCloseBal.trim(),
                      }),
                    locale === "ar" ? "تم فتح جلسة التسوية البنكية" : "Bank reconciliation session opened"
                  );
                }}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3"
              >
                <h2 className="text-sm font-semibold">{locale === "ar" ? "فتح جلسة تسوية بنكية (M29)" : "Open Bank Reconciliation Session (M29)"}</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <select
                    data-testid="recon-bank-select"
                    value={sessBankId || data.bankAccounts[0]?.id || ""}
                    onChange={(e) => setSessBankId(e.target.value)}
                    className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {data.bankAccounts.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.code} - {b.name}
                      </option>
                    ))}
                  </select>
                  <select
                    data-testid="recon-period-select"
                    value={sessPeriodId || defaultPeriodId}
                    onChange={(e) => setSessPeriodId(e.target.value)}
                    className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {openPeriods.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.period_code}
                      </option>
                    ))}
                  </select>
                  <input
                    type="date"
                    data-testid="recon-start-input"
                    value={sessStart || openPeriods[0]?.start_date || defaultDate}
                    onChange={(e) => setSessStart(e.target.value)}
                    className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <input
                    type="date"
                    data-testid="recon-end-input"
                    value={sessEnd || openPeriods[0]?.end_date || defaultDate}
                    onChange={(e) => setSessEnd(e.target.value)}
                    className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <input
                    data-testid="recon-open-bal-input"
                    dir="ltr"
                    value={sessOpenBal}
                    onChange={(e) => setSessOpenBal(e.target.value)}
                    placeholder="Opening Statement Minor"
                    className="px-3 py-1.5 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <input
                    data-testid="recon-close-bal-input"
                    dir="ltr"
                    value={sessCloseBal}
                    onChange={(e) => setSessCloseBal(e.target.value)}
                    placeholder="Closing Statement Minor"
                    className="px-3 py-1.5 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <button
                  type="submit"
                  data-testid="create-recon-session-btn"
                  disabled={!isOnline || busy}
                  className="px-4 py-2 rounded bg-[#155E59] hover:bg-[#0F4C48] disabled:opacity-40 text-white text-xs font-semibold"
                >
                  {locale === "ar" ? "فتح جلسة التسوية" : "Open Session"}
                </button>
              </form>
            )}
          </div>

          {/* Sessions List */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <h3 className="text-sm font-semibold">{locale === "ar" ? "جلسات التسوية البنكية" : "Bank Reconciliation Sessions"}</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-2 px-3 text-start">{locale === "ar" ? "المستند" : "Session #"}</th>
                    <th className="py-2 px-3 text-start">{locale === "ar" ? "الحالة" : "Status"}</th>
                    <th className="py-2 px-3 text-end">{locale === "ar" ? "الكشف" : "Statement"}</th>
                    <th className="py-2 px-3 text-end">{locale === "ar" ? "الدفتر" : "Ledger"}</th>
                    <th className="py-2 px-3 text-end">{locale === "ar" ? "الفرق" : "Variance"}</th>
                    <th className="py-2 px-3 text-end">{locale === "ar" ? "إدارة" : "Inspect"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.reconSessions.map((s) => (
                    <tr key={s.id}>
                      <td className="py-2 px-3 font-mono-tabular font-semibold">{s.document_number}</td>
                      <td className="py-2 px-3 uppercase font-semibold">{s.status}</td>
                      <td className="py-2 px-3 text-end font-mono-tabular">{s.closing_statement_balance_minor}</td>
                      <td className="py-2 px-3 text-end font-mono-tabular">{s.ledger_balance_minor}</td>
                      <td className="py-2 px-3 text-end font-mono-tabular">{s.variance_minor}</td>
                      <td className="py-2 px-3 text-end">
                        <button
                          type="button"
                          data-testid={`open-recon-detail-${s.document_number}`}
                          onClick={() => void loadReconDetail(s.id)}
                          className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          {locale === "ar" ? "فتح المطابقة" : "Open Match Workbench"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Recon Detail Workbench */}
          {reconDetail && (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
                <div>
                  <h3 className="text-sm font-bold flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-[#155E59]" />
                    <span>{reconDetail.session.document_number}</span>
                    <span data-testid="recon-detail-status" className="uppercase text-xs px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                      {reconDetail.session.status}
                    </span>
                  </h3>
                  <p className="text-xs font-mono-tabular text-slate-500 mt-1">
                    Variance: {reconDetail.session.variance_minor} | Unmatched Stmt: {reconDetail.session.unmatched_statement_minor} | Unmatched GL: {reconDetail.session.unmatched_ledger_minor}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void loadReconDetail(selectedReconId)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 text-xs"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{locale === "ar" ? "تحديث" : "Reload"}</span>
                  </button>
                  {hasPerm(tenantContext, "bank_reconciliation.finalize") && (
                    <>
                      <button
                        type="button"
                        data-testid="recon-review-btn"
                        disabled={!isOnline || busy}
                        onClick={async () => {
                          await runAction(
                            () => apiClient.transitionBankReconciliation(aeId, reconDetail.session.id, { action: "review" }),
                            "Session reviewed"
                          );
                          await loadReconDetail(reconDetail.session.id);
                        }}
                        className="px-3 py-1.5 rounded bg-slate-700 text-white text-xs font-medium"
                      >
                        {locale === "ar" ? "مراجعة" : "Review"}
                      </button>
                      <button
                        type="button"
                        data-testid="recon-close-btn"
                        disabled={!isOnline || busy}
                        onClick={async () => {
                          await runAction(
                            () => apiClient.transitionBankReconciliation(aeId, reconDetail.session.id, { action: "close" }),
                            "Session closed"
                          );
                          await loadReconDetail(reconDetail.session.id);
                        }}
                        className="px-3 py-1.5 rounded bg-[#155E59] text-white text-xs font-medium"
                      >
                        {locale === "ar" ? "إغلاق الجلسة" : "Close Session"}
                      </button>
                      <input
                        data-testid="recon-reopen-reason-input"
                        value={reopenReason}
                        onChange={(e) => setReopenReason(e.target.value)}
                        placeholder={locale === "ar" ? "سبب إعادة الفتح..." : "Reopen reason..."}
                        className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                      <button
                        type="button"
                        data-testid="recon-reopen-btn"
                        disabled={!isOnline || busy}
                        onClick={async () => {
                          await runAction(
                            () =>
                              apiClient.transitionBankReconciliation(aeId, reconDetail.session.id, {
                                action: "reopen",
                                reason: reopenReason.trim() || "Audit adjustment required",
                              }),
                            "Session reopened"
                          );
                          await loadReconDetail(reconDetail.session.id);
                        }}
                        className="px-3 py-1.5 rounded border border-amber-400 text-amber-800 dark:text-amber-300 text-xs font-medium"
                      >
                        {locale === "ar" ? "إعادة فتح" : "Reopen"}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Match Workbench */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div>
                  <h4 className="text-xs font-semibold mb-2">{locale === "ar" ? "بنود الكشف البنكي" : "Statement Lines"}</h4>
                  <div className="max-h-56 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded">
                    <table className="w-full text-xs">
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {reconDetail.statement_lines.map((l) => (
                          <tr
                            key={l.id}
                            onClick={() => setSelectedStmtLineId(l.id)}
                            className={`cursor-pointer ${
                              selectedStmtLineId === l.id ? "bg-teal-50 dark:bg-teal-950/50" : ""
                            }`}
                          >
                            <td className="p-2 font-mono-tabular">{l.txn_date}</td>
                            <td className="p-2">{l.description}</td>
                            <td className="p-2 text-end font-mono-tabular">{l.amount_minor}</td>
                            <td className="p-2 text-end font-mono-tabular text-slate-500">M:{l.matched_minor}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div>
                  <h4 className="text-xs font-semibold mb-2">{locale === "ar" ? "قيود الأستاذ العام للبنك" : "Ledger Bank Postings"}</h4>
                  <div className="max-h-56 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded">
                    <table className="w-full text-xs">
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {reconDetail.ledger_postings.map((p) => (
                          <tr
                            key={p.posting_id}
                            onClick={() => setSelectedPostingId(p.posting_id)}
                            className={`cursor-pointer ${
                              selectedPostingId === p.posting_id ? "bg-teal-50 dark:bg-teal-950/50" : ""
                            }`}
                          >
                            <td className="p-2 font-mono-tabular">{p.entry_date}</td>
                            <td className="p-2">{p.je_document_number} · {p.memo}</td>
                            <td className="p-2 text-end font-mono-tabular">{p.amount_minor}</td>
                            <td className="p-2 text-end font-mono-tabular text-slate-500">M:{p.matched_minor}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {hasPerm(tenantContext, "bank_reconciliation.match") && (
                <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <input
                    data-testid="recon-match-amount-input"
                    dir="ltr"
                    value={matchAmtMinor}
                    onChange={(e) => setMatchAmtMinor(e.target.value)}
                    placeholder="Matched Amount Minor"
                    className="px-3 py-1.5 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-48"
                  />
                  <button
                    type="button"
                    data-testid="recon-match-btn"
                    disabled={!isOnline || busy || !selectedStmtLineId || !selectedPostingId}
                    onClick={async () => {
                      const post = reconDetail.ledger_postings.find((p) => p.posting_id === selectedPostingId);
                      if (!post) return;
                      await runAction(
                        () =>
                          apiClient.matchBankStatementLine(aeId, reconDetail.session.id, {
                            statement_line_id: selectedStmtLineId,
                            allocations: [
                              {
                                journal_entry_id: post.journal_entry_id,
                                posting_id: post.posting_id,
                                matched_amount_minor: matchAmtMinor.trim(),
                              },
                            ],
                          }),
                        "Statement line matched"
                      );
                      await loadReconDetail(reconDetail.session.id);
                    }}
                    className="px-3 py-1.5 rounded bg-[#155E59] text-white text-xs font-medium disabled:opacity-40"
                  >
                    {locale === "ar" ? "مطابقة السطر المحدد" : "Match Selected"}
                  </button>

                  {reconDetail.matches
                    .filter((m) => m.is_active)
                    .map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        data-testid={`recon-unmatch-${m.id}`}
                        disabled={!isOnline || busy}
                        onClick={async () => {
                          await runAction(
                            () =>
                              apiClient.unmatchBankStatementLine(aeId, reconDetail.session.id, {
                                match_id: m.id,
                                reason: "Manual unmatch in workbench",
                              }),
                            "Match removed"
                          );
                          await loadReconDetail(reconDetail.session.id);
                        }}
                        className="px-2.5 py-1 rounded border border-rose-300 text-rose-700 text-[11px]"
                      >
                        Unmatch {m.matched_amount_minor}
                      </button>
                    ))}
                </div>
              )}

              {/* Bank Fee / Interest Adjustment */}
              {hasPerm(tenantContext, "bank_reconciliation.match") && (
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                  <h4 className="text-xs font-semibold">{locale === "ar" ? "تسجيل رسوم بنكية أو فوائد دائنة" : "Bank Fee / Interest Adjustment"}</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                    <select
                      data-testid="recon-adj-type-select"
                      value={adjType}
                      onChange={(e) => setAdjType(e.target.value as typeof adjType)}
                      className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="bank_fee">bank_fee</option>
                      <option value="interest_income">interest_income</option>
                      <option value="other_bank_charge">other_bank_charge</option>
                    </select>
                    <input
                      data-testid="recon-adj-amount-input"
                      dir="ltr"
                      value={adjAmtMinor}
                      onChange={(e) => setAdjAmtMinor(e.target.value)}
                      placeholder="Amount Minor"
                      className="px-3 py-1.5 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <select
                      data-testid="recon-adj-offset-select"
                      value={adjOffsetAcctId}
                      onChange={(e) => setAdjOffsetAcctId(e.target.value)}
                      className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="">{locale === "ar" ? "الحساب المقابل..." : "Offset Account..."}</option>
                      {offsetAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.code} - {a.name}
                        </option>
                      ))}
                    </select>
                    <input
                      data-testid="recon-adj-desc-input"
                      value={adjDesc}
                      onChange={(e) => setAdjDesc(e.target.value)}
                      placeholder="Description"
                      className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <button
                      type="button"
                      data-testid="recon-adj-submit-btn"
                      disabled={!isOnline || busy || !adjOffsetAcctId || !adjAmtMinor.trim()}
                      onClick={async () => {
                        await runAction(
                          () =>
                            apiClient.createBankReconAdjustment(aeId, reconDetail.session.id, {
                              fiscal_period_id: reconDetail.session.fiscal_period_id,
                              adjustment_date: reconDetail.session.statement_end_date,
                              adjustment_type: adjType,
                              amount_minor: adjAmtMinor.trim(),
                              offset_account_id: adjOffsetAcctId,
                              description: adjDesc.trim() || adjType,
                            }),
                          "Bank adjustment posted"
                        );
                        setAdjAmtMinor("");
                        setAdjDesc("");
                        await loadReconDetail(reconDetail.session.id);
                      }}
                      className="px-3 py-1.5 rounded bg-slate-800 text-white text-xs font-medium disabled:opacity-40"
                    >
                      {locale === "ar" ? "ترحيل التسوية" : "Post Adjustment"}
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
};
