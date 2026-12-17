import React, { useState } from "react";
import {
  BarChart3,
  Bell,
  BookOpen,
  Boxes,
  Building2,
  CalendarCheck2,
  Download,
  FileSpreadsheet,
  Globe,
  Globe2,
  Landmark,
  Layers,
  LayoutGrid,
  Menu,
  Moon,
  Package,
  QrCode,
  Receipt,
  Scale,
  ShieldCheck,
  Sun,
  Trash2,
  UserPlus,
  WifiOff,
  X,
} from "lucide-react";
import type { Dictionary, LocaleCode } from "../domain/i18n";
import type { WorkspaceSectionId } from "../domain/modulesCatalog";
import type { ActiveTenantContext } from "../domain/onlineOnlyGuard";
import type { MeWorkspacesResult } from "../api/mizanApiClient";

interface LayoutShellProps {
  readonly locale: LocaleCode;
  readonly dict: Dictionary;
  readonly darkMode: boolean;
  readonly isOnline: boolean;
  readonly canInstall: boolean;
  readonly activeSection: WorkspaceSectionId;
  readonly tenantContext: ActiveTenantContext;
  readonly unreadNotificationsCount?: number;
  readonly meWorkspaces?: MeWorkspacesResult | null;
  readonly onSwitchWorkspace?: (workspaceId: string, entityId: string) => void;
  readonly onSelectSection: (section: WorkspaceSectionId) => void;
  readonly onToggleLocale: () => void;
  readonly onToggleDarkMode: () => void;
  readonly onInstallPwa: () => void;
  readonly onWipeSession: () => void;
  readonly children: React.ReactNode;
}

export const LayoutShell: React.FC<LayoutShellProps> = ({
  locale,
  dict,
  darkMode,
  isOnline,
  canInstall,
  activeSection,
  tenantContext,
  unreadNotificationsCount = 0,
  meWorkspaces,
  onSwitchWorkspace,
  onSelectSection,
  onToggleLocale,
  onToggleDarkMode,
  onInstallPwa,
  onWipeSession,
  children,
}) => {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const navItems: readonly {
    id: WorkspaceSectionId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: "overview", label: dict.navOverview, icon: LayoutGrid },
    { id: "onboarding", label: dict.navOnboarding, icon: UserPlus },
    { id: "ledger", label: dict.navLedger, icon: BookOpen },
    { id: "commercial", label: dict.navCommercial, icon: FileSpreadsheet },
    { id: "reconciliation", label: dict.navReconciliation, icon: Scale },
    { id: "inventory", label: dict.navInventory, icon: Package },
    { id: "batches", label: dict.navBatches, icon: QrCode },
    { id: "treasury", label: dict.navTreasury, icon: Landmark },
    { id: "expenses", label: dict.navExpenses, icon: Receipt },
    { id: "assets", label: dict.navAssets, icon: Boxes },
    { id: "fx", label: dict.navFx, icon: Globe2 },
    { id: "period_close", label: dict.navPeriodClose, icon: CalendarCheck2 },
    { id: "reports", label: dict.navReports, icon: BarChart3 },
    { id: "notifications", label: dict.navNotifications, icon: Bell },
    { id: "governance", label: dict.navGovernance, icon: ShieldCheck },
    { id: "operations", label: dict.navOperations, icon: Layers },
  ];

  const handleNavClick = (id: WorkspaceSectionId) => {
    onSelectSection(id);
    setMobileNavOpen(false);
  };

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Desktop Persistent Sidebar (264px) */}
      <aside className="no-print hidden lg:flex lg:flex-col lg:w-66 lg:shrink-0 border-e border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="h-16 px-5 flex items-center gap-3 border-b border-slate-200 dark:border-slate-800">
          <img
            src="/favicon.svg"
            alt="MIZAN ERP"
            className="w-8 h-8 rounded-md shrink-0"
          />
          <div className="min-w-0">
            <div className="text-sm font-bold tracking-tight text-slate-900 dark:text-white truncate">
              {dict.appTitle}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
              ADR-023 · V1.0
            </div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="ERP Modules">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`nav-${item.id}`}
                onClick={() => handleNavClick(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-sm font-medium transition-colors text-start ${
                  active
                    ? "bg-[#155E59] text-white"
                    : "text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 space-y-1">
          <div className="font-medium text-slate-700 dark:text-slate-300">
            {dict.onlineOnlyNotice}
          </div>
          <div className="font-mono-tabular text-[11px]">
            {locale === "ar" ? "الحساب الدقيق: BigInt" : "Monetary Precision: BigInt"}
          </div>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="no-print fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={() => setMobileNavOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw] bg-white dark:bg-slate-900 h-full flex flex-col border-e border-slate-200 dark:border-slate-800">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <img src="/favicon.svg" alt="MIZAN" className="w-7 h-7 rounded" />
                <span className="font-bold text-sm">{dict.appTitle}</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Close navigation"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.id)}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-sm font-medium text-start ${
                      active
                        ? "bg-[#155E59] text-white"
                        : "text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Persistent Context Bar */}
        <header className="no-print sticky top-0 z-30 h-16 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 lg:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>

            <div data-testid="topbar-context" className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 min-w-0 overflow-hidden">
              <Building2 className="w-4 h-4 text-[#155E59] shrink-0" />
              <span className="font-medium truncate">
                {dict.contextEntity}:{" "}
                <span className="font-mono-tabular text-slate-900 dark:text-white">
                  {tenantContext.accountingEntityId
                    ? tenantContext.accountingEntityId.slice(0, 8)
                    : "—"}
                </span>
              </span>
              <span className="hidden md:inline text-slate-300 dark:text-slate-700">/</span>
              <span className="hidden md:inline truncate">
                {dict.contextPeriod}:{" "}
                <span className="font-mono-tabular text-slate-900 dark:text-white">
                  {tenantContext.fiscalPeriodId
                    ? tenantContext.fiscalPeriodId.slice(0, 8)
                    : "—"}
                </span>
              </span>
              <span className="hidden xl:inline text-slate-300 dark:text-slate-700">/</span>
              <span className="hidden xl:inline font-mono-tabular text-slate-700 dark:text-slate-300">
                {tenantContext.currencyCode && tenantContext.currencyScale !== null
                  ? `${tenantContext.currencyCode} (10^${tenantContext.currencyScale})`
                  : "—"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {meWorkspaces && meWorkspaces.workspaces.length > 0 && onSwitchWorkspace && (
              <select
                aria-label="Switch Workspace Entity"
                className="text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded px-2 py-1 text-slate-700 dark:text-slate-200 max-w-[140px] truncate"
                value={tenantContext.accountingEntityId || ""}
                onChange={(e) => {
                  const val = e.target.value;
                  for (const ws of meWorkspaces.workspaces) {
                    const found = ws.entities.find((ent) => ent.accounting_entity_id === val);
                    if (found) {
                      onSwitchWorkspace(ws.workspace_id, found.accounting_entity_id);
                      break;
                    }
                  }
                }}
              >
                {meWorkspaces.workspaces.map((ws) => (
                  <optgroup key={ws.workspace_id} label={ws.workspace_name}>
                    {ws.entities.map((ent) => (
                      <option key={ent.accounting_entity_id} value={ent.accounting_entity_id}>
                        {ent.legal_name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            )}

            {/* Notifications Bell */}
            <button
              type="button"
              onClick={() => onSelectSection("notifications")}
              className="relative p-2 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
              aria-label="Notifications"
              title={dict.navNotifications}
            >
              <Bell className="w-3.5 h-3.5" />
              {unreadNotificationsCount > 0 && (
                <span className="absolute -top-1 -end-1 px-1 py-0.2 min-w-[16px] text-center bg-teal-600 text-white rounded-full text-[10px] font-bold leading-tight">
                  {unreadNotificationsCount > 99 ? "99+" : unreadNotificationsCount}
                </span>
              )}
            </button>

            {canInstall && (
              <button
                type="button"
                onClick={onInstallPwa}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#155E59] hover:bg-[#0F4C48] text-white text-xs font-medium whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{dict.installApp}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onToggleLocale}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>{dict.switchLang}</span>
            </button>

            <button
              type="button"
              onClick={onToggleDarkMode}
              className="p-2 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
              aria-label={dict.switchTheme}
              title={dict.switchTheme}
            >
              {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>

            <button
              type="button"
              onClick={onWipeSession}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/40 dark:hover:text-rose-300 whitespace-nowrap shrink-0"
              title={dict.wipeSession}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{dict.wipeSession}</span>
            </button>
          </div>
        </header>

        {/* Strict Online-Only Offline Lock Banner (ONLY renders when actually offline) */}
        {!isOnline && (
          <div
            role="alert"
            className="no-print bg-amber-50 dark:bg-amber-950/60 border-b border-amber-300 dark:border-amber-800 px-4 lg:px-6 py-3 flex items-start gap-3"
          >
            <WifiOff className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="text-sm">
              <div className="font-semibold text-amber-900 dark:text-amber-200">
                {dict.offlineLockTitle}
              </div>
              <div className="text-amber-800 dark:text-amber-300 text-xs mt-0.5">
                {dict.offlineLockBody}
              </div>
            </div>
          </div>
        )}

        {/* Main Viewport */}
        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
};
