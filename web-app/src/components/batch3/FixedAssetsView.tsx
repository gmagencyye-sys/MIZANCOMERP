import React, { useMemo, useState } from "react";
import { Boxes, Calculator, CheckCircle2, RotateCcw } from "lucide-react";
import type { LocaleCode } from "../../domain/i18n";
import type { ActiveTenantContext } from "../../domain/onlineOnlyGuard";
import type {
  Batch3BankAccount,
  Batch3CashAccount,
  Batch3DepreciationRun,
  Batch3FixedAsset,
  Batch3FixedAssetCategory,
  Batch3FixedAssetsReconReport,
  EntityContextData,
  MizanWebApiClient,
} from "../../api/mizanApiClient";
import {
  Batch3FeedbackBanner,
  formatMoneySafe,
  hasPerm,
  resolveDefaultPeriodDate,
  useBusyAction,
  type Batch3Feedback,
} from "./Batch3Shared";

interface FixedAssetsViewProps {
  readonly locale: LocaleCode;
  readonly isOnline: boolean;
  readonly tenantContext: ActiveTenantContext;
  readonly entityContext: EntityContextData | null;
  readonly apiClient: MizanWebApiClient;
  readonly categories: readonly Batch3FixedAssetCategory[];
  readonly assets: readonly Batch3FixedAsset[];
  readonly depreciationRuns: readonly Batch3DepreciationRun[];
  readonly reconReport: Batch3FixedAssetsReconReport | null;
  readonly cashAccounts: readonly Batch3CashAccount[];
  readonly bankAccounts: readonly Batch3BankAccount[];
  readonly onRefreshAll: () => Promise<void>;
}

export const FixedAssetsView: React.FC<FixedAssetsViewProps> = ({
  locale,
  isOnline,
  tenantContext,
  entityContext,
  apiClient,
  categories,
  assets,
  depreciationRuns,
  reconReport,
  cashAccounts,
  bankAccounts,
  onRefreshAll,
}) => {
  const [subTab, setSubTab] = useState<"register" | "depreciation">("register");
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

  const postableAccounts = useMemo(
    () => (entityContext?.ledger_accounts ?? []).filter((a) => a.is_postable),
    [entityContext]
  );

  // Category Form
  const [catCode, setCatCode] = useState("");
  const [catName, setCatName] = useState("");
  const [catLife, setCatLife] = useState("12");
  const [catAssetAcc, setCatAssetAcc] = useState("");
  const [catAccumAcc, setCatAccumAcc] = useState("");
  const [catDeprAcc, setCatDeprAcc] = useState("");
  const [catDispAcc, setCatDispAcc] = useState("");

  // Asset Form
  const [assetCode, setAssetCode] = useState("");
  const [assetName, setAssetName] = useState("");
  const [assetCatId, setAssetCatId] = useState("");
  const [assetAcqDate, setAssetAcqDate] = useState("");
  const [assetCostMinor, setAssetCostMinor] = useState("");
  const [assetSalvageMinor, setAssetSalvageMinor] = useState("0");
  const [assetLifeMonths, setAssetLifeMonths] = useState("12");
  const [assetSourceType, setAssetSourceType] = useState<"manual_cash" | "manual_bank" | "supplier_invoice_line" | "cip" | "opening">("manual_cash");
  const [assetSourceId, setAssetSourceId] = useState("");

  // Capitalize & Dispose Controls
  const [capCashId, setCapCashId] = useState("");
  const [capPeriodId, setCapPeriodId] = useState("");
  const [dispProceedsMinor, setDispProceedsMinor] = useState("0");
  const [dispBankId, setDispBankId] = useState("");
  const [dispReason, setDispReason] = useState("");

  // Depreciation Run
  const [depPeriodId, setDepPeriodId] = useState("");
  const [depDate, setDepDate] = useState("");
  const [depRevReason, setDepRevReason] = useState("");

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
            <Boxes className="w-5 h-5 text-[#155E59]" />
            <span>{locale === "ar" ? "الأصول الثابتة والإهلاك والاستبعاد (M32 / M33)" : "Fixed Assets, Depreciation & Disposal (M32 / M33)"}</span>
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
            {locale === "ar"
              ? "فئات الأصول، الرسملة الموثّقة دون تكرار، الإهلاك بالقسط الثابت مع Maker-Checker، والاستبعاد والمطابقة."
              : "Asset categories, deduplicated capitalization, Maker-Checker straight-line depreciation, disposal NBV/gain-loss, and GL reconciliation."}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="assets-tab-register"
            onClick={() => setSubTab("register")}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold ${
              subTab === "register"
                ? "bg-[#155E59] text-white"
                : "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
            }`}
          >
            {locale === "ar" ? "سجل الأصول والرسملة" : "Asset Register"}
          </button>
          <button
            type="button"
            data-testid="assets-tab-depreciation"
            onClick={() => setSubTab("depreciation")}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold ${
              subTab === "depreciation"
                ? "bg-[#155E59] text-white"
                : "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
            }`}
          >
            {locale === "ar" ? "تشغيل الإهلاك" : "Depreciation Runs"}
          </button>
        </div>
      </div>

      {/* FA Recon Strip */}
      {reconReport && (
        <div
          data-testid="fa-reconciliation-card"
          className="grid grid-cols-2 sm:grid-cols-5 gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 text-xs"
        >
          <div>
            <div className="text-slate-500">{locale === "ar" ? "إجمالي التكلفة" : "Gross Cost"}</div>
            <div className="font-mono-tabular font-bold">{formatMoneySafe(reconReport.gross_cost_minor, baseScale, baseCurrency)}</div>
          </div>
          <div>
            <div className="text-slate-500">{locale === "ar" ? "مجمع الإهلاك" : "Accum. Depr"}</div>
            <div className="font-mono-tabular font-bold">{formatMoneySafe(reconReport.accum_depr_minor, baseScale, baseCurrency)}</div>
          </div>
          <div>
            <div className="text-slate-500">{locale === "ar" ? "صافي الدفتر المساعد" : "Subledger NBV"}</div>
            <div className="font-mono-tabular font-bold">{formatMoneySafe(reconReport.subledger_minor, baseScale, baseCurrency)}</div>
          </div>
          <div>
            <div className="text-slate-500">{locale === "ar" ? "رصيد الأستاذ العام" : "GL Balance"}</div>
            <div className="font-mono-tabular font-bold">{formatMoneySafe(reconReport.gl_minor, baseScale, baseCurrency)}</div>
          </div>
          <div>
            <div className="text-slate-500">{locale === "ar" ? "الفرق والمطابقة" : "Variance"}</div>
            <div className="font-mono-tabular font-bold flex items-center gap-1">
              <span data-testid="fa-reconciliation-variance">{reconReport.variance_minor}</span>
              {reconReport.reconciled && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
            </div>
          </div>
        </div>
      )}

      <Batch3FeedbackBanner feedback={feedback} />

      {subTab === "register" && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Create Category */}
            {hasPerm(tenantContext, "fixed_asset.create") && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await runAction(
                    () =>
                      apiClient.createFixedAssetCategory(aeId, {
                        code: catCode.trim(),
                        name: catName.trim(),
                        default_useful_life_months: Number(catLife || "12"),
                        asset_account_id: catAssetAcc,
                        accum_depr_account_id: catAccumAcc,
                        depr_expense_account_id: catDeprAcc,
                        disposal_gain_loss_account_id: catDispAcc,
                      }),
                    "Fixed asset category created"
                  );
                  setCatCode("");
                  setCatName("");
                }}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3"
              >
                <h2 className="text-sm font-semibold">{locale === "ar" ? "فئة أصول جديدة" : "Create Asset Category"}</h2>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    data-testid="fa-cat-code-input"
                    required
                    value={catCode}
                    onChange={(e) => setCatCode(e.target.value)}
                    placeholder="Code (IT-EQ)"
                    className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <input
                    data-testid="fa-cat-name-input"
                    required
                    value={catName}
                    onChange={(e) => setCatName(e.target.value)}
                    placeholder="Category Name"
                    className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <input
                    data-testid="fa-cat-life-input"
                    type="number"
                    min={1}
                    value={catLife}
                    onChange={(e) => setCatLife(e.target.value)}
                    placeholder="Months"
                    className="px-2.5 py-1.5 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <select
                    required
                    data-testid="fa-cat-asset-acc"
                    value={catAssetAcc}
                    onChange={(e) => setCatAssetAcc(e.target.value)}
                    className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">Asset Cost GL...</option>
                    {postableAccounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.code} - {a.name}</option>
                    ))}
                  </select>
                  <select
                    required
                    data-testid="fa-cat-accum-acc"
                    value={catAccumAcc}
                    onChange={(e) => setCatAccumAcc(e.target.value)}
                    className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">Accum. Depr GL...</option>
                    {postableAccounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.code} - {a.name}</option>
                    ))}
                  </select>
                  <select
                    required
                    data-testid="fa-cat-depr-acc"
                    value={catDeprAcc}
                    onChange={(e) => setCatDeprAcc(e.target.value)}
                    className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">Depr Expense GL...</option>
                    {postableAccounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.code} - {a.name}</option>
                    ))}
                  </select>
                  <select
                    required
                    data-testid="fa-cat-disp-acc"
                    value={catDispAcc}
                    onChange={(e) => setCatDispAcc(e.target.value)}
                    className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">Disposal Gain/Loss GL...</option>
                    {postableAccounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.code} - {a.name}</option>
                    ))}
                  </select>
                </div>
                <button
                  type="submit"
                  data-testid="create-fa-cat-btn"
                  disabled={!isOnline || busy}
                  className="px-3.5 py-1.5 rounded bg-[#155E59] text-white text-xs font-semibold"
                >
                  {locale === "ar" ? "إضافة الفئة" : "Create Category"}
                </button>
              </form>
            )}

            {/* Create Fixed Asset */}
            {hasPerm(tenantContext, "fixed_asset.create") && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await runAction(
                    () =>
                      apiClient.createFixedAsset(aeId, {
                        asset_code: assetCode.trim(),
                        name: assetName.trim(),
                        category_id: assetCatId || categories[0]?.id,
                        acquisition_date: assetAcqDate || defaultDate,
                        in_service_date: assetAcqDate || defaultDate,
                        currency_code: baseCurrency,
                        exchange_rate: "1.000000",
                        acquisition_cost_minor: assetCostMinor.trim(),
                        salvage_value_minor: assetSalvageMinor.trim() || "0",
                        useful_life_months: Number(assetLifeMonths || "12"),
                        depreciation_method: "straight_line",
                        source_type: assetSourceType,
                        source_id: assetSourceId.trim() || undefined,
                      }),
                    "Fixed asset registered"
                  );
                  setAssetCode("");
                  setAssetName("");
                  setAssetCostMinor("");
                }}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3"
              >
                <h2 className="text-sm font-semibold">{locale === "ar" ? "تسجيل أصل ثابت" : "Register Fixed Asset"}</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    data-testid="fa-code-input"
                    required
                    value={assetCode}
                    onChange={(e) => setAssetCode(e.target.value)}
                    placeholder="Asset Code (FA-01)"
                    className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <input
                    data-testid="fa-name-input"
                    required
                    value={assetName}
                    onChange={(e) => setAssetName(e.target.value)}
                    placeholder="Asset Name"
                    className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <select
                    data-testid="fa-category-select"
                    value={assetCatId || categories[0]?.id || ""}
                    onChange={(e) => setAssetCatId(e.target.value)}
                    className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">Category...</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>{c.code} - {c.name}</option>
                    ))}
                  </select>
                  <input
                    type="date"
                    data-testid="fa-acq-date-input"
                    value={assetAcqDate || defaultDate}
                    onChange={(e) => setAssetAcqDate(e.target.value)}
                    className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <input
                    data-testid="fa-cost-input"
                    required
                    dir="ltr"
                    value={assetCostMinor}
                    onChange={(e) => setAssetCostMinor(e.target.value)}
                    placeholder="Acquisition Cost Minor"
                    className="px-2.5 py-1.5 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <input
                    data-testid="fa-salvage-input"
                    dir="ltr"
                    value={assetSalvageMinor}
                    onChange={(e) => setAssetSalvageMinor(e.target.value)}
                    placeholder="Salvage Minor"
                    className="px-2.5 py-1.5 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <input
                    data-testid="fa-life-input"
                    type="number"
                    min={1}
                    value={assetLifeMonths}
                    onChange={(e) => setAssetLifeMonths(e.target.value)}
                    placeholder="Useful Life Months"
                    className="px-2.5 py-1.5 text-xs font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <div className="flex gap-1.5">
                    <select
                      data-testid="fa-source-type-select"
                      value={assetSourceType}
                      onChange={(e) => setAssetSourceType(e.target.value as typeof assetSourceType)}
                      className="px-2 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="manual_cash">manual_cash</option>
                      <option value="manual_bank">manual_bank</option>
                      <option value="supplier_invoice_line">supplier_invoice_line</option>
                      <option value="cip">cip</option>
                      <option value="opening">opening</option>
                    </select>
                    <input
                      data-testid="fa-source-id-input"
                      value={assetSourceId}
                      onChange={(e) => setAssetSourceId(e.target.value)}
                      placeholder="Source Ref (Dedup)"
                      className="flex-1 px-2 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  data-testid="create-fa-btn"
                  disabled={!isOnline || busy}
                  className="px-3.5 py-1.5 rounded bg-[#155E59] text-white text-xs font-semibold"
                >
                  {locale === "ar" ? "تسجيل الأصل" : "Register Asset"}
                </button>
              </form>
            )}
          </div>

          {/* Assets Table */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">{locale === "ar" ? "سجل الأصول الثابتة" : "Fixed Assets Register"}</h3>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  data-testid="fa-cap-period-select"
                  value={capPeriodId || defaultPeriodId}
                  onChange={(e) => setCapPeriodId(e.target.value)}
                  className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {openPeriods.map((p) => (
                    <option key={p.id} value={p.id}>Period: {p.period_code}</option>
                  ))}
                </select>
                <select
                  data-testid="fa-cap-cash-select"
                  value={capCashId || cashAccounts[0]?.id || ""}
                  onChange={(e) => setCapCashId(e.target.value)}
                  className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {cashAccounts.map((c) => (
                    <option key={c.id} value={c.id}>Cap Cash: {c.code}</option>
                  ))}
                </select>
                <select
                  data-testid="fa-disp-bank-select"
                  value={dispBankId || bankAccounts[0]?.id || ""}
                  onChange={(e) => setDispBankId(e.target.value)}
                  className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {bankAccounts.map((b) => (
                    <option key={b.id} value={b.id}>Proceeds Bank: {b.code}</option>
                  ))}
                </select>
                <input
                  data-testid="fa-disp-proceeds-input"
                  dir="ltr"
                  value={dispProceedsMinor}
                  onChange={(e) => setDispProceedsMinor(e.target.value)}
                  placeholder="Disposal Proceeds Minor"
                  className="w-32 px-2 py-1 font-mono-tabular rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  value={dispReason}
                  onChange={(e) => setDispReason(e.target.value)}
                  placeholder="Disposal reason"
                  className="w-36 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-2 px-3 text-start">Code</th>
                    <th className="py-2 px-3 text-start">Name</th>
                    <th className="py-2 px-3 text-start">Status</th>
                    <th className="py-2 px-3 text-end">Cost</th>
                    <th className="py-2 px-3 text-end">Accum. Depr</th>
                    <th className="py-2 px-3 text-end">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {assets.map((fa) => (
                    <tr key={fa.id}>
                      <td className="py-2 px-3 font-mono-tabular font-semibold">{fa.asset_code}</td>
                      <td className="py-2 px-3">{fa.name}</td>
                      <td className="py-2 px-3 uppercase font-semibold">{fa.status}</td>
                      <td className="py-2 px-3 text-end font-mono-tabular">
                        {formatMoneySafe(fa.acquisition_cost_base_minor, baseScale, baseCurrency)}
                      </td>
                      <td className="py-2 px-3 text-end font-mono-tabular">
                        {formatMoneySafe(fa.accumulated_depreciation_base_minor, baseScale, baseCurrency)}
                      </td>
                      <td className="py-2 px-3 text-end space-x-1.5">
                        {fa.status === "proposed" && hasPerm(tenantContext, "fixed_asset.capitalize") && (
                          <button
                            type="button"
                            data-testid={`capitalize-fa-${fa.asset_code}`}
                            disabled={!isOnline || busy}
                            onClick={() =>
                              void runAction(
                                () =>
                                  apiClient.capitalizeFixedAsset(aeId, fa.id, {
                                    fiscal_period_id: capPeriodId || defaultPeriodId,
                                    capitalization_date: resolveDefaultPeriodDate(entityContext, capPeriodId || defaultPeriodId),
                                    in_service_date: fa.in_service_date || fa.acquisition_date,
                                    payment_source: "cash",
                                    cash_account_id: capCashId || cashAccounts[0]?.id,
                                  }),
                                `${fa.asset_code} capitalized`
                              )
                            }
                            className="px-2 py-1 rounded bg-[#155E59] text-white text-[11px]"
                          >
                            Capitalize
                          </button>
                        )}
                        {fa.status !== "proposed" &&
                          fa.status !== "disposed" &&
                          hasPerm(tenantContext, "fixed_asset.dispose") && (
                            <button
                              type="button"
                              data-testid={`dispose-fa-${fa.asset_code}`}
                              disabled={!isOnline || busy}
                              onClick={() => {
                                const proceeds = dispProceedsMinor.trim() || "0";
                                const pId = capPeriodId || defaultPeriodId;
                                const payload: Record<string, unknown> = {
                                  fiscal_period_id: pId,
                                  disposal_date: resolveDefaultPeriodDate(entityContext, pId),
                                  disposal_type: proceeds === "0" ? "scrap" : "sale",
                                  currency_code: baseCurrency,
                                  exchange_rate: "1.000000",
                                  proceeds_minor: proceeds,
                                  reason: dispReason.trim() || "Asset retirement",
                                };
                                if (proceeds !== "0") {
                                  payload.proceeds_account_type = "bank";
                                  payload.bank_account_id = dispBankId || bankAccounts[0]?.id;
                                }
                                void runAction(
                                  () => apiClient.disposeFixedAsset(aeId, fa.id, payload),
                                  `${fa.asset_code} disposed`
                                );
                              }}
                              className="px-2 py-1 rounded border border-rose-300 text-rose-700 text-[11px]"
                            >
                              Dispose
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

      {subTab === "depreciation" && (
        <div className="space-y-6">
          {hasPerm(tenantContext, "depreciation.preview") && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const pId = depPeriodId || defaultPeriodId;
                const p = entityContext?.fiscal_periods.find((x) => x.id === pId);
                await runAction(
                  () =>
                    apiClient.createDepreciationRun(aeId, {
                      fiscal_period_id: pId,
                      run_date: depDate || p?.end_date || defaultDate,
                    }),
                  "Depreciation run calculated"
                );
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 flex flex-wrap items-center gap-3"
            >
              <Calculator className="w-4 h-4 text-[#155E59]" />
              <select
                data-testid="depr-period-select"
                value={depPeriodId || defaultPeriodId}
                onChange={(e) => setDepPeriodId(e.target.value)}
                className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {openPeriods.map((p) => (
                  <option key={p.id} value={p.id}>{p.period_code} ({p.end_date})</option>
                ))}
              </select>
              <input
                type="date"
                data-testid="depr-run-date-input"
                value={depDate || entityContext?.fiscal_periods.find((p) => p.id === (depPeriodId || defaultPeriodId))?.end_date || defaultDate}
                onChange={(e) => setDepDate(e.target.value)}
                className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <button
                type="submit"
                data-testid="create-depr-run-btn"
                disabled={!isOnline || busy}
                className="px-4 py-1.5 rounded bg-[#155E59] text-white text-xs font-semibold"
              >
                {locale === "ar" ? "احتساب الإهلاك الدوري" : "Calculate Depreciation Run"}
              </button>
            </form>
          )}

          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{locale === "ar" ? "دفعات الإهلاك" : "Depreciation Runs"}</h3>
              <input
                value={depRevReason}
                onChange={(e) => setDepRevReason(e.target.value)}
                placeholder="Reversal reason..."
                className="px-2.5 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-2 px-3 text-start">Doc #</th>
                    <th className="py-2 px-3 text-start">Run Date</th>
                    <th className="py-2 px-3 text-start">Status</th>
                    <th className="py-2 px-3 text-end">Total</th>
                    <th className="py-2 px-3 text-end">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {depreciationRuns.map((dr) => {
                    const drStatus = dr.workflow_status ?? dr.status;
                    return (
                    <tr key={dr.id}>
                      <td className="py-2 px-3 font-mono-tabular font-semibold">{dr.document_number}</td>
                      <td className="py-2 px-3 font-mono-tabular">{dr.run_date}</td>
                      <td className="py-2 px-3 uppercase font-semibold">{drStatus}</td>
                      <td className="py-2 px-3 text-end font-mono-tabular">
                        {formatMoneySafe(dr.total_depreciation_minor, baseScale, baseCurrency)}
                      </td>
                      <td className="py-2 px-3 text-end space-x-1.5">
                        {drStatus === "calculated" && hasPerm(tenantContext, "depreciation.post") && (
                          <button
                            type="button"
                            data-testid={`review-depr-${dr.document_number}`}
                            disabled={!isOnline || busy}
                            onClick={() =>
                              void runAction(
                                () => apiClient.transitionDepreciationRun(aeId, dr.id, { action: "review" }),
                                `${dr.document_number} reviewed`
                              )
                            }
                            className="px-2 py-1 rounded bg-slate-700 text-white text-[11px]"
                          >
                            Review
                          </button>
                        )}
                        {drStatus === "reviewed" && hasPerm(tenantContext, "approval.approve") && (
                          <button
                            type="button"
                            data-testid={`approve-depr-${dr.document_number}`}
                            disabled={!isOnline || busy}
                            onClick={() =>
                              void runAction(
                                () => apiClient.transitionDepreciationRun(aeId, dr.id, { action: "approve" }),
                                `${dr.document_number} approved`
                              )
                            }
                            className="px-2 py-1 rounded bg-[#155E59] text-white text-[11px]"
                          >
                            Approve
                          </button>
                        )}
                        {drStatus === "approved" && hasPerm(tenantContext, "depreciation.post") && (
                          <button
                            type="button"
                            data-testid={`post-depr-${dr.document_number}`}
                            disabled={!isOnline || busy}
                            onClick={() =>
                              void runAction(
                                () => apiClient.transitionDepreciationRun(aeId, dr.id, { action: "post", confirm_post: true }),
                                `${dr.document_number} posted`
                              )
                            }
                            className="px-2 py-1 rounded bg-indigo-700 text-white text-[11px]"
                          >
                            Post
                          </button>
                        )}
                        {drStatus === "posted" && !dr.reversal_of_id && hasPerm(tenantContext, "depreciation.reverse") && (
                          <button
                            type="button"
                            disabled={!isOnline || busy}
                            onClick={() =>
                              void runAction(
                                () =>
                                  apiClient.reverseDepreciationRun(aeId, dr.id, {
                                    reversal_date: dr.run_date,
                                    reason: depRevReason.trim() || "Depreciation reversal",
                                  }),
                                `${dr.document_number} reversed`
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
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
