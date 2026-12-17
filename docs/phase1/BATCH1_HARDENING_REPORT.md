# تقرير تحصين والتحقق النهائي — المرحلة 1 / الدفعة 1 (`MIZAN ERP — Batch 1 Final Hardening & Verification`)

- **التاريخ (UTC):** `2026-12-11`
- **النطاق:** إغلاق جميع العيوب الستة المرصودة في تقرير المراجعة المستقلة (`docs/phase1/BATCH1_INDEPENDENT_REVIEW.md`) + إصلاح خطأ إنتاجي فعلي اكتشفته اختبارات Room/SQLite التكاملية في حساب فروق الجرد (`resolveInventoryVarianceAccountId`)، دون أي توسع نحو الدفعة 2 (الصناديق والبنوك).
- **الحكم الإجمالي:** **`READY FOR INDEPENDENT RE-REVIEW`** (مغلق بالكامل على مستوى الكود والبناء واختبارات JVM واختبارات Room/SQLite + 13 Triggers + التزامن + أمان تعدد المنشآت + اختبارات واجهة Jetpack Compose عبر Robolectric؛ مع التصريح الصريح بأن **`DEVICE VERIFIED = NOT VERIFIED`** لعدم توفر محاكي أو جهاز فعلي/ADB داخل بيئة الحاوية السحابية).

---

## 1. ملخص التصنيف الصريح لحالة التحقق (Strict Verification Taxonomy)

| مستوى التحقق | الحالة الصريحة | الأدلة الفعلية المقاسة |
|---|---|---|
| **`CODE PRESENT`** | **VERIFIED** | جميع تعديلات التحصين موجودة فعلياً على القرص (16 ملفاً معدّلاً + 5 ملفات مصدرية واختبارية مضافة منذ خط الأساس؛ `0` ملفات محذوفة). |
| **`BUILD VERIFIED`** | **VERIFIED** | أداة `compile_applet` نجحت بعد آخر تعديل (`Build succeeded - the applet is compiled`)، مع تحقق Room KSP من جميع الاستعلامات الجديدة دون تعديل مخطط Room v8. |
| **`TEST VERIFIED`** | **VERIFIED** | `./gradlew :app:testDebugUnitTest --rerun-tasks --console=plain` — **12 حزمة اختبار، 87 / 87 اختباراً ناجحاً** (`0` فشل، `0` أخطاء، `0` متخطى، زمن تنفيذي `29.587s`). |
| **`INTEGRATION VERIFIED`** | **VERIFIED** | تشغيل قاعدة `MizanDatabase` الفعلية في الذاكرة (Room + SQLite + `13` Trigger) عبر Robolectric API 36 (`Phase1Batch1WarehouseRoomIntegrationTest`: **8/8 PASS**) وواجهة Jetpack Compose الفعلية مع Room + ViewModel (`Phase1Batch1WarehouseUiRobolectricTest`: **4/4 PASS**). |
| **`SECURITY VERIFIED`** | **VERIFIED (Local DB/Repository/UI)** | إثبات عزل `companyId`، رفض تزوير الدور أو المستخدم المُزال/المُعطَّل عبر إعادة التحقق الحي من جدول `company_members` داخل المعاملة، ومنع التلاعب العابر للفروع والمستودعات، وإخفاء جميع عناصر التعديل عن دور `VIEWER`. *(ملاحظة: قواعد Cloud Firestore خارج نطاق الدفعة 1 ولم تُمس.)* |
| **`DEVICE VERIFIED`** | **`NOT VERIFIED`** | لا يوجد جهاز Android فعلي ولا Android Emulator ولا ADB داخل بيئة التنفيذ السحابية؛ التحقق التفاعلي للواجهة جرى عبر Robolectric + Jetpack Compose UI Test على JVM. |
| **خط الأساس ومخطط Room v8** | **VERIFIED (UNCHANGED)** | `BASELINE_SHA256.json` و`PHASE0_BASELINE_REPORT.md` و`8.json` (`version=8`, `63` جدولاً، `identityHash=a1d6dc6388c58bf16c170de1c4e3c6c3`) و`13` Trigger مطابقة بالبت دون أي تغيير. |

---

## 2. مصفوفة إغلاق عيوب المراجعة المستقلة (Defect-by-Defect Closure Matrix)

| # | العيب المرصود في `BATCH1_INDEPENDENT_REVIEW.md` | المعالجة المنفّذة (الملفات والدوال الدقيقة) | الاختبارات المُثبتة فعلياً | الحالة |
|---|---|---|---|---|
| **D1** | **ثغرة عزل المنشأة (`companyId`) وغياب التحقق من وجود الشركة وعضوية المستخدم الحية** | - `WarehouseManagementRules.ensureCompanyExists` و`requireAuthorizedMember` للتحقق من وجود الشركة، وتطابق `actor.companyId == targetCompanyId`، وجلب العضوية الحية من قاعدة البيانات (`persistedMember`) مع التحقق من `isActive` وصلاحية `MizanPermission.INVENTORY_MANAGE`.<br>- `InventoryAndGovernanceRepository.requireAuthorizedWarehouseActor` مستدعاة داخل `db.withTransaction` في `createWarehouse`, `updateWarehouse`, `setWarehouseActive`, `deleteUnusedWarehouse`. | - `requireAuthorizedMember_enforcesTenantLiveMembershipAndRole`<br>- `multiTenantIsolation_blocksCrossCompanyActorBranchAndWarehouseTampering`<br>- `liveDbMembership_rejectsForgedRoleDemotedOrDeactivatedActor` | **CODE PRESENT / BUILD VERIFIED / TEST VERIFIED / INTEGRATION VERIFIED / SECURITY VERIFIED** |
| **D2** | **ثغرة الحذف النهائي (فحص 5 جداول فقط وإغفال `trade_order_lines` و`recurring_invoice_templates`)** | - إضافة استعلامات `@Query` إضافية في `CommercialDao.kt` (`countTradeOrderLinesForWarehouse`, `countRecurringTemplatesForWarehouse`, `countNegativeStockRowsForWarehouse` + 4 استعلامات للمستندات المفتوحة).<br>- توسيع `WarehouseUsageSummary` في `WarehouseManagementRules.kt` لتغطية جميع **الجداول المرجعية السبعة** (`warehouse_stock`, `stock_movements`, `fifo_layers`, `invoice_lines`, `stock_count_sessions`, `trade_order_lines`, `recurring_invoice_templates`) + 4 عدّادات للمستندات قيد التشغيل (`openStockCountSessionsCount`, `openDraftInvoicesCount`, `openTradeOrdersCount`, `activeRecurringTemplatesCount`).<br>- تعبئة جميع الـ 12 عدّاداً في `InventoryAndGovernanceRepository.getWarehouseUsageSummary` ومنع الأرشفة بـ `WAREHOUSE_HAS_PENDING_OPERATIONS` عند وجود عمليات مفتوحة. | - `deleteAndArchiveInvariants_coverAllSevenTablesAndPendingOperations`<br>- `deleteUnusedWarehouse_succeedsWhenEmptyAndBlockedAcrossAllSevenReferencingTables`<br>- `concurrentDeleteVsStockAdjustment_neverLeavesOrphanedStockOrMovements` | **CODE PRESENT / BUILD VERIFIED / TEST VERIFIED / INTEGRATION VERIFIED** |
| **D3** | **ثغرات تجاوز المستودع المؤرشف في الوحدات الأخرى وقوائم الواجهة** | - **الجرد الفعلي:** فرض `ensureWarehouseActiveForPosting` في `submitStockCountForApproval` و`postApprovedStockCountInternal` قبل أي تعديل للمخزون أو FIFO أو القيد المحاسبي.<br>- **الفواتير:** فرض `ensureWarehouseActiveForPosting` لكل `warehouseId != null` في `CommercialRepository.saveInvoiceDraft` و`postInvoice` (بما فيها السطور الخدمية التي تحمل `warehouseId`).<br>- **الاستيراد الجماعي:** إضافة معامل اختياري `targetWarehouseId: String? = null` في `ImportStagingRepository.commitItemsImport` والتحقق داخل `db.withTransaction` من وجود مستودع نشط (وتراجع كامل عند غيابه أو أرشفته عند وجود `openingQtyScaled > 0L`).<br>- **أوامر التجارة:** فرض `ensureWarehouseActiveForPosting` في `PosAndTradeRepository.createTradeOrder`.<br>- **الفواتير الدورية:** تضمين `BranchAndRecurringRepository.createRecurringTemplate` داخل `db.withTransaction` مع فحص نشاط المستودع + فرضه في `executeRecurringTemplateNow`.<br>- **تصفية الواجهات إلى المستودعات النشطة فقط (مع الإبقاء على عرض أسماء المؤرشفة في السجلات التاريخية):** `CommercialInvoiceEditorSheet.kt:110`, `CommercialScreen.kt:869,983`, `PosScreen.kt:97`, `AiInvoiceScannerSheet.kt:399`, `MizanErpViewModel.kt:574`. | - `archivedWarehouse_blockedAcrossAllPostingModulesAndStockCountPostingIsAtomic`<br>- `endToEndWarehouseLifecycle_verifiesFifoStockBalancedGlAndAppendOnlyTriggers` | **CODE PRESENT / BUILD VERIFIED / TEST VERIFIED / INTEGRATION VERIFIED** |
| **D4** | **تسرب `SQLiteConstraintException` + تعديل مستودع مؤرشف + تعطيل `allowNegativeStock` مع وجود رصيد سالب** | - التقاط `SQLiteConstraintException` حول `insertWarehouse` و`updateWarehouse` وترجمته حصراً إلى `LedgerConstraintException("409_DUPLICATE_CODE", ...)`.<br>- إضافة `WarehouseManagementRules.ensureCanUpdateWarehouse`: يمنع تعديل مستودع مؤرشف (`WAREHOUSE_ARCHIVED_EDIT_FORBIDDEN`) ويمنع تعطيل `allowNegativeStock` إذا وجد أي صف رصيد سالب في `warehouse_stock` (`WAREHOUSE_HAS_NEGATIVE_STOCK`). | - `updatePolicy_blocksEditingArchivedWarehouseAndDisablingNegativeStockWhenNegativeExists`<br>- `updatePolicy_enforcesArchivedReadOnlyAndNegativeStockGuard`<br>- `concurrentDuplicateWarehouseCreation_exactlyOneSucceedsAndOtherMapsTo409` | **CODE PRESENT / BUILD VERIFIED / TEST VERIFIED / INTEGRATION VERIFIED** |
| **D5** | **عيوب تجربة المستخدم (اختفاء الأخطاء خلف النوافذ الحوارية، غياب مؤشر التحميل والقفل، فقد الحالة عند التدوير، تصادم اقتراح الرمز)** | - إضافة `DialogInlineErrorBanner` (`testTag("dialog_warehouse_error")`) **داخل** النوافذ الثلاث (`WarehouseEditorDialog`, `WarehouseToggleActiveDialog`, `WarehouseDeleteConfirmDialog`).<br>- إضافة مؤشر `CircularProgressIndicator` (`testTag("warehouse_dialog_loading")`) وحماية ضد الإرسال المزدوج عبر `AtomicBoolean` (`warehouseOpInFlight`) في `InventoryAndGovernanceViewModel` + تعطيل الأزرار ومنع إغلاق النافذة أثناء `isBusy` + تعطيل زر التعديل في `WarehouseCard` للمستودع المؤرشف.<br>- تحويل حالة التبويب والفلتر ومعرّفات النوافذ المفتوحة وحقول النموذج إلى `rememberSaveable` في `InventoryScreen.kt` و`WarehouseCrudComponents.kt`.<br>- إضافة `WarehouseManagementRules.suggestNextCode(existingCodes)` لتوليد أدنى تسلسل غير متصادم (`WH-01`, `WH-02`, ...).<br>- إضافة `formatWarehouseError` في `InventoryAndGovernanceViewModel` لترجمة رموز القيود لرسائل عربية/إنجليزية واضحة. | - `suggestNextCode_findsLowestUnusedSequenceWithoutCollisions`<br>- `viewerRole_hidesAllWarehouseMutationControls`<br>- `createWarehouse_persistsInRoomAndDuplicateCodeShowsErrorInsideOpenDialog`<br>- `archiveLastActiveWarehouse_showsErrorInsideConfirmationDialog`<br>- `activityRecreation_preservesSelectedTabOpenDialogAndTypedWarehouseDraft` | **CODE PRESENT / BUILD VERIFIED / TEST VERIFIED / INTEGRATION VERIFIED** *(المعاينة البصرية على جهاز حقيقي: `DEVICE VERIFIED = NOT VERIFIED`)* |
| **D6** | **تغطية الاختبارات الحقيقية (0% Room/SQLite/Triggers/Concurrency/UI سابقاً)** | - تفعيل بنية Robolectric + Compose UI Test + Coroutines Test في `gradle/libs.versions.toml` و`app/build.gradle.kts` (اعتماديات اختبارية `testImplementation` فقط دون تعديل `signingConfigs` أو إصدارات SDK).<br>- توسيع `Phase1Batch1WarehouseCrudTest.kt` إلى **13** اختباراً.<br>- إنشاء `Phase1Batch1WarehouseRoomIntegrationTest.kt` (**8** اختبارات Room/SQLite/Triggers/Concurrency/E2E حقيقية).<br>- إنشاء `Phase1Batch1WarehouseUiRobolectricTest.kt` (**4** اختبارات Compose UI + Room + ViewModel + `StateRestorationTester` حقيقية). | **25 اختباراً خاصاً بالدفعة 1** (13 + 8 + 4) + **62 اختباراً قائماً** = **87 / 87 PASS** | **BUILD VERIFIED / TEST VERIFIED / INTEGRATION VERIFIED** |
| **Bonus (Real Bug Caught)** | **اكتشاف وإصلاح خطأ إنتاجي فعلي في `InventoryAndGovernanceRepository.resolveInventoryVarianceAccountId` (السطر 677)** | أثناء تشغيل الاختبار التكاملي الشامل `endToEndWarehouseLifecycle_verifiesFifoStockBalancedGlAndAppendOnlyTriggers` ضد شجرة الحسابات الحقيقية لشركة مُنشأة حديثاً، تبيّن أن `resolveInventoryVarianceAccountId` كان يختار الحساب التجميعي غير القابل للترحيل `5000` لأنه كان يرشّح `!it.isArchived` دون `&& it.isPostable`، ما كان يسبب فشل ترحيل فروق الجرد (`Line 2: account '5000' is a non-postable summary group account`). تم إصلاحه بإضافة `&& it.isPostable`. | - `endToEndWarehouseLifecycle_verifiesFifoStockBalancedGlAndAppendOnlyTriggers` (نجح ترحيل فرق الجرد فعلياً مع توازن القيد المزدوج `SUM = 0` وتوليد سطور `journal_lines` على حسابات قابلة للترحيل فقط). | **CODE PRESENT / BUILD VERIFIED / TEST VERIFIED / INTEGRATION VERIFIED** |

---

## 3. جرد كامل للملفات المعدّلة والمضافة مقابل خط الأساس (`docs/baseline/BASELINE_SHA256.json`)

- **الملفات المحذوفة:** `0`
- **ملفات مخطط Room (`8.json`) و`MizanDatabase.kt` و`docs/baseline/*` و`debug.keystore`:** `0` تعديلات (مطابقة بالبت لخط الأساس).

### أ. الملفات المعدّلة (16 ملفاً منذ خط الأساس — تشمل ملفات الدفعة 1 الأولية + حزمة التحصين)

| # | المسار النسبي | الحجم (بايت) | بصمة SHA-256 الحالية | الدور في التحصين |
|---|---|---|---|---|
| 1 | `app/build.gradle.kts` | `4,321` | `c948717253fbef3fb0b68583764503adca9749e5704a7e27c9a538f2a76a3987` | إضافة تبعيات Robolectric/Compose UI Test فقط (`testImplementation`) + `isIncludeAndroidResources = true` + مرآة Google Maven Central؛ `signingConfigs` لم تُمس. |
| 2 | `gradle/libs.versions.toml` | `5,514` | `f506a7bd8980b303ae322d6f6d5b34dc6a555e1674f4257f2ef206e1ea74930e` | تعريف نسخ اختبارية فقط (`robolectric 4.16.1`, `androidx.test:core 1.6.1`, `kotlinx-coroutines-test 1.10.2`, Compose UI test). |
| 3 | `app/src/main/java/com/example/data/local/dao/CommercialDao.kt` | `13,195` | `3c81d439760048a4b7f907f132da1703d4ff6751c31fc99b76be3c9986e8d8a2` | 7 استعلامات `@Query` إضافية لفحص الرصيد السالب والجداول المرجعية السبعة والمستندات المفتوحة (دون تغيير مخطط Room). |
| 4 | `app/src/main/java/com/example/data/repository/InventoryAndGovernanceRepository.kt` | `45,090` | `2bf883db6d26f51b1c172f57d589e491cbdd1a21fdd2949848aca84426649845` | تحقق حي للعضوية وعزل المنشأة، التقاط `SQLiteConstraintException`، `ensureCanUpdateWarehouse`، عدّادات الـ 7 جداول و4 مستندات مفتوحة، حارس نشاط المستودع في `submitStockCountForApproval` و`postApprovedStockCountInternal`، وإصلاح `isPostable` في `resolveInventoryVarianceAccountId`. |
| 5 | `app/src/main/java/com/example/data/repository/CommercialRepository.kt` | `103,446` | `4bf67d7862291b8ed6317d6360ae8ea3f6ec8838ff954321c2341ee9592e60c4` | فرض نشاط المستودع في `saveInvoiceDraft` و`postInvoice` لكل `warehouseId != null` (بما فيها السطور غير المخزنية). |
| 6 | `app/src/main/java/com/example/data/repository/ImportStagingRepository.kt` | `21,475` | `af683946b5d2a29e9b0189443e1336f4cd57d60d576a107850407967cead6b02` | التحقق الذري من وجود مستودع نشط داخل `db.withTransaction` في `commitItemsImport` عند وجود كميات افتتاحية + معامل `targetWarehouseId`. |
| 7 | `app/src/main/java/com/example/data/repository/PosAndTradeRepository.kt` | `36,791` | `13fcbe059dfc8fde8a4628941e666cf69f059844fe19de5cf45aace3f8badaf6` | فرض نشاط المستودع في `createTradeOrder` لكل `warehouseId != null`. |
| 8 | `app/src/main/java/com/example/data/repository/BranchAndRecurringRepository.kt` | `14,003` | `c14679f37868bd101274eb9cecf8a3223b68e573e13b6bed9a81d48cb884702f` | معاملة `db.withTransaction` مع فحص نشاط المستودع في `createRecurringTemplate` وفحصه في `executeRecurringTemplateNow`. |
| 9 | `app/src/main/java/com/example/ui/viewmodel/InventoryAndGovernanceViewModel.kt` | `20,115` | `b70b13ede138f9834f40df9282b88e7c9583ea2d7adda500f1df49471c790264` | قفل `AtomicBoolean` (`warehouseOpInFlight`) لمنع الإرسال المزدوج + `formatWarehouseError` لرسائل خطأ دقيقة بالعربية والإنجليزية. |
| 10 | `app/src/main/java/com/example/ui/viewmodel/MizanErpViewModel.kt` | `60,485` | `4c2020dde6703c1ad444969a92e9cd66eae19a11f227c181a0bdae2468fe0857` | تصفية اختيار المستودع الافتراضي في القوالب الدورية (سطر 574) للمستودعات النشطة فقط. |
| 11 | `app/src/main/java/com/example/ui/screens/InventoryScreen.kt` | `51,132` | `671d5777427c241d1a44f62196669894acc6619fc523bb5c3723336d4deba03b` | `rememberSaveable` للتبويب والفلتر وحالة النوافذ، تمرير `serverError`/`isBusy`/`existingWarehouseCodes` للنوافذ، وإضافة `testTag("tab_warehouses")`. |
| 12 | `app/src/main/java/com/example/ui/screens/InventoryEnrichmentSheets.kt` | `28,609` | `dd2ddb2376f698dd021da8b1e48c83f4aac25b71f2d52827d5cd05340423a54` | تصفية قوائم الجرد للمستودعات النشطة فقط. |
| 13 | `app/src/main/java/com/example/ui/screens/CommercialInvoiceEditorSheet.kt` | `44,630` | `c14537f741aa80969f94fb87a2102d1e07a039c96e63083ab4420639bb53b4a8` | تصفية قائمة اختيار المستودع في محرر الفواتير إلى المستودعات النشطة فقط. |
| 14 | `app/src/main/java/com/example/ui/screens/CommercialScreen.kt` | `78,288` | `7abde2d44f64d99095f01da523dcdf0800e900474099dc862f398edbaebaec38` | تصفية قوائم المستودعات في أوامر التجارة والفواتير إلى النشطة فقط. |
| 15 | `app/src/main/java/com/example/ui/screens/PosScreen.kt` | `44,700` | `546dc8f0d83602224ffad3159fc196fc29f6ef86b044af293a13e66882db5ae8` | تصفية اختيار مستودع نقطة البيع إلى النشط فقط. |
| 16 | `app/src/main/java/com/example/ui/screens/AiInvoiceScannerSheet.kt` | `24,108` | `ba4e3c0873fe3488d423648cf0b9b43b648c4ab7305738435a431bf6d92a0a1b` | تصفية المستودع المختار تلقائياً في ماسح الفواتير إلى النشط فقط. |

### ب. الملفات المصدرية والاختبارية المضافة (5 ملفات كود واختبار)

| # | المسار النسبي | الحجم (بايت) | بصمة SHA-256 الحالية |
|---|---|---|---|
| 1 | `app/src/main/java/com/example/domain/inventory/WarehouseManagementRules.kt` | `11,904` | `c88f55d3354a7180b7a70322c3e89cd2454f7245cc713d271fbe99c423346d73` |
| 2 | `app/src/main/java/com/example/ui/screens/WarehouseCrudComponents.kt` | `40,103` | `7562f0461e83672049cc7a542357bfdb02b57bd68bf27491cad2644b23bacfc1` |
| 3 | `app/src/test/java/com/example/Phase1Batch1WarehouseCrudTest.kt` | `18,534` | `696987a32cb0ac4ce4f9bf1b79079cfaa61314d60bfbbcf353edc93076787e17` |
| 4 | `app/src/test/java/com/example/Phase1Batch1WarehouseRoomIntegrationTest.kt` | `42,646` | `a12c141fd7df45d300e1994c009707fa6b867235087c53692e76c4ddd6f5977d` |
| 5 | `app/src/test/java/com/example/Phase1Batch1WarehouseUiRobolectricTest.kt` | `17,328` | `c208ee0c4f757401f256466983abe3b5ec7605cee37241ad41de67e84b1991bc` |

*(ملفات التوثيق الإضافية في `docs/phase1/`: `BATCH1_PRE_SHA256.json`, `BATCH1_POST_SHA256.json`, `PHASE1_CHANGE_LOG.md`, `BATCH1_INDEPENDENT_REVIEW.md`, `BATCH1_HARDENING_REPORT.md`, `BATCH1_HARDENING_POST_SHA256.json`؛ جميعها محفوظة دون حذف أو تعديل لملفات المرحلة 0).*

---

## 4. التحقق من عزل المنشآت والأمان (`Multi-Tenant Isolation & Live RBAC`)

1. **إلغاء الثقة العمياء بكائن المستخدم المُمرّر (`claimedActor`):**
   - في `InventoryAndGovernanceRepository.requireAuthorizedWarehouseActor(companyId, claimedActor)` يتم داخل `db.withTransaction`:
     1. التحقق من وجود الشركة في جدول `companies` (`ledgerDao.getCompanyById(companyId)` → وإلا `23503`).
     2. التحقق من أن `claimedActor != null` و`claimedActor.companyId == companyId` (وإلا `403_TENANT_MISMATCH`).
     3. إعادة قراءة العضوية الحية من جدول `company_members` عبر `ledgerDao.getMember(companyId, claimedActor.userId)` (وإلا `403_RBAC`).
     4. فرض أن العضو الفعلي في قاعدة البيانات نشط (`persistedMember.isActive`) ويملك صلاحية `MizanPermission.INVENTORY_MANAGE` وفق `RbacEngine` (وليس الدور المُدَّعى في الذاكرة).
2. **منع التلاعب العابر للمنشآت على الفروع والمستودعات:**
   - رفض ربط مستودع بفرع يتبع شركة أخرى (`branch` في `co-B` أثناء العمل على `co-A` → `23503`/`42501`).
   - رفض تعديل أو أرشفة أو حذف مستودع يتبع `co-B` باستدعاء `companyId = co-A` أو بمستخدم `OWNER` من `co-A`.
3. **التحقق بالاختبار الفعلي (`SECURITY VERIFIED`):**
   - `multiTenantIsolation_blocksCrossCompanyActorBranchAndWarehouseTampering` أثبت كل مسارات العزل على قاعدة Room حقيقية بشركتين منفصلتين (`co-A` و`co-B`).
   - `liveDbMembership_rejectsForgedRoleDemotedOrDeactivatedActor` أثبت رفض: كائن `OWNER` مزوّر بالذاكرة لمستخدم دوره الفعلي `VIEWER` في SQLite، ومستخدم خُفِّضت صلاحيته، ومستخدم عُطِّل حسابه (`isActive = false`).
   - `viewerRole_hidesAllWarehouseMutationControls` أثبت في واجهة Jetpack Compose اختفاء `fab_new_warehouse` و`btn_add_warehouse` وجميع أزرار التعديل/الأرشفة/الحذف لدور `VIEWER`.

---

## 5. التحقق من الحذف (7 جداول)، الأرشفة، التعديل، وإغلاق الوحدات المرتبطة

### أ. تغطية الجداول السبعة عند الحذف النهائي (`deleteUnusedWarehouse`)
يمنع النظام حذف المستودع نهائياً (ويعيد `WAREHOUSE_IN_USE` أو `WAREHOUSE_HAS_STOCK` أو `LAST_ACTIVE_WAREHOUSE`) عند وجود أي ارتباط في أي من الجداول السبعة التي تضم `warehouseId` / `targetWarehouseId` في مخطط Room v8:
1. `warehouse_stock` (أي صف رصيد `qtyScaled != 0` — موجباً أو سالباً؛ أما الصفوف الصفرية البحتة فيتم تنظيفها ذرياً فقط بعد إثبات خلو الجداول الستة الأخرى).
2. `stock_movements` (كمستودع مصدر `warehouseId` أو مستودع وجهة `targetWarehouseId`).
3. `fifo_layers`.
4. `invoice_lines`.
5. `stock_count_sessions`.
6. `trade_order_lines` **(مُضاف ومُختبر في SQLite)**.
7. `recurring_invoice_templates` **(مُضاف ومُختبر في SQLite)**.

### ب. حراس الأرشفة والتعديل
- **الأرشفة (`setWarehouseActive(..., false)`):** ترفض الأرشفة إذا كان آخر مستودع نشط (`LAST_ACTIVE_WAREHOUSE`)، أو إذا وجد رصيد غير صفري (`WAREHOUSE_HAS_STOCK`)، أو إذا وجدت أي عمليات مفتوحة على المستودع (`WAREHOUSE_HAS_PENDING_OPERATIONS`: جلسات جرد مفتوحة، مسودات فواتير، أوامر تجارة مفتوحة، قوالب فواتير دورية نشطة).
- **التعديل (`updateWarehouse`):** يرفض تعديل مستودع مؤرشف (`WAREHOUSE_ARCHIVED_EDIT_FORBIDDEN` — يجب إعادة تفعيله أولاً)، ويرفض تعطيل `allowNegativeStock` إذا كان بالمستودع أي صنف برصيد سالب (`WAREHOUSE_HAS_NEGATIVE_STOCK`).

### ج. إغلاق مسارات الترحيل على مستودع مؤرشف
تم التحقق عبر `archivedWarehouse_blockedAcrossAllPostingModulesAndStockCountPostingIsAtomic` من رفض المستودع المؤرشف مع **ذرية كاملة وتراجع عند الفشل** في:
- `CommercialRepository.saveInvoiceDraft` و`postInvoice` (السطور المخزنية والخدمية التي تحمل `warehouseId`)
- `CommercialRepository.postStockAdjustment` و`transferInventory` (المصدر والوجهة)
- `InventoryAndGovernanceRepository.createStockCountSession` و`submitStockCountForApproval` و`postApprovedStockCountInternal` (بما يحمي `warehouse_stock`, `fifo_layers`, `stock_movements`, `journal_entries` من أي ترحيل جزئي)
- `ImportStagingRepository.commitItemsImport` (تراجع ذري كامل عند عدم وجود مستودع نشط أو تمرير مستودع مؤرشف مع `openingQtyScaled > 0L`)
- `PosAndTradeRepository.createTradeOrder`
- `BranchAndRecurringRepository.createRecurringTemplate` و`executeRecurringTemplateNow`

---

## 6. التحقق المحاسبي والمخزني و`FIFO` و`GL` والمشغلات الـ 13 (`Append-Only Triggers`)

أُثبتت الدورة الكاملة على قاعدة `MizanDatabase` الفعلية (مع تفعيل المشغلات الـ 13 بالكامل) عبر الاختبار `endToEndWarehouseLifecycle_verifiesFifoStockBalancedGlAndAppendOnlyTriggers`:
1. إنشاء مستودع جديد مع تسجيل `AuditLogEntity` داخل نفس المعاملة.
2. ترحيل فاتورة شراء وتوليد طبقة `FIFO` ورصيد `warehouse_stock` وحركة `stock_movements` وقيد يومية متوازن (`SUM(baseSignedMinor) == 0L`).
3. ترحيل فاتورة بيع تستهلك من طبقة `FIFO` بدقة وتقيد تكلفة البضاعة المباعة (`COGS`) بقيد متوازن (`SUM == 0L`).
4. تنفيذ تحويل مخزني وجلسة جرد فعلي واعتمادها وترحيل قيد فروق الجرد بقيد متوازن (`SUM == 0L`) على حسابات قابلة للترحيل فقط (`isPostable == true`).
5. تصفير رصيد المستودع وأرشفته بنجاح مع **بقاء جميع الفواتير والحركات وطبقات FIFO والقيود السابقة سليمة 100%** ورفض أي مستندات جديدة عليه.
6. التحقق المباشر على مستوى SQLite الخام (`openHelper.writableDatabase.execSQL(...)`) من أن مشغلات عدم التعديل/الحذف (`trg_audit_logs_no_delete`, `trg_journal_entries_no_delete`) ترفع `APPEND_ONLY_VIOLATION` وتمنع حذف `audit_logs` و`journal_entries`.

---

## 7. ملخص تحسينات تجربة المستخدم (`UX Hardening`)

- **أخطاء مرئية داخل النوافذ الحوارية:** عرض `DialogInlineErrorBanner` (`testTag("dialog_warehouse_error")`) داخل كل نافذة حوارية مع الاحتفاظ بمدخلات المستخدم عند الخطأ (`createWarehouse_persistsInRoomAndDuplicateCodeShowsErrorInsideOpenDialog`, `archiveLastActiveWarehouse_showsErrorInsideConfirmationDialog`).
- **مؤشر التحميل ومنع الإرسال المزدوج:** `CircularProgressIndicator` (`testTag("warehouse_dialog_loading")`) + تعطيل أزرار التأكيد ومنع `onDismissRequest` أثناء `isBusy` + قفل `AtomicBoolean` في `InventoryAndGovernanceViewModel`.
- **البقاء بعد تدوير الشاشة وإعادة إنشاء النشاط (`Activity Recreation`):** استخدام `rememberSaveable` في `InventoryScreen.kt` و`WarehouseCrudComponents.kt`، مع إثبات فعلي عبر `StateRestorationTester.emulateSavedInstanceStateRestore()` في `activityRecreation_preservesSelectedTabOpenDialogAndTypedWarehouseDraft`.
- **توليد رمز غير متصادم وتعطيل التعديل على المؤرشف:** `suggestNextCode(existingCodes)` يجد أدنى تسلسل شاغر، وزر التعديل على بطاقة المستودع المؤرشف معطَّل بوضوح.

---

## 8. نتائج تنفيذ الاختبارات الفعلية (JUnit XML — `--rerun-tasks`)

الأمر المُنفَّذ فعلياً: `./gradlew :app:testDebugUnitTest --rerun-tasks --console=plain` → **`BUILD SUCCESSFUL`** (35 مهمة منفّذة).

| # | حزمة الاختبار (`Test Suite`) | عدد الاختبارات | فشل | أخطاء | متخطى | الزمن | نوع الاختبار |
|---|---|---:|---:|---:|---:|---:|---|
| 1 | `com.example.Phase1Batch1WarehouseCrudTest` | 13 | 0 | 0 | 0 | `0.020s` | Pure Domain / Rules + Schema Check |
| 2 | `com.example.Phase1Batch1WarehouseRoomIntegrationTest` | **8** | **0** | **0** | **0** | `13.637s` | **Real Room + SQLite + 13 Triggers + Multi-Tenant + Concurrency + E2E FIFO/GL (Robolectric SDK 36)** |
| 3 | `com.example.Phase1Batch1WarehouseUiRobolectricTest` | **4** | **0** | **0** | **0** | `8.547s` | **Real Jetpack Compose UI + Room + ViewModel + StateRestorationTester (Robolectric SDK 36)** |
| 4 | `com.example.AiFeaturesTest` | 3 | 0 | 0 | 0 | `0.047s` | Regression (Existing) |
| 5 | `com.example.MegaSprint1CommercialInventoryTest` | 9 | 0 | 0 | 0 | `0.160s` | Regression (Existing) |
| 6 | `com.example.MegaSprint2PrintExportImportAttachmentsTest` | 5 | 0 | 0 | 0 | `2.051s` | Regression (Existing) |
| 7 | `com.example.MegaSprint3SyncExchangeReviewTest` | 5 | 0 | 0 | 0 | `0.039s` | Regression (Existing) |
| 8 | `com.example.MizanEnterpriseTest` | 8 | 0 | 0 | 0 | `1.469s` | Regression (Existing) |
| 9 | `com.example.MizanV3ReleaseTest` | 8 | 0 | 0 | 0 | `2.063s` | Regression (Existing) |
| 10 | `com.example.MoneyEngineTest` | 9 | 0 | 0 | 0 | `0.019s` | Regression (Existing) |
| 11 | `com.example.Phase1ClosureVerificationTest` | 11 | 0 | 0 | 0 | `1.239s` | Regression (Existing) |
| 12 | `com.example.Phase1SecurityHardeningTest` | 4 | 0 | 0 | 0 | `0.296s` | Regression (Existing) |
| | **الإجمالي الكلي** | **87** | **0** | **0** | **0** | **`29.587s`** | **12 حزمة — نسبة نجاح 100%** |

---

## 9. سلامة مخطط Room v8، خط الأساس، التوقيع، والبيئة (`Git / Device Honesty`)

| البند | القيمة المقاسة فعلياً | الحالة |
|---|---|---|
| **Room `@Database(version)` & `8.json`** | `version = 8`, `63` جدولاً، `identityHash = a1d6dc6388c58bf16c170de1c4e3c6c3` | **VERIFIED (UNCHANGED)** |
| **بصمة SHA-256 لملف `8.json`** | `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` | **VERIFIED (UNCHANGED)** |
| **عدد المشغلات في `MizanDatabase.kt`** | `13` مشغلاً (`CREATE TRIGGER IF NOT EXISTS`) | **VERIFIED (UNCHANGED)** |
| **`docs/baseline/BASELINE_SHA256.json`** | `7c3f67b4c021bc179ae52ffab8d73fe7aa3e89ba5b17b37b7a43d8b14aec82f0` (`59,571` بايت) | **VERIFIED (UNCHANGED)** |
| **`docs/baseline/PHASE0_BASELINE_REPORT.md`** | `9dee9a88c23ac0dadf46c2e6e371a591f5a11d44b7427726caeb12b3a48bb5d9` (`8,724` بايت) | **VERIFIED (UNCHANGED)** |
| **`signingConfigs` & `debug.keystore`** | لم يُمس أي منها في `app/build.gradle.kts` أو القرص | **VERIFIED (UNCHANGED)** |
| **حالة Git المحلية** | **لا يوجد مجلد `.git` محلي داخل `/app/applet`** (`Has .git: false`)؛ مزامنة GitHub/الإصدارات تُدار خارجياً عبر واجهة Google AI Studio ولا يمكن تنفيذ `git commit/push` من الحاوية. | **DOCUMENTED HONESTLY** |
| **الاختبار على جهاز فعلي / محاكي (`DEVICE VERIFIED`)** | **`NOT VERIFIED`** — لا يوجد ADB أو Android Emulator في بيئة الوكيل؛ يُوصى بالمعاينة البصرية السريعة عبر Streaming Emulator في AI Studio أو جهاز فعلي قبل اعتماد الدفعة. | **`NOT VERIFIED`** |

---

## 10. تأكيد التوقف المنضبط قبل الدفعة 2

- تم إغلاق نطاق **تحصين الدفعة 1 (`Warehouses CRUD Hardening`)** بالكامل دون أي عمل على **الدفعة 2 (الصناديق والحسابات البنكية)** أو أي دفعة لاحقة.
- جميع الوثائق التاريخية وملفات المرحلة 0 محفوظة دون مساس، ولقطة البصمات النهائية محفوظة في `docs/phase1/BATCH1_HARDENING_POST_SHA256.json`.
- **توقف التنفيذ الآن** بانتظار المراجعة المستقلة وإشارة الاعتماد قبل البدء بالدفعة 2.
