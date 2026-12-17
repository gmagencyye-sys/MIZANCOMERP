import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowLeftRight,
  Banknote,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  FileSpreadsheet,
  Layers,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sliders,
} from "lucide-react";
import type { LocaleCode } from "../../domain/i18n";
import { formatMinorBigInt } from "../../domain/monetary";
import type { ActiveTenantContext } from "../../domain/onlineOnlyGuard";
import type {
  ApiHttpResult,
  EntityContextData,
  MizanWebApiClient,
  O2cItem,
  O2cUom,
  O2cWarehouse,
  P2pGoodsReceipt,
  P2pInventoryValuationReport,
  P2pMatchingTolerances,
  P2pPayableAllocationPreview,
  P2pPayablesAgingReport,
  P2pPurchaseReturn,
  P2pRemittanceChangeRequest,
  P2pStockCardReport,
  P2pStockCount,
  P2pStockTransfer,
  P2pSupplier,
  P2pSupplierDebitNote,
  P2pSupplierInvoice,
  P2pSupplierPayment,
  P2pSupplierStatement,
} from "../../api/mizanApiClient";

export type P2pTabId =
  | "suppliers"
  | "goods-receipts"
  | "supplier-invoices"
  | "purchase-returns"
  | "payments"
  | "payables-aging"
  | "transfers"
  | "counts"
  | "stock-valuation";

export interface P2pDataBundle {
  readonly suppliers: readonly P2pSupplier[];
  readonly tolerances: P2pMatchingTolerances | null;
  readonly goodsReceipts: readonly P2pGoodsReceipt[];
  readonly supplierInvoices: readonly P2pSupplierInvoice[];
  readonly purchaseReturns: readonly P2pPurchaseReturn[];
  readonly supplierDebitNotes: readonly P2pSupplierDebitNote[];
  readonly payments: readonly P2pSupplierPayment[];
  readonly payablesAging: P2pPayablesAgingReport | null;
  readonly transfers: readonly P2pStockTransfer[];
  readonly counts: readonly P2pStockCount[];
  readonly stockCard: P2pStockCardReport | null;
  readonly valuation: P2pInventoryValuationReport | null;
}

export const EMPTY_P2P_BUNDLE: P2pDataBundle = {
  suppliers: [],
  tolerances: null,
  goodsReceipts: [],
  supplierInvoices: [],
  purchaseReturns: [],
  supplierDebitNotes: [],
  payments: [],
  payablesAging: null,
  transfers: [],
  counts: [],
  stockCard: null,
  valuation: null,
};

interface P2pInventoryWorkspaceViewProps {
  readonly locale: LocaleCode;
  readonly isOnline: boolean;
  readonly tenantContext: ActiveTenantContext;
  readonly entityContext: EntityContextData | null;
  readonly apiClient: MizanWebApiClient;
  readonly items: readonly O2cItem[];
  readonly uoms: readonly O2cUom[];
  readonly warehouses: readonly O2cWarehouse[];
  readonly data: P2pDataBundle;
  readonly isLoading: boolean;
  readonly onRefreshAll: () => Promise<void>;
}

interface FeedbackBanner {
  readonly kind: "success" | "error";
  readonly text: string;
}

function formatMoneySafe(
  minor: string | bigint | null | undefined,
  scale: number | null,
  currencyCode: string | null
): string {
  if (minor === null || minor === undefined) return "—";
  if (scale === null || !currencyCode) {
    return `${String(minor)} minor`;
  }
  try {
    return formatMinorBigInt(minor, scale, currencyCode);
  } catch {
    return `${String(minor)} ${currencyCode}`;
  }
}

function formatApiError(res: ApiHttpResult<unknown>, locale: LocaleCode): string {
  const code = res.errorCode ?? `HTTP_${res.status}`;
  const msg = res.errorMessage ?? "";
  if (res.status === 401) {
    return locale === "ar"
      ? `غير مصادق عليه (401 ${code}): سجل الدخول بحساب Firebase أولاً. ${msg}`
      : `Unauthenticated (401 ${code}): Sign in with Firebase first. ${msg}`;
  }
  if (res.status === 403) {
    return locale === "ar"
      ? `غير مخوّل (403 ${code}): لا تملك صلاحية تنفيذ هذه العملية أو مخالفة Maker-Checker. ${msg}`
      : `Forbidden (403 ${code}): Missing permission or Maker-Checker policy violation. ${msg}`;
  }
  if (res.status === 409) {
    return locale === "ar"
      ? `تعارض تشغيلي أو مالي (409 ${code}): ${msg}`
      : `Conflict (409 ${code}): ${msg}`;
  }
  return `HTTP ${res.status} (${code}): ${msg}`;
}

export const P2pInventoryWorkspaceView: React.FC<P2pInventoryWorkspaceViewProps> = ({
  locale,
  isOnline,
  tenantContext,
  entityContext,
  apiClient,
  items,
  uoms,
  warehouses,
  data,
  isLoading,
  onRefreshAll,
}) => {
  const [activeTab, setActiveTab] = useState<P2pTabId>("suppliers");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);

  const [pendingConfirm, setPendingConfirm] = useState<{
    readonly title: string;
    readonly detail: string;
    readonly run: () => Promise<void>;
  } | null>(null);

  const aeId = tenantContext.accountingEntityId.trim();
  const baseCurrencyCode =
    entityContext?.base_currency?.code ?? tenantContext.currencyCode ?? "";
  const baseCurrencyScale =
    entityContext?.base_currency?.minor_unit_scale ?? tenantContext.currencyScale ?? null;
  const openPeriodId =
    tenantContext.fiscalPeriodId.trim() ||
    entityContext?.fiscal_periods.find((p) => p.status === "open")?.id ||
    "";
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const activeOpenPeriod = useMemo(() => {
    const periods = entityContext?.fiscal_periods ?? [];
    return (
      periods.find((p) => p.id === openPeriodId) ??
      periods.find((p) => p.status === "open") ??
      null
    );
  }, [entityContext, openPeriodId]);
  const defaultPeriodDate = useMemo(() => {
    if (!activeOpenPeriod) return todayIso;
    if (todayIso >= activeOpenPeriod.start_date && todayIso <= activeOpenPeriod.end_date) {
      return todayIso;
    }
    return activeOpenPeriod.start_date;
  }, [activeOpenPeriod, todayIso]);

  const permSet = useMemo(
    () => new Set(entityContext?.actor.permissions ?? tenantContext.actorPermissions),
    [entityContext, tenantContext.actorPermissions]
  );
  const hasPerm = (perm: string): boolean => permSet.has(perm);
  const canWrite = isOnline && Boolean(aeId) && !busy;
  const canReadRemittance = hasPerm("payment.create") || hasPerm("bank_account.update");
  const canReadInvCost = hasPerm("item.cost.read") || hasPerm("fifo_layer.cost.read");

  // --- Form states: Suppliers & Tolerances ---
  const [supCode, setSupCode] = useState("");
  const [supName, setSupName] = useState("");
  const [supRole, setSupRole] = useState<"supplier" | "both">("supplier");
  const [supTaxNumber, setSupTaxNumber] = useState("");
  const [supTermsDays, setSupTermsDays] = useState("30");
  const [supBankName, setSupBankName] = useState("");
  const [supIban, setSupIban] = useState("");
  const [supAccountNo, setSupAccountNo] = useState("");
  const [supBeneficiary, setSupBeneficiary] = useState("");
  const [supSearch, setSupSearch] = useState("");
  const [supStatusFilter, setSupStatusFilter] = useState<string>("all");

  const [editingSupplier, setEditingSupplier] = useState<P2pSupplier | null>(null);
  const [editSupName, setEditSupName] = useState("");
  const [editSupTax, setEditSupTax] = useState("");
  const [editSupPhone, setEditSupPhone] = useState("");
  const [editSupEmail, setEditSupEmail] = useState("");
  const [editSupAddress, setEditSupAddress] = useState("");
  const [editSupTermsDays, setEditSupTermsDays] = useState("0");

  const [remitSupplier, setRemitSupplier] = useState<P2pSupplier | null>(null);
  const [remitRequests, setRemitRequests] = useState<readonly P2pRemittanceChangeRequest[]>([]);
  const [remitBank, setRemitBank] = useState("");
  const [remitAccount, setRemitAccount] = useState("");
  const [remitIban, setRemitIban] = useState("");
  const [remitBeneficiary, setRemitBeneficiary] = useState("");
  const [remitReason, setRemitReason] = useState("");
  const [remitReviewNote, setRemitReviewNote] = useState("Verified via bank letter");

  const [statementSupplierId, setStatementSupplierId] = useState("");
  const [statementData, setStatementData] = useState<P2pSupplierStatement | null>(null);
  const [statementLoading, setStatementLoading] = useState(false);

  const [tolQtyBps, setTolQtyBps] = useState("0");
  const [tolPriceBps, setTolPriceBps] = useState("100");
  const [tolTaxMinor, setTolTaxMinor] = useState("50");
  const [tolMcThreshold, setTolMcThreshold] = useState("1000");

  // --- Form states: Goods Receipt ---
  const [grSupplierId, setGrSupplierId] = useState("");
  const [grWarehouseId, setGrWarehouseId] = useState("");
  const [grDate, setGrDate] = useState(todayIso);
  const [grExtPo, setGrExtPo] = useState("");
  const [grItemId, setGrItemId] = useState("");
  const [grUomId, setGrUomId] = useState("");
  const [grReceivedQty, setGrReceivedQty] = useState("10");
  const [grUnitCostMinor, setGrUnitCostMinor] = useState("1000");
  const [grInspectAcceptMap, setGrInspectAcceptMap] = useState<Record<string, string>>({});
  const [grInspectRejectMap, setGrInspectRejectMap] = useState<Record<string, string>>({});

  // --- Form states: Supplier Invoice ---
  const [invSupplierId, setInvSupplierId] = useState("");
  const [invRef, setInvRef] = useState("");
  const [invDate, setInvDate] = useState(todayIso);
  const [invDueDate, setInvDueDate] = useState(todayIso);
  const [invLineKind, setInvLineKind] = useState<"stock" | "service" | "expense">("stock");
  const [invGrLineId, setInvGrLineId] = useState("");
  const [invItemId, setInvItemId] = useState("");
  const [invDesc, setInvDesc] = useState("");
  const [invQty, setInvQty] = useState("8");
  const [invUnitScale, setInvUnitScale] = useState("0");
  const [invUnitCost, setInvUnitCost] = useState("1100");
  const [invTaxRateId, setInvTaxRateId] = useState("");

  // --- Form states: Purchase Return & Supplier Debit Note ---
  const [prSupplierId, setPrSupplierId] = useState("");
  const [prGrId, setPrGrId] = useState("");
  const [prGrLineId, setPrGrLineId] = useState("");
  const [prInvId, setPrInvId] = useState("");
  const [prItemId, setPrItemId] = useState("");
  const [prWarehouseId, setPrWarehouseId] = useState("");
  const [prQty, setPrQty] = useState("2");
  const [prUnitScale, setPrUnitScale] = useState("0");
  const [prDate, setPrDate] = useState("");
  const [prReason, setPrReason] = useState("Defective batch returned to supplier");

  const [sdnSupplierId, setSdnSupplierId] = useState("");
  const [sdnInvoiceId, setSdnInvoiceId] = useState("");
  const [sdnKind, setSdnKind] = useState<"price_variance" | "tax_variance" | "qty_variance">("price_variance");
  const [sdnAmountMinor, setSdnAmountMinor] = useState("500");
  const [sdnTaxMinor, setSdnTaxMinor] = useState("0");
  const [sdnTaxRecoverable, setSdnTaxRecoverable] = useState(false);
  const [sdnDate, setSdnDate] = useState("");
  const [sdnReason, setSdnReason] = useState("Agreed post-invoice supplier price rebate");

  // --- Form states: Payments & Payable Allocations ---
  const [paySupplierId, setPaySupplierId] = useState("");
  const [payMethod, setPayMethod] = useState<"cash" | "bank_transfer">("bank_transfer");
  const [payAccountId, setPayAccountId] = useState("");
  const [payAmountMinor, setPayAmountMinor] = useState("5000");
  const [payDate, setPayDate] = useState(todayIso);
  const [payExtRef, setPayExtRef] = useState("");

  const [allocPaymentId, setAllocPaymentId] = useState("");
  const [allocInvoiceId, setAllocInvoiceId] = useState("");
  const [allocAmountMinor, setAllocAmountMinor] = useState("5000");
  const [allocPreview, setAllocPreview] = useState<P2pPayableAllocationPreview | null>(null);

  // --- Form states: Stock Transfers ---
  const [trnFromWh, setTrnFromWh] = useState("");
  const [trnToWh, setTrnToWh] = useState("");
  const [trnItemId, setTrnItemId] = useState("");
  const [trnUomId, setTrnUomId] = useState("");
  const [trnQty, setTrnQty] = useState("3");
  const [trnDate, setTrnDate] = useState(todayIso);
  const [trnRecvQtyMap, setTrnRecvQtyMap] = useState<Record<string, string>>({});
  const [trnDiscQtyMap, setTrnDiscQtyMap] = useState<Record<string, string>>({});
  const [trnDiscReasonMap, setTrnDiscReasonMap] = useState<Record<string, string>>({});

  // --- Form states: Stock Counts & Adjustments ---
  const [cntWarehouseId, setCntWarehouseId] = useState("");
  const [cntDate, setCntDate] = useState(todayIso);
  const [cntItemId, setCntItemId] = useState("");
  const [cntCountedQty, setCntCountedQty] = useState("4");
  const [cntPassMap, setCntPassMap] = useState<Record<string, "first" | "second" | "recount">>({});

  const [adjWarehouseId, setAdjWarehouseId] = useState("");
  const [adjItemId, setAdjItemId] = useState("");
  const [adjDeltaQty, setAdjDeltaQty] = useState("1");
  const [adjUnitCost, setAdjUnitCost] = useState("1000");
  const [adjDate, setAdjDate] = useState("");
  const [adjReason, setAdjReason] = useState("Physical warehouse reconciliation adjustment");

  const filteredSuppliers = useMemo(() => {
    const q = supSearch.trim().toLowerCase();
    return data.suppliers.filter((s) => {
      if (supStatusFilter !== "all" && s.supplier_status !== supStatusFilter) return false;
      if (!q) return true;
      return (
        s.code.toLowerCase().includes(q) ||
        s.display_name.toLowerCase().includes(q) ||
        (s.tax_number ?? "").toLowerCase().includes(q)
      );
    });
  }, [data.suppliers, supSearch, supStatusFilter]);

  const loadStatementForSupplier = async (supplierId: string) => {
    if (!aeId || !supplierId) return;
    setStatementSupplierId(supplierId);
    setStatementLoading(true);
    try {
      const res = await apiClient.getSupplierStatement(aeId, supplierId);
      if (!res.ok || !res.data) {
        setFeedback({ kind: "error", text: formatApiError(res, locale) });
        return;
      }
      setStatementData(res.data);
    } finally {
      setStatementLoading(false);
    }
  };

  const openRemittancePanel = async (supplier: P2pSupplier) => {
    setRemitSupplier(supplier);
    setRemitBank(supplier.remittance_bank_name ?? "");
    setRemitAccount("");
    setRemitIban("");
    setRemitBeneficiary(supplier.remittance_beneficiary_name ?? supplier.display_name);
    setRemitReason("");
    const res = await apiClient.getSupplier(aeId, supplier.id);
    if (res.ok && res.data) {
      setRemitRequests(res.data.remittance_change_requests ?? []);
    }
  };

  const runAction = async (
    label: string,
    fn: () => Promise<ApiHttpResult<unknown>>
  ): Promise<boolean> => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fn();
      if (!res.ok) {
        setFeedback({ kind: "error", text: formatApiError(res, locale) });
        return false;
      }
      setFeedback({
        kind: "success",
        text:
          locale === "ar"
            ? `تم تنفيذ "${label}" بنجاح (HTTP ${res.status}).`
            : `"${label}" succeeded (HTTP ${res.status}).`,
      });
      await onRefreshAll();
      return true;
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : "Operation failed",
      });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const tabs: readonly {
    id: P2pTabId;
    labelAr: string;
    labelEn: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: "suppliers", labelAr: "الموردون والضوابط", labelEn: "Suppliers & Tolerances", icon: Building2 },
    { id: "goods-receipts", labelAr: "استلام البضائع", labelEn: "Goods Receipts", icon: PackageCheck },
    { id: "supplier-invoices", labelAr: "فواتير الموردين", labelEn: "Supplier Invoices", icon: FileSpreadsheet },
    { id: "purchase-returns", labelAr: "مرتجعات وإشعارات مدين", labelEn: "Returns & Debit Notes", icon: RotateCcw },
    { id: "payments", labelAr: "المدفوعات والتخصيص", labelEn: "Payments & Allocations", icon: Banknote },
    { id: "payables-aging", labelAr: "أعمار الذمم الدائنة", labelEn: "AP Aging", icon: Sliders },
    { id: "transfers", labelAr: "التحويلات المخزنية", labelEn: "Stock Transfers", icon: ArrowLeftRight },
    { id: "counts", labelAr: "الجرد والتسويات", labelEn: "Counts & Adjustments", icon: ClipboardCheck },
    { id: "stock-valuation", labelAr: "بطاقة الصنف والتقييم", labelEn: "Stock & Valuation", icon: Layers },
  ];

  // Collect all GR lines for quick selection when creating supplier invoices / returns
  const allGrLines = useMemo(() => {
    const out: { grId: string; grDoc: string; lineId: string; itemId: string; sku: string; accepted: string; unitCost: string; unitScale: number }[] = [];
    for (const gr of data.goodsReceipts) {
      for (const l of gr.lines ?? []) {
        out.push({
          grId: gr.id,
          grDoc: gr.document_number,
          lineId: l.id,
          itemId: l.item_id,
          sku: l.sku ?? l.item_id.slice(0, 8),
          accepted: l.accepted_qty_scaled,
          unitCost: l.unit_cost_minor,
          unitScale: l.unit_scale,
        });
      }
    }
    return out;
  }, [data.goodsReceipts]);

  const cashAccounts = entityContext?.cash_accounts ?? [];
  const bankAccounts = entityContext?.bank_accounts ?? [];
  const taxRates = entityContext?.tax_rates ?? [];

  return (
    <div className="space-y-5" data-testid="p2p-workspace">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
        <div>
          <h1 className="text-lg font-bold text-slate-900 dark:text-white">
            {locale === "ar"
              ? "دورة المشتريات والمدفوعات والمخزون (P2P & Inventory)"
              : "Procure-to-Pay & Inventory Workspace"}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {locale === "ar"
              ? "موردون موحّدون · استلام GRNI · مطابقة ثلاثية · مرتجعات · مدفوعات وتخصيص · تحويلات وجرد وتقييم FIFO/WAVG"
              : "Unified Suppliers · GRNI Receipts · Matching & Overrides · Returns · Payments · Transfers · Counts · FIFO/WAVG Valuation"}
          </p>
        </div>

        <button
          type="button"
          data-testid="p2p-refresh-btn"
          disabled={!aeId || isLoading || busy}
          onClick={() => void onRefreshAll()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
          <span>{locale === "ar" ? "تحديث من الخادم" : "Refresh"}</span>
        </button>
      </div>

      {/* Feedback banner */}
      {feedback && (
        <div
          role={feedback.kind === "error" ? "alert" : "status"}
          data-testid={feedback.kind === "error" ? "p2p-error-banner" : "p2p-success-banner"}
          className={`flex items-start gap-2.5 p-3 rounded-lg border text-xs ${
            feedback.kind === "error"
              ? "bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200"
              : "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200"
          }`}
        >
          {feedback.kind === "error" ? (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <div className="min-w-0 break-words">{feedback.text}</div>
        </div>
      )}

      {/* Confirmation dialog before financial/stock posting */}
      {pendingConfirm && (
        <div
          data-testid="p2p-confirm-post-dialog"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
        >
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 shadow-xl">
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  {pendingConfirm.title}
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                  {pendingConfirm.detail}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                data-testid="p2p-cancel-post-btn"
                onClick={() => setPendingConfirm(null)}
                className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium"
              >
                {locale === "ar" ? "إلغاء" : "Cancel"}
              </button>
              <button
                type="button"
                data-testid="p2p-confirm-post-btn"
                disabled={busy}
                onClick={() => {
                  const action = pendingConfirm.run;
                  setPendingConfirm(null);
                  void action();
                }}
                className="px-3.5 py-1.5 rounded-md bg-[#155E59] hover:bg-[#0F4C48] text-white text-xs font-semibold"
              >
                {locale === "ar" ? "تأكيد الترحيل النهائي" : "Confirm Final Post"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 dark:border-slate-800 pb-2">
        {tabs.map((t) => {
          const Icon = t.icon;
          const isActive = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              data-testid={`p2p-tab-${t.id}`}
              onClick={() => setActiveTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                isActive
                  ? "bg-[#155E59] text-white"
                  : "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{locale === "ar" ? t.labelAr : t.labelEn}</span>
            </button>
          );
        })}
      </div>

      {/* =====================================================================
          TAB 1: SUPPLIERS & MATCHING TOLERANCES
         ===================================================================== */}
      {activeTab === "suppliers" && (
        <div className="space-y-5">
          {hasPerm("party_link.create") && (
            <form
              data-testid="p2p-supplier-form"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction("Create Supplier", () =>
                  apiClient.createSupplier(aeId, {
                    code: supCode.trim(),
                    display_name: supName.trim(),
                    party_role: supRole,
                    tax_number: supTaxNumber.trim() || null,
                    payment_terms_days: Number(supTermsDays) || 0,
                    ...(baseCurrencyCode ? { preferred_currency_code: baseCurrencyCode } : {}),
                    remittance_bank_name: supBankName.trim() || null,
                    remittance_iban: supIban.trim() || null,
                    remittance_account_number: supAccountNo.trim() || null,
                    remittance_beneficiary_name: supBeneficiary.trim() || null,
                  })
                ).then((ok) => {
                  if (ok) {
                    setSupCode("");
                    setSupName("");
                    setSupTaxNumber("");
                  }
                });
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
            >
              <h2 className="text-sm font-semibold">
                {locale === "ar" ? "إنشاء مورد جديد (الطرف الموحّد)" : "Create Supplier (Unified Party)"}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input
                  data-testid="p2p-sup-code"
                  required
                  value={supCode}
                  onChange={(e) => setSupCode(e.target.value)}
                  placeholder={locale === "ar" ? "رمز المورد (SUP-001)" : "Supplier Code (SUP-001)"}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-sup-name"
                  required
                  value={supName}
                  onChange={(e) => setSupName(e.target.value)}
                  placeholder={locale === "ar" ? "الاسم القانوني / التجاري" : "Supplier Display Name"}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <select
                  data-testid="p2p-sup-role"
                  value={supRole}
                  onChange={(e) => setSupRole(e.target.value as "supplier" | "both")}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="supplier">{locale === "ar" ? "مورد فقط" : "Supplier Only"}</option>
                  <option value="both">{locale === "ar" ? "عميل + مورد معاً" : "Dual Customer + Supplier"}</option>
                </select>
                <input
                  data-testid="p2p-sup-tax"
                  value={supTaxNumber}
                  onChange={(e) => setSupTaxNumber(e.target.value)}
                  placeholder={locale === "ar" ? "الرقم الضريبي (اختياري)" : "Tax Number (optional)"}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-sup-terms"
                  type="number"
                  min={0}
                  value={supTermsDays}
                  onChange={(e) => setSupTermsDays(e.target.value)}
                  placeholder={locale === "ar" ? "أيام السداد" : "Payment Terms Days"}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-sup-bank"
                  value={supBankName}
                  onChange={(e) => setSupBankName(e.target.value)}
                  placeholder={locale === "ar" ? "اسم البنك للتحويل" : "Remittance Bank Name"}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-sup-iban"
                  value={supIban}
                  onChange={(e) => setSupIban(e.target.value)}
                  placeholder="IBAN"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-sup-acct"
                  value={supAccountNo}
                  onChange={(e) => setSupAccountNo(e.target.value)}
                  placeholder={locale === "ar" ? "رقم الحساب البنكي" : "Bank Account Number"}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-sup-beneficiary"
                  value={supBeneficiary}
                  onChange={(e) => setSupBeneficiary(e.target.value)}
                  placeholder={locale === "ar" ? "اسم المستفيد" : "Beneficiary Name"}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
              </div>
              <button
                type="submit"
                data-testid="p2p-sup-submit"
                disabled={!canWrite}
                className="px-4 py-1.5 rounded-md bg-[#155E59] hover:bg-[#0F4C48] text-white text-xs font-semibold disabled:opacity-50"
              >
                {locale === "ar" ? "حفظ المورد" : "Create Supplier"}
              </button>
            </form>
          )}

          {/* Matching Tolerances (CON-13 Entity-Configurable) */}
          {hasPerm("entity.settings.manage") && (
            <form
              data-testid="p2p-tolerances-form"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction("Save Matching Tolerances", () =>
                  apiClient.upsertMatchingTolerances(aeId, {
                    qty_tolerance_bps: Number(tolQtyBps) || 0,
                    price_tolerance_bps: Number(tolPriceBps) || 0,
                    tax_tolerance_minor: tolTaxMinor.trim() || "0",
                    require_maker_checker_above_minor: tolMcThreshold.trim() || "0",
                    block_payment_on_hold: true,
                  })
                );
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">
                  {locale === "ar"
                    ? "حدود سماحية المطابقة وسياسة Maker-Checker (CON-13)"
                    : "Entity Matching Tolerances & Maker-Checker Policy (CON-13)"}
                </h2>
                <span className="text-xs font-mono-tabular text-slate-500">
                  {data.tolerances?.configured
                    ? `Qty=${data.tolerances.qty_tolerance_bps}bps · Price=${data.tolerances.price_tolerance_bps}bps · Tax=${data.tolerances.tax_tolerance_minor}`
                    : locale === "ar"
                      ? "غير مهيّأة بعد (لا توجد افتراضات صلبة)"
                      : "Not configured yet (zero hardcoded defaults)"}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <input
                  data-testid="p2p-tol-qty"
                  type="number"
                  min={0}
                  value={tolQtyBps}
                  onChange={(e) => setTolQtyBps(e.target.value)}
                  placeholder="Qty tol (bps)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-tol-price"
                  type="number"
                  min={0}
                  value={tolPriceBps}
                  onChange={(e) => setTolPriceBps(e.target.value)}
                  placeholder="Price tol (bps)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-tol-tax"
                  value={tolTaxMinor}
                  onChange={(e) => setTolTaxMinor(e.target.value)}
                  placeholder="Tax tol (minor)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-tol-mc"
                  value={tolMcThreshold}
                  onChange={(e) => setTolMcThreshold(e.target.value)}
                  placeholder="Maker-Checker threshold (minor)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
              </div>
              <button
                type="submit"
                data-testid="p2p-tol-submit"
                disabled={!canWrite}
                className="px-4 py-1.5 rounded-md bg-slate-800 dark:bg-slate-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                {locale === "ar" ? "حفظ حدود السماحية" : "Save Matching Tolerances"}
              </button>
            </form>
          )}

          {/* Supplier Search & Filter Bar */}
          <div className="flex flex-wrap items-center gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3">
            <input
              data-testid="p2p-sup-search"
              value={supSearch}
              onChange={(e) => setSupSearch(e.target.value)}
              placeholder={locale === "ar" ? "بحث بالرمز أو الاسم أو الرقم الضريبي..." : "Search by code, name, or tax ID..."}
              className="flex-1 min-w-[200px] px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
            />
            <select
              data-testid="p2p-sup-filter-status"
              value={supStatusFilter}
              onChange={(e) => setSupStatusFilter(e.target.value)}
              className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            >
              <option value="all">{locale === "ar" ? "جميع الحالات" : "All Statuses"}</option>
              <option value="active">active</option>
              <option value="on_hold">on_hold</option>
              <option value="suspended">suspended</option>
              <option value="closed">closed</option>
            </select>
          </div>

          {/* Suppliers Table (Remittance column strictly masked unless payment.create / bank_account.update) */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-xs text-start" data-testid="p2p-suppliers-table">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="p-2.5 text-start">{locale === "ar" ? "الرمز" : "Code"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "المورد" : "Supplier"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "الدور" : "Role"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "الحالة" : "Status"}</th>
                  {canReadRemittance && (
                    <th className="p-2.5 text-start">{locale === "ar" ? "IBAN (مقنّع)" : "IBAN (Masked)"}</th>
                  )}
                  <th className="p-2.5 text-start">{locale === "ar" ? "الرصيد المستحق" : "Open Payable"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "إجراءات" : "Actions"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredSuppliers.length === 0 ? (
                  <tr>
                    <td colSpan={canReadRemittance ? 7 : 6} className="p-4 text-center text-slate-500">
                      {locale === "ar" ? "لا يوجد موردون مطابقون." : "No matching suppliers found."}
                    </td>
                  </tr>
                ) : (
                  filteredSuppliers.map((s) => (
                    <tr key={s.id} data-testid={`p2p-sup-row-${s.code}`}>
                      <td className="p-2.5 font-mono-tabular font-semibold">{s.code}</td>
                      <td className="p-2.5">
                        <div>{s.display_name}</div>
                        {s.tax_number && (
                          <div className="text-[11px] text-slate-500 font-mono-tabular">{s.tax_number}</div>
                        )}
                        {s.duplicate_tax_review_flag && (
                          <span className="text-[11px] text-amber-700 dark:text-amber-400">
                            {locale === "ar" ? "تنبيه: رقم ضريبي مكرر للمراجعة" : "Flagged: Duplicate Tax ID Review"}
                          </span>
                        )}
                      </td>
                      <td className="p-2.5">{s.party_kind}</td>
                      <td className="p-2.5 font-mono-tabular uppercase" data-testid={`p2p-sup-status-${s.code}`}>
                        {s.supplier_status}
                      </td>
                      {canReadRemittance && (
                        <td className="p-2.5 font-mono-tabular">{s.remittance_iban_masked ?? "—"}</td>
                      )}
                      <td className="p-2.5 font-mono-tabular">
                        {formatMoneySafe(s.open_payable_minor, baseCurrencyScale, s.currency_code)}
                      </td>
                      <td className="p-2.5 flex flex-wrap gap-1">
                        {hasPerm("party_link.update") && (
                          <button
                            type="button"
                            data-testid={`p2p-sup-edit-${s.code}`}
                            disabled={!canWrite}
                            onClick={() => {
                              setEditingSupplier(s);
                              setEditSupName(s.display_name);
                              setEditSupTax(s.tax_number ?? "");
                              setEditSupPhone(s.phone ?? "");
                              setEditSupEmail(s.email ?? "");
                              setEditSupAddress(s.address_text ?? "");
                              setEditSupTermsDays(String(s.payment_terms_days));
                            }}
                            className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px]"
                          >
                            {locale === "ar" ? "تعديل" : "Edit"}
                          </button>
                        )}
                        {canReadRemittance && (hasPerm("party_link.update") || hasPerm("approval.approve")) && (
                          <button
                            type="button"
                            data-testid={`p2p-sup-remit-${s.code}`}
                            disabled={!isOnline || busy}
                            onClick={() => void openRemittancePanel(s)}
                            className="px-2 py-1 rounded border border-sky-400 text-sky-700 text-[11px]"
                          >
                            {locale === "ar" ? "التحويل البنكي" : "Remittance"}
                          </button>
                        )}
                        {hasPerm("party_link.statement.read") && (
                          <button
                            type="button"
                            data-testid={`p2p-sup-stmt-${s.code}`}
                            disabled={!isOnline || statementLoading}
                            onClick={() => void loadStatementForSupplier(s.id)}
                            className="px-2 py-1 rounded border border-indigo-400 text-indigo-700 text-[11px]"
                          >
                            {locale === "ar" ? "كشف الحساب" : "Statement"}
                          </button>
                        )}
                        {hasPerm("party_link.update") && s.supplier_status === "active" && (
                          <button
                            type="button"
                            data-testid={`p2p-sup-hold-${s.code}`}
                            disabled={!canWrite}
                            onClick={() =>
                              void runAction("Hold Supplier", () =>
                                apiClient.transitionSupplierLifecycle(aeId, s.id, "on_hold", "Manual hold")
                              )
                            }
                            className="px-2 py-1 rounded border border-amber-400 text-amber-700 text-[11px]"
                          >
                            {locale === "ar" ? "تعليق" : "Hold"}
                          </button>
                        )}
                        {hasPerm("party_link.update") && s.supplier_status !== "active" && (
                          <button
                            type="button"
                            data-testid={`p2p-sup-activate-${s.code}`}
                            disabled={!canWrite}
                            onClick={() =>
                              void runAction("Activate Supplier", () =>
                                apiClient.transitionSupplierLifecycle(aeId, s.id, "active", "Reactivated")
                              )
                            }
                            className="px-2 py-1 rounded border border-emerald-500 text-emerald-700 text-[11px]"
                          >
                            {locale === "ar" ? "تفعيل" : "Activate"}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Inline Edit Supplier Panel */}
          {editingSupplier && hasPerm("party_link.update") && (
            <form
              data-testid="p2p-sup-edit-form"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction("Update Supplier", () =>
                  apiClient.updateSupplier(
                    aeId,
                    editingSupplier.id,
                    {
                      display_name: editSupName.trim(),
                      tax_number: editSupTax.trim() || null,
                      phone: editSupPhone.trim() || null,
                      email: editSupEmail.trim() || null,
                      address_text: editSupAddress.trim() || null,
                      payment_terms_days: Number(editSupTermsDays) || 0,
                    },
                    editingSupplier.version
                  )
                ).then((ok) => {
                  if (ok) setEditingSupplier(null);
                });
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">
                  {locale === "ar" ? `تعديل بيانات المورد: ${editingSupplier.code}` : `Edit Supplier: ${editingSupplier.code}`}
                </h3>
                <button
                  type="button"
                  onClick={() => setEditingSupplier(null)}
                  className="text-xs text-slate-500 hover:underline"
                >
                  {locale === "ar" ? "إغلاق" : "Close"}
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input
                  data-testid="p2p-sup-edit-name"
                  required
                  value={editSupName}
                  onChange={(e) => setEditSupName(e.target.value)}
                  placeholder="Display Name"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-sup-edit-tax"
                  value={editSupTax}
                  onChange={(e) => setEditSupTax(e.target.value)}
                  placeholder="Tax Number"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-sup-edit-terms"
                  type="number"
                  min={0}
                  value={editSupTermsDays}
                  onChange={(e) => setEditSupTermsDays(e.target.value)}
                  placeholder="Payment Terms Days"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  value={editSupPhone}
                  onChange={(e) => setEditSupPhone(e.target.value)}
                  placeholder="Phone"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  type="email"
                  value={editSupEmail}
                  onChange={(e) => setEditSupEmail(e.target.value)}
                  placeholder="Email"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  value={editSupAddress}
                  onChange={(e) => setEditSupAddress(e.target.value)}
                  placeholder="Address"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
              </div>
              <button
                type="submit"
                data-testid="p2p-sup-edit-save"
                disabled={!canWrite}
                className="px-4 py-1.5 rounded-md bg-[#155E59] text-white text-xs font-semibold disabled:opacity-50"
              >
                {locale === "ar" ? "حفظ التعديلات" : "Save Supplier Changes"}
              </button>
            </form>
          )}

          {/* Remittance Maker-Checker Panel */}
          {remitSupplier && canReadRemittance && (
            <div
              data-testid="p2p-remit-panel"
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">
                  {locale === "ar"
                    ? `طلبات تغيير التحويل البنكي (Maker-Checker): ${remitSupplier.code}`
                    : `Remittance Change Requests (Maker-Checker): ${remitSupplier.code}`}
                </h3>
                <button
                  type="button"
                  onClick={() => setRemitSupplier(null)}
                  className="text-xs text-slate-500 hover:underline"
                >
                  {locale === "ar" ? "إغلاق" : "Close"}
                </button>
              </div>
              {hasPerm("party_link.update") && (
                <form
                  data-testid="p2p-remit-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runAction("Request Remittance Change", () =>
                      apiClient.requestSupplierRemittanceChange(aeId, remitSupplier.id, {
                        proposed_bank_name: remitBank.trim(),
                        proposed_account_number: remitAccount.trim(),
                        proposed_iban: remitIban.trim() || null,
                        proposed_beneficiary_name: remitBeneficiary.trim(),
                        reason: remitReason.trim(),
                      })
                    ).then((ok) => {
                      if (ok) void openRemittancePanel(remitSupplier);
                    });
                  }}
                  className="grid grid-cols-1 md:grid-cols-3 gap-2.5"
                >
                  <input
                    data-testid="p2p-remit-bank"
                    required
                    value={remitBank}
                    onChange={(e) => setRemitBank(e.target.value)}
                    placeholder="Proposed Bank Name"
                    className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                  />
                  <input
                    data-testid="p2p-remit-acct"
                    required
                    value={remitAccount}
                    onChange={(e) => setRemitAccount(e.target.value)}
                    placeholder="Proposed Account Number"
                    className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                  />
                  <input
                    data-testid="p2p-remit-iban"
                    value={remitIban}
                    onChange={(e) => setRemitIban(e.target.value)}
                    placeholder="Proposed IBAN"
                    className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                  />
                  <input
                    data-testid="p2p-remit-beneficiary"
                    required
                    value={remitBeneficiary}
                    onChange={(e) => setRemitBeneficiary(e.target.value)}
                    placeholder="Proposed Beneficiary"
                    className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                  />
                  <input
                    data-testid="p2p-remit-reason"
                    required
                    value={remitReason}
                    onChange={(e) => setRemitReason(e.target.value)}
                    placeholder="Change Reason"
                    className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                  />
                  <button
                    type="submit"
                    data-testid="p2p-remit-submit"
                    disabled={!canWrite}
                    className="px-3 py-1.5 rounded bg-sky-700 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    {locale === "ar" ? "رفع طلب التغيير" : "Submit Change Request"}
                  </button>
                </form>
              )}
              {remitRequests.length > 0 && (
                <div className="space-y-2">
                  <input
                    data-testid="p2p-remit-review-note"
                    value={remitReviewNote}
                    onChange={(e) => setRemitReviewNote(e.target.value)}
                    placeholder="Checker review note"
                    className="w-full px-3 py-1 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                  />
                  {remitRequests.map((req) => (
                    <div
                      key={req.id}
                      className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded border border-slate-200 dark:border-slate-800 text-xs"
                    >
                      <div>
                        <span className="font-semibold uppercase mr-2">{req.status}</span>
                        <span className="font-mono-tabular">
                          {req.proposed_bank_name} · {req.proposed_account_masked}
                        </span>
                        <span className="text-slate-500 ml-2">({req.reason})</span>
                      </div>
                      {req.status === "pending" && hasPerm("approval.approve") && (
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            data-testid={`p2p-remit-approve-${req.id}`}
                            disabled={!canWrite}
                            onClick={() =>
                              void runAction("Approve Remittance Change", () =>
                                apiClient.reviewSupplierRemittanceChange(aeId, req.id, {
                                  decision: "approve",
                                  review_note: remitReviewNote.trim() || "Approved",
                                })
                              ).then(() => openRemittancePanel(remitSupplier))
                            }
                            className="px-2 py-1 rounded bg-emerald-700 text-white text-[11px]"
                          >
                            {locale === "ar" ? "اعتماد (Checker)" : "Approve"}
                          </button>
                          <button
                            type="button"
                            data-testid={`p2p-remit-reject-${req.id}`}
                            disabled={!canWrite}
                            onClick={() =>
                              void runAction("Reject Remittance Change", () =>
                                apiClient.reviewSupplierRemittanceChange(aeId, req.id, {
                                  decision: "reject",
                                  review_note: remitReviewNote.trim() || "Rejected",
                                })
                              ).then(() => openRemittancePanel(remitSupplier))
                            }
                            className="px-2 py-1 rounded bg-rose-700 text-white text-[11px]"
                          >
                            {locale === "ar" ? "رفض" : "Reject"}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Supplier Statement Drawer on Suppliers Tab */}
          {statementData && (
            <div
              data-testid="p2p-stmt-panel"
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">
                  {locale === "ar"
                    ? `كشف حساب المورد: ${statementData.supplier_code} - ${statementData.supplier_name}`
                    : `Supplier Statement: ${statementData.supplier_code} - ${statementData.supplier_name}`}
                </h3>
                <div className="flex items-center gap-3">
                  <span className="text-xs font-mono-tabular font-bold" data-testid="p2p-stmt-closing">
                    {locale === "ar" ? "الرصيد الختامي: " : "Closing Payable: "}
                    {formatMoneySafe(statementData.closing_payable_minor, baseCurrencyScale, statementData.currency_code)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setStatementData(null)}
                    className="text-xs text-slate-500 hover:underline"
                  >
                    {locale === "ar" ? "إغلاق" : "Close"}
                  </button>
                </div>
              </div>
              <table className="w-full text-xs text-start" data-testid="p2p-stmt-table">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="p-2 text-start">Date</th>
                    <th className="p-2 text-start">Type</th>
                    <th className="p-2 text-start">Doc #</th>
                    <th className="p-2 text-start">Debit</th>
                    <th className="p-2 text-start">Credit</th>
                    <th className="p-2 text-start">Running</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {statementData.entries.map((entry) => (
                    <tr key={`${entry.doc_type}-${entry.doc_id}`}>
                      <td className="p-2 font-mono-tabular">{entry.doc_date}</td>
                      <td className="p-2 uppercase">{entry.doc_type}</td>
                      <td className="p-2 font-mono-tabular">{entry.document_number}</td>
                      <td className="p-2 font-mono-tabular">{formatMoneySafe(entry.debit_minor, baseCurrencyScale, entry.currency_code)}</td>
                      <td className="p-2 font-mono-tabular">{formatMoneySafe(entry.credit_minor, baseCurrencyScale, entry.currency_code)}</td>
                      <td className="p-2 font-mono-tabular font-semibold">{formatMoneySafe(entry.running_payable_minor, baseCurrencyScale, entry.currency_code)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          TAB 2: GOODS RECEIPTS (Inspect -> Decide -> Post GRNI -> Reverse)
         ===================================================================== */}
      {activeTab === "goods-receipts" && (
        <div className="space-y-5">
          {hasPerm("stock_adjustment.create") && (
            <form
              data-testid="p2p-gr-form"
              onSubmit={(e) => {
                e.preventDefault();
                const selectedItem = items.find((i) => i.id === grItemId);
                const resolvedUom = grUomId || selectedItem?.uom_id || uoms[0]?.id || "";
                void runAction("Create Goods Receipt", () =>
                  apiClient.createGoodsReceipt(aeId, {
                    party_link_id: grSupplierId,
                    warehouse_id: grWarehouseId,
                    fiscal_period_id: openPeriodId,
                    receipt_date: grDate,
                    currency_code: baseCurrencyCode,
                    external_po_reference: grExtPo.trim() || null,
                    lines: [
                      {
                        item_id: grItemId,
                        uom_id: resolvedUom,
                        received_qty_scaled: grReceivedQty.trim(),
                        unit_cost_minor: grUnitCostMinor.trim(),
                      },
                    ],
                  })
                );
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
            >
              <h2 className="text-sm font-semibold">
                {locale === "ar" ? "إنشاء سند استلام بضائع (GRNI)" : "Create Goods Receipt (GRNI)"}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <select
                  data-testid="p2p-gr-supplier"
                  required
                  value={grSupplierId}
                  onChange={(e) => setGrSupplierId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">{locale === "ar" ? "-- اختر المورد --" : "-- Select Supplier --"}</option>
                  {data.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} - {s.display_name}
                    </option>
                  ))}
                </select>
                <select
                  data-testid="p2p-gr-warehouse"
                  required
                  value={grWarehouseId}
                  onChange={(e) => setGrWarehouseId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">{locale === "ar" ? "-- اختر المستودع --" : "-- Select Warehouse --"}</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} - {w.name}
                    </option>
                  ))}
                </select>
                <input
                  data-testid="p2p-gr-date"
                  type="date"
                  required
                  value={grDate}
                  onChange={(e) => setGrDate(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <select
                  data-testid="p2p-gr-item"
                  required
                  value={grItemId}
                  onChange={(e) => {
                    setGrItemId(e.target.value);
                    const it = items.find((x) => x.id === e.target.value);
                    if (it) setGrUomId(it.uom_id);
                  }}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">{locale === "ar" ? "-- اختر الصنف --" : "-- Select Item --"}</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.sku} - {it.name} ({it.valuation_method})
                    </option>
                  ))}
                </select>
                <input
                  data-testid="p2p-gr-qty"
                  required
                  value={grReceivedQty}
                  onChange={(e) => setGrReceivedQty(e.target.value)}
                  placeholder={locale === "ar" ? "الكمية المستلمة (مقاسة)" : "Received Qty (scaled int)"}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs font-mono-tabular"
                />
                <input
                  data-testid="p2p-gr-cost"
                  required
                  value={grUnitCostMinor}
                  onChange={(e) => setGrUnitCostMinor(e.target.value)}
                  placeholder={locale === "ar" ? "تكلفة الوحدة (minor)" : "Unit Cost (minor)"}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs font-mono-tabular"
                />
                <input
                  data-testid="p2p-gr-extpo"
                  value={grExtPo}
                  onChange={(e) => setGrExtPo(e.target.value)}
                  placeholder={locale === "ar" ? "مرجع أمر الشراء الخارجي (اختياري)" : "External PO Ref (optional)"}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
              </div>
              <button
                type="submit"
                data-testid="p2p-gr-submit"
                disabled={!canWrite}
                className="px-4 py-1.5 rounded-md bg-[#155E59] hover:bg-[#0F4C48] text-white text-xs font-semibold disabled:opacity-50"
              >
                {locale === "ar" ? "إنشاء مسودة استلام" : "Create Goods Receipt Draft"}
              </button>
            </form>
          )}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-xs text-start" data-testid="p2p-gr-table">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="p-2.5 text-start">{locale === "ar" ? "المستند" : "Doc #"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "المورد" : "Supplier"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "الحالة" : "Workflow"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "الفحص (مقبول/مرفوض)" : "QC Accept / Reject"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "إجراءات" : "Actions"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.goodsReceipts.map((gr) => {
                  const firstLine = gr.lines?.[0];
                  const acceptVal = grInspectAcceptMap[gr.id] ?? firstLine?.received_qty_scaled ?? "0";
                  const rejectVal = grInspectRejectMap[gr.id] ?? "0";
                  return (
                    <tr key={gr.id} data-testid={`p2p-gr-row-${gr.document_number}`}>
                      <td className="p-2.5 font-mono-tabular font-semibold">{gr.document_number}</td>
                      <td className="p-2.5">{gr.supplier_name ?? gr.party_link_id.slice(0, 8)}</td>
                      <td className="p-2.5 font-mono-tabular uppercase" data-testid={`p2p-gr-status-${gr.document_number}`}>
                        {gr.workflow_status}
                      </td>
                      <td className="p-2.5">
                        {gr.workflow_status === "draft" && firstLine ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              data-testid={`p2p-gr-accept-input-${gr.document_number}`}
                              value={acceptVal}
                              onChange={(e) =>
                                setGrInspectAcceptMap((m) => ({ ...m, [gr.id]: e.target.value }))
                              }
                              className="w-16 px-2 py-0.5 border rounded font-mono-tabular"
                              title="Accepted Qty"
                            />
                            <input
                              data-testid={`p2p-gr-reject-input-${gr.document_number}`}
                              value={rejectVal}
                              onChange={(e) =>
                                setGrInspectRejectMap((m) => ({ ...m, [gr.id]: e.target.value }))
                              }
                              className="w-16 px-2 py-0.5 border rounded font-mono-tabular"
                              title="Rejected (Quarantine) Qty"
                            />
                          </div>
                        ) : (
                          <span className="font-mono-tabular">
                            {firstLine
                              ? `Acc=${firstLine.accepted_qty_scaled} / Rej=${firstLine.rejected_qty_scaled}`
                              : "—"}
                          </span>
                        )}
                      </td>
                      <td className="p-2.5 flex flex-wrap gap-1.5">
                        {gr.workflow_status === "draft" && firstLine && hasPerm("stock_adjustment.create") && (
                          <button
                            type="button"
                            data-testid={`p2p-gr-inspect-${gr.document_number}`}
                            disabled={!canWrite}
                            onClick={() =>
                              void runAction("Inspect Goods Receipt", () =>
                                apiClient.inspectGoodsReceipt(aeId, gr.id, {
                                  lines: [
                                    {
                                      line_id: firstLine.id,
                                      accepted_qty_scaled: acceptVal,
                                      rejected_qty_scaled: rejectVal,
                                      ...(rejectVal !== "0" ? { rejection_reason: "Quarantine damaged units" } : {}),
                                    },
                                  ],
                                })
                              )
                            }
                            className="px-2 py-1 rounded bg-sky-600 text-white text-[11px]"
                          >
                            {locale === "ar" ? "فحص" : "Inspect"}
                          </button>
                        )}
                        {gr.workflow_status === "inspected" && hasPerm("approval.approve") && (
                          <button
                            type="button"
                            data-testid={`p2p-gr-decide-${gr.document_number}`}
                            disabled={!canWrite}
                            onClick={() =>
                              void runAction("Accept Goods Receipt", () =>
                                apiClient.decideGoodsReceipt(aeId, gr.id, { decision: "accept" })
                              )
                            }
                            className="px-2 py-1 rounded bg-indigo-600 text-white text-[11px]"
                          >
                            {locale === "ar" ? "اعتماد الاستلام" : "Accept QC"}
                          </button>
                        )}
                        {(gr.workflow_status === "accepted" || gr.workflow_status === "partially_accepted") &&
                          hasPerm("stock_adjustment.post") && (
                            <button
                              type="button"
                              data-testid={`p2p-gr-post-${gr.document_number}`}
                              disabled={!canWrite}
                              onClick={() =>
                                setPendingConfirm({
                                  title: locale === "ar" ? "تأكيد ترحيل سند الاستلام (GRNI)" : "Confirm Post Goods Receipt (GRNI)",
                                  detail:
                                    locale === "ar"
                                      ? `سيتم ترحيل ${gr.document_number} وإنشاء طبقات المخزون وقيد Dr Inventory / Cr GRNI.`
                                      : `Posting ${gr.document_number} creates stock layers and posts Dr Inventory / Cr GRNI.`,
                                  run: async () => {
                                    await runAction("Post Goods Receipt", () => apiClient.postGoodsReceipt(aeId, gr.id));
                                  },
                                })
                              }
                              className="px-2 py-1 rounded bg-[#155E59] text-white text-[11px] font-semibold"
                            >
                              {locale === "ar" ? "ترحيل GRNI" : "Post GRNI"}
                            </button>
                          )}
                        {gr.status === "posted" && !gr.reversal_of_id && hasPerm("stock_adjustment.post") && (
                          <button
                            type="button"
                            data-testid={`p2p-gr-reverse-${gr.document_number}`}
                            disabled={!canWrite}
                            onClick={() =>
                              setPendingConfirm({
                                title: locale === "ar" ? "تأكيد عكس سند الاستلام" : "Confirm Reverse Goods Receipt",
                                detail: `Reverses ${gr.document_number} via an append-only reversal receipt and GL entry.`,
                                run: async () => {
                                  await runAction("Reverse Goods Receipt", () =>
                                    apiClient.reverseGoodsReceipt(aeId, gr.id, {
                                      fiscal_period_id: openPeriodId,
                                      reversal_date: defaultPeriodDate,
                                      reason: "Operational GR reversal",
                                    })
                                  );
                                },
                              })
                            }
                            className="px-2 py-1 rounded border border-rose-500 text-rose-700 text-[11px]"
                          >
                            {locale === "ar" ? "عكس الاستلام" : "Reverse"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =====================================================================
          TAB 3: SUPPLIER INVOICES (Match -> Exception Override -> Post AP/GRNI/PPV/Tax)
         ===================================================================== */}
      {activeTab === "supplier-invoices" && (
        <div className="space-y-5">
          {hasPerm("supplier_invoice.create") && (
            <form
              data-testid="p2p-inv-form"
              onSubmit={(e) => {
                e.preventDefault();
                const line: Record<string, unknown> = {
                  line_kind: invLineKind,
                  description: invDesc.trim() || "Supplier Invoice Line",
                  quantity_scaled: invQty.trim(),
                  unit_scale: Number(invUnitScale) || 0,
                  unit_cost_minor: invUnitCost.trim(),
                  ...(invGrLineId ? { goods_receipt_line_id: invGrLineId } : {}),
                  ...(invItemId ? { item_id: invItemId } : {}),
                  ...(invTaxRateId ? { tax_rate_id: invTaxRateId } : {}),
                };
                void runAction("Create Supplier Invoice", () =>
                  apiClient.createSupplierInvoice(aeId, {
                    party_link_id: invSupplierId,
                    fiscal_period_id: openPeriodId,
                    supplier_reference: invRef.trim(),
                    supplier_invoice_date: invDate,
                    issue_date: invDate,
                    due_date: invDueDate,
                    currency_code: baseCurrencyCode,
                    lines: [line],
                  })
                );
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
            >
              <h2 className="text-sm font-semibold">
                {locale === "ar" ? "إنشاء فاتورة مورد (مسودة)" : "Create Supplier Invoice (Draft)"}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <select
                  data-testid="p2p-inv-supplier"
                  required
                  value={invSupplierId}
                  onChange={(e) => setInvSupplierId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">{locale === "ar" ? "-- اختر المورد --" : "-- Select Supplier --"}</option>
                  {data.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} - {s.display_name}
                    </option>
                  ))}
                </select>
                <input
                  data-testid="p2p-inv-ref"
                  required
                  value={invRef}
                  onChange={(e) => setInvRef(e.target.value)}
                  placeholder={locale === "ar" ? "مرجع فاتورة المورد" : "Supplier Invoice Reference"}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <select
                  data-testid="p2p-inv-kind"
                  value={invLineKind}
                  onChange={(e) => setInvLineKind(e.target.value as "stock" | "service" | "expense")}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="stock">{locale === "ar" ? "بضاعة (مربوطة باستلام GR)" : "Stock (GR-linked)"}</option>
                  <option value="service">{locale === "ar" ? "خدمة" : "Service"}</option>
                  <option value="expense">{locale === "ar" ? "مصروف" : "Expense"}</option>
                </select>
                <select
                  data-testid="p2p-inv-grline"
                  value={invGrLineId}
                  onChange={(e) => {
                    setInvGrLineId(e.target.value);
                    const hit = allGrLines.find((x) => x.lineId === e.target.value);
                    if (hit) {
                      setInvItemId(hit.itemId);
                      setInvUnitScale(String(hit.unitScale));
                      setInvQty(hit.accepted);
                      setInvUnitCost(hit.unitCost);
                      setInvDesc(`GR ${hit.grDoc} - ${hit.sku}`);
                    }
                  }}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">{locale === "ar" ? "-- ربط بسطر استلام (اختياري) --" : "-- Link GR Line (optional) --"}</option>
                  {allGrLines.map((gl) => (
                    <option key={gl.lineId} value={gl.lineId}>
                      {gl.grDoc} · {gl.sku} (Acc={gl.accepted}
                      {canReadInvCost ? `, Cost=${gl.unitCost}` : ""})
                    </option>
                  ))}
                </select>
                <input
                  data-testid="p2p-inv-desc"
                  required
                  value={invDesc}
                  onChange={(e) => setInvDesc(e.target.value)}
                  placeholder={locale === "ar" ? "وصف السطر" : "Line Description"}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-inv-qty"
                  required
                  value={invQty}
                  onChange={(e) => setInvQty(e.target.value)}
                  placeholder="Qty (scaled)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs font-mono-tabular"
                />
                <input
                  data-testid="p2p-inv-cost"
                  required
                  value={invUnitCost}
                  onChange={(e) => setInvUnitCost(e.target.value)}
                  placeholder="Unit Cost (minor)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs font-mono-tabular"
                />
                <select
                  data-testid="p2p-inv-tax"
                  value={invTaxRateId}
                  onChange={(e) => setInvTaxRateId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">{locale === "ar" ? "-- بدون ضريبة --" : "-- No Tax --"}</option>
                  {taxRates.map((tr) => (
                    <option key={tr.id} value={tr.id}>
                      {tr.code} - {tr.name} ({tr.rate_bps / 100}%)
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <input
                    data-testid="p2p-inv-date"
                    type="date"
                    value={invDate}
                    onChange={(e) => setInvDate(e.target.value)}
                    className="w-1/2 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                  />
                  <input
                    data-testid="p2p-inv-due"
                    type="date"
                    value={invDueDate}
                    onChange={(e) => setInvDueDate(e.target.value)}
                    className="w-1/2 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                  />
                </div>
              </div>
              <button
                type="submit"
                data-testid="p2p-inv-submit"
                disabled={!canWrite}
                className="px-4 py-1.5 rounded-md bg-[#155E59] hover:bg-[#0F4C48] text-white text-xs font-semibold disabled:opacity-50"
              >
                {locale === "ar" ? "حفظ مسودة الفاتورة" : "Create Supplier Invoice Draft"}
              </button>
            </form>
          )}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-xs text-start" data-testid="p2p-inv-table">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="p-2.5 text-start">{locale === "ar" ? "المرجع" : "Supplier Ref"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "المستند" : "Doc #"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "الحالة" : "Workflow"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "الإجمالي" : "Grand Total"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "المتبقي" : "Outstanding"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "إجراءات" : "Actions"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.supplierInvoices.map((inv) => {
                  const refKey = inv.supplier_reference ?? inv.document_number;
                  return (
                    <tr key={inv.id} data-testid={`p2p-inv-row-${refKey}`}>
                      <td className="p-2.5 font-mono-tabular font-semibold">{refKey}</td>
                      <td className="p-2.5 font-mono-tabular">{inv.document_number}</td>
                      <td className="p-2.5">
                        <span className="font-mono-tabular uppercase" data-testid={`p2p-inv-status-${refKey}`}>
                          {inv.workflow_status}
                        </span>
                        {inv.match_exceptions.length > 0 && (
                          <div className="text-[11px] text-amber-700 dark:text-amber-400">
                            {inv.match_exceptions.map((ex) => String(ex["code"] ?? "EXC")).join(", ")}
                          </div>
                        )}
                      </td>
                      <td className="p-2.5 font-mono-tabular">
                        {formatMoneySafe(inv.grand_total_minor, baseCurrencyScale, inv.currency_code)}
                      </td>
                      <td className="p-2.5 font-mono-tabular">
                        {formatMoneySafe(inv.outstanding_minor, baseCurrencyScale, inv.currency_code)}
                      </td>
                      <td className="p-2.5 flex flex-wrap gap-1.5">
                        {inv.status === "draft" && inv.workflow_status === "draft" && hasPerm("supplier_invoice.match") && (
                          <button
                            type="button"
                            data-testid={`p2p-inv-match-${refKey}`}
                            disabled={!canWrite}
                            onClick={() =>
                              void runAction("Match Supplier Invoice", () =>
                                apiClient.matchSupplierInvoice(aeId, inv.id)
                              )
                            }
                            className="px-2 py-1 rounded bg-sky-600 text-white text-[11px]"
                          >
                            {locale === "ar" ? "مطابقة" : "Match"}
                          </button>
                        )}
                        {inv.status === "draft" &&
                          (inv.workflow_status === "matched" || inv.workflow_status === "exception") &&
                          hasPerm("approval.approve") && (
                            <button
                              type="button"
                              data-testid={`p2p-inv-approve-${refKey}`}
                              disabled={!canWrite}
                              onClick={() =>
                                void runAction("Approve Supplier Invoice", () =>
                                  apiClient.approveSupplierInvoice(aeId, inv.id, {
                                    approval_note: "Approved via P2P workspace",
                                  })
                                )
                              }
                              className="px-2 py-1 rounded bg-indigo-600 text-white text-[11px]"
                            >
                              {locale === "ar" ? "اعتماد" : "Approve"}
                            </button>
                          )}
                        {inv.status === "draft" && inv.workflow_status === "approved" && hasPerm("supplier_invoice.post") && (
                          <button
                            type="button"
                            data-testid={`p2p-inv-post-${refKey}`}
                            disabled={!canWrite}
                            onClick={() =>
                              setPendingConfirm({
                                title: locale === "ar" ? "تأكيد ترحيل فاتورة المورد" : "Confirm Post Supplier Invoice",
                                detail:
                                  locale === "ar"
                                    ? `سيتم تسوية GRNI وترحيل الذمم الدائنة للفاتورة ${refKey}.`
                                    : `Posting ${refKey} clears GRNI and posts AP Control liability.`,
                                run: async () => {
                                  await runAction("Post Supplier Invoice", () =>
                                    apiClient.postSupplierInvoice(aeId, inv.id)
                                  );
                                },
                              })
                            }
                            className="px-2 py-1 rounded bg-[#155E59] text-white text-[11px] font-semibold"
                          >
                            {locale === "ar" ? "ترحيل" : "Post"}
                          </button>
                        )}
                        {inv.status === "posted" &&
                          (inv.workflow_status === "posted" || inv.workflow_status === "partially_paid") &&
                          hasPerm("supplier_invoice.reverse") && (
                            <button
                              type="button"
                              data-testid={`p2p-inv-dispute-${refKey}`}
                              disabled={!canWrite}
                              onClick={() =>
                                void runAction("Dispute Supplier Invoice", () =>
                                  apiClient.disputeOrVoidSupplierInvoice(aeId, inv.id, {
                                    action: "dispute",
                                    reason: "Disputed via P2P workspace",
                                  })
                                )
                              }
                              className="px-2 py-1 rounded border border-amber-500 text-amber-700 text-[11px]"
                            >
                              {locale === "ar" ? "نزاع" : "Dispute"}
                            </button>
                          )}
                        {inv.status === "posted" &&
                          inv.workflow_status === "disputed" &&
                          hasPerm("supplier_invoice.reverse") && (
                            <button
                              type="button"
                              data-testid={`p2p-inv-resolve-${refKey}`}
                              disabled={!canWrite}
                              onClick={() =>
                                void runAction("Resolve Dispute", () =>
                                  apiClient.disputeOrVoidSupplierInvoice(aeId, inv.id, {
                                    action: "resolve_dispute",
                                    reason: "Dispute resolved",
                                  })
                                )
                              }
                              className="px-2 py-1 rounded border border-emerald-500 text-emerald-700 text-[11px]"
                            >
                              {locale === "ar" ? "حل النزاع" : "Resolve"}
                            </button>
                          )}
                        {inv.status === "posted" &&
                          (inv.workflow_status === "posted" || inv.workflow_status === "disputed") &&
                          hasPerm("supplier_invoice.reverse") && (
                            <button
                              type="button"
                              data-testid={`p2p-inv-void-${refKey}`}
                              disabled={!canWrite}
                              onClick={() =>
                                setPendingConfirm({
                                  title: locale === "ar" ? "تأكيد إلغاء فاتورة المورد" : "Confirm Void Supplier Invoice",
                                  detail: `Voids ${refKey} by creating an append-only reversal GL entry.`,
                                  run: async () => {
                                    await runAction("Void Supplier Invoice", () =>
                                      apiClient.disputeOrVoidSupplierInvoice(aeId, inv.id, {
                                        action: "void",
                                        reason: "Voided via P2P workspace",
                                        fiscal_period_id: openPeriodId,
                                        reversal_date: defaultPeriodDate,
                                      })
                                    );
                                  },
                                })
                              }
                              className="px-2 py-1 rounded border border-rose-500 text-rose-700 text-[11px]"
                            >
                              {locale === "ar" ? "إلغاء عكسي" : "Void"}
                            </button>
                          )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =====================================================================
          TAB 4: PURCHASE RETURNS & SUPPLIER DEBIT NOTES
         ===================================================================== */}
      {activeTab === "purchase-returns" && (
        <div className="space-y-5">
          {hasPerm("purchase_return.create") && (
            <form
              data-testid="p2p-pr-form"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction("Create Purchase Return", () =>
                  apiClient.createPurchaseReturn(aeId, {
                    party_link_id: prSupplierId,
                    goods_receipt_id: prGrId || null,
                    supplier_invoice_id: prInvId || null,
                    fiscal_period_id: openPeriodId,
                    return_date: prDate || defaultPeriodDate,
                    currency_code: baseCurrencyCode,
                    goods_condition: "defective",
                    reason: prReason.trim(),
                    lines: [
                      {
                        goods_receipt_line_id: prGrLineId || null,
                        item_id: prItemId,
                        warehouse_id: prWarehouseId,
                        quantity_scaled: prQty.trim(),
                        unit_scale: Number(prUnitScale) || 0,
                      },
                    ],
                  })
                );
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
            >
              <h2 className="text-sm font-semibold">
                {locale === "ar" ? "إنشاء مرتجع مشتريات" : "Create Purchase Return"}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <select
                  data-testid="p2p-pr-supplier"
                  required
                  value={prSupplierId}
                  onChange={(e) => setPrSupplierId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Supplier --</option>
                  {data.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} - {s.display_name}
                    </option>
                  ))}
                </select>
                <select
                  data-testid="p2p-pr-grline"
                  value={prGrLineId}
                  onChange={(e) => {
                    setPrGrLineId(e.target.value);
                    const hit = allGrLines.find((x) => x.lineId === e.target.value);
                    if (hit) {
                      setPrGrId(hit.grId);
                      setPrItemId(hit.itemId);
                      setPrUnitScale(String(hit.unitScale));
                      const gr = data.goodsReceipts.find((g) => g.id === hit.grId);
                      if (gr) setPrWarehouseId(gr.warehouse_id);
                    }
                  }}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Link GR Line --</option>
                  {allGrLines.map((gl) => (
                    <option key={gl.lineId} value={gl.lineId}>
                      {gl.grDoc} · {gl.sku} (Acc={gl.accepted})
                    </option>
                  ))}
                </select>
                <select
                  data-testid="p2p-pr-invoice"
                  value={prInvId}
                  onChange={(e) => setPrInvId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Link Supplier Invoice (optional) --</option>
                  {data.supplierInvoices.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.supplier_reference ?? i.document_number}
                    </option>
                  ))}
                </select>
                <input
                  data-testid="p2p-pr-date"
                  type="date"
                  required
                  value={prDate || defaultPeriodDate}
                  onChange={(e) => setPrDate(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-pr-qty"
                  required
                  value={prQty}
                  onChange={(e) => setPrQty(e.target.value)}
                  placeholder="Return Qty (scaled)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs font-mono-tabular"
                />
                <input
                  data-testid="p2p-pr-reason"
                  required
                  value={prReason}
                  onChange={(e) => setPrReason(e.target.value)}
                  placeholder="Return Reason"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
              </div>
              <button
                type="submit"
                data-testid="p2p-pr-submit"
                disabled={!canWrite}
                className="px-4 py-1.5 rounded-md bg-[#155E59] hover:bg-[#0F4C48] text-white text-xs font-semibold disabled:opacity-50"
              >
                {locale === "ar" ? "إنشاء مرتجع" : "Create Return"}
              </button>
            </form>
          )}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-xs text-start" data-testid="p2p-pr-table">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="p-2.5 text-start">{locale === "ar" ? "المستند" : "Doc #"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "الحالة" : "Workflow"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "القيمة" : "Total"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "إجراءات" : "Actions"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.purchaseReturns.map((pr) => (
                  <tr key={pr.id} data-testid={`p2p-pr-row-${pr.document_number}`}>
                    <td className="p-2.5 font-mono-tabular font-semibold">{pr.document_number}</td>
                    <td className="p-2.5 font-mono-tabular uppercase" data-testid={`p2p-pr-status-${pr.document_number}`}>
                      {pr.workflow_status}
                    </td>
                    <td className="p-2.5 font-mono-tabular">
                      {formatMoneySafe(pr.total_minor, baseCurrencyScale, pr.currency_code)}
                    </td>
                    <td className="p-2.5 flex flex-wrap gap-1.5">
                      {pr.workflow_status === "draft" && hasPerm("purchase_return.create") && (
                        <button
                          type="button"
                          data-testid={`p2p-pr-req-${pr.document_number}`}
                          disabled={!canWrite}
                          onClick={() =>
                            void runAction("Request Return", () =>
                              apiClient.transitionPurchaseReturn(aeId, pr.id, { target_status: "requested" })
                            )
                          }
                          className="px-2 py-1 rounded bg-sky-600 text-white text-[11px]"
                        >
                          {locale === "ar" ? "طلب اعتماد" : "Request"}
                        </button>
                      )}
                      {pr.workflow_status === "requested" && hasPerm("approval.approve") && (
                        <button
                          type="button"
                          data-testid={`p2p-pr-approve-${pr.document_number}`}
                          disabled={!canWrite}
                          onClick={() =>
                            void runAction("Approve Return", () =>
                              apiClient.transitionPurchaseReturn(aeId, pr.id, { target_status: "approved" })
                            )
                          }
                          className="px-2 py-1 rounded bg-indigo-600 text-white text-[11px]"
                        >
                          {locale === "ar" ? "اعتماد" : "Approve"}
                        </button>
                      )}
                      {pr.workflow_status === "approved" && hasPerm("purchase_return.create") && (
                        <button
                          type="button"
                          data-testid={`p2p-pr-dispatch-${pr.document_number}`}
                          disabled={!canWrite}
                          onClick={() =>
                            void runAction("Dispatch Return", () =>
                              apiClient.transitionPurchaseReturn(aeId, pr.id, { target_status: "dispatched" })
                            )
                          }
                          className="px-2 py-1 rounded bg-amber-600 text-white text-[11px]"
                        >
                          {locale === "ar" ? "شحن للمورد" : "Dispatch"}
                        </button>
                      )}
                      {pr.workflow_status === "dispatched" && hasPerm("purchase_return.create") && (
                        <button
                          type="button"
                          data-testid={`p2p-pr-receive-${pr.document_number}`}
                          disabled={!canWrite}
                          onClick={() =>
                            void runAction("Supplier Received Return", () =>
                              apiClient.transitionPurchaseReturn(aeId, pr.id, { target_status: "received" })
                            )
                          }
                          className="px-2 py-1 rounded bg-teal-600 text-white text-[11px]"
                        >
                          {locale === "ar" ? "تأكيد استلام المورد" : "Mark Received"}
                        </button>
                      )}
                      {pr.workflow_status === "received" && hasPerm("purchase_return.post") && (
                        <button
                          type="button"
                          data-testid={`p2p-pr-post-${pr.document_number}`}
                          disabled={!canWrite}
                          onClick={() =>
                            setPendingConfirm({
                              title: locale === "ar" ? "تأكيد ترحيل مرتجع المشتريات" : "Confirm Post Purchase Return",
                              detail: `Post ${pr.document_number} (consumes historical cost layer & reduces AP).`,
                              run: async () => {
                                await runAction("Post Purchase Return", () =>
                                  apiClient.postPurchaseReturn(aeId, pr.id, { supplier_note_reference: `CN-${pr.document_number}` })
                                );
                              },
                            })
                          }
                          className="px-2 py-1 rounded bg-[#155E59] text-white text-[11px] font-semibold"
                        >
                          {locale === "ar" ? "ترحيل" : "Post"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Supplier Debit Note Form */}
          {hasPerm("supplier_invoice.post") && (
            <form
              data-testid="p2p-sdn-form"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction("Post Supplier Debit Note", () =>
                  apiClient.createSupplierDebitNote(aeId, {
                    party_link_id: sdnSupplierId,
                    supplier_invoice_id: sdnInvoiceId || null,
                    fiscal_period_id: openPeriodId,
                    debit_note_kind: sdnKind,
                    issue_date: sdnDate || defaultPeriodDate,
                    currency_code: baseCurrencyCode,
                    amount_minor: sdnAmountMinor.trim(),
                    tax_minor: sdnTaxMinor.trim() || "0",
                    is_tax_recoverable: sdnTaxRecoverable,
                    reason: sdnReason.trim(),
                  })
                );
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
            >
              <h2 className="text-sm font-semibold">
                {locale === "ar"
                  ? "إشعار مدين مورد (فروقات سعر/ضريبة — بدون حركة مخزون)"
                  : "Supplier Debit Note (Price/Tax Variance — Zero Stock Movement)"}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <select
                  data-testid="p2p-sdn-supplier"
                  required
                  value={sdnSupplierId}
                  onChange={(e) => setSdnSupplierId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Supplier --</option>
                  {data.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} - {s.display_name}
                    </option>
                  ))}
                </select>
                <select
                  data-testid="p2p-sdn-invoice"
                  value={sdnInvoiceId}
                  onChange={(e) => setSdnInvoiceId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Linked Invoice --</option>
                  {data.supplierInvoices.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.supplier_reference ?? i.document_number}
                    </option>
                  ))}
                </select>
                <select
                  data-testid="p2p-sdn-kind"
                  value={sdnKind}
                  onChange={(e) => setSdnKind(e.target.value as "price_variance" | "tax_variance" | "qty_variance")}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="price_variance">price_variance</option>
                  <option value="tax_variance">tax_variance</option>
                  <option value="qty_variance">qty_variance</option>
                </select>
                <input
                  data-testid="p2p-sdn-amount"
                  required
                  value={sdnAmountMinor}
                  onChange={(e) => setSdnAmountMinor(e.target.value)}
                  placeholder="Amount (minor)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs font-mono-tabular"
                />
                <input
                  data-testid="p2p-sdn-tax"
                  value={sdnTaxMinor}
                  onChange={(e) => setSdnTaxMinor(e.target.value)}
                  placeholder="Tax (minor)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs font-mono-tabular"
                />
                <label className="flex items-center gap-2 text-xs">
                  <input
                    data-testid="p2p-sdn-rec"
                    type="checkbox"
                    checked={sdnTaxRecoverable}
                    onChange={(e) => setSdnTaxRecoverable(e.target.checked)}
                  />
                  <span>{locale === "ar" ? "ضريبة مدخلات قابلة للاسترداد" : "Recoverable Input Tax"}</span>
                </label>
                <input
                  data-testid="p2p-sdn-date"
                  type="date"
                  required
                  value={sdnDate || defaultPeriodDate}
                  onChange={(e) => setSdnDate(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-sdn-reason"
                  required
                  value={sdnReason}
                  onChange={(e) => setSdnReason(e.target.value)}
                  placeholder="Reason"
                  className="md:col-span-2 px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
              </div>
              <button
                type="submit"
                data-testid="p2p-sdn-submit"
                disabled={!canWrite}
                className="px-4 py-1.5 rounded-md bg-slate-800 dark:bg-slate-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                {locale === "ar" ? "ترحيل إشعار المدين" : "Post Supplier Debit Note"}
              </button>
            </form>
          )}
        </div>
      )}

      {/* =====================================================================
          TAB 5: SUPPLIER PAYMENTS & PAYABLE ALLOCATIONS
         ===================================================================== */}
      {activeTab === "payments" && (
        <div className="space-y-5">
          {hasPerm("payment.create") && (
            <form
              data-testid="p2p-pay-form"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction("Create Supplier Payment", () =>
                  apiClient.createSupplierPayment(aeId, {
                    party_link_id: paySupplierId,
                    fiscal_period_id: openPeriodId,
                    payment_date: payDate,
                    currency_code: baseCurrencyCode,
                    amount_minor: payAmountMinor.trim(),
                    payment_method: payMethod,
                    ...(payMethod === "cash"
                      ? { cash_account_id: payAccountId }
                      : { bank_account_id: payAccountId }),
                    external_reference: payExtRef.trim() || null,
                  })
                );
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
            >
              <h2 className="text-sm font-semibold">
                {locale === "ar" ? "إنشاء سند صرف لمورد" : "Create Supplier Payment Voucher"}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <select
                  data-testid="p2p-pay-supplier"
                  required
                  value={paySupplierId}
                  onChange={(e) => setPaySupplierId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Supplier --</option>
                  {data.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} - {s.display_name} ({s.supplier_status})
                    </option>
                  ))}
                </select>
                <select
                  data-testid="p2p-pay-method"
                  value={payMethod}
                  onChange={(e) => {
                    setPayMethod(e.target.value as "cash" | "bank_transfer");
                    setPayAccountId("");
                  }}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="bank_transfer">{locale === "ar" ? "حوالة بنكية" : "Bank Transfer"}</option>
                  <option value="cash">{locale === "ar" ? "نقداً" : "Cash"}</option>
                </select>
                <select
                  data-testid="p2p-pay-account"
                  required
                  value={payAccountId}
                  onChange={(e) => setPayAccountId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Cash / Bank Account --</option>
                  {(payMethod === "cash" ? cashAccounts : bankAccounts).map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.code} - {acc.name} ({acc.currency_code})
                    </option>
                  ))}
                </select>
                <input
                  data-testid="p2p-pay-amount"
                  required
                  value={payAmountMinor}
                  onChange={(e) => setPayAmountMinor(e.target.value)}
                  placeholder="Amount (minor)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs font-mono-tabular"
                />
                <input
                  data-testid="p2p-pay-date"
                  type="date"
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-pay-ref"
                  value={payExtRef}
                  onChange={(e) => setPayExtRef(e.target.value)}
                  placeholder="Wire / Cheque Ref"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
              </div>
              <button
                type="submit"
                data-testid="p2p-pay-submit"
                disabled={!canWrite}
                className="px-4 py-1.5 rounded-md bg-[#155E59] hover:bg-[#0F4C48] text-white text-xs font-semibold disabled:opacity-50"
              >
                {locale === "ar" ? "إنشاء سند الصرف" : "Create Payment Draft"}
              </button>
            </form>
          )}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-xs text-start" data-testid="p2p-pay-table">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="p-2.5 text-start">{locale === "ar" ? "المستند" : "Doc #"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "الحالة" : "Status"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "المبلغ" : "Amount"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "غير مخصّص" : "Unallocated"}</th>
                  <th className="p-2.5 text-start">{locale === "ar" ? "إجراءات" : "Actions"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.payments.map((p) => (
                  <tr key={p.id} data-testid={`p2p-pay-row-${p.document_number}`}>
                    <td className="p-2.5 font-mono-tabular font-semibold">{p.document_number}</td>
                    <td className="p-2.5 font-mono-tabular uppercase" data-testid={`p2p-pay-status-${p.document_number}`}>
                      {p.workflow_status}
                    </td>
                    <td className="p-2.5 font-mono-tabular">
                      {formatMoneySafe(p.amount_minor, baseCurrencyScale, p.currency_code)}
                    </td>
                    <td className="p-2.5 font-mono-tabular">
                      {formatMoneySafe(p.unallocated_minor, baseCurrencyScale, p.currency_code)}
                    </td>
                    <td className="p-2.5 flex gap-1.5">
                      {p.status === "draft" && p.workflow_status === "draft" && hasPerm("approval.approve") && (
                        <button
                          type="button"
                          data-testid={`p2p-pay-approve-${p.document_number}`}
                          disabled={!canWrite}
                          onClick={() =>
                            void runAction("Approve Payment", () =>
                              apiClient.approveSupplierPayment(aeId, p.id, { approval_note: "Approved" })
                            )
                          }
                          className="px-2 py-1 rounded bg-indigo-600 text-white text-[11px]"
                        >
                          {locale === "ar" ? "اعتماد" : "Approve"}
                        </button>
                      )}
                      {p.status === "draft" && hasPerm("payment.post") && (
                        <button
                          type="button"
                          data-testid={`p2p-pay-post-${p.document_number}`}
                          disabled={!canWrite}
                          onClick={() =>
                            setPendingConfirm({
                              title: locale === "ar" ? "تأكيد ترحيل سند الصرف" : "Confirm Post Supplier Payment",
                              detail: `Posting ${p.document_number} posts Dr AP Control / Cr Cash or Bank.`,
                              run: async () => {
                                await runAction("Post Supplier Payment", () => apiClient.postSupplierPayment(aeId, p.id));
                              },
                            })
                          }
                          className="px-2 py-1 rounded bg-[#155E59] text-white text-[11px] font-semibold"
                        >
                          {locale === "ar" ? "ترحيل" : "Post"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Payable Allocation Form */}
          {hasPerm("allocation.apply") && (
            <form
              data-testid="p2p-alloc-form"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction("Apply Payable Allocation", () =>
                  apiClient.applyPayableAllocations(aeId, {
                    payment_id: allocPaymentId,
                    allocations: [
                      {
                        supplier_invoice_id: allocInvoiceId,
                        allocated_minor: allocAmountMinor.trim(),
                      },
                    ],
                  })
                );
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
            >
              <h2 className="text-sm font-semibold">
                {locale === "ar"
                  ? "تخصيص الدفعة على فواتير الموردين (دون قيد نقدي مكرر)"
                  : "Allocate Payment to Supplier Invoice (Zero Duplicate Cash GL)"}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <select
                  data-testid="p2p-alloc-payment"
                  required
                  value={allocPaymentId}
                  onChange={(e) => setAllocPaymentId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Posted Payment --</option>
                  {data.payments
                    .filter((p) => p.status === "posted")
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.document_number} (Unalloc={p.unallocated_minor})
                      </option>
                    ))}
                </select>
                <select
                  data-testid="p2p-alloc-invoice"
                  required
                  value={allocInvoiceId}
                  onChange={(e) => setAllocInvoiceId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Open Supplier Invoice --</option>
                  {data.supplierInvoices
                    .filter((i) => i.status === "posted")
                    .map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.supplier_reference ?? i.document_number} (Open={i.outstanding_minor})
                      </option>
                    ))}
                </select>
                <input
                  data-testid="p2p-alloc-amount"
                  required
                  value={allocAmountMinor}
                  onChange={(e) => setAllocAmountMinor(e.target.value)}
                  placeholder="Allocated (minor)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs font-mono-tabular"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  data-testid="p2p-alloc-submit"
                  disabled={!canWrite}
                  className="px-4 py-1.5 rounded-md bg-[#155E59] text-white text-xs font-semibold disabled:opacity-50"
                >
                  {locale === "ar" ? "تطبيق التخصيص" : "Apply Allocation"}
                </button>
                {hasPerm("allocation.read") && (
                  <button
                    type="button"
                    data-testid="p2p-alloc-preview-btn"
                    disabled={!isOnline || busy || !allocPaymentId}
                    onClick={async () => {
                      const pay = data.payments.find((p) => p.id === allocPaymentId);
                      if (!pay) return;
                      const res = await apiClient.previewPayableAllocations(aeId, {
                        party_link_id: pay.party_link_id,
                        currency_code: pay.currency_code,
                        amount_minor: allocAmountMinor.trim() || pay.unallocated_minor,
                        strategy: "fifo",
                      });
                      if (!res.ok || !res.data) {
                        setFeedback({ kind: "error", text: formatApiError(res, locale) });
                        return;
                      }
                      setAllocPreview(res.data);
                      const firstSug = res.data.allocations[0];
                      if (firstSug) {
                        setAllocInvoiceId(firstSug.supplier_invoice_id);
                        setAllocAmountMinor(firstSug.suggested_allocated_minor);
                      }
                    }}
                    className="px-4 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium disabled:opacity-50"
                  >
                    {locale === "ar" ? "معاينة التخصيص التلقائي FIFO" : "Preview FIFO Allocation"}
                  </button>
                )}
              </div>
              {allocPreview && (
                <div
                  data-testid="p2p-alloc-preview-box"
                  className="mt-2 p-3 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 text-xs space-y-1.5"
                >
                  <div className="font-semibold">
                    {locale === "ar"
                      ? `مقترح FIFO (${allocPreview.total_suggested_minor} مخصص / ${allocPreview.unallocated_remainder_minor} متبقٍ):`
                      : `FIFO Suggestion (${allocPreview.total_suggested_minor} suggested / ${allocPreview.unallocated_remainder_minor} remainder):`}
                  </div>
                  {allocPreview.allocations.map((a) => (
                    <div key={a.supplier_invoice_id} className="font-mono-tabular">
                      {a.document_number} (Due {a.due_date}) → {a.suggested_allocated_minor} / Open {a.outstanding_minor}
                    </div>
                  ))}
                </div>
              )}
            </form>
          )}
        </div>
      )}

      {/* =====================================================================
          TAB 6: AP AGING & SUPPLIER STATEMENT
         ===================================================================== */}
      {activeTab === "payables-aging" && (
        <div className="space-y-4" data-testid="p2p-aging-panel">
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            {[
              { k: "Total", v: data.payablesAging?.total_open_payable_minor },
              { k: "Current", v: data.payablesAging?.buckets.current },
              { k: "1-30d", v: data.payablesAging?.buckets.days_1_30 },
              { k: "31-60d", v: data.payablesAging?.buckets.days_31_60 },
              { k: "61-90d", v: data.payablesAging?.buckets.days_61_90 },
              { k: "90+d", v: data.payablesAging?.buckets.days_90_plus },
            ].map((b) => (
              <div
                key={b.k}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3"
              >
                <div className="text-[11px] text-slate-500">{b.k}</div>
                <div className="text-sm font-bold font-mono-tabular mt-1">
                  {formatMoneySafe(b.v, baseCurrencyScale, baseCurrencyCode)}
                </div>
              </div>
            ))}
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-xs text-start">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="p-2.5 text-start">Doc #</th>
                  <th className="p-2.5 text-start">Supplier</th>
                  <th className="p-2.5 text-start">Due Date</th>
                  <th className="p-2.5 text-start">Bucket</th>
                  <th className="p-2.5 text-start">Outstanding</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {(data.payablesAging?.items ?? []).map((item) => (
                  <tr key={item.supplier_invoice_id}>
                    <td className="p-2.5 font-mono-tabular">{item.document_number}</td>
                    <td className="p-2.5">{item.supplier_name}</td>
                    <td className="p-2.5 font-mono-tabular">{item.due_date}</td>
                    <td className="p-2.5 font-mono-tabular">{item.aging_bucket}</td>
                    <td className="p-2.5 font-mono-tabular">
                      {formatMoneySafe(item.outstanding_minor, baseCurrencyScale, item.currency_code)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {hasPerm("party_link.statement.read") && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold mr-auto">
                  {locale === "ar" ? "كشف حساب المورد التفصيلي" : "Supplier Statement"}
                </h2>
                <select
                  data-testid="p2p-stmt-supplier"
                  value={statementSupplierId}
                  onChange={(e) => setStatementSupplierId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Select Supplier --</option>
                  {data.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} - {s.display_name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  data-testid="p2p-stmt-load"
                  disabled={!isOnline || !statementSupplierId || statementLoading}
                  onClick={() => void loadStatementForSupplier(statementSupplierId)}
                  className="px-3 py-1.5 rounded-md bg-[#155E59] text-white text-xs font-semibold disabled:opacity-50"
                >
                  {locale === "ar" ? "عرض كشف الحساب" : "Load Statement"}
                </button>
              </div>
              {statementData && (
                <div data-testid="p2p-stmt-panel" className="space-y-2 overflow-x-auto">
                  <div className="text-xs font-mono-tabular font-semibold" data-testid="p2p-stmt-closing">
                    {statementData.supplier_code} - {statementData.supplier_name} · Closing Payable:{" "}
                    {formatMoneySafe(statementData.closing_payable_minor, baseCurrencyScale, statementData.currency_code)}
                  </div>
                  <table className="w-full text-xs text-start" data-testid="p2p-stmt-table">
                    <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="p-2 text-start">Date</th>
                        <th className="p-2 text-start">Type</th>
                        <th className="p-2 text-start">Doc #</th>
                        <th className="p-2 text-start">Debit</th>
                        <th className="p-2 text-start">Credit</th>
                        <th className="p-2 text-start">Running</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {statementData.entries.map((entry) => (
                        <tr key={`${entry.doc_type}-${entry.doc_id}`}>
                          <td className="p-2 font-mono-tabular">{entry.doc_date}</td>
                          <td className="p-2 uppercase">{entry.doc_type}</td>
                          <td className="p-2 font-mono-tabular">{entry.document_number}</td>
                          <td className="p-2 font-mono-tabular">{formatMoneySafe(entry.debit_minor, baseCurrencyScale, entry.currency_code)}</td>
                          <td className="p-2 font-mono-tabular">{formatMoneySafe(entry.credit_minor, baseCurrencyScale, entry.currency_code)}</td>
                          <td className="p-2 font-mono-tabular font-semibold">{formatMoneySafe(entry.running_payable_minor, baseCurrencyScale, entry.currency_code)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          TAB 7: STOCK TRANSFERS
         ===================================================================== */}
      {activeTab === "transfers" && (
        <div className="space-y-5">
          {hasPerm("stock_transfer.create") && (
            <form
              data-testid="p2p-trn-form"
              onSubmit={(e) => {
                e.preventDefault();
                const selItem = items.find((i) => i.id === trnItemId);
                void runAction("Create Stock Transfer", () =>
                  apiClient.createStockTransfer(aeId, {
                    from_warehouse_id: trnFromWh,
                    to_warehouse_id: trnToWh,
                    transfer_date: trnDate,
                    lines: [
                      {
                        item_id: trnItemId,
                        uom_id: trnUomId || selItem?.uom_id || uoms[0]?.id || "",
                        requested_qty_scaled: trnQty.trim(),
                      },
                    ],
                  })
                );
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
            >
              <h2 className="text-sm font-semibold">
                {locale === "ar" ? "إنشاء تحويل مخزني بين المستودعات" : "Create Inter-Warehouse Stock Transfer"}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <select
                  data-testid="p2p-trn-from"
                  required
                  value={trnFromWh}
                  onChange={(e) => setTrnFromWh(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- From Warehouse --</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} - {w.name}
                    </option>
                  ))}
                </select>
                <select
                  data-testid="p2p-trn-to"
                  required
                  value={trnToWh}
                  onChange={(e) => setTrnToWh(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- To Warehouse --</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} - {w.name}
                    </option>
                  ))}
                </select>
                <select
                  data-testid="p2p-trn-item"
                  required
                  value={trnItemId}
                  onChange={(e) => {
                    setTrnItemId(e.target.value);
                    const it = items.find((x) => x.id === e.target.value);
                    if (it) setTrnUomId(it.uom_id);
                  }}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Item --</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.sku} - {it.name}
                    </option>
                  ))}
                </select>
                <input
                  data-testid="p2p-trn-qty"
                  required
                  value={trnQty}
                  onChange={(e) => setTrnQty(e.target.value)}
                  placeholder="Transfer Qty (scaled)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs font-mono-tabular"
                />
                <input
                  data-testid="p2p-trn-date"
                  type="date"
                  value={trnDate}
                  onChange={(e) => setTrnDate(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
              </div>
              <button
                type="submit"
                data-testid="p2p-trn-submit"
                disabled={!canWrite}
                className="px-4 py-1.5 rounded-md bg-[#155E59] text-white text-xs font-semibold disabled:opacity-50"
              >
                {locale === "ar" ? "إنشاء تحويل" : "Create Transfer"}
              </button>
            </form>
          )}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-xs text-start" data-testid="p2p-trn-table">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="p-2.5 text-start">Doc #</th>
                  <th className="p-2.5 text-start">Route</th>
                  <th className="p-2.5 text-start">Workflow</th>
                  <th className="p-2.5 text-start">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.transfers.map((tr) => {
                  const firstLine = tr.lines?.[0];
                  const remQty = firstLine
                    ? (BigInt(firstLine.dispatched_qty_scaled) - BigInt(firstLine.received_qty_scaled)).toString()
                    : "0";
                  const recvInputVal = trnRecvQtyMap[tr.id] ?? remQty;
                  const discInputVal = trnDiscQtyMap[tr.id] ?? "0";
                  const discReasonVal = trnDiscReasonMap[tr.id] ?? "";
                  return (
                    <tr key={tr.id} data-testid={`p2p-trn-row-${tr.document_number}`}>
                      <td className="p-2.5 font-mono-tabular font-semibold">{tr.document_number}</td>
                      <td className="p-2.5 font-mono-tabular">
                        <div>
                          {tr.from_warehouse_code ?? tr.from_warehouse_id.slice(0, 6)} →{" "}
                          {tr.to_warehouse_code ?? tr.to_warehouse_id.slice(0, 6)}
                        </div>
                        {firstLine && (
                          <div className="text-[11px] text-slate-500">
                            Req={firstLine.requested_qty_scaled} · Disp={firstLine.dispatched_qty_scaled} · Recv={firstLine.received_qty_scaled}
                          </div>
                        )}
                      </td>
                      <td className="p-2.5 font-mono-tabular uppercase" data-testid={`p2p-trn-status-${tr.document_number}`}>
                        {tr.workflow_status}
                      </td>
                      <td className="p-2.5 flex flex-wrap items-center gap-1.5">
                        {tr.workflow_status === "draft" && hasPerm("approval.approve") && (
                          <button
                            type="button"
                            data-testid={`p2p-trn-approve-${tr.document_number}`}
                            disabled={!canWrite}
                            onClick={() =>
                              void runAction("Approve Transfer", () =>
                                apiClient.approveStockTransfer(aeId, tr.id, { reserve_stock: true })
                              )
                            }
                            className="px-2 py-1 rounded bg-indigo-600 text-white text-[11px]"
                          >
                            {locale === "ar" ? "اعتماد وحجز" : "Approve & Reserve"}
                          </button>
                        )}
                        {tr.workflow_status === "draft" && hasPerm("stock_transfer.cancel") && (
                          <button
                            type="button"
                            data-testid={`p2p-trn-cancel-${tr.document_number}`}
                            disabled={!canWrite}
                            onClick={() =>
                              void runAction("Cancel Transfer", () =>
                                apiClient.cancelStockTransfer(aeId, tr.id, "Cancelled before dispatch")
                              )
                            }
                            className="px-2 py-1 rounded border border-rose-500 text-rose-700 text-[11px]"
                          >
                            {locale === "ar" ? "إلغاء" : "Cancel"}
                          </button>
                        )}
                        {(tr.workflow_status === "approved" || tr.workflow_status === "reserved") &&
                          hasPerm("stock_transfer.dispatch") && (
                            <button
                              type="button"
                              data-testid={`p2p-trn-dispatch-${tr.document_number}`}
                              disabled={!canWrite}
                              onClick={() =>
                                void runAction("Dispatch Transfer", () =>
                                  apiClient.dispatchStockTransfer(aeId, tr.id)
                                )
                              }
                              className="px-2 py-1 rounded bg-amber-600 text-white text-[11px]"
                            >
                              {locale === "ar" ? "إرسال" : "Dispatch"}
                            </button>
                          )}
                        {(tr.workflow_status === "in_transit" || tr.workflow_status === "partially_received") &&
                          firstLine &&
                          hasPerm("stock_transfer.receive") && (
                            <>
                              <input
                                data-testid={`p2p-trn-recv-qty-${tr.document_number}`}
                                value={recvInputVal}
                                onChange={(e) =>
                                  setTrnRecvQtyMap((m) => ({ ...m, [tr.id]: e.target.value }))
                                }
                                title="Receive Qty (scaled)"
                                className="w-16 px-2 py-0.5 border rounded font-mono-tabular text-[11px]"
                              />
                              <input
                                data-testid={`p2p-trn-disc-qty-${tr.document_number}`}
                                value={discInputVal}
                                onChange={(e) =>
                                  setTrnDiscQtyMap((m) => ({ ...m, [tr.id]: e.target.value }))
                                }
                                title="Discrepancy Qty (scaled)"
                                className="w-14 px-2 py-0.5 border rounded font-mono-tabular text-[11px]"
                              />
                              <input
                                data-testid={`p2p-trn-disc-reason-${tr.document_number}`}
                                value={discReasonVal}
                                onChange={(e) =>
                                  setTrnDiscReasonMap((m) => ({ ...m, [tr.id]: e.target.value }))
                                }
                                placeholder="Discrepancy reason"
                                className="w-28 px-2 py-0.5 border rounded text-[11px]"
                              />
                              <button
                                type="button"
                                data-testid={`p2p-trn-partial-${tr.document_number}`}
                                disabled={!canWrite}
                                onClick={() =>
                                  void runAction("Partial Receive Transfer", () =>
                                    apiClient.receiveStockTransfer(aeId, tr.id, {
                                      lines: [
                                        {
                                          line_id: firstLine.id,
                                          receive_qty_scaled: recvInputVal.trim(),
                                          discrepancy_qty_scaled: discInputVal.trim() || "0",
                                          ...(discReasonVal.trim() ? { discrepancy_reason: discReasonVal.trim() } : {}),
                                        },
                                      ],
                                      close_transfer: false,
                                    })
                                  ).then((ok) => {
                                    if (ok) setTrnRecvQtyMap((m) => { const n = { ...m }; delete n[tr.id]; return n; });
                                  })
                                }
                                className="px-2 py-1 rounded bg-sky-600 text-white text-[11px]"
                              >
                                {locale === "ar" ? "استلام جزئي" : "Partial Receive"}
                              </button>
                              <button
                                type="button"
                                data-testid={`p2p-trn-receive-${tr.document_number}`}
                                disabled={!canWrite}
                                onClick={() =>
                                  void runAction("Receive Transfer", () =>
                                    apiClient.receiveStockTransfer(aeId, tr.id, {
                                      lines: [
                                        {
                                          line_id: firstLine.id,
                                          receive_qty_scaled: recvInputVal.trim(),
                                          discrepancy_qty_scaled: discInputVal.trim() || "0",
                                          ...(discReasonVal.trim() ? { discrepancy_reason: discReasonVal.trim() } : {}),
                                        },
                                      ],
                                      close_transfer: true,
                                    })
                                  ).then((ok) => {
                                    if (ok) setTrnRecvQtyMap((m) => { const n = { ...m }; delete n[tr.id]; return n; });
                                  })
                                }
                                className="px-2 py-1 rounded bg-[#155E59] text-white text-[11px] font-semibold"
                              >
                                {locale === "ar" ? "استلام وإغلاق" : "Receive & Close"}
                              </button>
                            </>
                          )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =====================================================================
          TAB 8: STOCK COUNTS & ADJUSTMENTS
         ===================================================================== */}
      {activeTab === "counts" && (
        <div className="space-y-5">
          {hasPerm("stock_count.create") && (
            <form
              data-testid="p2p-cnt-form"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction("Create Stock Count", () =>
                  apiClient.createStockCount(aeId, {
                    warehouse_id: cntWarehouseId,
                    fiscal_period_id: openPeriodId,
                    count_date: cntDate,
                    ...(cntItemId ? { item_ids: [cntItemId] } : {}),
                  })
                );
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
            >
              <h2 className="text-sm font-semibold">
                {locale === "ar" ? "بدء جلسة جرد مخزني (مع لقطة رصيد)" : "Start Stock Count Session (System Snapshot)"}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <select
                  data-testid="p2p-cnt-warehouse"
                  required
                  value={cntWarehouseId}
                  onChange={(e) => setCntWarehouseId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Warehouse --</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} - {w.name}
                    </option>
                  ))}
                </select>
                <select
                  data-testid="p2p-cnt-item"
                  value={cntItemId}
                  onChange={(e) => setCntItemId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- All Items (or pick 1) --</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.sku} - {it.name}
                    </option>
                  ))}
                </select>
                <input
                  data-testid="p2p-cnt-date"
                  type="date"
                  value={cntDate}
                  onChange={(e) => setCntDate(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
              </div>
              <button
                type="submit"
                data-testid="p2p-cnt-submit"
                disabled={!canWrite}
                className="px-4 py-1.5 rounded-md bg-[#155E59] text-white text-xs font-semibold disabled:opacity-50"
              >
                {locale === "ar" ? "إنشاء جلسة جرد" : "Create Stock Count"}
              </button>
            </form>
          )}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-xs text-start" data-testid="p2p-cnt-table">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="p-2.5 text-start">Doc #</th>
                  <th className="p-2.5 text-start">Workflow</th>
                  <th className="p-2.5 text-start">Counted Qty</th>
                  <th className="p-2.5 text-start">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.counts.map((cnt) => {
                  const selectedPass =
                    cntPassMap[cnt.id] ??
                    (cnt.workflow_status === "recount_required" ? "recount" : "first");
                  return (
                    <React.Fragment key={cnt.id}>
                      <tr data-testid={`p2p-cnt-row-${cnt.document_number}`}>
                        <td className="p-2.5 font-mono-tabular font-semibold">{cnt.document_number}</td>
                        <td className="p-2.5">
                          <span className="font-mono-tabular uppercase" data-testid={`p2p-cnt-status-${cnt.document_number}`}>
                            {cnt.workflow_status}
                          </span>
                          {cnt.snapshot_stale && (
                            <div
                              data-testid={`p2p-cnt-stale-${cnt.document_number}`}
                              className="text-[11px] text-rose-700 dark:text-rose-400 font-semibold"
                            >
                              {locale === "ar" ? "تنبيه: تغيرت الحركات بعد اللقطة (يلزم إعادة عد)" : "STALE SNAPSHOT — RECOUNT REQUIRED"}
                            </div>
                          )}
                        </td>
                        <td className="p-2.5 flex flex-wrap items-center gap-1.5">
                          <select
                            data-testid={`p2p-cnt-pass-${cnt.document_number}`}
                            value={selectedPass}
                            onChange={(e) =>
                              setCntPassMap((m) => ({
                                ...m,
                                [cnt.id]: e.target.value as "first" | "second" | "recount",
                              }))
                            }
                            className="px-2 py-0.5 border rounded bg-white dark:bg-slate-900 text-[11px]"
                          >
                            <option value="first">first</option>
                            <option value="second">second</option>
                            <option value="recount">recount</option>
                          </select>
                          <input
                            data-testid={`p2p-cnt-qty-${cnt.document_number}`}
                            value={cntCountedQty}
                            onChange={(e) => setCntCountedQty(e.target.value)}
                            className="w-20 px-2 py-0.5 border rounded font-mono-tabular"
                          />
                        </td>
                        <td className="p-2.5 flex flex-wrap gap-1.5">
                          {(cnt.workflow_status === "planned" ||
                            cnt.workflow_status === "counting" ||
                            cnt.workflow_status === "recount_required") &&
                            hasPerm("stock_count.record_line") && (
                              <button
                                type="button"
                                data-testid={`p2p-cnt-record-${cnt.document_number}`}
                                disabled={!canWrite}
                                onClick={() => {
                                  const targetItem = cntItemId || cnt.lines?.[0]?.item_id || items[0]?.id || "";
                                  const effectivePass =
                                    cnt.workflow_status === "recount_required" ? "recount" : selectedPass;
                                  void runAction("Record Count Lines", () =>
                                    apiClient.recordStockCountLines(aeId, cnt.id, {
                                      pass: effectivePass,
                                      refresh_snapshot_if_recount:
                                        cnt.workflow_status === "recount_required" || effectivePass === "recount",
                                      lines: [{ item_id: targetItem, counted_qty_scaled: cntCountedQty.trim() }],
                                    })
                                  );
                                }}
                                className="px-2 py-1 rounded bg-sky-600 text-white text-[11px]"
                              >
                                {cnt.workflow_status === "recount_required"
                                  ? locale === "ar"
                                    ? "إعادة جرد وتحديث اللقطة"
                                    : "Recount + Refresh"
                                  : locale === "ar"
                                    ? "تسجيل العد"
                                    : "Record Count"}
                              </button>
                            )}
                          {cnt.workflow_status === "counting" && hasPerm("stock_count.finalize") && (
                            <button
                              type="button"
                              data-testid={`p2p-cnt-review-${cnt.document_number}`}
                              disabled={!canWrite}
                              onClick={() =>
                                void runAction("Review Count", () =>
                                  apiClient.reviewOrApproveStockCount(aeId, cnt.id, { decision: "review" })
                                )
                              }
                              className="px-2 py-1 rounded bg-amber-600 text-white text-[11px]"
                            >
                              {locale === "ar" ? "مراجعة" : "Review"}
                            </button>
                          )}
                          {cnt.workflow_status === "reviewed" && hasPerm("approval.approve") && (
                            <button
                              type="button"
                              data-testid={`p2p-cnt-approve-${cnt.document_number}`}
                              disabled={!canWrite}
                              onClick={() =>
                                void runAction("Approve Count", () =>
                                  apiClient.reviewOrApproveStockCount(aeId, cnt.id, { decision: "approve" })
                                )
                              }
                              className="px-2 py-1 rounded bg-indigo-600 text-white text-[11px]"
                            >
                              {locale === "ar" ? "اعتماد" : "Approve"}
                            </button>
                          )}
                          {cnt.workflow_status === "approved" && hasPerm("stock_count.post_variance") && (
                            <button
                              type="button"
                              data-testid={`p2p-cnt-post-${cnt.document_number}`}
                              disabled={!canWrite}
                              onClick={() =>
                                setPendingConfirm({
                                  title: locale === "ar" ? "تأكيد ترحيل فروقات الجرد" : "Confirm Post Stock Count Variance",
                                  detail: `Posting ${cnt.document_number} creates Append-Only Stock Adjustment + balanced GL.`,
                                  run: async () => {
                                    await runAction("Post Stock Count", () =>
                                      apiClient.postStockCount(aeId, cnt.id, "Approved physical stock count variance")
                                    );
                                  },
                                })
                              }
                              className="px-2 py-1 rounded bg-[#155E59] text-white text-[11px] font-semibold"
                            >
                              {locale === "ar" ? "ترحيل" : "Post"}
                            </button>
                          )}
                        </td>
                      </tr>
                      {cnt.lines && cnt.lines.length > 0 && (
                        <tr data-testid={`p2p-cnt-sheet-${cnt.document_number}`} className="bg-slate-50/50 dark:bg-slate-800/30">
                          <td colSpan={4} className="p-2 text-[11px] font-mono-tabular text-slate-600 dark:text-slate-300">
                            {cnt.lines.map((l) => (
                              <span key={l.id} className="inline-block mr-4">
                                {l.sku ?? l.item_id.slice(0, 6)}: Exp={l.expected_qty_scaled} | 1st={l.first_counted_qty_scaled ?? "—"} | 2nd={l.second_counted_qty_scaled ?? "—"} | Var={l.variance_qty_scaled}
                                {canReadInvCost && l.variance_value_minor ? ` (${l.variance_value_minor})` : ""}
                              </span>
                            ))}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Direct Stock Adjustment Form */}
          {hasPerm("stock_adjustment.post") && (
            <form
              data-testid="p2p-adj-form"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction("Post Stock Adjustment", () =>
                  apiClient.createStockAdjustment(aeId, {
                    warehouse_id: adjWarehouseId,
                    fiscal_period_id: openPeriodId,
                    adjustment_date: adjDate || defaultPeriodDate,
                    reason: adjReason.trim(),
                    lines: [
                      {
                        item_id: adjItemId,
                        quantity_delta_scaled: adjDeltaQty.trim(),
                        ...(adjDeltaQty.trim().startsWith("-") ? {} : { unit_cost_minor: adjUnitCost.trim() }),
                      },
                    ],
                  })
                );
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
            >
              <h2 className="text-sm font-semibold">
                {locale === "ar" ? "تسوية مخزنية مباشرة (Append-Only + قيد محاسبي)" : "Direct Stock Adjustment (Append-Only + GL)"}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <select
                  data-testid="p2p-adj-warehouse"
                  required
                  value={adjWarehouseId}
                  onChange={(e) => setAdjWarehouseId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Warehouse --</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} - {w.name}
                    </option>
                  ))}
                </select>
                <select
                  data-testid="p2p-adj-item"
                  required
                  value={adjItemId}
                  onChange={(e) => setAdjItemId(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">-- Item --</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.sku} - {it.name}
                    </option>
                  ))}
                </select>
                <input
                  data-testid="p2p-adj-delta"
                  required
                  value={adjDeltaQty}
                  onChange={(e) => setAdjDeltaQty(e.target.value)}
                  placeholder="Signed Delta (+1 / -2)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs font-mono-tabular"
                />
                <input
                  data-testid="p2p-adj-cost"
                  value={adjUnitCost}
                  onChange={(e) => setAdjUnitCost(e.target.value)}
                  placeholder="Unit Cost (for +delta)"
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs font-mono-tabular"
                />
                <input
                  data-testid="p2p-adj-date"
                  type="date"
                  required
                  value={adjDate || defaultPeriodDate}
                  onChange={(e) => setAdjDate(e.target.value)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
                <input
                  data-testid="p2p-adj-reason"
                  required
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  placeholder="Adjustment Reason"
                  className="md:col-span-3 px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
                />
              </div>
              <button
                type="submit"
                data-testid="p2p-adj-submit"
                disabled={!canWrite}
                className="px-4 py-1.5 rounded-md bg-slate-800 dark:bg-slate-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                {locale === "ar" ? "ترحيل التسوية" : "Post Adjustment"}
              </button>
            </form>
          )}
        </div>
      )}

      {/* =====================================================================
          TAB 9: STOCK CARD & INVENTORY VALUATION (FIFO / WAVG)
         ===================================================================== */}
      {activeTab === "stock-valuation" && (
        <div className="space-y-5" data-testid="p2p-valuation-panel">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3">
              <div className="text-[11px] text-slate-500">
                {locale === "ar" ? "إجمالي تقييم المخزون" : "Total Inventory Valuation"}
              </div>
              <div className="text-sm font-bold font-mono-tabular mt-1" data-testid="p2p-total-valuation">
                {data.valuation?.cost_visible
                  ? formatMoneySafe(data.valuation.total_valuation_minor, baseCurrencyScale, baseCurrencyCode)
                  : locale === "ar"
                    ? "مخفي حسب الصلاحية (RBAC)"
                    : "Hidden by RBAC"}
              </div>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3">
              <div className="text-[11px] text-slate-500">
                {locale === "ar" ? "مطابقة المخزون مع الأستاذ العام" : "Inventory Subledger vs GL"}
              </div>
              <div className="text-sm font-bold font-mono-tabular mt-1" data-testid="p2p-inv-variance">
                {data.valuation?.reconciliation
                  ? `Variance=${data.valuation.reconciliation.variance_minor} (${
                      data.valuation.reconciliation.reconciled ? "RECONCILED" : "MISMATCH"
                    })`
                  : "—"}
              </div>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3">
              <div className="text-[11px] text-slate-500">
                {locale === "ar" ? "عدد طبقات التكلفة المفتوحة" : "Active Cost Layers"}
              </div>
              <div className="text-sm font-bold font-mono-tabular mt-1">
                {data.valuation?.layers.length ?? 0}
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-xs text-start" data-testid="p2p-stock-balances-table">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="p-2.5 text-start">Warehouse</th>
                  <th className="p-2.5 text-start">SKU</th>
                  <th className="p-2.5 text-start">Method</th>
                  <th className="p-2.5 text-start">On Hand</th>
                  <th className="p-2.5 text-start">Reserved</th>
                  <th className="p-2.5 text-start">Available</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {(data.stockCard?.balances ?? []).map((b) => (
                  <tr key={`${b.warehouse_id}-${b.item_id}`} data-testid={`p2p-bal-${b.warehouse_code}-${b.sku}`}>
                    <td className="p-2.5 font-mono-tabular">{b.warehouse_code}</td>
                    <td className="p-2.5 font-mono-tabular font-semibold">{b.sku}</td>
                    <td className="p-2.5 uppercase">{b.valuation_method}</td>
                    <td className="p-2.5 font-mono-tabular">{b.on_hand_qty_scaled}</td>
                    <td className="p-2.5 font-mono-tabular">{b.reserved_qty_scaled}</td>
                    <td className="p-2.5 font-mono-tabular">{b.available_qty_scaled}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Cost Layers Table (Unit Cost & Layer Value strictly hidden without item.cost.read / fifo_layer.cost.read) */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold">
              {locale === "ar" ? "تفاصيل طبقات التكلفة (FIFO / WAVG)" : "Cost Layer Details (FIFO / WAVG)"}
            </div>
            <table className="w-full text-xs text-start" data-testid="p2p-cost-layers-table">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="p-2.5 text-start">Warehouse</th>
                  <th className="p-2.5 text-start">SKU</th>
                  <th className="p-2.5 text-start">Method</th>
                  <th className="p-2.5 text-start">Remaining Qty</th>
                  {canReadInvCost && data.valuation?.cost_visible && (
                    <>
                      <th className="p-2.5 text-start">Unit Cost</th>
                      <th className="p-2.5 text-start">Layer Value</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {(data.valuation?.layers ?? []).map((layer) => (
                  <tr key={layer.id} data-testid={`p2p-layer-${layer.id}`}>
                    <td className="p-2.5 font-mono-tabular">{layer.warehouse_code}</td>
                    <td className="p-2.5 font-mono-tabular font-semibold">{layer.sku}</td>
                    <td className="p-2.5 uppercase">{layer.valuation_method}</td>
                    <td className="p-2.5 font-mono-tabular">{layer.remaining_qty_scaled}</td>
                    {canReadInvCost && data.valuation?.cost_visible && (
                      <>
                        <td className="p-2.5 font-mono-tabular">
                          {formatMoneySafe(layer.unit_cost_minor, baseCurrencyScale, baseCurrencyCode)}
                        </td>
                        <td className="p-2.5 font-mono-tabular">
                          {formatMoneySafe(layer.layer_value_minor, baseCurrencyScale, baseCurrencyCode)}
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Append-Only Stock Movements Log (Stock Card) */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold">
              {locale === "ar" ? "سجل الحركات المخزنية (Append-Only Stock Card)" : "Stock Card Movements (Append-Only)"}
            </div>
            <table className="w-full text-xs text-start" data-testid="p2p-stock-movements-table">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="p-2.5 text-start">Doc #</th>
                  <th className="p-2.5 text-start">Warehouse</th>
                  <th className="p-2.5 text-start">SKU</th>
                  <th className="p-2.5 text-start">Movement Type</th>
                  <th className="p-2.5 text-start">Qty (scaled)</th>
                  {canReadInvCost && <th className="p-2.5 text-start">Unit Cost</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {(data.stockCard?.movements ?? []).map((mv, idx) => (
                  <tr key={String(mv["id"] ?? idx)}>
                    <td className="p-2.5 font-mono-tabular">{String(mv["document_number"] ?? "—")}</td>
                    <td className="p-2.5 font-mono-tabular">{String(mv["warehouse_code"] ?? "—")}</td>
                    <td className="p-2.5 font-mono-tabular font-semibold">{String(mv["sku"] ?? "—")}</td>
                    <td className="p-2.5 uppercase">{String(mv["movement_type"] ?? "—")}</td>
                    <td className="p-2.5 font-mono-tabular">{String(mv["quantity_scaled"] ?? "0")}</td>
                    {canReadInvCost && (
                      <td className="p-2.5 font-mono-tabular">
                        {mv["unit_cost_minor"] !== undefined
                          ? formatMoneySafe(String(mv["unit_cost_minor"]), baseCurrencyScale, baseCurrencyCode)
                          : "—"}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
