import React, { useState, useEffect, useCallback } from "react";
import type {
  MizanWebApiClient,
  BarcodeLookupResult,
  WebItemBatch,
  WebBatchStatus,
  FefoAllocatePreviewResult,
} from "../../api/mizanApiClient";
import type { LocaleCode, Dictionary } from "../../domain/i18n";

export interface BarcodeBatchesViewProps {
  readonly locale: LocaleCode;
  readonly dict: Dictionary;
  readonly isOnline: boolean;
  readonly apiClient: MizanWebApiClient;
  readonly accountingEntityId: string;
  readonly items?: readonly { id: string; sku: string; name: string }[];
  readonly warehouses?: readonly { id: string; code: string; name: string }[];
  readonly initialSubTab?: "scanner" | "register" | "batches" | "fefo";
}

export const BarcodeBatchesView: React.FC<BarcodeBatchesViewProps> = ({
  locale,
  dict,
  isOnline,
  apiClient,
  accountingEntityId,
  items = [],
  warehouses = [],
  initialSubTab = "scanner",
}) => {
  const isAr = locale === "ar";
  const [subTab, setSubTab] = useState<"scanner" | "register" | "batches" | "fefo">(initialSubTab);

  // Scanner state
  const [scanBarcode, setScanBarcode] = useState("6281001234567");
  const [scanResult, setScanResult] = useState<BarcodeLookupResult | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  // Register Barcode state
  const [regItemId, setRegItemId] = useState("");
  const [regBarcode, setRegBarcode] = useState("");
  const [regFormat, setRegFormat] = useState("EAN13");
  const [regPackageName, setRegPackageName] = useState("");
  const [regNumerator, setRegNumerator] = useState("1");
  const [regDenominator, setRegDenominator] = useState("1");
  const [regPriceMinor, setRegPriceMinor] = useState("");
  const [regBusy, setRegBusy] = useState(false);
  const [regMessage, setRegMessage] = useState<string | null>(null);
  const [regError, setRegError] = useState<string | null>(null);

  // Batches list & create
  const [batches, setBatches] = useState<readonly WebItemBatch[]>([]);
  const [batchesLoading, setBatchesLoading] = useState(false);
  const [batchItemId, setBatchItemId] = useState("");
  const [batchWarehouseId, setBatchWarehouseId] = useState("");
  const [batchLotNumber, setBatchLotNumber] = useState("");
  const [batchQtyScaled, setBatchQtyScaled] = useState("10000"); // 100.00
  const [batchProductionDate, setBatchProductionDate] = useState("2026-02-15");
  const [batchReceivedDate, setBatchReceivedDate] = useState("2026-03-01");
  const [batchExpiryDate, setBatchExpiryDate] = useState("2026-12-31");
  const [batchSupplierPartyId, setBatchSupplierPartyId] = useState("");
  const [batchSourceDocType, setBatchSourceDocType] = useState("");
  const [batchSourceDocId, setBatchSourceDocId] = useState("");
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchMessage, setBatchMessage] = useState<string | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);

  // FEFO preview
  const [fefoItemId, setFefoItemId] = useState("");
  const [fefoReqQty, setFefoReqQty] = useState("5000"); // 50.00
  const [fefoDate, setFefoDate] = useState("2026-03-15");
  const [fefoResult, setFefoResult] = useState<FefoAllocatePreviewResult | null>(null);
  const [fefoBusy, setFefoBusy] = useState(false);
  const [fefoError, setFefoError] = useState<string | null>(null);

  const loadBatches = useCallback(async () => {
    if (!accountingEntityId || !isOnline) return;
    setBatchesLoading(true);
    try {
      const res = await apiClient.listBatches(accountingEntityId);
      if (res.ok && res.data) setBatches(res.data);
    } catch {
      // ignore
    } finally {
      setBatchesLoading(false);
    }
  }, [accountingEntityId, apiClient, isOnline]);

  useEffect(() => {
    if (subTab === "batches") {
      void loadBatches();
    }
  }, [subTab, loadBatches]);

  const handleScanLookup = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!scanBarcode.trim()) return;
    setScanBusy(true);
    setScanError(null);
    setScanResult(null);
    try {
      const res = await apiClient.lookupBarcode(accountingEntityId, scanBarcode.trim());
      if (res.ok && res.data) {
        setScanResult(res.data);
      } else {
        setScanError(res.errorMessage || (isAr ? "الباركود غير موجود." : "Barcode not found."));
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Scan lookup failed");
    } finally {
      setScanBusy(false);
    }
  };

  const handleRegisterBarcode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regItemId || !regBarcode.trim()) {
      setRegError(isAr ? "يرجى تحديد الصنف وإدخال الباركود." : "Item and barcode required.");
      return;
    }
    setRegBusy(true);
    setRegError(null);
    setRegMessage(null);
    try {
      const res = await apiClient.createBarcode(accountingEntityId, regItemId, {
        barcode: regBarcode.trim(),
        barcode_format: regFormat,
        package_name: regPackageName.trim() || null,
        conversion_numerator: regNumerator.trim() || "1",
        conversion_denominator: regDenominator.trim() || "1",
        unit_price_minor: regPriceMinor.trim() || null,
      });
      if (res.ok && res.data) {
        setRegMessage(
          isAr
            ? `تم تسجيل الباركود ${res.data.barcode} بنجاح للصنف.`
            : `Barcode ${res.data.barcode} registered successfully.`
        );
        setRegBarcode("");
        setRegPackageName("");
      } else {
        setRegError(res.errorMessage || "Failed to register barcode");
      }
    } catch (err) {
      setRegError(err instanceof Error ? err.message : "Barcode registration error");
    } finally {
      setRegBusy(false);
    }
  };

  const handleCreateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!batchItemId || !batchWarehouseId || !batchLotNumber.trim()) {
      setBatchError(isAr ? "يرجى ملء جميع الحقول المطلوبة." : "Item, warehouse, and lot number required.");
      return;
    }
    if (
      batchProductionDate.trim() &&
      batchExpiryDate.trim() &&
      batchExpiryDate.trim() < batchProductionDate.trim()
    ) {
      setBatchError(
        isAr
          ? "تاريخ الانتهاء يجب أن يكون أكبر من أو يساوي تاريخ الإنتاج."
          : "Expiry date must be on or after production date."
      );
      return;
    }
    setBatchBusy(true);
    setBatchError(null);
    setBatchMessage(null);
    try {
      const res = await apiClient.createBatch(accountingEntityId, {
        item_id: batchItemId,
        warehouse_id: batchWarehouseId,
        lot_number: batchLotNumber.trim(),
        quantity_on_hand_scaled: batchQtyScaled,
        production_date: batchProductionDate.trim() || null,
        received_date: batchReceivedDate,
        expiry_date: batchExpiryDate.trim() || null,
        supplier_party_id: batchSupplierPartyId.trim() || null,
        source_document_type: batchSourceDocType.trim() || null,
        source_document_id: batchSourceDocId.trim() || null,
      });
      if (res.ok && res.data) {
        setBatchMessage(
          isAr
            ? `تم إنشاء التشغيلة/الدفعة ${res.data.lot_number} بنجاح.`
            : `Batch ${res.data.lot_number} created successfully.`
        );
        setBatchLotNumber("");
        await loadBatches();
      } else {
        setBatchError(res.errorMessage || "Failed to create batch");
      }
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : "Batch creation error");
    } finally {
      setBatchBusy(false);
    }
  };

  const handleUpdateBatchStatus = async (batchId: string, status: WebBatchStatus) => {
    try {
      const res = await apiClient.updateBatch(accountingEntityId, batchId, { status });
      if (res.ok) {
        await loadBatches();
      }
    } catch {
      // ignore
    }
  };

  const handleFefoPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fefoItemId) {
      setFefoError(isAr ? "يرجى تحديد الصنف أولاً." : "Select an item first.");
      return;
    }
    setFefoBusy(true);
    setFefoError(null);
    setFefoResult(null);
    try {
      const res = await apiClient.fefoAllocatePreview(accountingEntityId, {
        item_id: fefoItemId,
        requested_quantity_scaled: fefoReqQty,
        as_of_date: fefoDate || undefined,
      });
      if (res.ok && res.data) {
        setFefoResult(res.data);
      } else {
        setFefoError(res.errorMessage || "FEFO allocation simulation failed");
      }
    } catch (err) {
      setFefoError(err instanceof Error ? err.message : "FEFO simulation error");
    } finally {
      setFefoBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 shadow-xs">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 mb-1">
          {dict.barcodesBatchesTitle}
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-400 mb-4">
          {isAr
            ? "الباركود المتعدد، نسب تحويل العبوات، تتبع الدفعات وتواريخ الصلاحية، والمحاكاة الذرية لتخصيص FEFO دون كسر تقييم FIFO للأستاذ العام."
            : "Multi-barcodes, packaging conversion ratios, lot tracking, and FEFO expiry simulation preserving FIFO ledger valuation."}
        </p>

        {/* Subtabs navigation */}
        <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3 mb-6">
          <button
            type="button"
            onClick={() => setSubTab("scanner")}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              subTab === "scanner"
                ? "bg-[#155E59] text-white"
                : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200"
            }`}
          >
            {isAr ? "ماسح الباركود ونقطة البيع" : "Barcode Scanner & POS Lookup"}
          </button>

          <button
            type="button"
            onClick={() => setSubTab("register")}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              subTab === "register"
                ? "bg-[#155E59] text-white"
                : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200"
            }`}
          >
            {isAr ? "تسجيل باركود وعبوة جديدة" : "Register Item Barcode & Packaging"}
          </button>

          <button
            type="button"
            onClick={() => setSubTab("batches")}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              subTab === "batches"
                ? "bg-[#155E59] text-white"
                : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200"
            }`}
          >
            {isAr ? "التشغيلات والدفعات وتواريخ الصلاحية" : "Batches & Lot Tracking"}
          </button>

          <button
            type="button"
            onClick={() => setSubTab("fefo")}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              subTab === "fefo"
                ? "bg-[#155E59] text-white"
                : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200"
            }`}
          >
            {isAr ? "محاكاة صرف الأقرب انتهاءً (FEFO Preview)" : "FEFO Expiry Allocation Preview"}
          </button>
        </div>

        {/* Tab 1: Scanner */}
        {subTab === "scanner" && (
          <div className="space-y-4">
            <form onSubmit={handleScanLookup} className="flex flex-wrap items-end gap-3 p-4 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200 dark:border-slate-800">
              <div className="flex-1 min-w-[220px]">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "امسح أو أدخل الباركود (EAN13 / QR / Code128)" : "Scan or Enter Barcode"}
                </label>
                <input
                  type="text"
                  required
                  value={scanBarcode}
                  onChange={(e) => setScanBarcode(e.target.value)}
                  placeholder="e.g. 6281001234567"
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono"
                />
              </div>
              <button
                type="submit"
                disabled={scanBusy || !isOnline}
                className="px-4 py-2 bg-[#155E59] hover:bg-[#114b47] text-white text-xs font-semibold rounded-md transition-colors disabled:opacity-50"
              >
                {scanBusy ? (isAr ? "جارٍ المسح..." : "Scanning...") : (isAr ? "بحث وفك التشفير" : "Lookup Barcode")}
              </button>
            </form>

            {scanError && (
              <div className="p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-md text-xs text-rose-700 dark:text-rose-300">
                {scanError}
              </div>
            )}

            {scanResult && (
              <div className="p-4 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-lg space-y-3">
                <h3 className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
                  {isAr ? "بيانات الصنف والعبوة المسترجعة" : "Resolved Item & Packaging Master Data"}
                </h3>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                  <div>
                    <div className="text-[11px] text-slate-500">{isAr ? "رمز الصنف (SKU)" : "SKU"}</div>
                    <div className="font-bold text-slate-900 dark:text-slate-100">{scanResult.item.sku}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">{isAr ? "اسم الصنف" : "Item Name"}</div>
                    <div className="font-bold text-slate-900 dark:text-slate-100">{scanResult.item.name}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">{isAr ? "اسم العبوة" : "Package Name"}</div>
                    <div className="font-semibold">{scanResult.barcode.package_name || "—"}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">{isAr ? "معامل التحويل (بسط/مقام)" : "Conversion Ratio"}</div>
                    <div className="font-mono font-semibold">
                      {scanResult.barcode.conversion_numerator} / {scanResult.barcode.conversion_denominator}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">{isAr ? "سياسة الصلاحية" : "Expiry Policy"}</div>
                    <div className="font-semibold text-teal-700 dark:text-teal-300">{scanResult.item.expiry_policy}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">{isAr ? "تتبع التشغيلات" : "Track Batches"}</div>
                    <div className="font-semibold">{scanResult.item.track_batches ? "نعم / Yes" : "لا / No"}</div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Register Barcode */}
        {subTab === "register" && (
          <form onSubmit={handleRegisterBarcode} className="space-y-4 max-w-2xl">
            {regMessage && (
              <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-md text-xs text-emerald-700 dark:text-emerald-300">
                {regMessage}
              </div>
            )}
            {regError && (
              <div className="p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-md text-xs text-rose-700 dark:text-rose-300">
                {regError}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "الصنف *" : "Item *"}
                </label>
                {items.length > 0 ? (
                  <select
                    value={regItemId}
                    onChange={(e) => setRegItemId(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                  >
                    <option value="">{isAr ? "— اختر الصنف —" : "— Select Item —"}</option>
                    {items.map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.sku} — {it.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    required
                    value={regItemId}
                    onChange={(e) => setRegItemId(e.target.value)}
                    placeholder="Item UUID"
                    className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                  />
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "رمز الباركود *" : "Barcode Value *"}
                </label>
                <input
                  type="text"
                  required
                  value={regBarcode}
                  onChange={(e) => setRegBarcode(e.target.value)}
                  placeholder="e.g. 6281001234567"
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "صيغة الباركود" : "Barcode Format"}
                </label>
                <select
                  value={regFormat}
                  onChange={(e) => setRegFormat(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                >
                  <option value="EAN13">EAN-13</option>
                  <option value="UPCA">UPC-A</option>
                  <option value="CODE128">Code 128</option>
                  <option value="QR">QR Code</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "اسم العبوة" : "Package Name"}
                </label>
                <input
                  type="text"
                  value={regPackageName}
                  onChange={(e) => setRegPackageName(e.target.value)}
                  placeholder={isAr ? "كرتون 24 حبة" : "Box of 24"}
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "سعر البيع بالوحدة الصغرى" : "Unit Price (Minor)"}
                </label>
                <input
                  type="text"
                  value={regPriceMinor}
                  onChange={(e) => setRegPriceMinor(e.target.value)}
                  placeholder="e.g. 5000"
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "بسط معامل التحويل (Numerator)" : "Conversion Numerator"}
                </label>
                <input
                  type="text"
                  value={regNumerator}
                  onChange={(e) => setRegNumerator(e.target.value)}
                  placeholder="24"
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "مقام معامل التحويل (Denominator)" : "Conversion Denominator"}
                </label>
                <input
                  type="text"
                  value={regDenominator}
                  onChange={(e) => setRegDenominator(e.target.value)}
                  placeholder="1"
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={regBusy || !isOnline}
              className="px-5 py-2.5 bg-[#155E59] hover:bg-[#114b47] text-white text-xs font-semibold rounded-md shadow-xs transition-colors disabled:opacity-50"
            >
              {regBusy ? (isAr ? "جارٍ الحفظ..." : "Registering...") : (isAr ? "تسجيل الباركود" : "Register Barcode")}
            </button>
          </form>
        )}

        {/* Tab 3: Batches & Lots */}
        {subTab === "batches" && (
          <div className="space-y-6">
            {batchMessage && (
              <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-md text-xs text-emerald-700 dark:text-emerald-300">
                {batchMessage}
              </div>
            )}
            {batchError && (
              <div className="p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-md text-xs text-rose-700 dark:text-rose-300">
                {batchError}
              </div>
            )}

            {/* Create Batch Form */}
            <form onSubmit={handleCreateBatch} className="p-4 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200 dark:border-slate-800 space-y-3">
              <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                {isAr ? "إدخال دفعة / تشغيلة جديدة (Lot)" : "Create Item Batch / Lot"}
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    {isAr ? "الصنف *" : "Item *"}
                  </label>
                  {items.length > 0 ? (
                    <select
                      value={batchItemId}
                      onChange={(e) => setBatchItemId(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                    >
                      <option value="">{isAr ? "— اختر الصنف —" : "— Select Item —"}</option>
                      {items.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.sku} — {it.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      required
                      value={batchItemId}
                      onChange={(e) => setBatchItemId(e.target.value)}
                      placeholder="Item UUID"
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    {isAr ? "المستودع *" : "Warehouse *"}
                  </label>
                  {warehouses.length > 0 ? (
                    <select
                      value={batchWarehouseId}
                      onChange={(e) => setBatchWarehouseId(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                    >
                      <option value="">{isAr ? "— اختر المستودع —" : "— Select Warehouse —"}</option>
                      {warehouses.map((wh) => (
                        <option key={wh.id} value={wh.id}>
                          {wh.code} — {wh.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      required
                      value={batchWarehouseId}
                      onChange={(e) => setBatchWarehouseId(e.target.value)}
                      placeholder="Warehouse UUID"
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    {isAr ? "رقم التشغيلة / الدفعة *" : "Lot Number *"}
                  </label>
                  <input
                    type="text"
                    required
                    value={batchLotNumber}
                    onChange={(e) => setBatchLotNumber(e.target.value)}
                    placeholder="LOT-2026-03-A"
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    {isAr ? "الكمية المتاحة (scale=2)" : "Quantity (Scale 2)"}
                  </label>
                  <input
                    type="text"
                    value={batchQtyScaled}
                    onChange={(e) => setBatchQtyScaled(e.target.value)}
                    placeholder="10000 = 100.00"
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    {isAr ? "تاريخ الإنتاج" : "Production Date"}
                  </label>
                  <input
                    type="date"
                    name="production_date"
                    value={batchProductionDate}
                    onChange={(e) => setBatchProductionDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    {isAr ? "تاريخ الاستلام" : "Received Date"}
                  </label>
                  <input
                    type="date"
                    value={batchReceivedDate}
                    onChange={(e) => setBatchReceivedDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    {isAr ? "تاريخ الصلاحية / الانتهاء" : "Expiry Date"}
                  </label>
                  <input
                    type="date"
                    name="expiry_date"
                    value={batchExpiryDate}
                    onChange={(e) => setBatchExpiryDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    {isAr ? "معرّف المورد (اختياري)" : "Supplier Party ID (Optional)"}
                  </label>
                  <input
                    type="text"
                    value={batchSupplierPartyId}
                    onChange={(e) => setBatchSupplierPartyId(e.target.value)}
                    placeholder="UUID"
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    {isAr ? "نوع المستند المصدري" : "Source Document Type"}
                  </label>
                  <select
                    value={batchSourceDocType}
                    onChange={(e) => setBatchSourceDocType(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                  >
                    <option value="">{isAr ? "— غير محدد —" : "— None —"}</option>
                    <option value="GOODS_RECEIPT">GOODS_RECEIPT</option>
                    <option value="OPENING_BALANCE">OPENING_BALANCE</option>
                    <option value="STOCK_ADJUSTMENT">STOCK_ADJUSTMENT</option>
                    <option value="PRODUCTION_OUTPUT">PRODUCTION_OUTPUT</option>
                    <option value="MANUAL_ENTRY">MANUAL_ENTRY</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    {isAr ? "معرّف المستند المصدري" : "Source Document ID"}
                  </label>
                  <input
                    type="text"
                    value={batchSourceDocId}
                    onChange={(e) => setBatchSourceDocId(e.target.value)}
                    placeholder="UUID"
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={batchBusy || !isOnline}
                className="px-4 py-2 bg-[#155E59] hover:bg-[#114b47] text-white text-xs font-semibold rounded-md transition-colors disabled:opacity-50"
              >
                {batchBusy ? (isAr ? "جارٍ الحفظ..." : "Creating...") : (isAr ? "إضافة الدفعة" : "Create Batch")}
              </button>
            </form>

            {/* Batches Table */}
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
              <table className="w-full text-xs text-start">
                <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className="py-2 px-3 text-start">{isAr ? "رقم التشغيلة" : "Lot Number"}</th>
                    <th className="py-2 px-3 text-start">{isAr ? "الحالة" : "Status"}</th>
                    <th className="py-2 px-3 text-start">{isAr ? "الكمية المتاحة" : "On Hand"}</th>
                    <th className="py-2 px-3 text-start">{isAr ? "تاريخ الإنتاج" : "Production Date"}</th>
                    <th className="py-2 px-3 text-start">{isAr ? "تاريخ الصلاحية" : "Expiry Date"}</th>
                    <th className="py-2 px-3 text-end">{isAr ? "إدارة الحالة" : "Actions"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {batches.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-4 text-center text-slate-500">
                        {batchesLoading ? (isAr ? "جارٍ التحميل..." : "Loading...") : (isAr ? "لا توجد دفعات مسجلة" : "No batches found")}
                      </td>
                    </tr>
                  ) : (
                    batches.map((b) => (
                      <tr key={b.id}>
                        <td className="py-2 px-3 font-mono font-medium text-slate-900 dark:text-slate-100">{b.lot_number}</td>
                        <td className="py-2 px-3">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                            b.status === "ACTIVE"
                              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                              : b.status === "QUARANTINED"
                              ? "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                              : "bg-rose-100 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                          }`}>
                            {b.status}
                          </span>
                        </td>
                        <td className="py-2 px-3 font-mono">
                          {(BigInt(b.quantity_on_hand_scaled) / 100n).toString()}
                        </td>
                        <td className="py-2 px-3 text-slate-600 dark:text-slate-400">{b.production_date || "—"}</td>
                        <td className="py-2 px-3 text-slate-600 dark:text-slate-400">{b.expiry_date || "—"}</td>
                        <td className="py-2 px-3 text-end space-x-2 rtl:space-x-reverse">
                          {b.status !== "ACTIVE" && (
                            <button
                              type="button"
                              onClick={() => handleUpdateBatchStatus(b.id, "ACTIVE")}
                              className="text-xs text-emerald-600 hover:text-emerald-800 font-semibold"
                            >
                              {isAr ? "تفعيل" : "Activate"}
                            </button>
                          )}
                          {b.status !== "QUARANTINED" && (
                            <button
                              type="button"
                              onClick={() => handleUpdateBatchStatus(b.id, "QUARANTINED")}
                              className="text-xs text-amber-600 hover:text-amber-800 font-semibold"
                            >
                              {isAr ? "حجر" : "Quarantine"}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab 4: FEFO Preview */}
        {subTab === "fefo" && (
          <div className="space-y-4">
            <form onSubmit={handleFefoPreview} className="flex flex-wrap items-end gap-3 p-4 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200 dark:border-slate-800">
              <div className="flex-1 min-w-[200px]">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "الصنف المطلوب صرفه *" : "Item to Dispatch *"}
                </label>
                {items.length > 0 ? (
                  <select
                    value={fefoItemId}
                    onChange={(e) => setFefoItemId(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                  >
                    <option value="">{isAr ? "— اختر الصنف —" : "— Select Item —"}</option>
                    {items.map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.sku} — {it.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    required
                    value={fefoItemId}
                    onChange={(e) => setFefoItemId(e.target.value)}
                    placeholder="Item UUID"
                    className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                  />
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "الكمية المطلوبة (scale=2)" : "Requested Quantity (Scale 2)"}
                </label>
                <input
                  type="text"
                  value={fefoReqQty}
                  onChange={(e) => setFefoReqQty(e.target.value)}
                  placeholder="5000 = 50.00"
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isAr ? "تاريخ المحاكاة" : "Simulation Date"}
                </label>
                <input
                  type="date"
                  value={fefoDate}
                  onChange={(e) => setFefoDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800"
                />
              </div>

              <button
                type="submit"
                disabled={fefoBusy || !isOnline}
                className="px-4 py-2 bg-[#155E59] hover:bg-[#114b47] text-white text-xs font-semibold rounded-md transition-colors disabled:opacity-50"
              >
                {fefoBusy ? (isAr ? "محاكاة..." : "Simulating...") : (isAr ? "تشغيل محاكاة FEFO" : "Run FEFO Preview")}
              </button>
            </form>

            {fefoError && (
              <div className="p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-md text-xs text-rose-700 dark:text-rose-300">
                {fefoError}
              </div>
            )}

            {fefoResult && (
              <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                    {isAr ? "نتائج التخصيص وفق معيار الأقرب انتهاءً أولاً" : "FEFO Allocation Results"}
                  </h3>
                  <span className={`px-2.5 py-1 rounded text-xs font-semibold ${
                    fefoResult.blocked
                      ? "bg-rose-100 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                      : fefoResult.has_expired_batches || fefoResult.has_near_expiry_batches
                      ? "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                      : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                  }`}>
                    {fefoResult.message}
                  </span>
                </div>

                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
                  <table className="w-full text-xs text-start">
                    <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                      <tr>
                        <th className="py-2 px-3 text-start">{isAr ? "رقم التشغيلة" : "Lot Number"}</th>
                        <th className="py-2 px-3 text-start">{isAr ? "تاريخ الصلاحية" : "Expiry Date"}</th>
                        <th className="py-2 px-3 text-start">{isAr ? "المتاح" : "Available"}</th>
                        <th className="py-2 px-3 text-start">{isAr ? "الكمية المخصصة" : "Allocated"}</th>
                        <th className="py-2 px-3 text-start">{isAr ? "التنبيه / الحالة" : "Status & Warning"}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {fefoResult.allocations.map((a) => (
                        <tr
                          key={a.batch_id}
                          className={
                            a.is_expired
                              ? "bg-rose-50/50 dark:bg-rose-950/20"
                              : a.is_expiring_soon
                              ? "bg-amber-50/50 dark:bg-amber-950/20"
                              : ""
                          }
                        >
                          <td className="py-2 px-3 font-mono font-medium">{a.lot_number}</td>
                          <td className="py-2 px-3 text-slate-600 dark:text-slate-400">{a.expiry_date || "—"}</td>
                          <td className="py-2 px-3 font-mono">{(BigInt(a.available_quantity_scaled) / 100n).toString()}</td>
                          <td className="py-2 px-3 font-mono font-bold text-teal-700 dark:text-teal-300">
                            {(BigInt(a.allocated_quantity_scaled) / 100n).toString()}
                          </td>
                          <td className="py-2 px-3">
                            {a.warning ? (
                              <span
                                className={
                                  a.is_expired
                                    ? "text-rose-600 dark:text-rose-400 font-semibold"
                                    : "text-amber-700 dark:text-amber-400 font-semibold"
                                }
                              >
                                {a.warning}
                              </span>
                            ) : (
                              <span className="text-emerald-600 dark:text-emerald-400">OK</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
