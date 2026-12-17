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
  UntrustedOriginError,
  MizanWebApiClient,
  type AuditEventRecord,
  type Batch3DepreciationRun,
  type Batch3ExchangeRate,
  type Batch3ExchangeRateProposal,
  type Batch3ExpenseClaim,
  type Batch3FiscalPeriodDetail,
  type Batch3FixedAsset,
  type Batch3FixedAssetCategory,
  type Batch3FixedAssetsReconReport,
  type Batch3FxRevaluationBatch,
  type EntityContextData,
  type RbacCatalogResponse,
  type SubledgerReconciliationReport,
  type TrialBalanceRow,
  type MeWorkspacesResult,
} from "./api/mizanApiClient";
import {
  getFirebaseBearerIdToken,
  isFirebaseConfigured,
  signInWithFirebaseEmail,
  signUpWithFirebaseEmail,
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
import { OnboardingWizardView } from "./components/onboarding/OnboardingWizardView";
import { TeamInvitationsView } from "./components/onboarding/TeamInvitationsView";
import { BarcodeBatchesView } from "./components/inventory/BarcodeBatchesView";
import { NotificationsCenterView } from "./components/notifications/NotificationsCenterView";
import {
  EMPTY_O2C_BUNDLE,
  O2cWorkspaceView,
  type O2cDataBundle,
} from "./components/o2c/O2cWorkspaceView";
import {
  EMPTY_P2P_BUNDLE,
  P2pInventoryWorkspaceView,
  type P2pDataBundle,
} from "./components/p2p/P2pInventoryWorkspaceView";
import {
  EMPTY_TREASURY_BUNDLE,
  TreasuryBankReconView,
  type TreasuryBundle,
} from "./components/batch3/TreasuryBankReconView";
import { ExpenseClaimsView } from "./components/batch3/ExpenseClaimsView";
import { FixedAssetsView } from "./components/batch3/FixedAssetsView";
import { FxRatesRevalView } from "./components/batch3/FxRatesRevalView";
import { PeriodCloseView } from "./components/batch3/PeriodCloseView";
import { FinancialReportsView } from "./components/batch3/FinancialReportsView";

export const App: React.FC = () => {
  const [locale, setLocale] = useState<LocaleCode>("ar");
  const [darkMode, setDarkMode] = useState(false);
  const [activeSection, setActiveSection] = useState<WorkspaceSectionId>("overview");
  const [commercialSubTab, setCommercialSubTab] = useState<"o2c" | "debit_note">("o2c");

  // Strict Online-Only: configuration & Firebase Auth session remain strictly in volatile memory
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() =>
    import.meta.env ? (import.meta.env.VITE_MIZAN_API_BASE_URL ?? "") : ""
  );
  const [authSession, setAuthSession] = useState<AuthSessionSnapshot>(() => ({
    configured: isFirebaseConfigured(),
    signedIn: false,
    uid: null,
    email: null,
    displayName: null,
    emailVerified: false,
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
  const [p2pData, setP2pData] = useState<P2pDataBundle>(EMPTY_P2P_BUNDLE);
  const [treasuryData, setTreasuryData] = useState<TreasuryBundle>(EMPTY_TREASURY_BUNDLE);
  const [expenses, setExpenses] = useState<Batch3ExpenseClaim[]>([]);
  const [faCategories, setFaCategories] = useState<Batch3FixedAssetCategory[]>([]);
  const [fixedAssets, setFixedAssets] = useState<Batch3FixedAsset[]>([]);
  const [depreciationRuns, setDepreciationRuns] = useState<Batch3DepreciationRun[]>([]);
  const [faReconReport, setFaReconReport] = useState<Batch3FixedAssetsReconReport | null>(null);
  const [exchangeRates, setExchangeRates] = useState<Batch3ExchangeRate[]>([]);
  const [fxProposals, setFxProposals] = useState<Batch3ExchangeRateProposal[]>([]);
  const [fxRevaluations, setFxRevaluations] = useState<Batch3FxRevaluationBatch[]>([]);
  const [fiscalPeriodsDetail, setFiscalPeriodsDetail] = useState<Batch3FiscalPeriodDetail[]>([]);
  const [onboardingTab, setOnboardingTab] = useState<"wizard" | "invitations">("wizard");
  const [meWorkspaces, setMeWorkspaces] = useState<MeWorkspacesResult | null>(null);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState<number>(0);

  const volatileCacheRef = useRef(new EntityScopedVolatileCache());
  const syncContextRef = useRef<{
    generation: number;
    uid: string | null;
    origin: string;
    accountingEntityId: string;
    abortController: AbortController | null;
  }>({
    generation: 0,
    uid: null,
    origin: "",
    accountingEntityId: "",
    abortController: null,
  });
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
    setP2pData(EMPTY_P2P_BUNDLE);
    setTreasuryData(EMPTY_TREASURY_BUNDLE);
    setExpenses([]);
    setFaCategories([]);
    setFixedAssets([]);
    setDepreciationRuns([]);
    setFaReconReport(null);
    setExchangeRates([]);
    setFxProposals([]);
    setFxRevaluations([]);
    setFiscalPeriodsDetail([]);
    setMeWorkspaces(null);
    setUnreadNotificationsCount(0);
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
        // Strict session isolation: compare previous UID with next UID explicitly
        const uidChanged = prev.uid !== snapshot.uid;
        const signedOut = prev.signedIn && !snapshot.signedIn;
        if (uidChanged || signedOut) {
          syncContextRef.current.abortController?.abort();
          syncContextRef.current.generation++;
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

  // Immediately wipe all volatile entity financial data whenever accountingEntityId or origin switches
  const handleUpdateConfig = (next: {
    apiBaseUrl: string;
    tenantContext: ActiveTenantContext;
  }) => {
    const originChanged = next.apiBaseUrl.trim() !== apiBaseUrl.trim();
    const entitySwitched = volatileCacheRef.current.setActiveEntity(
      next.tenantContext.accountingEntityId || null
    );
    if (originChanged || entitySwitched) {
      syncContextRef.current.abortController?.abort();
      syncContextRef.current.generation++;
      volatileCacheRef.current.wipeAll();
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

  const handleSignUpEmail = async (email: string, pass: string) => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const snapshot = await signUpWithFirebaseEmail(email, pass);
      setAuthSession(snapshot);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Sign up failed");
    } finally {
      setAuthBusy(false);
    }
  };

  const loadWorkspaces = useCallback(async () => {
    if (!authSession.signedIn || !isOnline) return;
    try {
      const res = await apiClient.getMeWorkspaces();
      if (res.ok && res.data) {
        setMeWorkspaces(res.data);
        const firstEntity = res.data.workspaces[0]?.entities[0];
        const firstWorkspace = res.data.workspaces[0];
        if (firstEntity && !tenantContext.accountingEntityId) {
          setTenantContext({
            ...createEmptyTenantContext(),
            workspaceId: firstWorkspace?.workspace_id ?? "",
            accountingEntityId: firstEntity.accounting_entity_id,
            accountingEntityName: firstEntity.legal_name,
            currencyCode: firstEntity.base_currency_code,
            currencyScale: 2,
          });
        }
      }
    } catch {
      // Fail-closed
    }
  }, [apiClient, authSession.signedIn, isOnline, tenantContext.accountingEntityId]);

  const handleSwitchWorkspace = (workspaceId: string, entityId: string) => {
    const ws = meWorkspaces?.workspaces.find((w) => w.workspace_id === workspaceId);
    const ent = ws?.entities.find((e) => e.accounting_entity_id === entityId);
    if (ent) {
      clearVolatileFinancialState();
      setTenantContext({
        ...createEmptyTenantContext(),
        workspaceId,
        accountingEntityId: ent.accounting_entity_id,
        accountingEntityName: ent.legal_name,
        currencyCode: ent.base_currency_code,
        currencyScale: 2,
      });
    }
  };

  useEffect(() => {
    if (authSession.signedIn && isOnline) {
      void loadWorkspaces();
      void apiClient
        .listMyNotifications({ status: "unread" })
        .then((res) => {
          if (res.ok && res.data) {
            setUnreadNotificationsCount(res.data.length);
          }
        })
        .catch(() => {});
    }
  }, [authSession.signedIn, isOnline, loadWorkspaces, apiClient]);

  const handleWipeSession = async () => {
    syncContextRef.current.abortController?.abort();
    syncContextRef.current.generation++;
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

    // Cancel any previous in-flight sync operation and bump generation
    syncContextRef.current.abortController?.abort();
    const abortController = new AbortController();
    const nextGeneration = syncContextRef.current.generation + 1;
    const currentUid = authSession.uid;
    const currentOrigin = apiBaseUrl.trim();
    const currentAeId = aeId;

    syncContextRef.current = {
      generation: nextGeneration,
      uid: currentUid,
      origin: currentOrigin,
      accountingEntityId: currentAeId,
      abortController,
    };

    const isStillValid = () => {
      const ctx = syncContextRef.current;
      return (
        ctx.generation === nextGeneration &&
        ctx.uid === currentUid &&
        ctx.origin === currentOrigin &&
        ctx.accountingEntityId === currentAeId &&
        !abortController.signal.aborted
      );
    };

    setIsSyncing(true);
    try {
      const ctxRes = await apiClient.getEntityContext(aeId);
      if (!isStillValid()) return;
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
        supRes,
        tolRes,
        grRes,
        sinvRes,
        pretRes,
        sdnRes,
        spayRes,
        apAgingRes,
        trRes,
        cntRes,
        stockRes,
        valRes,
        caRes,
        baRes,
        ttrRes,
        bsiRes,
        brRes,
        expRes,
        facRes,
        faRes,
        deprRes,
        faRecRes,
        fxRes,
        fxpRes,
        fxrRes,
        fpRes,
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
        apiClient.listSuppliers(aeId),
        apiClient.getMatchingTolerances(aeId),
        apiClient.listGoodsReceipts(aeId),
        apiClient.listSupplierInvoices(aeId),
        apiClient.listPurchaseReturns(aeId),
        apiClient.listSupplierDebitNotes(aeId),
        apiClient.listSupplierPayments(aeId),
        apiClient.getPayablesAging(aeId),
        apiClient.listStockTransfers(aeId),
        apiClient.listStockCounts(aeId),
        apiClient.getStockCard(aeId),
        apiClient.getInventoryValuation(aeId),
        apiClient.listCashAccounts(aeId),
        apiClient.listBankAccounts(aeId),
        apiClient.listTreasuryTransfers(aeId),
        apiClient.listBankStatementImports(aeId),
        apiClient.listBankReconciliations(aeId),
        apiClient.listExpenses(aeId),
        apiClient.listFixedAssetCategories(aeId),
        apiClient.listFixedAssets(aeId),
        apiClient.listDepreciationRuns(aeId),
        apiClient.getFixedAssetsReconciliation(aeId),
        apiClient.listExchangeRates(aeId),
        apiClient.listExchangeRateProposals(aeId),
        apiClient.listFxRevaluations(aeId),
        apiClient.listFiscalPeriodsDetail(aeId),
      ]);

      if (!isStillValid()) return;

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

      setP2pData({
        suppliers: supRes.ok && supRes.data ? supRes.data.suppliers : [],
        tolerances: tolRes.ok && tolRes.data ? tolRes.data : null,
        goodsReceipts: grRes.ok && grRes.data ? grRes.data.goods_receipts : [],
        supplierInvoices: sinvRes.ok && sinvRes.data ? sinvRes.data.supplier_invoices : [],
        purchaseReturns: pretRes.ok && pretRes.data ? pretRes.data.purchase_returns : [],
        supplierDebitNotes: sdnRes.ok && sdnRes.data ? sdnRes.data.supplier_debit_notes : [],
        payments: spayRes.ok && spayRes.data ? spayRes.data.payments : [],
        payablesAging: apAgingRes.ok && apAgingRes.data ? apAgingRes.data : null,
        transfers: trRes.ok && trRes.data ? trRes.data.transfers : [],
        counts: cntRes.ok && cntRes.data ? cntRes.data.counts : [],
        stockCard: stockRes.ok && stockRes.data ? stockRes.data : null,
        valuation: valRes.ok && valRes.data ? valRes.data : null,
      });

      setTreasuryData({
        cashAccounts: caRes.ok && caRes.data ? caRes.data : [],
        bankAccounts: baRes.ok && baRes.data ? baRes.data : [],
        transfers: ttrRes.ok && ttrRes.data ? ttrRes.data : [],
        statementImports: bsiRes.ok && bsiRes.data ? bsiRes.data : [],
        reconSessions: brRes.ok && brRes.data ? brRes.data : [],
      });
      setExpenses(expRes.ok && expRes.data ? expRes.data : []);
      setFaCategories(facRes.ok && facRes.data ? facRes.data : []);
      setFixedAssets(faRes.ok && faRes.data ? faRes.data : []);
      setDepreciationRuns(deprRes.ok && deprRes.data ? deprRes.data : []);
      setFaReconReport(faRecRes.ok && faRecRes.data ? faRecRes.data : null);
      setExchangeRates(fxRes.ok && fxRes.data ? fxRes.data : []);
      setFxProposals(fxpRes.ok && fxpRes.data ? fxpRes.data : []);
      setFxRevaluations(fxrRes.ok && fxrRes.data ? fxrRes.data : []);
      setFiscalPeriodsDetail(fpRes.ok && fpRes.data ? fpRes.data : []);

      setLastSyncMessage(
        locale === "ar"
          ? `تم التحميل المباشر من الخادم للمنشأة ${ctxData.accounting_entity_name} (${ctxData.base_currency?.code ?? "—"})`
          : `Synced live from unified backend for ${ctxData.accounting_entity_name} (${ctxData.base_currency?.code ?? "—"})`
      );
    } catch (err) {
      if (!isStillValid()) return;
      const msg =
        err instanceof BackendNotConfiguredError
          ? dict.unconfiguredTitle
          : err instanceof UntrustedOriginError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Unknown sync error";
      setLastSyncMessage(msg);
    } finally {
      if (syncContextRef.current.generation === nextGeneration) {
        setIsSyncing(false);
      }
    }
  }, [apiBaseUrl, apiClient, authSession.uid, dict.unconfiguredTitle, locale, tenantContext.accountingEntityId, tenantContext.fiscalPeriodId]);

  return (
    <LayoutShell
      locale={locale}
      dict={dict}
      darkMode={darkMode}
      isOnline={isOnline}
      canInstall={canInstall}
      activeSection={activeSection}
      tenantContext={tenantContext}
      unreadNotificationsCount={unreadNotificationsCount}
      meWorkspaces={meWorkspaces}
      onSwitchWorkspace={handleSwitchWorkspace}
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
          onSignUpEmail={handleSignUpEmail}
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

      {activeSection === "inventory" && (
        <P2pInventoryWorkspaceView
          locale={locale}
          isOnline={isOnline}
          tenantContext={tenantContext}
          entityContext={entityContext}
          apiClient={apiClient}
          items={o2cData.items}
          uoms={o2cData.uoms}
          warehouses={o2cData.warehouses}
          data={p2pData}
          isLoading={isSyncing}
          onRefreshAll={handleSyncFromBackend}
        />
      )}

      {activeSection === "treasury" && (
        <TreasuryBankReconView
          locale={locale}
          isOnline={isOnline}
          tenantContext={tenantContext}
          entityContext={entityContext}
          apiClient={apiClient}
          data={treasuryData}
          onRefreshAll={handleSyncFromBackend}
        />
      )}

      {activeSection === "expenses" && (
        <ExpenseClaimsView
          locale={locale}
          isOnline={isOnline}
          tenantContext={tenantContext}
          entityContext={entityContext}
          apiClient={apiClient}
          expenses={expenses}
          cashAccounts={treasuryData.cashAccounts}
          bankAccounts={treasuryData.bankAccounts}
          onRefreshAll={handleSyncFromBackend}
        />
      )}

      {activeSection === "assets" && (
        <FixedAssetsView
          locale={locale}
          isOnline={isOnline}
          tenantContext={tenantContext}
          entityContext={entityContext}
          apiClient={apiClient}
          categories={faCategories}
          assets={fixedAssets}
          depreciationRuns={depreciationRuns}
          reconReport={faReconReport}
          cashAccounts={treasuryData.cashAccounts}
          bankAccounts={treasuryData.bankAccounts}
          onRefreshAll={handleSyncFromBackend}
        />
      )}

      {activeSection === "fx" && (
        <FxRatesRevalView
          locale={locale}
          isOnline={isOnline}
          tenantContext={tenantContext}
          entityContext={entityContext}
          apiClient={apiClient}
          exchangeRates={exchangeRates}
          proposals={fxProposals}
          revaluations={fxRevaluations}
          onRefreshAll={handleSyncFromBackend}
        />
      )}

      {activeSection === "period_close" && (
        <PeriodCloseView
          locale={locale}
          isOnline={isOnline}
          tenantContext={tenantContext}
          apiClient={apiClient}
          periods={fiscalPeriodsDetail}
          onRefreshAll={handleSyncFromBackend}
        />
      )}

      {activeSection === "reports" && (
        <FinancialReportsView
          locale={locale}
          isOnline={isOnline}
          tenantContext={tenantContext}
          entityContext={entityContext}
          apiClient={apiClient}
        />
      )}

      {activeSection === "onboarding" && (
        <div className="space-y-4">
          <div className="flex items-center gap-2 border-b border-border pb-2">
            <button
              type="button"
              onClick={() => setOnboardingTab("wizard")}
              className={`px-4 py-2 text-sm font-semibold rounded-lg transition-colors ${
                onboardingTab === "wizard"
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "bg-muted/50 hover:bg-muted text-muted-foreground"
              }`}
            >
              {locale === "ar" ? "معالج الإعداد والأوضاع" : "Onboarding & Modes"}
            </button>
            <button
              type="button"
              onClick={() => setOnboardingTab("invitations")}
              className={`px-4 py-2 text-sm font-semibold rounded-lg transition-colors ${
                onboardingTab === "invitations"
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "bg-muted/50 hover:bg-muted text-muted-foreground"
              }`}
            >
              {locale === "ar" ? "دعوات الفريق والأعضاء" : "Team & Invitations"}
            </button>
          </div>

          {onboardingTab === "wizard" ? (
            <OnboardingWizardView
              locale={locale}
              dict={dict}
              isOnline={isOnline}
              apiClient={apiClient}
              meWorkspaces={meWorkspaces}
              onWorkspaceSwitched={(_wsId, entId) => {
                handleUpdateConfig({
                  apiBaseUrl,
                  tenantContext: {
                    ...tenantContext,
                    accountingEntityId: entId,
                  },
                });
              }}
              onRefreshWorkspaces={loadWorkspaces}
            />
          ) : (
            <TeamInvitationsView
              locale={locale}
              dict={dict}
              isOnline={isOnline}
              apiClient={apiClient}
              accountingEntityId={tenantContext.accountingEntityId}
            />
          )}
        </div>
      )}

      {activeSection === "batches" && (
        <BarcodeBatchesView
          locale={locale}
          dict={dict}
          isOnline={isOnline}
          apiClient={apiClient}
          accountingEntityId={tenantContext.accountingEntityId}
          items={o2cData.items}
          warehouses={o2cData.warehouses}
        />
      )}

      {activeSection === "notifications" && (
        <NotificationsCenterView
          locale={locale}
          dict={dict}
          isOnline={isOnline}
          apiClient={apiClient}
          accountingEntityId={tenantContext.accountingEntityId}
          onUnreadCountChanged={(count) => setUnreadNotificationsCount(count)}
        />
      )}

      {activeSection === "operations" && (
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
