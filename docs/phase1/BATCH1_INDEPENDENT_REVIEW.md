# تقرير المراجعة التقنية والمحاسبية المستقلة — المرحلة 1 / الدفعة 1 (`Warehouses CRUD`)

- **نطاق المراجعة:** مراجعة مستقلة للقراءة فقط (`READ-ONLY`) لجميع ملفات الدفعة 1 التسعة وجميع نقاط التكامل المرتبطة بـ `warehouseId` في المشروع.
- **تاريخ المراجعة (UTC):** `2026-12-11`
- **قاعدة التصنيف المعتمدة:** `PASS` | `FAIL` | `PARTIALLY VERIFIED` | `NOT VERIFIED` | `BLOCKED`
- **الحكم الإجمالي على الدفعة 1:** **`FAIL` (غير جاهزة للاعتماد النهائي قبل إصلاح فجوات العزل، الحذف المرجعي، مسارات تجاوز الأرشفة، وعرض الأخطاء وفقد حالة الواجهة عند التدوير)** — رغم نجاح الترجمة واختبارات JVM الـ 71 وسلامة خط الأساس ومخطط Room v8.

---

## ملخص تنفيذي سريع

| البند | التصنيف | الخلاصة المختصرة |
|---|---|---|
| 1. سلامة خط الأساس (المرحلة 0) وRoom v8 و13 Trigger | **PASS** | `BASELINE_SHA256.json` و`PHASE0_BASELINE_REPORT.md` و`8.json` سليمة ومطابقة بالبت. |
| 2. تشغيل اختبارات JVM الحالية (`71 / 71`) | **PASS** | إعادة تشغيل `./gradlew :app:testDebugUnitTest --rerun-tasks` نجحت بـ `0` فشل. |
| 3. عزل المستأجرين (`companyId`) وصلاحيات Repository | **FAIL** | `requireManagePermission` لا يتحقق من `actor.companyId == companyId`، و`createWarehouse` لا يتحقق من وجود `companyId`. |
| 4. حماية الحذف النهائي ضد السجلات التاريخية | **FAIL** | `deleteUnusedWarehouse` يفحص 5 جداول فقط ويغفل جدولين يحتويان `warehouseId`: `trade_order_lines` و`recurring_invoice_templates`. |
| 5. منع جميع مسارات الترحيل من استخدام مستودع مؤرشف | **FAIL** | ثغرة ترحيل فعلية في `postApprovedStockCountInternal` وثغرة في `ImportStagingRepository.commitItemsImport` ومسارات مسودات/أوامر/قوالب غير محمية مبكراً. |
| 6. التزامن ومنع تكرار الرمز (`code`) | **PARTIALLY VERIFIED** | محمي بـ `db.withTransaction` وفحص `UPPER(code)` وفهرس فريد، لكن لا يلتقط `SQLiteConstraintException` لترجمته إلى `409_DUPLICATE_CODE`، والفهرس الفريد في SQLite حساس لحالة الأحرف. |
| 7. الذرية وسجل التدقيق (`AuditLog`) | **PARTIALLY VERIFIED** | كل عملية CRUD داخل `db.withTransaction` مع `AuditLogEntity` عند النجاح وتراجع كامل عند الفشل، لكن دون تحقق SQLite فعلي ودون تسجيل محاولات الرفض الأمني (`403_RBAC`). |
| 8. جودة وتغطية الاختبارات التسعة الجديدة | **FAIL** | جميعها اختبارات قواعد صافية (8) + قراءة نص `8.json` (1)؛ **0%** تغطية فعلية لـ Repository وDAO وRoom وSQLite والتزامن والانحدار المخزني الفعلي. |
| 9. واجهة المستخدم (قابلية الاستخدام، الأخطاء، التدوير) | **FAIL** | رسائل خطأ Repository (مثل تكرار الرمز أو منع الأرشفة) تُرسم خلف النوافذ الحوارية وتختفي عن المستخدم؛ وجميع حالات التبويب والنماذج تُفقد عند تدوير الشاشة (`remember` بدون `rememberSaveable` وغياب `configChanges`). |
| 10. اختبارات Room / SQLite / 13 Triggers | **NOT VERIFIED** | لم تُشغّل أي اختبارات Room/SQLite أو Robolectric في هذه الدفعة (مؤجلة للدفعة 6). |

---

## 1. تتبع الكود الفعلي للملفات التسعة (من الواجهة حتى DAO وRoom)

تم فحص الملفات التسعة الفعلية على القرص وتتبع استدعاءاتها كاملة:

1. **`app/src/main/java/com/example/domain/inventory/WarehouseManagementRules.kt`**
   - يحوي `WarehouseDraft`, `NormalizedWarehouseInput`, `WarehouseUsageSummary`, و`WarehouseManagementRules`.
   - الدوال: `requireManagePermission`, `normalizeCode`, `normalizeAndValidate`, `ensureCodeUnique`, `ensureBranchBelongsToCompany`, `ensureCanChangeActiveState`, `ensureCanDeleteUnused`, `ensureWarehouseActiveForPosting`.
2. **`app/src/main/java/com/example/data/local/dao/CommercialDao.kt`**
   - عُدّل ترتيب `observeWarehouses` و`getWarehouses` إلى `ORDER BY isActive DESC, code ASC`.
   - أُضيفت: `getWarehouseByCode`, `countActiveWarehouses`, `updateWarehouse`, `deleteWarehouseById`, `countNonZeroStockRowsForWarehouse`, `deleteZeroStockRowsForWarehouse`, `countStockMovementsForWarehouse`, `countFifoLayersForWarehouse`, `countInvoiceLinesForWarehouse`, `countStockCountSessionsForWarehouse`.
3. **`app/src/main/java/com/example/data/repository/InventoryAndGovernanceRepository.kt`**
   - أُضيفت: `getWarehouseUsageSummary`, `createWarehouse`, `updateWarehouse`, `setWarehouseActive`, `deleteUnusedWarehouse`، كما أُضيف فحص `ensureWarehouseActiveForPosting` داخل `createStockCountSession` فقط (وليس داخل `postApprovedStockCountInternal`).
4. **`app/src/main/java/com/example/data/repository/CommercialRepository.kt`**
   - أُضيف `ensureWarehouseActiveForPosting` في 3 مواضع: `postInvoice` (سطر 827)، `postStockAdjustment` (سطر 1060)، و`transferInventory` (سطرا 1133 و1136).
5. **`app/src/main/java/com/example/ui/viewmodel/InventoryAndGovernanceViewModel.kt`**
   - يعرّض `createWarehouse`, `updateWarehouse`, `setWarehouseActive`, `deleteUnusedWarehouse` على `viewModelScope` ويحدّث `_uiState` (`isBusy`, `statusMessage`, `errorMessage`).
6. **`app/src/main/java/com/example/ui/screens/WarehouseCrudComponents.kt`**
   - يقدّم `WarehousesTabContent`, `WarehouseCard`, `WarehouseEditorDialog`, `WarehouseToggleActiveDialog`, `WarehouseDeleteConfirmDialog`.
7. **`app/src/main/java/com/example/ui/screens/InventoryScreen.kt`**
   - يربط `canManageInventory`, `activeWarehouses`, FAB في التبويب 1، بانر حالة/خطأ، ويستدعي مكونات `WarehouseCrudComponents.kt` و`InventoryAndGovernanceViewModel`.
8. **`app/src/main/java/com/example/ui/screens/InventoryEnrichmentSheets.kt`**
   - صفّى قائمة المستودعات داخل `StockCountWorkflowSheet` إلى `activeWarehouses`.
9. **`app/src/test/java/com/example/Phase1Batch1WarehouseCrudTest.kt`**
   - 9 اختبارات JVM صافية تستدعي `WarehouseManagementRules` مباشرة وتفحص نص `8.json`.

**مسار التنفيذ الفعلي (End-to-End Trace):**
`InventoryScreen` → (`FAB` أو `btn_add_warehouse` / `btn_edit_warehouse_*` / `btn_toggle_warehouse_*` / `btn_delete_warehouse_*`) → `WarehouseEditorDialog` / `WarehouseToggleActiveDialog` / `WarehouseDeleteConfirmDialog` → `InventoryAndGovernanceViewModel.(create|update|setActive|deleteUnused)Warehouse` → `InventoryAndGovernanceRepository.*` (`db.withTransaction`) → `WarehouseManagementRules.*` + `CommercialDao.*` + `GrowthDao.getBranches` + `LedgerDao.insertAuditLog` → Room SQLite (`warehouses`, `audit_logs`, `warehouse_stock`) → إعادة بث تلقائية عبر `CommercialDao.observeWarehouses` إلى `MizanErpViewModel.uiState`.

---

## 2. مراجعة سلامة العمليات (Accounting & Security Invariants)

### 2.1 إنشاء المستودع وتعديل بياناته — `PARTIALLY VERIFIED` / `FAIL` (حالات حدّية)
- **المسار:** `InventoryAndGovernanceRepository.kt:809-891` (`createWarehouse`, `updateWarehouse`).
- **ما يعمل بشكل صحيح نظرياً:** تطبيع الرمز (`trim().uppercase()`)، رفض الفراغات الداخلية وطول `>32`، التحقق من الاسم بالعربية أو الإنجليزية مع fallback، تعيين `allowNegativeStock = false` افتراضياً، وحفظ `isActive = true` عند الإنشاء.
- **المشكلات المكتشفة:**
  1. **`FAIL` — غياب التحقق من وجود `companyId`:** لا يتحقق `createWarehouse` من أن `companyId` غير فارغ وموجود فعلياً في جدول `companies` (`ledgerDao.getCompanyById(companyId)`). بما أن جدول `warehouses` في `8.json` بلا قيد `FOREIGN KEY`، يمكن إدراج مستودع يتيم إذا كان `state.activeCompanyId` فارغاً.
     - *الملف والدالة:* `InventoryAndGovernanceRepository.kt:809-835` (`createWarehouse`).
  2. **`FAIL` — تعديل مستودع مؤرشف أو تعطيل `allowNegativeStock` مع وجود مخزون سالب:** `updateWarehouse` (سطر 851-891) يسمح بتعديل رمز/فرع/سياسة مستودع مؤرشف (`!existing.isActive`)، كما يسمح بتبديل `allowNegativeStock` من `true` إلى `false` دون التحقق مما إذا كان هناك صفوف `warehouse_stock.qtyScaled < 0`.
     - *الملف والدالة:* `InventoryAndGovernanceRepository.kt:851-891` (`updateWarehouse`).

### 2.2 منع تكرار رمز المستودع وحالات التزامن — `PARTIALLY VERIFIED`
- **المسار:** `CommercialDao.kt:60-61` (`getWarehouseByCode`), `CommercialEntities.kt:47` (`Index(value = ["companyId", "code"], unique = true)`), `InventoryAndGovernanceRepository.kt:816-817, 835, 861-862, 877`.
- **التحليل:**
  - داخل العملية المحلية، يعتمد الكود على `db.withTransaction` مع `getWarehouseByCode` (`UPPER(code) = UPPER(:code)`) ثم `insertWarehouse(OnConflictStrategy.ABORT)`.
  - **ثغرات:**
    1. **عدم ترجمة `SQLiteConstraintException`:** في حال حدوث تعارض فهرس فريد في قاعدة البيانات (تزامن عابر أو قيد DB مباشر)، يتسرب استثناء خام `SQLiteConstraintException` بدلاً من `LedgerConstraintException("409_DUPLICATE_CODE", ...)`.
       - *الملف والدالة:* `InventoryAndGovernanceRepository.kt:835` (`createWarehouse`) و`877` (`updateWarehouse`).
    2. **حساسية حالة الأحرف في الفهرس الفريد:** الفهرس `index_warehouses_companyId_code` في `8.json` لا يستخدم `COLLATE NOCASE`؛ فإذا أدخل مسار قديم أو مزامنة رمزاً بأحرف صغيرة (مثل `"wh-01"`)، فلن يمنعه SQLite على مستوى الفهرس ضد `"WH-01"` (يعتمد فقط على استعلام `UPPER(code)` في طبقة التطبيق).
    3. **عدم اختبار التزامن الفعلي:** لا يوجد أي اختبار متزامن (`NOT VERIFIED`).

### 2.3 صحة التحقق من `companyId` و`branchId` — `FAIL`
- **المسار:** `InventoryAndGovernanceRepository.kt:814-822, 857-867`, `WarehouseManagementRules.kt:65-67, 142-160`.
- **المشكلة الحرجة (`FAIL`):**
  - `WarehouseManagementRules.requireManagePermission(actor)` يستدعي `RbacEngine.requirePermission(actor, MizanPermission.INVENTORY_MANAGE)` **دون التحقق من أن `actor.companyId == companyId`!**
  - *الأثر المحتمل:* في تطبيق متعدد المنشآت (`companies`)، يمكن لمستخدم يحمل دور `OWNER` أو `ACCOUNTANT` في منشأة `co-A` تنفيذ عمليات إنشاء/تعديل/أرشفة/حذف على مستودعات منشأة `co-B` إذا مُرِّر `companyId` مختلف على مستوى Repository أو ViewModel أثناء تبديل المنشآت.
- **ملاحظة إيجابية على `branchId`:** فحص `ensureBranchBelongsToCompany` يتحقق من أن الفرع موجود ضمن `growthDao.getBranches(companyId)` ومن أن `resolvedBranch.companyId == companyId` و`resolvedBranch.isActive == true` — لكنه يتحميل كل فروع الشركة (`getBranches`) بدلاً من استعلام واحد بالمعرّف.

### 2.4 تطبيق الصلاحيات على مستوى Repository وليس الواجهة فقط — `PARTIALLY VERIFIED`
- **المسار:**
  - الواجهة: `InventoryScreen.kt:107-109, 134, 383`, `WarehouseCrudComponents.kt:199, 397`.
  - Repository: `InventoryAndGovernanceRepository.kt:814, 857, 899, 935`.
- **النتيجة:** الصلاحية `MizanPermission.INVENTORY_MANAGE` مطبّقة فعلياً داخل Repository قبل أي قراءة أو كتابة في الدوال الأربع، وليست محصورة بالواجهة. ومع ذلك يُصنّف `PARTIALLY VERIFIED` بسبب:
  1. غياب فحص `actor.companyId == companyId` المذكور في 2.3.
  2. عدم التحقق من التنفيذ الفعلي عبر Repository/ViewModel في الاختبارات (تم اختبار `WarehouseManagementRules` فقط).
  3. في `InventoryAndGovernanceRepository.kt` نفسها، باقي دوال المخزون السابقة (`addItemBarcode`, `createStockCountSession`, `submitStockCountForApproval`) لا تزال تستقبل `actorUserId: String` دون فحص `RbacEngine` (ملاحظة خارج نطاق الدفعة 1 لكنها تؤثر على اتساق الوحدة).

### 2.5 أرشفة المستودعات وإعادة تفعيلها، منع أرشفة آخر مستودع نشط، ومنع أرشفة مستودع به مخزون — `PARTIALLY VERIFIED`
- **المسار:** `InventoryAndGovernanceRepository.kt:893-928` (`setWarehouseActive`), `CommercialDao.kt:63-64, 75-76`, `WarehouseManagementRules.kt:162-182`.
- **التحليل:**
  - `countNonZeroStockRowsForWarehouse` يفحص `qtyScaled != 0` (وهذا يلتقط المخزون الموجب **والسالب** معاً — جيد!).
  - `countActiveWarehouses` يمنع أرشفة آخر مستودع نشط (`activeWarehousesCount <= 1` → `LAST_ACTIVE_WAREHOUSE`).
  - `reactivate` (`isActive = true`) يسمح بإعادة التفعيل بسلاسة دون مساس بالبيانات التاريخية.
  - **نقطة ضعف:** لم يُتحقق مما إذا كانت هناك **جلسات جرد فعلي مفتوحة (`counting` / `pending_approval`)** على المستودع قبل أرشفته! إذا أُرشف مستودع رصيده `0` وعليه جلسة جرد `pending_approval`، ثم اعتُمدت الجلسة لاحقاً، فستُرحِّل حركات ومخزوناً على مستودع مؤرشف (انظر البند 3.1 أدناه).

### 2.6 منع الحذف النهائي عند وجود أي ارتباط تاريخي — `FAIL`
- **المسار:** `InventoryAndGovernanceRepository.kt:796-807, 930-959` (`getWarehouseUsageSummary`, `deleteUnusedWarehouse`), `CommercialDao.kt:75-91`.
- **المشكلة الحرجة (`FAIL`):**
  - بفحص مخطط قاعدة البيانات الفعلي `8.json`، توجد **7 جداول** تحتوي على عمود مرجعي للمستودع (`warehouseId` / `targetWarehouseId`):
    1. `warehouse_stock` — مفحوص (`countNonZeroStockRowsForWarehouse` + `deleteZeroStockRowsForWarehouse`).
    2. `fifo_layers` — مفحوص (`countFifoLayersForWarehouse`).
    3. `stock_movements` — مفحوص (`countStockMovementsForWarehouse` على `warehouseId` و`targetWarehouseId`).
    4. `invoice_lines` — مفحوص (`countInvoiceLinesForWarehouse`).
    5. `stock_count_sessions` — مفحوص (`countStockCountSessionsForWarehouse`).
    6. **`trade_order_lines` (`warehouseId`) — غير مفحوص إطلاقاً!**
    7. **`recurring_invoice_templates` (`warehouseId`) — غير مفحوص إطلاقاً!**
  - **الأثر المحتمل:** يمكن حذف مستودع نهائياً بينما لا تزال عروض أسعار أو أوامر بيع/شراء أو سندات استلام (`trade_order_lines`) أو قوالب فواتير دورية (`recurring_invoice_templates`) تشير إليه، مما يخلّف مراجع يتيمة تسبب فشل التحويل لفاتورة (`23503 Warehouse not found`) لاحقاً.

### 2.7 سلامة `AuditLog` وذرية المعاملات — `PARTIALLY VERIFIED`
- **المسار:** `InventoryAndGovernanceRepository.kt:813-959` (`db.withTransaction`).
- **عند النجاح:** كل من `createWarehouse`, `updateWarehouse`, `setWarehouseActive`, `deleteUnusedWarehouse` يدرج سجل `AuditLogEntity` داخل نفس `db.withTransaction` (إجراءات: `create_warehouse`, `update_warehouse`, `archive_warehouse`, `reactivate_warehouse`, `delete_warehouse`).
- **عند الفشل:** لأن الإدراج يتم بعد جميع عمليات التحقق وداخل `db.withTransaction`، فإن أي استثناء يؤدي لتراجع كامل للمعاملة ولا يُكتب سجل تدقيق وهمي.
- **ملاحظات نقص:**
  1. محاولات التعديل/الحذف المرفوضة أمنياً (`403_RBAC`) لا تُسجَّل في `audit_logs` (إن كان مطلوباً تدقيق محاولات الوصول غير المصرح بها).
  2. إذا كانت العملية no-op في `setWarehouseActive` (`existing.isActive == isActive`، سطر 902)، تعود دون خطأ ودون كتابة `AuditLog` (سلوك مقبول).
  3. الذرية الفعلية وتراجع SQLite **غير مختبرين فعلياً** حتى الدفعة 6 (`NOT VERIFIED`).

### 2.8 منع جميع مسارات الترحيل من استخدام مستودع مؤرشف — `FAIL`
انظر التفصيل الكامل في القسم 3 أدناه؛ تم رصد **تجاوزات فعلية** في مسار ترحيل الجرد الفعلي المعتمد ومسار الاستيراد الجماعي.

---

## 3. مراجعة التكامل مع الوحدات الأخرى (فحص كل موضع يستخدم `warehouseId`)

| الوحدة / المسار | الملف والدالة | هل تمنع المستودع المؤرشف؟ | الحالة | التفصيل والأثر المحتمل |
|---|---|---|---|---|
| **فواتير البيع والشراء والمرتجعات (`postInvoice`)** | `CommercialRepository.kt:820-944` (`postInvoice`) | نعم (عند وجود `itemId` و`warehouseId`) | **PARTIALLY VERIFIED** | السطر 827 يستدعي `ensureWarehouseActiveForPosting` قبل جميع أنواع الفواتير (`PURCHASE`, `SALES`, `SALES_RETURN`, `PURCHASE_RETURN`, `QUOTE`). **ملاحظة:** إذا كان `itemId == null` (سطر خدمي) ومُرِّر `warehouseId` مؤرشف (كما يفعل `AiInvoiceScannerSheet.kt:398-399`) يتجاوزه السطر 822، وإذا كان `warehouseId == null` يتجاوزه السطر 823 دون صرف مخزون (سلوك قائم سابقاً). |
| **مسودات الفواتير (`saveInvoiceDraft`)** | `CommercialRepository.kt:157-210` (`saveInvoiceDraft`) | **لا** | **FAIL** | يحفظ `l.warehouseId` كما هو دون التحقق من وجوده أو نشاطه؛ يكتشف المستخدم الخطأ متأخراً فقط عند الترحيل. |
| **نقاط البيع (`POS`)** | `PosAndTradeRepository.kt:121-200` (`checkoutPosSale`) + `PosScreen.kt:97` | نعم عند الترحيل (يمر عبر `postInvoice`)، لكن الواجهة لا تصفّي صراحةً | **PARTIALLY VERIFIED** | `checkoutPosSale` يمر عبر `commercialRepository.postInvoice` (محمي). لكن `PosScreen.kt:97` يستخدم `state.commercial.warehouses.firstOrNull()?.id` دون `.filter { it.isActive }`، معتمداً ضمنياً فقط على ترتيب DAO. |
| **عروض الأسعار وأوامر البيع/الشراء (`Trade Orders`)** | `PosAndTradeRepository.kt:352-408` (`createTradeOrder`), `452-520` (`convertTradeOrderToInvoice`), `CommercialScreen.kt:869` | عند التحويل لفاتورة فقط؛ غير محمي عند الإنشاء ولا في الواجهة | **FAIL** | `createTradeOrder` و`NewTradeOrderDialog` لا يمنعان اختيار أو حفظ مستودع مؤرشف، وعند التحويل لاحقاً عبر `postInvoice` سيفشل التحويل. كما أن `deleteUnusedWarehouse` لا يفحص `trade_order_lines`. |
| **الفواتير الدورية (`Recurring Invoices`)** | `BranchAndRecurringRepository.kt:75-168` (`createRecurringTemplate`, `executeRecurringTemplateNow`), `MizanErpViewModel.kt:574` | عند التنفيذ فقط (يمر عبر `postInvoice` إذا `itemId != null`) | **FAIL** | `createRecurringTemplate` لا يتحقق من نشاط `warehouseId`، و`MizanErpViewModel.kt:574` لا يصفّي `isActive`، و`deleteUnusedWarehouse` لا يفحص `recurring_invoice_templates`. |
| **التسويات المخزنية (`postStockAdjustment`)** | `CommercialRepository.kt:1040-1112` + `InventoryScreen.kt:755` | نعم في Repository والواجهة | **PARTIALLY VERIFIED** | السطر 1060 يحظر المستودع المؤرشف و`StockAdjustmentDialog` يصفّي `isActive`. غير مختبر ضد Room. |
| **التحويلات بين المستودعات (`transferInventory`)** | `CommercialRepository.kt:1114-1161` + `InventoryScreen.kt:832` | نعم في Repository (المصدر والوجهة) والواجهة | **PARTIALLY VERIFIED** | السطران 1133 و1136 يحظران المصدر والوجهة المؤرشفين، و`btn_transfer_stock` يتحقق من `activeWarehouses.size >= 2`. غير مختبر ضد Room. |
| **طبقات FIFO (`fifo_layers`)** | `CommercialRepository.kt:1797-1878`, `InventoryAndGovernanceRepository.kt:534-565` | محمي في `CommercialRepository`؛ **مكشوف في `postApprovedStockCountInternal`** | **FAIL** | ترحيل الجرد الفعلي المعتمد (`postApprovedStockCountInternal:534-565`) ينشئ/يستهلك طبقات FIFO على `session.warehouseId` دون التحقق من نشاط المستودع! |
| **الجرد الفعلي (`Physical Stock Count`)** | `InventoryAndGovernanceRepository.kt:271-350` (`createStockCountSession`), `391-658` (`submitStockCountForApproval`, `postApprovedStockCountInternal`) | **فجوة حرجة (تجاوز تام عند الاعتماد والترحيل!)** | **FAIL** | `createStockCountSession` (سطر 282) يفحص `ensureWarehouseActiveForPosting`، **لكن `submitStockCountForApproval` و`postApprovedStockCountInternal` لا يفحصان `warehouse.isActive` مطلقاً!** إذا فُتحت جلسة جرد ثم أُرشف المستودع قبل الاعتماد، سيقوم الاعتماد بترحيل `warehouse_stock` و`fifo_layers` و`stock_movements` وقيد GL على مستودع مؤرشف! |
| **الاستيراد الجماعي للأصناف (`Excel/CSV Import`)** | `ImportStagingRepository.kt:249-330` (`commitItemsImport`) | **لا يتحقق من `isActive`** | **FAIL** | السطر 266 يلتقط `commercialDao.getWarehouses(companyId).firstOrNull()?.id` دون فحص `isActive` ويدرج رصيداً افتتاحياً مباشرة في `warehouse_stock` (سطر 320) دون فحص نشاط المستودع ودون إنشاء `StockMovementEntity`. |
| **شاشات الفواتير التجارية وماسح AI** | `CommercialInvoiceEditorSheet.kt:110`, `CommercialScreen.kt:983`, `AiInvoiceScannerSheet.kt:399` | **الواجهات لا تصفّي المستودعات المؤرشفة** | **FAIL** | المستخدم يرى المستودعات المؤرشفة في قوائم إنشاء الفاتورة وعرض السعر، ويختارها ثم يصطدم بخطأ عند الترحيل فقط. |
| **التقارير المالية والمخزنية (`ReportSqlDao` / `ReportsScreen`)** | `ReportSqlDao.kt`, `InventoryScreen.kt:113, 286, 370` | تقرأ كل المستودعات بالاسم (بما فيها المؤرشفة) | **PASS** | حركات المخزون القديمة وسطور الأصناف تظل تعرض اسم المستودع المؤرشف من `warehouseMap` دون تحطم أو اختفاء البيانات التاريخية. |

---

## 4. مراجعة الاختبارات (`Phase1Batch1WarehouseCrudTest.kt`)

### تقييم الاختبارات التسعة الحالية — `FAIL` (من ناحية إثبات السلامة الفعلية للتنفيذ)
بفحص كل اختبار داخل `app/src/test/java/com/example/Phase1Batch1WarehouseCrudTest.kt` (329 سطراً):
- **الاختبارات 1–8:** جميعها اختبارات دوال صافية (`Pure Unit Tests`) تستدعي `WarehouseManagementRules.*` مباشرة ببيانات `data class` مُنشأة في الذاكرة. هي مفيدة للتحقق من منطق الصياغة والشروط الرياضية، **لكنها لا تشغّل سطراً واحداً من `InventoryAndGovernanceRepository` أو `CommercialRepository` أو `CommercialDao` أو `InventoryAndGovernanceViewModel` أو `Room/SQLite`!**
- **الاختبار 9 (`roomSchemaV8_remainsUnchangedForBatch1`):** فحص نصي لملف `8.json` (`contains`).

### جدول الاختبارات الناقصة (بصراحة تامة)

| الاختبار المطلوب | الحالة الحالية | السبب / الأثر |
|---|---|---|
| اختبار معاملات Room الفعلية (`create/update/archive/delete`) | **NOT VERIFIED** | لم يُبنَ `MizanDatabase` في الذاكرة ولم تُستدعَ دوال Repository مطلقاً. |
| اختبار SQLite (الفهرس الفريد، `UPPER(code)`, `ORDER BY isActive DESC`, Rollback) | **NOT VERIFIED** | لم يُشغّل محرك SQLite فعلياً (مؤجل للدفعة 6 مع Robolectric). |
| اختبار العمليات المتزامنة (توازي إنشاء نفس الكود أو أرشفة آخر مستودعين) | **NOT VERIFIED** | لا يوجد أي اختبار تزامن (`async`/`coroutineScope` مع Room). |
| اختبار صلاحيات المستخدم غير المخوّل عبر Repository/ViewModel + عبر شركتين (`co-A` vs `co-B`) | **FAIL / NOT VERIFIED** | تم اختبار `WarehouseManagementRules.requireManagePermission` فقط دون Repository ودون اختبار `actor.companyId != companyId` (الذي سيفشل حالياً لعدم وجود الفحص!). |
| اختبار منع الحذف مع وجود سجلات تاريخية حقيقية في SQLite (بما يشمل `trade_order_lines` و`recurring_invoice_templates`) | **FAIL / NOT VERIFIED** | تم اختبار `WarehouseUsageSummary` ببيانات اصطناعية فقط؛ لا يوجد اختبار SQLite، كما أن الجدولين المذكورين غير مفحوصين أصلاً في الكود! |
| اختبار عدم تأثير الأرشفة على المستندات السابقة مع منع المستندات الجديدة | **NOT VERIFIED** | لا يوجد اختبار يرحّل فاتورة ثم يصفّر المخزون ويؤرشف المستودع ثم يتحقق من سلامة الفاتورة السابقة ورفض الفاتورة الجديدة. |
| اختبار Regression لوظائف المخزون القديمة ضد Room | **NOT VERIFIED** | الاختبارات الـ 62 السابقة ناجحة كـ JVM Unit Tests (`PASS`)، لكنها هي الأخرى لا تشغّل Room/SQLite؛ وبالتالي لم يُتحقق من عدم تراجع `postInvoice`/`postStockAdjustment`/`transferInventory`/`createStockCountSession` فعلياً ضد قاعدة البيانات. |

---

## 5. مراجعة واجهة المستخدم (`InventoryScreen.kt` + `WarehouseCrudComponents.kt`)

| معيار مراجعة الواجهة | الحالة | الأدلة التفصيلية من الكود |
|---|---|---|
| **إخفاء/تعطيل الأزرار دون الصلاحية المطلوبة (`INVENTORY_MANAGE`)** | **PASS (Static)** | `InventoryScreen.kt:107-109` يحسب `canManageInventory = RbacEngine.hasPermission(state.activeUser, MizanPermission.INVENTORY_MANAGE)`. عند `false` لا يظهر `fab_new_warehouse` (سطر 134)، ولا `btn_add_warehouse` (`WarehouseCrudComponents.kt:199`)، ولا أزرار التعديل/الأرشفة/الحذف (`WarehouseCrudComponents.kt:397`). |
| **وضوح حالات التحميل والأخطاء والنجاح** | **FAIL** | **خطأ UX مؤكد:** في `InventoryScreen.kt:162-191` يُعرض شريط الخطأ `inventory_gov_error_banner` داخل جسم الشاشة الرئيسية، بينما نوافذ `WarehouseEditorDialog` و`WarehouseToggleActiveDialog` و`WarehouseDeleteConfirmDialog` (سطور 583–657) تبقى **مفتوحة فوق الشاشة** عند فشل العملية لأن `onDone()` لا يُستدعى إلا عند `.onSuccess` (`InventoryAndGovernanceViewModel.kt:339, 364, 389, 414`). بالتالي عند حدوث خطأ مثل `409_DUPLICATE_CODE` أو `WAREHOUSE_HAS_STOCK` أو `LAST_ACTIVE_WAREHOUSE` أو `WAREHOUSE_IN_USE`، **لا يرى المستخدم رسالة الخطأ إطلاقاً ما دامت النافذة مفتوحة!** كما لا يوجد مؤشر تحميل (`CircularProgressIndicator`) داخل النوافذ أثناء `isBusy == true` (ولا تمرَّر `isBusy` أصلاً إلى نافذتَي الأرشفة والحذف، ما يسمح بنقرات مكررة قبل اكتمال المعاملة). |
| **عدم فقد البيانات عند تدوير الشاشة أو إعادة إنشاء ViewModel** | **FAIL** | `AndroidManifest.xml:35-43` لا يعرّف `android:configChanges` على `MainActivity`. وفي `InventoryScreen.kt:91, 101-104` و`WarehouseCrudComponents.kt:89, 466-474` استُخدم `remember` بدلاً من `rememberSaveable` لـ `selectedTab` و`filter` و`showWarehouseEditor` و`editingWarehouse` وجميع حقول الإدخال (`code`, `nameAr`, `nameEn`, `location`, `selectedBranchId`, `allowNegativeStock`). تدوير الشاشة يغلق النافذة، يمسح جميع البيانات المدخلة، ويعيد المستخدم للتبويب 0! |
| **اقتراح رمز المستودع الجديد عند وجود حذف سابق** | **FAIL (Minor)** | `WarehouseCrudComponents.kt:467`: `"WH-${(existingWarehousesCount + 1)...}"` قد يقترح رمزاً مستخدماً مسبقاً إذا حُذف مستودع أقدم (مثلاً وجود `WH-01` و`WH-03` يجعل `count = 2` فيقترح `WH-03` المكرر!). |
| **دعم العربية وRTL والأرقام المجدولة** | **PASS (Static)** | `AndroidManifest.xml:26` (`supportsRtl="true"`)، `Theme.kt:20` (`LocalLayoutDirection`)، استخدام الاتجاهات المنطقية (`start`/`end`)، نصوص ثنائية اللغة عبر `strings.pick(...)`، وأرقام الكميات بـ `MizanMonoNumericStyle`. (ملاحظة: غير مُعايَن بصرياً على محاكي لأن المحاكي غير متاح للوكيل.) |
| **عدم تأثر شاشات التحويل والجرد والتسوية** | **PARTIALLY VERIFIED** | `StockAdjustmentDialog`, `StockTransferDialog` (`InventoryScreen.kt:755, 832`) و`StockCountWorkflowSheet` (`InventoryEnrichmentSheets.kt:312`) تمت تصفيتها إلى `activeWarehouses` بنجاح. **لكن** نوافذ الفواتير وعروض الأسعار في `CommercialInvoiceEditorSheet.kt:110` و`CommercialScreen.kt:869, 983` لا تزال تعرض المستودعات المؤرشفة! |

---

## 6. فحص سلامة المشروع (إعادة التحقق المستقلة)

تم تشغيل فحص مستقل مباشر على ملفات المشروع والاختبارات:

| عنصر الفحص | القيمة الفعلية المقاسة | الحالة |
|---|---|---|
| **Room `@Database(version)` في `MizanDatabase.kt`** | `8` | **PASS** |
| **Room Schema Version في `8.json`** | `8` | **PASS** |
| **Room `identityHash` في `8.json`** | `a1d6dc6388c58bf16c170de1c4e3c6c3` | **PASS** |
| **بصمة SHA-256 لملف `8.json`** | `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` (مطابق لما قبل الدفعة 1) | **PASS** |
| **عدد الجداول في `8.json`** | `63` جدولاً | **PASS** |
| **عدد المشغلات (Triggers) في `MizanDatabase.kt`** | `13` مشغلاً (`trg_journal_entries_no_update` ... `trg_fiscal_periods_no_unlock_locked`) | **PASS** |
| **اختبارات JVM (`./gradlew :app:testDebugUnitTest --rerun-tasks --console=plain`)** | `BUILD SUCCESSFUL` — **71 / 71 ناجح** (`0` فشل، `0` أخطاء، `0` متخطى) | **PASS** |
| **بصمة `docs/baseline/BASELINE_SHA256.json`** | `7c3f67b4c021bc179ae52ffab8d73fe7aa3e89ba5b17b37b7a43d8b14aec82f0` (مطابق 100%) | **PASS** |
| **بصمة `docs/baseline/PHASE0_BASELINE_REPORT.md`** | `9dee9a88c23ac0dadf46c2e6e371a591f5a11d44b7427726caeb12b3a48bb5d9` (مطابق 100%) | **PASS** |
| **بصمات الملفات المصدرية التسعة بعد الدفعة 1** | **9 / 9 ملفات Kotlin** مطابقة تماماً لبصماتها في `docs/phase1/BATCH1_POST_SHA256.json` | **PASS** |
| **ملاحظة مخرجات البناء المؤقتة في `BATCH1_POST_SHA256.json`** | ملف `.env` (1 بايت) أزالته منصة البناء تلقائياً ولم يعد موجوداً، وتغيّرت بصمة `.build-outputs/app-debug.apk` عند تشغيل Gradle؛ يُنصح باستثناء `.build-outputs/` و`.env` في لقطات SHA-256 القادمة حتى تقتصر المقارنة على ملفات المشروع الفعلية. | **PARTIALLY VERIFIED** |

---

## 7. الخلاصة والتوصية النهائية قبل قرار المالك

**هل الدفعة الأولى سليمة فعلياً وجاهزة للاعتماد والانتقال للدفعة الثانية؟**
**لا (`FAIL`).** التطبيق يترجم بنجاح واختبارات JVM الـ 71 تنجح، والهيكل الأساسي (فصل ViewModel، ثبات Room v8، سلامة المرحلة 0، وجود القواعد الصافية) سليم كبداية، **لكن توجد 6 فجوات حقيقية ومثبتة بالأدلة يجب إغلاقها قبل اعتماد الدفعة 1**:

1. **إغلاق فجوة عزل المنشأة (`companyId`):** فرض `actor.companyId == companyId` والتحقق من وجود الشركة في `companies` داخل جميع دوال Warehouse CRUD في `InventoryAndGovernanceRepository`.
2. **إغلاق فجوة الحذف النهائي:** فحص `trade_order_lines` و`recurring_invoice_templates` في `CommercialDao` و`WarehouseUsageSummary` قبل السماح بأي حذف نهائي.
3. **إغلاق فجوات تجاوز الأرشفة في الوحدات الأخرى:**
   - فرض `ensureWarehouseActiveForPosting` داخل `postApprovedStockCountInternal` و`submitStockCountForApproval` (ومنع أرشفة مستودع لديه جلسة جرد مفتوحة).
   - فحص `isActive` داخل `ImportStagingRepository.commitItemsImport` و`saveInvoiceDraft` و`createTradeOrder` و`createRecurringTemplate`.
   - تصفية المستودعات النشطة في قوائم `CommercialInvoiceEditorSheet`, `CommercialScreen`, `PosScreen`, `AiInvoiceScannerSheet`, `MizanErpViewModel.createRecurringTemplate`.
4. **معالجة `SQLiteConstraintException` وتعديل المستودع المؤرشف / `allowNegativeStock`:** ترجمة تعارض الفهرس الفريد إلى `409_DUPLICATE_CODE`، ومنع تعطيل `allowNegativeStock` إذا كان بالمستودع رصيد سالب.
5. **إصلاح تجربة المستخدم (`UX`) في النوافذ الحوارية وتدوير الشاشة:**
   - عرض `errorMessage` ومؤشر `isBusy` **داخل** نوافذ `WarehouseEditorDialog` و`WarehouseToggleActiveDialog` و`WarehouseDeleteConfirmDialog` (أو إغلاق نافذة التأكيد عند الفشل ليظهر البانر فوراً).
   - استبدال `remember` بـ `rememberSaveable` لتبويب الشاشة والفلاتر وحقول نموذج المستودع، وتوليد رمز مقترح غير متصادم مع الرموز القائمة.
6. **توسيع الاختبارات الفعلية:** إضافة اختبارات Repository/Room/SQLite حقيقية (إما الآن كـ Batch 1 Hardening أو بتقديم إعداد Robolectric المخطط للدفعة 6 لتغطية كل دفعة فعلياً فور تنفيذها).

> **توقف التنفيذ:** لم يُعدَّل أي ملف كود أو اختبار أو خط أساس خلال هذه المراجعة؛ الملف الوحيد الذي أُنشئ هو هذا التقرير (`docs/phase1/BATCH1_INDEPENDENT_REVIEW.md`). بانتظار قرارك: إما تنفيذ **حزمة تصحيح الدفعة 1 (Batch 1 Hardening)** أولاً قبل الدفعة 2، أو توجيه آخر تحدده.
