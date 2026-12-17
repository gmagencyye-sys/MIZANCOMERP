import React, { useState } from "react";
import type { MizanWebApiClient, MeWorkspacesResult } from "../../api/mizanApiClient";
import type { LocaleCode, Dictionary } from "../../domain/i18n";

export interface OnboardingWizardViewProps {
  readonly locale: LocaleCode;
  readonly dict: Dictionary;
  readonly isOnline: boolean;
  readonly apiClient: MizanWebApiClient;
  readonly meWorkspaces: MeWorkspacesResult | null;
  readonly onWorkspaceSwitched: (workspaceId: string, entityId: string) => void;
  readonly onRefreshWorkspaces: () => Promise<void>;
}

type OnboardingMode = "FREELANCER_MICRO" | "DISTRIBUTED_RETAIL_ENTERPRISE" | "HOLDING_CONGLOMERATE";

export const OnboardingWizardView: React.FC<OnboardingWizardViewProps> = ({
  locale,
  dict,
  isOnline,
  apiClient,
  meWorkspaces,
  onWorkspaceSwitched,
  onRefreshWorkspaces,
}) => {
  const isAr = locale === "ar";
  const [mode, setMode] = useState<OnboardingMode>("DISTRIBUTED_RETAIL_ENTERPRISE");
  const [legalName, setLegalName] = useState("");
  const [tradeName, setTradeName] = useState("");
  const [currency, setCurrency] = useState("SAR");
  const [fiscalYearStart, setFiscalYearStart] = useState("2026-01-01");
  const [branchCode, setBranchCode] = useState("HQ");
  const [branchName, setBranchName] = useState(isAr ? "الفرع الرئيسي" : "Main Branch");

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Switch profile mode state
  const [targetMode, setTargetMode] = useState<OnboardingMode>("DISTRIBUTED_RETAIL_ENTERPRISE");
  const [modeBusy, setModeBusy] = useState(false);

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!legalName.trim() || !currency.trim()) {
      setError(isAr ? "يرجى تعبئة الاسم القانوني ورمز العملة." : "Legal name and currency code are required.");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const branches =
        mode === "FREELANCER_MICRO"
          ? undefined
          : [{ code: branchCode.trim() || "HQ", name: branchName.trim() || "Main Branch" }];

      const res = await apiClient.onboardBootstrap({
        mode,
        entity_legal_name: legalName.trim(),
        trade_name: tradeName.trim() || undefined,
        base_currency: currency.trim().toUpperCase(),
        initial_fiscal_year_start: fiscalYearStart || undefined,
        operating_branches: branches,
      });

      if (!res.ok || !res.data) {
        setError(res.errorMessage || (isAr ? "فشل إنشاء المنشأة." : "Failed to bootstrap entity."));
        return;
      }

      setMessage(
        isAr
          ? `تم إنشاء مساحة العمل '${res.data.workspace_name}' والمنشأة '${res.data.legal_name}' بنجاح!`
          : `Workspace '${res.data.workspace_name}' and Entity '${res.data.legal_name}' created successfully!`
      );
      await onRefreshWorkspaces();
      onWorkspaceSwitched(res.data.workspace_id, res.data.accounting_entity_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Onboarding failed");
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchMode = async () => {
    setModeBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiClient.switchProfileMode({ target_profile_mode: targetMode });
      if (res.ok) {
        setMessage(
          isAr
            ? `تم تحديث وضع الحساب إلى: ${targetMode}`
            : `Profile mode upgraded/switched to: ${targetMode}`
        );
        await onRefreshWorkspaces();
      } else {
        setError(res.errorMessage || "Failed to switch mode");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Mode switch error");
    } finally {
      setModeBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 shadow-xs">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 mb-2">
          {dict.onboardingTitle}
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-400 mb-6">
          {isAr
            ? "التسجيل الذاتي والتهيئة الذرية لمساحة العمل والمنشأة المحاسبية مع شجرة الحسابات والدفاتر وفق الأوضاع التشغيلية الثلاثة."
            : "Self-registration and atomic provisioning for workspace, accounting entity, and chart of accounts across 3 operating modes."}
        </p>

        {message && (
          <div className="mb-4 p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-md text-xs text-emerald-700 dark:text-emerald-300">
            {message}
          </div>
        )}

        {error && (
          <div className="mb-4 p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-md text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={handleBootstrap} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isAr ? "نمط المنشأة التشغيلي" : "Operating Architecture Mode"}
            </label>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => setMode("FREELANCER_MICRO")}
                className={`p-3 text-start rounded-lg border text-xs transition-colors ${
                  mode === "FREELANCER_MICRO"
                    ? "border-teal-600 bg-teal-50 dark:bg-teal-950/30 text-teal-900 dark:text-teal-200"
                    : "border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40 text-slate-700 dark:text-slate-300"
                }`}
              >
                <div className="font-bold mb-1">
                  {isAr ? "مهني حر / منشأة صغرى" : "Freelancer / Micro"}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {isAr
                    ? "شجرة حسابات مبسّطة، فرع واحد، بدون فواتير معقدة"
                    : "Streamlined single-branch COA, simple ledger, direct receipts"}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setMode("DISTRIBUTED_RETAIL_ENTERPRISE")}
                className={`p-3 text-start rounded-lg border text-xs transition-colors ${
                  mode === "DISTRIBUTED_RETAIL_ENTERPRISE"
                    ? "border-teal-600 bg-teal-50 dark:bg-teal-950/30 text-teal-900 dark:text-teal-200"
                    : "border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40 text-slate-700 dark:text-slate-300"
                }`}
              >
                <div className="font-bold mb-1">
                  {isAr ? "تجزئة وشبكات فروع" : "Distributed Retail"}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {isAr
                    ? "تعدد الفروع، مستودعات، نقاط بيع POS، باركود ودفعات"
                    : "Multi-branch, multi-warehouse, POS lanes, barcodes & batches"}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setMode("HOLDING_CONGLOMERATE")}
                className={`p-3 text-start rounded-lg border text-xs transition-colors ${
                  mode === "HOLDING_CONGLOMERATE"
                    ? "border-teal-600 bg-teal-50 dark:bg-teal-950/30 text-teal-900 dark:text-teal-200"
                    : "border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40 text-slate-700 dark:text-slate-300"
                }`}
              >
                <div className="font-bold mb-1">
                  {isAr ? "مجموعة قابضة / تكتل" : "Holding Conglomerate"}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {isAr
                    ? "تعدد الكيانات القانونية، حسابات وسيطة ومعاملات متبادلة"
                    : "Multi-entity consolidation, intercompany eliminations"}
                </div>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isAr ? "الاسم القانوني للمنشأة *" : "Legal Entity Name *"}
              </label>
              <input
                type="text"
                required
                value={legalName}
                onChange={(e) => setLegalName(e.target.value)}
                placeholder={isAr ? "شركة ميزان للتجارة المحدودة" : "Mizan Trading Co. LLC"}
                className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isAr ? "الاسم التجاري (اختياري)" : "Trade Name (Optional)"}
              </label>
              <input
                type="text"
                value={tradeName}
                onChange={(e) => setTradeName(e.target.value)}
                placeholder={isAr ? "ميزان كافيه" : "Mizan Retail"}
                className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isAr ? "رمز عملة الأساس (CON-13 بدون افتراض) *" : "Base Currency (ISO-4217, CON-13) *"}
              </label>
              <input
                type="text"
                required
                maxLength={3}
                value={currency}
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                placeholder="SAR / YER / USD / EUR"
                className="w-full px-3 py-2 text-xs uppercase border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isAr ? "بداية السنة المالية الأولى" : "Initial Fiscal Year Start"}
              </label>
              <input
                type="date"
                value={fiscalYearStart}
                onChange={(e) => setFiscalYearStart(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          {mode !== "FREELANCER_MICRO" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-3 bg-slate-50 dark:bg-slate-800/40 rounded-md border border-slate-200 dark:border-slate-800">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "رمز الفرع الأولي" : "Initial Branch Code"}
                </label>
                <input
                  type="text"
                  value={branchCode}
                  onChange={(e) => setBranchCode(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "اسم الفرع الأولي" : "Initial Branch Name"}
                </label>
                <input
                  type="text"
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
          )}

          <div className="pt-2">
            <button
              type="submit"
              disabled={busy || !isOnline}
              className="px-5 py-2.5 bg-[#155E59] hover:bg-[#114b47] text-white text-xs font-semibold rounded-md shadow-xs transition-colors disabled:opacity-50"
            >
              {busy ? (isAr ? "جارٍ الإنشاء..." : "Bootstrapping...") : (isAr ? "إنشاء وتفعيل المنشأة" : "Bootstrap Entity & Workspace")}
            </button>
          </div>
        </form>
      </div>

      {/* Profile Mode Switcher Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 shadow-xs">
        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 mb-2">
          {isAr ? "ترقية / تبديل وضع الحساب التشغيلي" : "Upgrade / Switch Operating Profile Mode"}
        </h3>
        <p className="text-xs text-slate-600 dark:text-slate-400 mb-4">
          {isAr
            ? "الوضع الحالي للمستخدم: "
            : "Current active user mode: "}
          <span className="font-semibold text-teal-600 dark:text-teal-400">
            {meWorkspaces?.principal?.profile_mode ?? "—"}
          </span>
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={targetMode}
            onChange={(e) => setTargetMode(e.target.value as OnboardingMode)}
            className="px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
          >
            <option value="FREELANCER_MICRO">FREELANCER_MICRO</option>
            <option value="DISTRIBUTED_RETAIL_ENTERPRISE">DISTRIBUTED_RETAIL_ENTERPRISE</option>
            <option value="HOLDING_CONGLOMERATE">HOLDING_CONGLOMERATE</option>
          </select>

          <button
            type="button"
            onClick={handleSwitchMode}
            disabled={modeBusy || !isOnline}
            className="px-4 py-2 border border-teal-600 text-teal-700 dark:text-teal-300 text-xs font-semibold rounded-md hover:bg-teal-50 dark:hover:bg-teal-950/30 transition-colors disabled:opacity-50"
          >
            {modeBusy ? (isAr ? "جارٍ التحديث..." : "Updating...") : (isAr ? "تحديث وضع الحساب" : "Switch Profile Mode")}
          </button>
        </div>
      </div>
    </div>
  );
};
