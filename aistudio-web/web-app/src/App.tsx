import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getDictionary, type LocaleCode } from "./domain/i18n";
import type { WorkspaceSectionId } from "./domain/modulesCatalog";
import {
  EntityScopedVolatileCache,
  createEmptyTenantContext,
  type ActiveTenantContext,
} from "./domain/onlineOnlyGuard";
import {
  BackendNotConfiguredError,
  MizanWebApiClient,
  type AuditEventRecord,
  type EntityContextData,
  type RbacCatalogResponse,
  type SubledgerReconciliationReport,
  type TrialBalanceRow,
} from "./api/mizanApiClient";
import {
  getFirebaseBearerIdToken,
  isFirebaseConfigured,
  signInWithFirebaseEmail,
  signOutFirebaseSession,
  subscribeFirebaseAuthState,
  type AuthSessionSnapshot,
} from "./auth/firebaseAuth";
import { useOnlineStatus } from "./hooks/useOnlineStatus";
import { usePWAInstall } from "./hooks/usePWAInstall";
import { LayoutShell } from "./components/LayoutShell";
import { OverviewView } from "./components/OverviewView";
import { JournalLedgerView } from "./components/JournalLedgerView";
import { DebitNoteView } from "./components/DebitNoteView";
import { ReconciliationView } from "./components/ReconciliationView";
import { GovernanceRbacView } from "./components/GovernanceRbacView";
import { OperationalModuleView } from "./components/OperationalModuleView";
import {
  EMPTY_O2C_BUNDLE,
  O2cWorkspaceView,
  type O2cDataBundle,
} from "./components/o2c/O2cWorkspaceView";

export const App: React.FC = () => {
  const [locale, setLocale] = useState<LocaleCode>("ar");
  const [darkMode, setDarkMode] = useState(false);
  const [activeSection, setActiveSection] = useState<WorkspaceSectionId>("overview");
  const [commercialSubTab, setCommercialSubTab] = useState<"o2c" | "debit_note">("o2c");

  // Strict Online-Only: configuration & Firebase Auth session remain strictly in volatile memory
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(
    () =>
      (import.meta as unknown as { env?: Record<string, string | undefined> })?.env
        ?.VITE_MIZAN_API_BASE_URL ?? ""
  );
  const [authSession, setAuthSession] = useState<AuthSessionSnapshot>(() => ({
    configured: isFirebaseConfigured(),
    signedIn: false,
    uid: null,
    email: null,
    displayName: null,
  }));
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Zero hardcoded USD / scale / tax / country defaults (CON-13)
  const [tenantContext, setTenantContext] = useState<ActiveTenantContext>(() =>
    createEmptyTenantContext()
  );
  const [entityContext, setEntityContext] = useState<EntityContextData | null>(null);

  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncMessage, setLastSyncMessage] = useState<string | null>(null);

  const [trialBalanceRows, setTrialBalanceRows] = useState<TrialBalanceRow[]>([]);
  const [reconciliationReport, setReconciliationReport] =
    useState<SubledgerReconciliationReport | null>(null);
  const [rbacCatalog, setRbacCatalog] = useState<RbacCatalogResponse | null>(null);
  const [auditEvents, setAuditEvents] = useState<AuditEventRecord[]>([]);
  const [o2cData, setO2cData] = useState<O2cDataBundle>(EMPTY_O2C_BUNDLE);

  const volatileCacheRef = useRef(new EntityScopedVolatileCache());
  const isOnline = useOnlineStatus();
  const { canInstall, promptInstall } = usePWAInstall();
  const dict = useMemo(() => getDictionary(locale), [locale]);

  const clearVolatileFinancialState = useCallback(() => {
    setEntityContext(null);
    setTrialBalanceRows([]);
    setReconciliationReport(null);
    setRbacCatalog(null);
    setAuditEvents([]);
    setO2cData(EMPTY_O2C_BUNDLE);
    setLastSyncMessage(null);
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === "ar" ? "rtl" : "ltr";
  }, [locale]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
  }, [darkMode]);

  useEffect(() => {
    return subscribeFirebaseAuthState((snapshot) => {
      setAuthSession((prev) => {
        if (prev.signedIn && !snapshot.signedIn) {
          volatileCacheRef.current.wipeAll();
          clearVolatileFinancialState();
          setTenantContext(createEmptyTenantContext());
        }
        return snapshot;
      });
    });
  }, [clearVolatileFinancialState]);

  const apiClient = useMemo(
    () =>
      new MizanWebApiClient({
        baseUrl: apiBaseUrl,
        getBearerToken: (forceRefresh) => getFirebaseBearerIdToken(forceRefresh),
        isOnline: () => isOnline,
      }),
    [apiBaseUrl, isOnline]
  );

  // Immediately wipe all volatile entity financial data whenever accountingEntityId switches
  const handleUpdateConfig = (next: {
    apiBaseUrl: string;
    tenantContext: ActiveTenantContext;
  }) => {
    const entitySwitched = volatileCacheRef.current.setActiveEntity(
      next.tenantContext.accountingEntityId || null
    );
    if (entitySwitched) {
      clearVolatileFinancialState();
      setTenantContext({
        ...createEmptyTenantContext(),
        accountingEntityId: next.tenantContext.accountingEntityId,
        fiscalPeriodId: next.tenantContext.fiscalPeriodId,
      });
    } else {
      setTenantContext(next.tenantContext);
    }
    setApiBaseUrl(next.apiBaseUrl);
  };

  const handleSignInEmail = async (email: string, password: string) => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const snapshot = await signInWithFirebaseEmail(email, password);
      setAuthSession(snapshot);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleWipeSession = async () => {
    volatileCacheRef.current.wipeAll();
    clearVolatileFinancialState();
    setTenantContext(createEmptyTenantContext());
    setAuthError(null);
    try {
      await signOutFirebaseSession();
    } catch {
      // ignore signOut failure on unconfigured Firebase
    }
    setLastSyncMessage(
      locale === "ar"
        ? "تم تسجيل الخروج ومسح كافة بيانات الجلسة والذاكرة المؤقتة للمنشأة."
        : "Signed out and wiped all volatile session tokens and entity cache."
    );
  };

  const handleSyncFromBackend = useCallback(async () => {
    const aeId = tenantContext.accountingEntityId.trim();
    if (!apiBaseUrl.trim() || !aeId) {
      setLastSyncMessage(dict.unconfiguredTitle);
      return;
    }
    setIsSyncing(true);
    try {
      const ctxRes = await apiClient.getEntityContext(aeId);
      if (!ctxRes.ok || !ctxRes.data) {
        setLastSyncMessage(
          `HTTP ${ctxRes.status} (${ctxRes.errorCode ?? "ERROR"}): ${ctxRes.errorMessage ?? ""}`
        );
        return;
      }

      const ctxData = ctxRes.data;
      setEntityContext(ctxData);
      volatileCacheRef.current.set(aeId, "entity_context", ctxData);

      const defaultOpenPeriod =
        tenantContext.fiscalPeriodId.trim() ||
        ctxData.fiscal_periods.find((p) => p.status === "open")?.id ||
        "";
      const defaultSite = ctxData.sites.find((s) => s.is_active)?.id ?? "";

      setTenantContext({
        workspaceId: ctxData.workspace_id,
        accountingEntityId: ctxData.accounting_entity_id,
        accountingEntityName: ctxData.accounting_entity_name,
        fiscalPeriodId: defaultOpenPeriod,
        branchSiteId: defaultSite,
        countryCode: ctxData.country_code,
        currencyCode: ctxData.base_currency?.code ?? null,
        currencyScale: ctxData.base_currency?.minor_unit_scale ?? null,
        actorRoleCode: ctxData.actor.role_code,
        actorPermissions: ctxData.actor.permissions,
      });

      const [
        tbRes,
        recRes,
        rbacRes,
        auditRes,
        custRes,
        uomRes,
        itemRes,
        whRes,
        invRes,
        retRes,
        rcptRes,
        allocRes,
      ] = await Promise.all([
        apiClient.getTrialBalance(aeId),
        apiClient.getSubledgerReconciliation(aeId, false),
        apiClient.getRbacCatalog(aeId),
        apiClient.getAuditEvents(aeId, 50),
        apiClient.listCustomers(aeId, true),
        apiClient.listUoms(aeId),
        apiClient.listItems(aeId, true),
        apiClient.listWarehouses(aeId),
        apiClient.listSalesInvoices(aeId),
        apiClient.listSalesReturns(aeId),
        apiClient.listCashReceipts(aeId),
        apiClient.listAllocations(aeId),
      ]);

      if (tbRes.ok && tbRes.data) {
        volatileCacheRef.current.set(aeId, "trial_balance", tbRes.data.rows);
        setTrialBalanceRows(tbRes.data.rows);
      }
      if (recRes.ok && recRes.data) {
        volatileCacheRef.current.set(aeId, "reconciliation", recRes.data);
        setReconciliationReport(recRes.data);
      }
      if (rbacRes.ok && rbacRes.data) {
        volatileCacheRef.current.set(aeId, "rbac_catalog", rbacRes.data);
        setRbacCatalog(rbacRes.data);
      }
      if (auditRes.ok && auditRes.data) {
        volatileCacheRef.current.set(aeId, "audit_events", auditRes.data.events);
        setAuditEvents(auditRes.data.events);
      }

      setO2cData({
        customers: custRes.ok && custRes.data ? custRes.data.items : [],
        uoms: uomRes.ok && uomRes.data ? uomRes.data.items : ctxData.uoms,
        items: itemRes.ok && itemRes.data ? itemRes.data.items : [],
        warehouses: whRes.ok && whRes.data ? whRes.data.items : [],
        salesInvoices: invRes.ok && invRes.data ? invRes.data.items : [],
        salesReturns: retRes.ok && retRes.data ? retRes.data.items : [],
        cashReceipts: rcptRes.ok && rcptRes.data ? rcptRes.data.items : [],
        allocations: allocRes.ok && allocRes.data ? allocRes.data.items : [],
      });

      setLastSyncMessage(
        locale === "ar"
          ? `تم التحميل المباشر من الخادم للمنشأة ${ctxData.accounting_entity_name} (${ctxData.base_currency?.code ?? "—"})`
          : `Synced live from unified backend for ${ctxData.accounting_entity_name} (${ctxData.base_currency?.code ?? "—"})`
      );
    } catch (err) {
      const msg =
        err instanceof BackendNotConfiguredError
          ? dict.unconfiguredTitle
          : err instanceof Error
            ? err.message
            : "Unknown sync error";
      setLastSyncMessage(msg);
    } finally {
      setIsSyncing(false);
    }
  }, [apiBaseUrl, apiClient, dict.unconfiguredTitle, locale, tenantContext.accountingEntityId, tenantContext.fiscalPeriodId]);

  return (
    <LayoutShell
      locale={locale}
      dict={dict}
      darkMode={darkMode}
      isOnline={isOnline}
      canInstall={canInstall}
      activeSection={activeSection}
      tenantContext={tenantContext}
      onSelectSection={setActiveSection}
      onToggleLocale={() => setLocale((prev) => (prev === "ar" ? "en" : "ar"))}
      onToggleDarkMode={() => setDarkMode((prev) => !prev)}
      onInstallPwa={() => {
        void promptInstall();
      }}
      onWipeSession={() => {
        void handleWipeSession();
      }}
    >
      {activeSection === "overview" && (
        <OverviewView
          locale={locale}
          dict={dict}
          apiBaseUrl={apiBaseUrl}
          authSession={authSession}
          authError={authError}
          authBusy={authBusy}
          tenantContext={tenantContext}
          isSyncing={isSyncing}
          lastSyncMessage={lastSyncMessage}
          onUpdateConfig={handleUpdateConfig}
          onSignInEmail={handleSignInEmail}
          onSignOut={handleWipeSession}
          onTriggerSync={() => {
            void handleSyncFromBackend();
          }}
          onNavigateSection={setActiveSection}
        />
      )}

      {activeSection === "ledger" && (
        <JournalLedgerView
          locale={locale}
          dict={dict}
          isOnline={isOnline}
          tenantContext={tenantContext}
          trialBalanceRows={trialBalanceRows}
          onPostJournal={async (payload) => {
            try {
              const res = await apiClient.postJournalEntry(
                tenantContext.accountingEntityId.trim(),
                payload
              );
              return res.ok
                ? `HTTP ${res.status} POSTED: ${JSON.stringify(res.data)}`
                : `HTTP ${res.status} ${res.errorCode}: ${res.errorMessage}`;
            } catch (err) {
              return err instanceof Error ? err.message : "Failed to post journal entry";
            }
          }}
        />
      )}

      {activeSection === "commercial" && (
        <div className="space-y-5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCommercialSubTab("o2c")}
              className={`px-3.5 py-2 rounded-md text-xs font-semibold ${
                commercialSubTab === "o2c"
                  ? "bg-[#155E59] text-white"
                  : "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300"
              }`}
            >
              {locale === "ar" ? "دورة المبيعات والتحصيل (O2C)" : "Order-to-Cash (O2C)"}
            </button>
            <button
              type="button"
              onClick={() => setCommercialSubTab("debit_note")}
              className={`px-3.5 py-2 rounded-md text-xs font-semibold ${
                commercialSubTab === "debit_note"
                  ? "bg-[#155E59] text-white"
                  : "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300"
              }`}
            >
              {locale === "ar" ? "إشعارات المدين المالية (M17)" : "Pure Financial Debit Notes (M17)"}
            </button>
          </div>

          {commercialSubTab === "o2c" ? (
            <O2cWorkspaceView
              locale={locale}
              isOnline={isOnline}
              tenantContext={tenantContext}
              entityContext={entityContext}
              apiClient={apiClient}
              data={o2cData}
              isLoading={isSyncing}
              onRefreshAll={handleSyncFromBackend}
            />
          ) : (
            <DebitNoteView
              locale={locale}
              dict={dict}
              isOnline={isOnline}
              tenantContext={tenantContext}
              onPostDebitNote={async (payload) => {
                try {
                  const res = await apiClient.postDebitNote(
                    tenantContext.accountingEntityId.trim(),
                    payload as never
                  );
                  return res.ok
                    ? `HTTP ${res.status} POSTED: ${JSON.stringify(res.data)}`
                    : `HTTP ${res.status} ${res.errorCode}: ${res.errorMessage}`;
                } catch (err) {
                  return err instanceof Error ? err.message : "Failed to post debit note";
                }
              }}
            />
          )}
        </div>
      )}

      {activeSection === "reconciliation" && (
        <ReconciliationView
          locale={locale}
          dict={dict}
          isOnline={isOnline}
          tenantContext={tenantContext}
          report={reconciliationReport}
          onRunReconciliation={async (strict) => {
            try {
              const res = await apiClient.getSubledgerReconciliation(
                tenantContext.accountingEntityId.trim(),
                strict
              );
              if (res.data) {
                setReconciliationReport(res.data);
              }
            } catch (err) {
              setLastSyncMessage(err instanceof Error ? err.message : "Reconciliation error");
            }
          }}
        />
      )}

      {activeSection === "governance" && (
        <GovernanceRbacView
          locale={locale}
          dict={dict}
          rbacCatalog={rbacCatalog}
          auditEvents={auditEvents}
        />
      )}

      {(activeSection === "inventory" || activeSection === "operations") && (
        <OperationalModuleView
          locale={locale}
          dict={dict}
          section={activeSection}
          isOnline={isOnline}
          onLookupIdempotency={async (key) => {
            try {
              const res = await apiClient.checkIdempotencyKey(
                tenantContext.accountingEntityId.trim(),
                key
              );
              return res.ok
                ? `HTTP ${res.status}: ${JSON.stringify(res.data)}`
                : `HTTP ${res.status} ${res.errorCode}: ${res.errorMessage}`;
            } catch (err) {
              return err instanceof Error ? err.message : "Idempotency lookup error";
            }
          }}
        />
      )}
    </LayoutShell>
  );
};

export default App;
