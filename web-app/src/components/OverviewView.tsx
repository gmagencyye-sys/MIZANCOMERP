import React, { useMemo, useState } from "react";
import { Lock, LogIn, LogOut, RefreshCw, Search, Server, ShieldCheck } from "lucide-react";
import type { Dictionary, LocaleCode } from "../domain/i18n";
import {
  WEB_V1_0_THIRTY_THREE_MODULES,
  type ModulePriority,
  type WorkspaceSectionId,
} from "../domain/modulesCatalog";
import type { ActiveTenantContext } from "../domain/onlineOnlyGuard";
import type { AuthSessionSnapshot } from "../auth/firebaseAuth";
import { validateApiOrigin } from "../security/originGuard";

interface OverviewViewProps {
  readonly locale: LocaleCode;
  readonly dict: Dictionary;
  readonly apiBaseUrl: string;
  readonly authSession: AuthSessionSnapshot;
  readonly authError: string | null;
  readonly authBusy: boolean;
  readonly tenantContext: ActiveTenantContext;
  readonly isSyncing: boolean;
  readonly lastSyncMessage: string | null;
  readonly onUpdateConfig: (next: {
    apiBaseUrl: string;
    tenantContext: ActiveTenantContext;
  }) => void;
  readonly onSignInEmail: (email: string, password: string) => Promise<void>;
  readonly onSignUpEmail?: (email: string, password: string) => Promise<void>;
  readonly onSignOut: () => Promise<void>;
  readonly onTriggerSync: () => void;
  readonly onNavigateSection: (section: WorkspaceSectionId) => void;
}

const PRIORITY_OPTIONS: readonly ("ALL" | ModulePriority)[] = [
  "ALL",
  "P0",
  "P1",
  "P2A",
  "P2B",
  "P2C",
];

export const OverviewView: React.FC<OverviewViewProps> = ({
  locale,
  dict,
  apiBaseUrl,
  authSession,
  authError,
  authBusy,
  tenantContext,
  isSyncing,
  lastSyncMessage,
  onUpdateConfig,
  onSignInEmail,
  onSignUpEmail,
  onSignOut,
  onTriggerSync,
  onNavigateSection,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [priorityFilter, setPriorityFilter] = useState<"ALL" | ModulePriority>("ALL");
  const [isSignUp, setIsSignUp] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const filteredModules = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return WEB_V1_0_THIRTY_THREE_MODULES.filter((mod) => {
      if (priorityFilter !== "ALL" && mod.priority !== priorityFilter) {
        return false;
      }
      if (!q) return true;
      return (
        mod.code.toLowerCase().includes(q) ||
        mod.nameEn.toLowerCase().includes(q) ||
        mod.nameAr.toLowerCase().includes(q) ||
        mod.canonicalPath.toLowerCase().includes(q) ||
        mod.requiredReadPermission.toLowerCase().includes(q)
      );
    });
  }, [searchQuery, priorityFilter]);

  return (
    <div className="space-y-6">
      {/* Page Title */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
            {dict.appTitle} — {dict.navOverview}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            {dict.appSubtitle}
          </p>
        </div>
        <button
          type="button"
          data-testid="connect-refresh-btn"
          onClick={onTriggerSync}
          disabled={isSyncing}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-[#155E59] hover:bg-[#0F4C48] disabled:opacity-50 text-white text-sm font-medium whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-4 h-4 ${isSyncing ? "animate-spin" : ""}`} />
          <span>{dict.connectAndRefresh}</span>
        </button>
      </div>

      {/* Real Firebase Authentication Panel (Identity Only — In-Memory Persistence) */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-[#155E59] shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {locale === "ar"
                  ? "مصادقة Firebase (الهوية فقط — في الذاكرة المؤقتة دون تخزين بالمتصفح)"
                  : "Firebase Authentication (Identity Only — Strict In-Memory Session)"}
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                {locale === "ar"
                  ? "يتم جلب رمز ID Token مباشرة من Firebase Auth وإرساله عبر Authorization: Bearer إلى الخادم الموحّد في الذاكرة المتطايرة للجلسة فقط دون تخزين دائم في المتصفح."
                  : "ID Tokens are fetched live from Firebase Auth in volatile session memory and sent via Authorization: Bearer to the unified backend with zero persistent browser storage."}
              </p>
            </div>
          </div>

          {authSession.signedIn && (
            <button
              type="button"
              disabled={authBusy}
              onClick={() => {
                void onSignOut();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-rose-300 dark:border-rose-800 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{locale === "ar" ? "تسجيل الخروج" : "Sign Out"}</span>
            </button>
          )}
        </div>

        {!authSession.configured ? (
          <div className="p-3 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200">
            {locale === "ar"
              ? "إغلاق آمن (Fail-Closed): متغيرات VITE_FIREBASE_* غير مهيأة في البيئة الحالية. لا توجد مفاتيح مدمجة في الكود."
              : "Fail-Closed: VITE_FIREBASE_* environment variables are not configured. Zero hardcoded credentials exist in source."}
          </div>
        ) : authSession.signedIn ? (
          <div data-testid="auth-signed-in" className="flex flex-wrap items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400 font-mono-tabular">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>
              {locale === "ar" ? "مسجل الدخول:" : "Signed in:"} {authSession.email ?? authSession.uid}
            </span>
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                authSession.emailVerified
                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                  : "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
              }`}
            >
              {authSession.emailVerified ? dict.emailVerifiedBadge : dict.emailUnverifiedBadge}
            </span>
          </div>
        ) : (
          <div className="space-y-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (isSignUp && onSignUpEmail) {
                  void onSignUpEmail(email, password).then(() => setPassword(""));
                } else {
                  void onSignInEmail(email, password).then(() => setPassword(""));
                }
              }}
              className="grid grid-cols-1 sm:grid-cols-3 gap-3"
            >
              <input
                type="email"
                data-testid="auth-email-input"
                dir="ltr"
                required
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={locale === "ar" ? "البريد الإلكتروني" : "Email address"}
                className="px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                type="password"
                data-testid="auth-password-input"
                dir="ltr"
                required
                autoComplete={isSignUp ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={locale === "ar" ? "كلمة المرور" : "Password"}
                className="px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <button
                type="submit"
                data-testid="auth-submit-btn"
                disabled={authBusy}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-md bg-[#155E59] hover:bg-[#0F4C48] disabled:opacity-50 text-white text-xs font-medium"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>{isSignUp ? dict.signUpTitle : (locale === "ar" ? "تسجيل الدخول" : "Sign In")}</span>
              </button>
            </form>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setIsSignUp((prev) => !prev)}
                className="text-[11px] text-[#155E59] hover:underline dark:text-teal-400 font-medium"
              >
                {isSignUp ? dict.toggleSignIn : dict.toggleSignUp}
              </button>
            </div>
          </div>
        )}

        {authError && (
          <div role="alert" className="text-xs font-mono-tabular text-rose-700 dark:text-rose-400">
            {authError}
          </div>
        )}
      </section>

      {/* Unified Backend Connection & Authoritative Entity Context Panel */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
        <div className="flex items-start gap-3 mb-4">
          <Server className="w-5 h-5 text-[#155E59] shrink-0 mt-0.5" />
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              {dict.backendConnectionTitle}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              {dict.backendConnectionDesc}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {dict.apiBaseUrlLabel}
            </label>
            <input
              type="url"
              data-testid="config-api-url"
              dir="ltr"
              value={apiBaseUrl}
              onChange={(e) =>
                onUpdateConfig({
                  apiBaseUrl: e.target.value,
                  tenantContext,
                })
              }
              placeholder="https://api.example.com"
              className="w-full px-3 py-2 text-xs font-mono-tabular rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
            {Boolean(apiBaseUrl.trim() && !validateApiOrigin(apiBaseUrl).ok) && (
              <p data-testid="origin-guard-warning" className="text-[11px] text-amber-600 dark:text-amber-400 mt-1 font-mono-tabular">
                {validateApiOrigin(apiBaseUrl).reason}
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {dict.entityIdLabel}
            </label>
            <input
              type="text"
              data-testid="config-entity-id"
              dir="ltr"
              value={tenantContext.accountingEntityId}
              onChange={(e) =>
                onUpdateConfig({
                  apiBaseUrl,
                  tenantContext: {
                    ...tenantContext,
                    accountingEntityId: e.target.value,
                  },
                })
              }
              placeholder="00000000-0000-4000-8000-000000000001"
              className="w-full px-3 py-2 text-xs font-mono-tabular rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {dict.periodIdLabel}
            </label>
            <input
              type="text"
              data-testid="config-period-id"
              dir="ltr"
              value={tenantContext.fiscalPeriodId}
              onChange={(e) =>
                onUpdateConfig({
                  apiBaseUrl,
                  tenantContext: {
                    ...tenantContext,
                    fiscalPeriodId: e.target.value,
                  },
                })
              }
              placeholder="00000000-0000-4000-8000-000000000002"
              className="w-full px-3 py-2 text-xs font-mono-tabular rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>
        </div>

        <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div data-testid="sync-status-msg" className="text-slate-600 dark:text-slate-400">
            {!apiBaseUrl.trim() ? (
              <span>
                <strong className="text-slate-800 dark:text-slate-200">
                  {dict.unconfiguredTitle}:
                </strong>{" "}
                {dict.unconfiguredBody}
              </span>
            ) : (
              <span>{lastSyncMessage ?? dict.onlineOnlyNotice}</span>
            )}
          </div>
          <div data-testid="loaded-currency-summary" className="flex items-center gap-3 font-mono-tabular text-slate-700 dark:text-slate-300">
            <span>
              {dict.currencyLabel}:{" "}
              <strong>
                {tenantContext.currencyCode && tenantContext.currencyScale !== null
                  ? `${tenantContext.currencyCode} (10^${tenantContext.currencyScale})`
                  : locale === "ar"
                    ? "يُحمّل من الخادم (لا افتراضي)"
                    : "Loaded from /context (no default)"}
              </strong>
            </span>
            {tenantContext.countryCode && (
              <span>
                {locale === "ar" ? "الدولة:" : "Country:"} {tenantContext.countryCode}
              </span>
            )}
          </div>
        </div>
      </section>

      {/* Authoritative 33-Module V1.0 Directory */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              {dict.v1ModulesHeading}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono-tabular mt-0.5">
              {filteredModules.length} / {WEB_V1_0_THIRTY_THREE_MODULES.length}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2.5 start-3 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={dict.searchModulesPlaceholder}
                className="ps-8 pe-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 w-64 max-w-full"
              />
            </div>

            <div className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden">
              {PRIORITY_OPTIONS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPriorityFilter(p)}
                  className={`px-2.5 py-1.5 text-xs font-medium whitespace-nowrap ${
                    priorityFilter === p
                      ? "bg-[#155E59] text-white"
                      : "bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                  }`}
                >
                  {p === "ALL" ? dict.allPriorities : p}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-start border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-400">
                <th className="py-2.5 px-4 text-start w-20">
                  {locale === "ar" ? "الرمز" : "Code"}
                </th>
                <th className="py-2.5 px-4 text-start w-20">
                  {locale === "ar" ? "الأولوية" : "Tier"}
                </th>
                <th className="py-2.5 px-4 text-start">
                  {locale === "ar" ? "الوحدة التشغيلية" : "Operational Module"}
                </th>
                <th className="py-2.5 px-4 text-start">
                  {locale === "ar" ? "مسار REST الموحّد" : "Canonical API Path"}
                </th>
                <th className="py-2.5 px-4 text-start">
                  {locale === "ar" ? "صلاحية القراءة" : "Read Permission"}
                </th>
                <th className="py-2.5 px-4 text-end w-28">
                  {locale === "ar" ? "الفتح" : "Open"}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredModules.map((mod) => (
                <tr
                  key={mod.code}
                  className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                >
                  <td className="py-2.5 px-4 font-mono-tabular text-xs font-semibold text-slate-900 dark:text-white">
                    {mod.code}
                  </td>
                  <td className="py-2.5 px-4 font-mono-tabular text-xs text-slate-600 dark:text-slate-400">
                    {mod.priority}
                  </td>
                  <td className="py-2.5 px-4 text-xs font-medium text-slate-900 dark:text-slate-100">
                    {locale === "ar" ? mod.nameAr : mod.nameEn}
                  </td>
                  <td
                    dir="ltr"
                    className="py-2.5 px-4 font-mono-tabular text-xs text-slate-600 dark:text-slate-400"
                  >
                    /api/v1/entities/:aeId{mod.canonicalPath}
                  </td>
                  <td
                    dir="ltr"
                    className="py-2.5 px-4 font-mono-tabular text-xs text-slate-600 dark:text-slate-400"
                  >
                    {mod.requiredReadPermission}
                  </td>
                  <td className="py-2.5 px-4 text-end">
                    <button
                      type="button"
                      onClick={() => onNavigateSection(mod.section)}
                      className="text-xs font-medium text-[#155E59] hover:underline dark:text-teal-400 whitespace-nowrap"
                    >
                      {locale === "ar" ? "انتقال" : "Open"}
                    </button>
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
