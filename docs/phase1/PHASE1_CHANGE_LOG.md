# سجل تغييرات المرحلة الأولى — MIZAN Android (`PHASE1_CHANGE_LOG.md`)

> **حماية خط الأساس:** لم يُعدَّل أي ملف من ملفات المرحلة 0:
> - `docs/baseline/BASELINE_SHA256.json`: سليم ومطابق (`7c3f67b4c021bc179ae52ffab8d73fe7aa3e89ba5b17b37b7a43d8b14aec82f0`)
> - `docs/baseline/PHASE0_BASELINE_REPORT.md`: سليم ومطابق (`9dee9a88c23ac0dadf46c2e6e371a591f5a11d44b7427726caeb12b3a48bb5d9`)
> - مخطط Room v8 (`app/schemas/com.example.data.local.MizanDatabase/8.json`): سليم ومطابق دون تغيير (`c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` — `version = 8`, `63` جدولاً، `13` مشغلاً).

---

## الدفعة 1: CRUD المستودعات (`Warehouses CRUD`)

- **التاريخ (UTC):** `2026-12-11`
- **لقطة ما قبل التنفيذ:** `docs/phase1/BATCH1_PRE_SHA256.json`
- **لقطة ما بعد التنفيذ:** `docs/phase1/BATCH1_POST_SHA256.json`
- **الحالة:** مكتملة ضمن نطاق الدفعة 1 فقط — متوقفة بانتظار اعتماد المالك قبل الدفعة 2.

### 1. ملخص التغييرات المنفّذة
1. **قواعد النطاق والحوكمة المحاسبية (`WarehouseManagementRules.kt`):**
   - فرض صلاحية `MizanPermission.INVENTORY_MANAGE` بالرفض الافتراضي عبر `RbacEngine.requirePermission`.
   - تطبيع رمز المستودع (`trim().uppercase()`) والتحقق من الطول ومنع الفراغات الداخلية، ومنع تكرار الرمز داخل المنشأة (`409_DUPLICATE_CODE`).
   - التحقق من انتماء الفرع المرتبط لنفس `companyId` ومن كونه نشطاً (`23503` / `42501`).
   - منع أرشفة مستودع يحتوي على مخزون غير صفري (`WAREHOUSE_HAS_STOCK`) أو أرشفة آخر مستودع نشط (`LAST_ACTIVE_WAREHOUSE`).
   - قصر الحذف النهائي على المستودعات الخالية تماماً التي لا ترتبط بأي حركات مخزون أو طبقات `FIFO` أو سطور فواتير أو جلسات جرد (`WAREHOUSE_IN_USE` / `WAREHOUSE_HAS_STOCK` / `LAST_ACTIVE_WAREHOUSE`).
   - منع الترحيل إلى مستودع مؤرشف في الفواتير والتسويات والتحويلات وجلسات الجرد (`WAREHOUSE_INACTIVE`).
2. **طبقة DAO (`CommercialDao.kt` — إضافات فقط دون تعديل مخطط Room v8):**
   - إضافة `getWarehouseByCode`, `countActiveWarehouses`, `updateWarehouse`, `deleteWarehouseById`, `countNonZeroStockRowsForWarehouse`, `deleteZeroStockRowsForWarehouse`, `countStockMovementsForWarehouse`, `countFifoLayersForWarehouse`, `countInvoiceLinesForWarehouse`, `countStockCountSessionsForWarehouse`.
   - تحديث ترتيب استعلام `observeWarehouses` و`getWarehouses` إلى `ORDER BY isActive DESC, code ASC`.
3. **طبقة المستودع (`InventoryAndGovernanceRepository.kt` و`CommercialRepository.kt`):**
   - إضافة `createWarehouse`, `updateWarehouse`, `setWarehouseActive`, `deleteUnusedWarehouse`, `getWarehouseUsageSummary` داخل معاملات `db.withTransaction` مع تسجيل سجل تدقيق (`AuditLogEntity`) لكل عملية.
   - إضافة حارس `ensureWarehouseActiveForPosting` في `postInvoice` و`postStockAdjustment` و`transferInventory` و`createStockCountSession`.
4. **طبقة ViewModel المستقلة (`InventoryAndGovernanceViewModel.kt`):**
   - تعريض عمليات `createWarehouse`, `updateWarehouse`, `setWarehouseActive`, `deleteUnusedWarehouse` دون تضخيم `MizanErpViewModel.kt`.
5. **واجهة المستخدم (`WarehouseCrudComponents.kt`, `InventoryScreen.kt`, `InventoryEnrichmentSheets.kt`):**
   - تفعيل زر الإضافة العائم (FAB) وزر إنشاء مستودع في تبويب «المستودعات» للمخوّلين بصلاحية `INVENTORY_MANAGE`.
   - بطاقة مستودع كاملة تعرض الرمز، الاسم بالعربية/الإنجليزية، الموقع، الفرع المرتبط، حالة النشاط/الأرشفة، سياسة المخزون السالب، إجمالي الكميات، وأزرار التعديل والأرشفة/التفعيل والحذف الآمن.
   - فلاتر (الكل / النشطة / المؤرشفة) + نوافذ حوارية للإنشاء/التعديل وتأكيد الأرشفة والحذف، وشريط رسائل الحالة/الخطأ داخل `InventoryScreen`.
   - تصفية قوائم اختيار المستودعات في التسوية والتحويل والجرد الفعلي لعرض المستودعات النشطة فقط.

### 2. جدول التحقق الصريح (بدون خلط بين مستويات الاختبار)

| مستوى التحقق | الحالة | التفاصيل الدقيقة |
|---|---|---|
| **1. Build Verification** | **PASS (`RUN`)** | `compile_applet` نجح (`Build succeeded - the applet is compiled`)، وتحقق Room KSP من جميع استعلامات SQL بنجاح. |
| **2. JVM Unit Tests** | **PASS (`RUN`)** | `./gradlew :app:testDebugUnitTest --rerun-tasks --console=plain` — إجمالي **71 / 71 ناجح** (`0` فشل، `0` أخطاء، `0` متخطى). |
| **3. Room / SQLite Integration Tests** | **NOT VERIFIED** | غير مُنفّذة في الدفعة 1؛ مجدولة صراحةً في **الدفعة 6 (Robolectric)** ولا يُدّعى تغطيتها باختبارات JVM. |
| **4. SQLite Trigger Tests (13 Triggers)** | **NOT VERIFIED** | غير مُنفّذة في الدفعة 1؛ مجدولة صراحةً في **الدفعة 6 (Robolectric)**. |
| **5. Repository Tests** | **جزئي (Pure Rules `RUN` / DB Execution `NOT VERIFIED`)** | اختبارات القواعد الصافية في `WarehouseManagementRules` نُفذت بالكامل (9 اختبارات)، بينما تنفيذ المعاملات الفعلية ضد Room/SQLite مؤجّل للدفعة 6. |
| **6. Regression Tests** | **PASS (`RUN`)** | جميع الاختبارات القائمة السابقة (**62 / 62**) نجحت بالكامل دون تراجع + **9** اختبارات جديدة للدفعة 1 = **71 / 71**. |

### 3. فروق بصمات SHA-256 (قبل الدفعة 1 مقابل بعد الدفعة 1)

- **الملفات المحذوفة:** `0`
- **الملفات المصدرية المضافة (3):**
  - `app/src/main/java/com/example/domain/inventory/WarehouseManagementRules.kt` — `f33be86d3a7c2f070a211b60f44bf2a6a0244c62468137f223b7054ecb2e4794` (`7,498` بايت)
  - `app/src/main/java/com/example/ui/screens/WarehouseCrudComponents.kt` — `bab1f93b18530edfc223631257f86b76707792cb0add82cb81d71f0ab288481e` (`35,393` بايت)
  - `app/src/test/java/com/example/Phase1Batch1WarehouseCrudTest.kt` — `9313066697caaba6dba158a4d36cb266b9ef03549f31167ef0b8641a72c2a692` (`13,082` بايت)
- **الملفات المصدرية المعدّلة (6):**
  - `app/src/main/java/com/example/data/local/dao/CommercialDao.kt` — `7be466ba...` → `0b0653e3...`
  - `app/src/main/java/com/example/data/repository/InventoryAndGovernanceRepository.kt` — `d9658435...` → `81129e0e...`
  - `app/src/main/java/com/example/data/repository/CommercialRepository.kt` — `d3dbb6a8...` → `3ef39bfa...`
  - `app/src/main/java/com/example/ui/viewmodel/InventoryAndGovernanceViewModel.kt` — `b6f4c9b1...` → `11a7ff2b...`
  - `app/src/main/java/com/example/ui/screens/InventoryScreen.kt` — `f7776071...` → `3667895e...`
  - `app/src/main/java/com/example/ui/screens/InventoryEnrichmentSheets.kt` — `b6e232e8...` → `dd2ddb23...`
- **مخرجات بناء تلقائية من بيئة Gradle/Build (ليست تعديلات كود يدوية):**
  - `.build-outputs/app-debug.apk` — محدّث تلقائياً بواسطة `compile_applet`
  - `.env` (`1` بايت) — أُنشئ تلقائياً بواسطة خطوة البناء

---

## الدفعة 1 — حزمة التحصين والتحقق النهائي (`Batch 1 Final Hardening`)

- **التاريخ (UTC):** `2026-12-11`
- **تقرير التحصين الكامل:** `docs/phase1/BATCH1_HARDENING_REPORT.md`
- **لقطة البصمات بعد التحصين (خالية من `.build-outputs/` و`.env`):** `docs/phase1/BATCH1_HARDENING_POST_SHA256.json`
- **الحالة:** مكتملة وجاهزة لإعادة المراجعة المستقلة (`READY FOR INDEPENDENT RE-REVIEW`) — متوقفة قبل الدفعة 2.

### ملخص التحصينات المنفّذة
1. **عزل المنشآت والعضوية الحية:** فرض `ensureCompanyExists` و`requireAuthorizedMember` مع إعادة قراءة `company_members` داخل `db.withTransaction` لجميع عمليات CRUD.
2. **الحذف المرجعي (7 جداول) والأرشفة والتعديل:** تغطية `trade_order_lines` و`recurring_invoice_templates` إلى جانب الجداول الخمسة السابقة، منع الأرشفة مع العمليات المفتوحة (`WAREHOUSE_HAS_PENDING_OPERATIONS`)، منع تعديل المستودع المؤرشف (`WAREHOUSE_ARCHIVED_EDIT_FORBIDDEN`) ومنع تعطيل `allowNegativeStock` مع وجود رصيد سالب (`WAREHOUSE_HAS_NEGATIVE_STOCK`)، والتقاط `SQLiteConstraintException` → `409_DUPLICATE_CODE`.
3. **إغلاق مسارات الترحيل والواجهات للمستودع المؤرشف:** `submitStockCountForApproval`, `postApprovedStockCountInternal`, `saveInvoiceDraft`, `postInvoice` (لكل `warehouseId != null`), `ImportStagingRepository.commitItemsImport`, `PosAndTradeRepository.createTradeOrder`, `BranchAndRecurringRepository.(create|execute)RecurringTemplate*`، وتصفية قوائم الواجهة في الفواتير وأوامر التجارة وPOS وماسح AI والقوالب الدورية، زائد إصلاح `isPostable` في `resolveInventoryVarianceAccountId`.
4. **تجربة المستخدم:** عرض الأخطاء داخل النوافذ الحوارية، مؤشر تحميل + قفل `AtomicBoolean` لمنع الإرسال المزدوج، `rememberSaveable` للبقاء عند تدوير الشاشة، و`suggestNextCode` غير المتصادم.
5. **الاختبارات الفعلية:** **`87 / 87 PASS`** (`12` حزمة، `0` فشل)، تشمل **8** اختبارات Room/SQLite/13 Triggers/Concurrency/Multi-Tenant/E2E حقيقية و**4** اختبارات Jetpack Compose UI + `StateRestorationTester` عبر Robolectric SDK 36. (`DEVICE VERIFIED = NOT VERIFIED` لعدم توفر محاكي/ADB في الحاوية).

