# MIZAN ERP — تقرير التدقيق المستقل الشامل لتطبيق Android والامتثال والأمان (`Batch 1 Audit Report`)

- **تاريخ التدقيق المستقل:** `2026-12-12`
- **النطاق:** الدفعة الأولى (`Batch 1`) — جرد مستقل شامل وتدقيق أمني ومحاسبي ومعماري لجميع طبقات تطبيق Android الأربعة + إعادة تقييم مستقل لـ `TD-01..TD-06` + مصفوفة الصلاحيات والتعارضات بين `AGENTS.md` و`ADR-023` والمواصفة الموحّدة.
- **حالة تعديل الكود في هذه الدفعة:** **صفر تعديلات** على أي ملف تحت `app/**` أو `build.gradle.kts` أو `settings.gradle.kts` أو `firestore.rules` أو `README.md` أو الوثائق التاريخية.
- **المرجعية المعمارية العليا:** `docs/v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md` + `docs/v2_migration/OWNER_CONFLICT_DECISION_TABLE.md` (`CON-01..CON-15`) + `AGENTS.md §§0–9` (حسب مصفوفة الصلاحيات في §2 أدناه).

---

## 1. إعادة التحقق المستقل من البناء والاختبارات ومخطط `Room v8` وخط الأساس

تم إبطال الاعتماد على الأرقام التاريخية السابقة (`93/93 PASS` أو `87/87 PASS`) كحقائق مسلّم بها، وجرى إعادة تشغيل البناء والاختبارات من الصفر وفحص تقارير JUnit XML وبصمات SHA-256 مباشرةً داخل مساحة العمل:

### 1.1 أمر البناء والاختبار الفعلي ونتيجته

- **بصمة الحالة المختبَرة (`codebaseTreeSha256` عبر `147` ملف مصدر/اختبار/مخطط/بناء):** `e56c99b4cb36685b355a5345b728f3ef39d256bb0a083c79604f79cfe5026340`
- **الأمر الأول (بناء كامل + إعادة تشغيل كافة المهام):** `./gradlew :app:assembleDebug :app:testDebugUnitTest --rerun-tasks --console=plain` — **`Exit Code = 0`** (`BUILD SUCCESSFUL in 2m 16s`, `52 actionable tasks: 52 executed`)
- **الأمر الثاني (توليد تقارير JUnit XML المرفقة على نفس البصمة):** `./gradlew :app:assembleDebug :app:testDebugUnitTest --rerun --console=plain` — **`Exit Code = 0`** (`BUILD SUCCESSFUL in 32s`, `52 actionable tasks: 1 executed (:app:testDebugUnitTest), 51 up-to-date`)
- **الحزمة الآلية الموثّقة لسجل Gradle الحرفي وملفات JUnit XML الـ 13 وحالات الاختبار الـ 93 وبصمات XML:** `docs/v2_migration/BATCH1_BUILD_AND_TEST_EVIDENCE.md`
- **الحالة المحدثة:** ترقّت من `HISTORICAL REPORTED` إلى **`BUILD VERIFIED`** و**`TEST VERIFIED`** (على مستوى الاختبارات المحلية/Robolectric فقط؛ التكامل السحابي والأجهزة الحقيقية يظلان `NOT VERIFIED`).

### 1.2 جرد تقارير `JUnit XML` الفعلية (`13` ملفاً — `93/93 PASS`)

| # | ملف تقرير JUnit XML (`app/build/test-results/testDebugUnitTest/`) | الاختبارات | الفشل | الأخطاء | المتجاوز | التصنيف |
|---:|---|---:|---:|---:|---:|---|
| 1 | `TEST-com.example.Adr023TechnicalDebtClosureTest.xml` | 6 | 0 | 0 | 0 | `TEST VERIFIED` |
| 2 | `TEST-com.example.AiFeaturesTest.xml` | 3 | 0 | 0 | 0 | `TEST VERIFIED` |
| 3 | `TEST-com.example.MegaSprint1CommercialInventoryTest.xml` | 9 | 0 | 0 | 0 | `TEST VERIFIED` |
| 4 | `TEST-com.example.MegaSprint2PrintExportImportAttachmentsTest.xml` | 5 | 0 | 0 | 0 | `TEST VERIFIED` |
| 5 | `TEST-com.example.MegaSprint3SyncExchangeReviewTest.xml` | 5 | 0 | 0 | 0 | `TEST VERIFIED` |
| 6 | `TEST-com.example.MizanEnterpriseTest.xml` | 8 | 0 | 0 | 0 | `TEST VERIFIED` |
| 7 | `TEST-com.example.MizanV3ReleaseTest.xml` | 8 | 0 | 0 | 0 | `TEST VERIFIED` |
| 8 | `TEST-com.example.MoneyEngineTest.xml` | 9 | 0 | 0 | 0 | `TEST VERIFIED` |
| 9 | `TEST-com.example.Phase1Batch1WarehouseCrudTest.xml` | 13 | 0 | 0 | 0 | `TEST VERIFIED` |
| 10 | `TEST-com.example.Phase1Batch1WarehouseRoomIntegrationTest.xml` | 8 | 0 | 0 | 0 | `TEST VERIFIED` |
| 11 | `TEST-com.example.Phase1Batch1WarehouseUiRobolectricTest.xml` | 4 | 0 | 0 | 0 | `TEST VERIFIED` |
| 12 | `TEST-com.example.Phase1ClosureVerificationTest.xml` | 11 | 0 | 0 | 0 | `TEST VERIFIED` |
| 13 | `TEST-com.example.Phase1SecurityHardeningTest.xml` | 4 | 0 | 0 | 0 | `TEST VERIFIED` |
| — | **الإجمالي المثبَت مستقلاً** | **93** | **0** | **0** | **0** | **`BUILD VERIFIED` + `TEST VERIFIED`** |

### 1.3 التحقق المستقل من `Room v8` وخط أساس `KOTLIN_FROZEN_SHA256.json`

- **مخطط `Room v8` (`app/schemas/com.example.data.local.MizanDatabase/8.json`):**
  - `version`: `8`
  - `identityHash`: `a1d6dc6388c58bf16c170de1c4e3c6c3`
  - عدد الجداول (`entities`): **`63`**
  - بصمة `SHA-256` الفعلية: `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` (**متطابقة `100%` — غير معدّلة**).
- **مقارنة مساحة العمل مقابل خط الأساس التاريخي `docs/v2_migration/KOTLIN_FROZEN_SHA256.json` (`188` مدخلاً):**
  - `matched`: **`181`** ملفاً مطابقاً تماماً لبصمة خط الأساس.
  - `missing`: **`0`**.
  - `changed`: **`7`** ملفات Kotlin إنتاجية (جميعها تعود لدفعة معالجة `TD-01..TD-05` السابقة بعد اعتماد `ADR-023`)، بالإضافة إلى ملف اختبار واحد جديد (`app/src/test/java/com/example/Adr023TechnicalDebtClosureTest.kt`):
    1. `app/src/main/java/com/example/data/cloud/CloudSyncRepository.kt` (`acb2770e595a971e99b4d7ae90c1f4701698b65a1329951cf31d370f79a647b8`)
    2. `app/src/main/java/com/example/data/repository/CompanyProvisioningRepository.kt` (`c0dde9ec60ac08f8f52c2b8b5dc5bce724528f4411b6a84b58ec23ec11cfc012`)
    3. `app/src/main/java/com/example/data/repository/InventoryAndGovernanceRepository.kt` (`8608d56442f24900bfb1a7f61b8c6d6f0fd95a017846da9caaa11e2813d7ae10`)
    4. `app/src/main/java/com/example/data/repository/SyncOutboxRepository.kt` (`d4d55dfc5650bbf11829d5f189ff460aaceb2f7b0c192ffcca3e6331afb6b432`)
    5. `app/src/main/java/com/example/domain/ai/AiFinancialDomain.kt` (`b9c6d31d15145feb54e8670185826c78e25e4e2385968f83fb2dbd12f5e680c6`)
    6. `app/src/main/java/com/example/ui/viewmodel/AiFinancialAdvisorViewModel.kt` (`51972b9f77ddffb08f2149b8df58ddb77a7bee815ddca0505b3dc01b5b681808`)
    7. `app/src/main/java/com/example/ui/viewmodel/AiInvoiceScannerViewModel.kt` (`3fc44aefecc165b2aec0a4953b946ede1debe830be893ba493be916c29fc0347`)
- **حالة Git في الحاوية:** `Has .git = False` (بيئة حاوية AI Studio لا تتضمن مجلد `.git` محلياً؛ يتحكم المالك بالمزامنة إلى المستودع عبر زر المزامنة في واجهة AI Studio).

---

## 2. مصفوفة الصلاحيات والتعارضات بين `AGENTS.md §§0–9` و`ADR-023` والمواصفة الموحّدة

لا يُصنَّف `AGENTS.md` (الموثّق ضمن `public/assets/aistudio/MIZAN_Codex_Sourcebook_Full_fef3356b.md:69-340`) كمرجع تاريخي مهجور، بل يُفصَل بوضوح بين **ثلاث سلطات متكاملة**:
1. **سلطة `AGENTS.md` التنفيذية والحوكمية** (قواعد التطوير، عدم المبالغة في الأدلة، الحواجز المحاسبية والأمنية الصارمة، حماية الإنتاج والبيانات).
2. **سلطة `ADR-023` المعمارية** (القرارات المعتمدة من المالك `CON-01..CON-15` لحسم المكدس التقني وتعدد المنصات).
3. **سلطة `MIZAN_MASTER_SPEC_V2_0_UNIFIED.md` التشغيلية** (توزيع الوحدات `M01..M60`، والعقود، والجداول، وبوابات القبول).

| البند في `AGENTS.md` | المضمون الحاكم | التوافق/التعارض مع `ADR-023` | قرار الفصل المعتمد (دون إسقاط أي قاعدة) |
|---|---|---|---|
| `§0` Authority & Stop-and-Ask | لا افتراضات، عدم تجاوز المالك في قرارات خارج الكود أو التكلفة أو الإنتاج | **متوافق تماماً** | **نافذ وملزِم** في كل الدفعات. |
| `§1` Scope & Active Track (`Migration 0039 → P0-B → P0-C → P1 Flutter`) | يفترض مسار العميل الموحد `Flutter` و`Cloudflare Workers` و`Neon` و`Better Auth` | **تعارض تقني صريح** مع `ADR-023` (`CON-02/04/05/06/07`) | يسود **`ADR-023`** في اختيار المكدس (`Kotlin + React + Node.js/TS + Firebase Auth + Cloud SQL PostgreSQL`) مع الاحتفاظ بجميع **النتائج المعمارية** لـ `Migration 0039` (عزل المنشآت، RLS، Append-Only، `BIGINT`) كمتطلب إلزامي. |
| `§2` Accounting & Data Precision | `BIGINT` للمبالغ، `NUMERIC(18,6)` للأسعار، منع `FLOAT/DOUBLE`، `Append-Only`، `Idempotency + Request Hash`، منع تعديل/حذف المرحّل، قيد عكسي | **متوافق تماماً** | **نافذ وملزِم** ومقترن بـ `05-ACCOUNTING-ENGINE.md` والمتجهات الذهبية `GOLDEN_ACCOUNTING_VECTORS_22.json`. |
| `§3` Multi-Tenancy & Security | `Principal → Workspace → Accounting Entity → Legal Entity → Site`، `Deny-by-Default`، `RLS + FORCE RLS + NOBYPASSRLS`، عدم الثقة بالعميل | **متوافق تماماً** | **نافذ وملزِم** ومؤكَّد عبر `CON-01` و`CON-09`. |
| `§4` Offline-First vs Online-Only | فصل الدفتر المستقل عن السحابي، حظر الدفتر المحلي في الويب | **متوافق مع تحفّظ `TD-06`** | `CON-02` و`CON-11` نافذان؛ أما **إزالة ملفات `src/pwa/offlineDrafts.ts` و`offlineSync.ts` (`TD-06`)** فتبقي **`OPEN / UNDECIDED`** حتى قرار مالك صريح. |
| `§5` Repository Hygiene & No Mock Data | منع البيانات الوهمية في مسارات الإنتاج، منع إعادة الكتابة الشاملة | **متوافق تماماً** | **نافذ وملزِم**. |
| `§6` Evidence Taxonomy | `CODE PRESENT` / `BUILD VERIFIED` / `TEST VERIFIED` / `INTEGRATION VERIFIED` / `SECURITY VERIFIED` / `DEVICE VERIFIED` / `NOT VERIFIED` / `HISTORICAL` | **متوافق تماماً** | **نافذ وملزِم** ويُطبَّق حرفياً في جميع بوابات الاعتماد. |
| `§7` Room v8 Freeze & Android Safety | عدم تغيير مخطط `Room v8` أو تنفيذ ترحيلات مدمرة دون قرار مستقل | **متوافق تماماً** | **نافذ وملزِم** + **قاعدة التصعيد الصارم**: إذا استلزم إصلاح عيب حرج تغيير `Room v8` يُوقَف الإصلاح ويُرفع قرار مستقل للمالك دون تقديم حلول شكلية. |
| `§8` Zero Hardcoded Region/Tax/CoA | لا دولة أو ضريبة أو عملة أساس أو شجرة حسابات مفروضة | **متوافق تماماً** | **نافذ وملزِم** (`CON-13`). |
| `§9` Production & External Resource Protection | منع النشر أو تعديل قواعد Production أو `firestore.rules` أو Billing دون موافقة صريحة | **متوافق تماماً** | **نافذ وملزِم** (ولهذا لم يُعدَّل `firestore.rules` أو `build.gradle.kts` في الدفعة 1). |

---

## 3. الجرد الفعلي المثبَت لجميع طبقات Android الأربع (`CODE PRESENT`)

تم إثبات الأعداد بالمسح المباشر لملفات المصدر الفعلية (دون افتراض أي رقم مسبقاً):
- **ملفات Kotlin الإنتاجية (`app/src/main/java`):** **`128`** ملفاً.
- **ملفات اختبارات Kotlin (`app/src/test/java`):** **`13`** ملفاً (`93` اختباراً — `93/93 PASS`).
- **توزيع الطبقات الأربع:**
  1. **طبقة القاعدة المحلية (`data/local`):** `1` ملف قاعدة (`MizanDatabase.kt`، **`13`** Trigger على SQLite، `0` `@ForeignKey` فيزيائي)، `9` ملفات DAO، `8` ملفات كيانات (`63` جدول `@Entity`).
  2. **طبقة المستودعات (`data/repository`):** **`15`** مستودعاً فعلياً (مُثبتة بالعدّ الكامل في الجدول أدناه).
  3. **طبقة السحابة والمجال (`data/cloud` + `domain/**`):** `4` ملفات سحابة، `1` ملف AI domain، `5` ملفات تصدير (`SpreadsheetSanitizer.kt` يحمي CSV Formula Injection)، `1` استيراد، `1` مخزون، `1` نماذج، `4` تسييل/ترخيص (`EcdsaLicenseVerifier.kt`)، `3` محرك مالي (`MoneyEngine.kt`، صفر `Float/Double` في الحسابات المالية)، `3` طباعة، `2` تقارير، `3` أمان (`RbacEngine.kt` مع `PBKDF2WithHmacSHA256` بـ `32,000` دورة)، `1` دعم.
  4. **طبقة العرض (`ui/**`):** `31` شاشة Compose، `23` ViewModel، `1` مكون، `1` تعريب، `3` ثيم، `1` جذر تطبيق.

### 3.1 التصنيف الحسابي الدقيق لتغطية RBAC والعضوية الحية عبر جميع المستودعات الـ 15 (`15 / 15`)

استُخرج هذا التصنيف بمسح سطري مباشر لجميع ملفات `app/src/main/java/com/example/data/repository/*.kt` (`15` ملفاً بالتمام)، مع التمييز الصارم بين **تطبيق صلاحيات RBAC (`requirePermission`/`hasPermission`)** و**التحقق الحي من عضوية المنفّذ في قاعدة البيانات (`getLocalUserById`)** و**استخدام `RbacEngine` في تجزئة PIN أو `Maker-Checker` فقط**:

| الفئة | العدد من `15` | المستودعات المشمولة بالاسم | التغطية الفعلية المثبَتة بالأرقام السطرية |
|---|---:|---|---|
| **أ) تطبيق كامل لـ RBAC + العضوية الحية** | **`1`** | `DocumentAttachmentRepository.kt` | `getLocalUserById` (`L147, L219`) + `RbacEngine.requirePermission/hasPermission` (`L99, L102, L103, L112`) + عزل `actor.companyId == activeCompanyId` (`L91`) على كافة دوال الكتابة والفتح/المشاركة. |
| **ب) تطبيق جزئي لـ RBAC + العضوية الحية** | **`1`** | `InventoryAndGovernanceRepository.kt` | مغطى فقط على **6 دوال** (`createLedgerAccount`, `toggleArchiveAccount`, `createWarehouse`, `updateWarehouse`, `setWarehouseActive`, `deleteUnusedWarehouse` عبر `L709/L714` و`L839-850`). **يغيب RBAC والعضوية الحية بالكامل عن 7 دوال كتابة أخرى** (`addItemBarcode`, `deleteItemBarcode`, `saveItemPriceTier`, `deleteItemPriceTier`, `createStockCountSession`, `updateStockCountLine`, `submitStockCountForApproval` — منها 5 تحمل `actorUserId = "owner"`). |
| **ج) حوكمة PIN / Maker-Checker فقط (صفر `requirePermission`/`hasPermission` وصفر عضوية حية للمنفّذ)** | **`2`** | `HrAndGovernanceRepository.kt`، `CompanyProvisioningRepository.kt` | • `HrAndGovernanceRepository`: `RbacEngine` مستخدم لـ PIN (`L432-433, L502`) و`enforceMakerChecker` (`L551` على `decider` الممرّر من المتصل بلا استعادة حية من القاعدة!)؛ و`getLocalUserById` لجلب الهدف في `toggleUserActive@L468` و`verifyUserPin@L497` فقط — **صفر** فحوص صلاحية RBAC للمنفّذ في `10` دوال.<br>• `CompanyProvisioningRepository`: `RbacEngine` مستخدم لـ PIN فقط (`L170-171, L192, L202, L258-272, L677-678`)؛ **صفر** `getLocalUserById` و**صفر** فحص صلاحيات RBAC على تعديل الوحدات أو ربط المنشأة أو أرشفة التجريبية. |
| **د1) غياب كامل لـ RBAC والعضوية الحية — مستودعات مالية وتجارية وحوكمة كتابية حساسة (`CRITICAL/HIGH`)** | **`8`** | `LedgerRepository.kt`, `CommercialRepository.kt`, `AdvancedAccountingRepository.kt`, `PosAndTradeRepository.kt`, `RentalLeaseRepository.kt`, `BranchAndRecurringRepository.kt`, `ImportStagingRepository.kt`, `PartyStatementRepository.kt` | **صفر** استدعاءات `RbacEngine` و**صفر** استدعاءات `getLocalUserById` عبر كافة دوال الترحيل والعكس والفواتير والسندات والمخزون وPOS والتأجير وإغلاق الفترات والاستيراد وحدود الائتمان. |
| **د2) غياب كامل لـ RBAC والعضوية الحية — مستودعات تشغيلية ومساعدة (`MEDIUM/LOW`)** | **`3`** | `SyncOutboxRepository.kt`, `ThermalPrinterRepository.kt`, `DocumentSequenceRepository.kt` | **صفر** استدعاءات `RbacEngine` و**صفر** `getLocalUserById` (`SyncOutboxRepository` يعدل/يمسح طابور المزامنة، `ThermalPrinterRepository` يعدل/يحذف طابعات المنشأة، `DocumentSequenceRepository` مساعد داخلي للترقيم). |
| **الإجمالي المتطابق حسابياً** | **`15 / 15`** | `1 (كامل) + 1 (جزئي RBAC) + 2 (PIN/Maker-Checker فقط) + 11 (غياب كامل = 8 مالية/تجارية + 3 تشغيلية/مساعدة)` | **خلاصة:** **`11/15`** غياب كامل لـ RBAC والعضوية الحية، و**`14/15`** إجمالاً تحتوي ثغرات RBAC أو عضوية حية جزئية أو كاملة! |

### 3.2 جرد المستودعات الـ 15 الفعلية وتحليلها الأمني والمحاسبي التفصيلي

| # | المستودع (`app/src/main/java/com/example/data/repository/`) | الدوال الحساسة الفعلية | تصنيف RBAC والعضوية الحية | افتراضي `actorUserId` خطِر؟ | المعاملة الذرية (`withTransaction`) | حراسة التطابق (`Idempotency` + `requestHash`) | التقييم |
|---:|---|---|---|---|---|---|---|
| 1 | `LedgerRepository.kt` | `postJournalEntry`, `reverseJournalEntry`, `createAccount`, `toggleAccountActive`, `createCurrency`, `updateCurrencyDisplayScale`, `addExchangeRateRevision`, `updateFiscalPeriodStatus`, `createFiscalPeriod` | **غياب كامل (د1): `0` RBAC / `0` عضوية حية** | **نعم (`"usr-owner"` في 6 مواضع: `L306, 385, 405, 454, 514, 544`)** | نعم (`postJournalEntry` و`reverseJournalEntry` داخل معاملة) | ممتازة لـ `postJournalEntry` (فحص توازن + فترة + عكس مزدوج + `requestHash`) | **CRITICAL** |
| 2 | `CommercialRepository.kt` | `createParty`, `createInventoryItem`, `saveInvoiceDraft`, `deleteInvoiceDraft`, `postInvoice`, `postStockAdjustment`, `transferInventory`, `postVoucher`, `recordBankReconciliation`, `registerFixedAsset`, `runMonthlyDepreciation` | **غياب كامل (د1): `0` RBAC / `0` عضوية حية** | **نعم (`"usr-owner"` في `L1661` بـ `recordBankReconciliation`)** | نعم (`withTransaction`) | موجودة لـ `postInvoice`/`postVoucher`؛ **ناقصة لـ `requestHash` في `postStockAdjustment`/`transferInventory`/`runMonthlyDepreciation`، ولا يوجد حارس رصيد خزينة سالب في `postVoucher`** | **CRITICAL** |
| 3 | `AdvancedAccountingRepository.kt` | `saveJournalDraft`, `deleteJournalDraft`, `postJournalDraft`, `updatePostingMap`, `closeFiscalPeriodWithChecklist`, `reopenFiscalPeriodAudited`, `runAnnualClose`, `runUnrealizedFxRevaluation` | **غياب كامل (د1): `0` RBAC / `0` عضوية حية** | لا (مُمرَّر من المتصل، لكن بلا تحقق عضوية) | نعم (`withTransaction`) | `reopenFiscalPeriodAudited` لا يتحقق من صلاحية `approverUserId` أو فصل المهام عند الاستدعاء المباشر | **CRITICAL** |
| 4 | `PosAndTradeRepository.kt` | `openCashSession`, `checkoutPosSale`, `closeCashSession`, `createTradeOrder`, `convertQuotationToSalesOrder`, `convertTradeOrderToInvoice`, `submitCreditDebitNote`, `postApprovedCreditDebitNoteInternal`, `saveUnitOfMeasure`, `disposeFixedAsset` | **غياب كامل (د1): `0` RBAC / `0` عضوية حية** | لا (لكن `DomainModels.kt` يمرر `"usr-owner"` افتراضياً) | نعم (`withTransaction`) | ممتازة لـ `submitCreditDebitNote` (`requestHash` + سقف المرتجعات)؛ ضعيفة في `closeCashSession`/`disposeFixedAsset` بلا RBAC | **CRITICAL** |
| 5 | `RentalLeaseRepository.kt` | `createRentalAsset`, `updateAssetStatus`, `createRentalContract`, `collectRentalInstallment`, `completeLeaseToOwnOwnershipTransfer`, `settleDepositAndCloseContract`, `recordAssetMaintenanceExpense` | **غياب كامل (د1): `0` RBAC / `0` عضوية حية** | لا | **مكسورة (CRITICAL!)**: ترحّل القيود المحاسبية **قبل** `db.withTransaction` في **6 عمليات** (`L224, L340-396, L507, L579, L658-675, L754`)! | تستخدم `resolveAccountId(..., fallbackCode)` بأرقام حسابات صلبة (`1250/2150/2160/3010/4150/5250...` — نفس عيب `TD-04`!) | **CRITICAL** |
| 6 | `BranchAndRecurringRepository.kt` | `createBranch`, `createRecurringTemplate`, `toggleRecurringActive`, `executeRecurringTemplateNow`, `createInstallmentPlan`, `collectInstallment` | **غياب كامل (د1): `0` RBAC / `0` عضوية حية** | لا | **مكسورة (CRITICAL!)**: `executeRecurringTemplateNow` (`L154`) و`collectInstallment` (`L289`) ترحّلان الفاتورة/السند **قبل** `db.withTransaction` (`L188`, `L307`)! | تستخدم `OperationRequestHashGuard` لكن دون معاملة موحّدة | **CRITICAL** |
| 7 | `InventoryAndGovernanceRepository.kt` | `addItemBarcode`, `deleteItemBarcode`, `saveItemPriceTier`, `deleteItemPriceTier`, `createStockCountSession`, `updateStockCountLine`, `submitStockCountForApproval`, `postApprovedStockCountInternal`, `createLedgerAccount`, `toggleArchiveAccount`, `createWarehouse`, `updateWarehouse`, `setWarehouseActive`, `deleteUnusedWarehouse` | **جزئي (ب): مغطى `6` دوال (مستودعات + CoA) / مكشوف `7` دوال (باركود + تسعير + جرد)** | **نعم (`actorUserId: String = "owner"` في 5 مواضع: `L83, 129, 183, 228, 280`!)** | نعم | `resolveInventoryVarianceAccountId` محصّن (`TD-04`)، لكن 7 دوال غير-CoA/مستودعات بلا RBAC و5 منها تحمل افتراضي `"owner"` | **HIGH** |
| 8 | `HrAndGovernanceRepository.kt` | `createEmployee`, `generatePayrollRun`, `disbursePayrollRun`, `submitExpenseClaim`, `reimburseExpenseClaim`, `createLocalUser`, `toggleUserActive`, `verifyUserPin`, `submitPeriodReopenRequest`, `decideApprovalRequest` | **PIN/Maker-Checker فقط (ج): `0` `requirePermission`/`hasPermission` و`0` عضوية حية للمنفّذ** | لا | نعم | `decideApprovalRequest` يطبق `enforceMakerChecker` لكن على كائن `decider` ممرّر من المتصل دون إعادة التحقق الحي من قاعدة البيانات | **HIGH** |
| 9 | `DocumentAttachmentRepository.kt` | `attachFromUri`, `deleteAttachment`, `buildOpenIntent`, `buildShareIntent` | **تطبيق كامل (أ): `getLocalUserById` + `RbacEngine` + عزل `companyId`** | لا | نعم | قوي ومطابق (يُراجع `PrintingAndAttachmentsV7Entities.kt:61` `createdBy = "owner"` كقيمة Kotlin افتراضية) | **LOW** |
| 10 | `CompanyProvisioningRepository.kt` | `createOrUpdateLocalAccount`, `verifyLocalAccountPin`, `createBlankCompany`, `updateCompanyModules`, `ensureRentalAccountsExist`, `linkCompanyToCloudWorkspace`, `archiveDemoCompanyWithPin` | **PIN فقط (ج): `0` `getLocalUserById` و`0` RBAC صلاحيات** | لا (`username = "owner"` اسم مستخدم البذرة فقط في `L278`) | نعم | قيد `minorUnitScale in 0..4` (`L223`) يتعارض مع `MoneyEngine.kt:83` (`0..6`) | **MEDIUM** |
| 11 | `ImportStagingRepository.kt` | `commitItemsImport`, `commitPartiesImport` | **غياب كامل (د1): `0` RBAC / `0` عضوية حية** | لا | نعم (`withTransaction`) | **أكواد حسابات احتياطية صلبة** (`"1200"`, `"5100"`, `"4100"`, `"1120"`, `"2110"` في `L260-266, 376-379` — نفس عيب `TD-04`!) | **HIGH** |
| 12 | `PartyStatementRepository.kt` | `buildPartyStatement`, `updatePartyGovernance` | **غياب كامل (د1): `0` RBAC / `0` عضوية حية** | لا | نعم (`updatePartyGovernance`) | يسمح بتعديل حد الائتمان وحوكمة الطرف دون فحص صلاحية RBAC | **HIGH** |
| 13 | `ThermalPrinterRepository.kt` | `savePrinterProfile`, `deletePrinterProfile`, `printInvoiceOrReceipt`, `printVoucher` | **غياب كامل (د2 — تشغيلي): `0` RBAC / `0` عضوية حية** | لا | نعم | غير مالي لكنه يعدل/يحذف إعدادات طابعات المنشأة دون RBAC | **LOW** |
| 14 | `DocumentSequenceRepository.kt` | `nextDocumentNumber`, `logNearDuplicateOverride` | **غياب كامل (د2 — مساعد داخلي): `0` RBAC / `0` عضوية حية** | لا | نعم (`withTransaction`) | مستودع مساعد داخلي يُستدعى من المستودعات العليا (يُحصّن عبر المستودعات المستدعية) | **LOW** |
| 15 | `SyncOutboxRepository.kt` | `enqueueMutation`, `reconcileLocalOutbox`, `flushNow`, `retryFailed`, `clearSyncedHistory` | **غياب كامل (د2 — تشغيلي): `0` RBAC / `0` عضوية حية** | لا | جزئي | `OUTBOX_REQUEST_HASH_REQUIRED` و`STANDALONE_LOCAL_LEDGER_ISOLATED` مفعّلان (`TD-02`)، لكن `clearSyncedHistory`/`flushNow` بلا RBAC ولا يوجد عميل REST نحو PostgreSQL بعد | **MEDIUM** |

---

## 4. سجل العيوب والمخاطر المصنَّف (بالأدلة السطرية وأثر `Room v8`)

| المعرّف | الخطورة | الموقع الفعلي (`file:line`) | وصف العيب والقاعدة المنتهَكة | هل يتطلب تعديل مخطط `Room v8` (`8.json`)؟ | خطة المعالجة المقترحة (`Batch 2` أو تصعيد) |
|---|---|---|---|---|---|
| `AUD-01` | **CRITICAL** | `11` مستودعاً بغياب كامل (`8` مالية/تجارية + `3` تشغيلية/مساعدة) + `1` تطبيق جزئي (`InventoryAndGovernanceRepository`) + `2` PIN/Maker-Checker فقط (`HrAndGovernanceRepository`, `CompanyProvisioningRepository`) — التفصيل الكامل في جدول `§3.1` | **قصور واسع في تحقق العضوية الحية وصلاحيات RBAC (`14/15` مستودعاً فيها غياب كامل أو جزئي؛ `1/15` فقط مطبّق كاملاً هو `DocumentAttachmentRepository`)**: **`11` مستودعاً** (`8` مالية/تجارية + `3` تشغيلية/مساعدة) تفتقر بالكامل إلى `RbacEngine` و`getLocalUserById`، و**`1` مستودع** (`InventoryAndGovernanceRepository`) يغطي 6 دوال فقط ويترك 7 دوال مكشوفة، و**`2` مستودعان** (`HrAndGovernanceRepository`, `CompanyProvisioningRepository`) يستخدمان `RbacEngine` لـ PIN أو `Maker-Checker` فقط دون `requirePermission`/`hasPermission` أو استعادة عضوية المنفّذ الحية (`AGENTS.md §3` / `CON-09`). | **لا** (منطق Kotlin فقط داخل المستودعات) | إنشاء حارس موحّد `ActorAuthorizationGuard.requireActivePermission(companyId, actorUserId, permission)` وتطبيقه في جميع دوال الكتابة والترحيل الحساسة في الدفعة 2 مع اختبارات سلبية لكل مسار. |
| `AUD-02` | **CRITICAL** | `DomainModels.kt:227,237,271,355,373`؛ `LedgerRepository.kt:306,385,405,454,514,544`؛ `CommercialRepository.kt:1661`؛ `InventoryAndGovernanceRepository.kt:83,129,183,228,280` | **بقاء هويات منفّذ افتراضية (`"usr-owner"` و`"owner"`)** في نماذج الأوامر الأساسية و3 مستودعات، مما يسمح بالترحيل دون منفّذ فعلي موثّق ويُبقي **`TD-04` مغلقاً جزئياً فقط**. | **لا** (`PrintingAndAttachmentsV7Entities.kt:61` يُفحص بعناية قبل لمس `@Entity` لتجنب أي تغيير في `8.json`) | إزالة جميع القيم الافتراضية `"usr-owner"` و`"owner"` وإلزام تمرير `actorUserId` حي ومفحوص من قاعدة البيانات. |
| `AUD-03` | **CRITICAL** | `RentalLeaseRepository.kt:193-798` (6 عمليات: `L224, L340-396, L507, L579, L658-675, L754`)؛ `BranchAndRecurringRepository.kt:133-210, 269-340` (`L154, L289`) | **خرق الذرية المحاسبية (`Non-Atomic Ledger Posting`)**: ترحيل قيود/فواتير/سندات في دفتر الأستاذ **خارج** `db.withTransaction` قبل حفظ الكيانات المرافقة (عقود الإيجار، الأقساط، القوالب المتكررة). أي استثناء لاحق يترك قيداً محاسبياً يتيماً مُرحَّلاً لا يمكن حذفه (`AGENTS.md §2`). | **لا** (إعادة هيكلة `db.withTransaction` حول العملية الكاملة) | إحاطة كل عملية كاملة بـ `db.withTransaction` واحد ذري في الدفعة 2 مع اختبار سلبي لمحاكاة الفشل والتراجع الكامل (`Rollback`). |
| `AUD-04` | **CRITICAL** | `MizanDatabase.kt:760-886` (`13` Trigger فقط) | **غياب Trigger `Append-Only` لجدول `exchange_rates` على SQLite** (إمكانية `UPDATE/DELETE` لأسعار الصرف التاريخية على مستوى القاعدة)، وغياب Trigger فحص توازن القيود عند الإدراج في SQLite مقارنةً بـ PostgreSQL (`AGENTS.md §2`). | **تحقق إلزامي (`Hard Escalation` إذا غيّر `8.json`)**: إضافة Triggers في `RoomDatabase.Callback.onOpen` **لا تغيّر `8.json`**، بينما إضافة `@ForeignKey` في الكيانات تغيّر `8.json` وتستلزم قرار مالك مستقل! | إضافة `trg_exchange_rates_no_update` و`trg_exchange_rates_no_delete` في `onOpen` بعد إثبات ثبات بصمة `8.json`، وتصعيد أي حاجة لـ `@ForeignKey` أو عمود جديد للمالك. |
| `AUD-05` | **HIGH** | `RentalLeaseRepository.kt:183-191` (`10` أكواد صلبة)؛ `ImportStagingRepository.kt:260-266, 376-379` (`5` أكواد صلبة) | **أكواد حسابات احتياطية صلبة (`Hardcoded CoA Fallbacks`)** مثل `"1250", "2150", "3010", "4150", "5250", "1200", "5100", "4100", "1120", "2110"` — نفس عيب `TD-04` وخرق مباشر لـ `CON-13` و`AGENTS.md §8`. | **لا** | فرض `PostingMap` نشط وقابل للترحيل (`Fail-Closed`) بلا أي رموز حسابات صلبة في الدفعة 2. |
| `AUD-06` | **HIGH** | `MizanErpViewModel.kt:505`؛ `MonetizationViewModel.kt:239`؛ `SupportFeedbackViewModel.kt:180,207` | **تجاوز طبقة المستودعات بالكتابة المباشرة على DAO من داخل `ui/viewmodel/`** (`updateCompany`, `upsertLicenseState`, `upsertFeedback`) دون مرور بحراسة RBAC أو سجل التدقيق. | **لا** | نقل هذه الكتابات إلى المستودعات المختصة مع تحقق الصلاحية وتسجيل التدقيق في الدفعة 2. |
| `AUD-07` | **HIGH** | `CommercialRepository.kt:1052-1176, 1178-1633, 1733-1805` | **غياب فحص رصيد الخزينة السالب عند الصرف/التحويل** في `postVoucher`، وغياب التحقق من `requestHash` عند إعادة استخدام `idempotencyKey` في `postStockAdjustment` و`transferInventory` و`runMonthlyDepreciation` (تُعيد السجل القديم بصمت دون فحص تطابق الحمولة!). | **تحقق `Room v8`!** جداول `stock_movements` و`depreciation_runs` يجب فحص وجود عمود `requestHash` فيها في `8.json` قبل التعديل؛ إن لم يوجد العمود ينطبق **شرط التصعيد الصارم (`Hard Escalation`)** ولا يُختلق حل شكلي! | فحص أعمدة `8.json` قبل الدفعة 2: معالجة حارس رصيد الخزينة (حسب سياسة المنشأة) فوراً، وتصعيد أي نقص عمود `requestHash` للمالك. |
| `AUD-08` | **HIGH** | `firestore.rules:55-85, 327-452` *(خارج الكود المصرّح بتعديله في الدفعة 1)* | **مخالفة معمارية صريحة لقرار `CON-10` على خادم Firebase:** قواعد `firestore.rules` تمنع `viewer` والموقوفين والمستخدمين غير الأعضاء، لكنها **لا تزال تسمح بالكتابة المباشرة في المجموعات المالية والتشغيلية** (`journalEntries`, `vouchers`, `invoices`, `rentalAssets`, `rentalContracts`, `rentalInstallments`, `rentalMaintenanceLogs`, `branches`, `members`, `invites`) **للأعضاء النشطين داخل مساحة العمل ذوي الأدوار المخوّلة** (`owner/admin/accountant/operator` عبر `canWriteFinancialDocs@L71-77` و`owner/admin` عبر `canManageBranches@L79-85`). رغم تعطيل الكتابة المالية في عميل Android (`TD-01`), لا يزال أي عضو نشط بدور مخوّل يستطيع (عبر عميل معدَّل أو استدعاء API مباشر) إنشاء سجلات مالية في Firestore خارج مرجعية PostgreSQL بالمخالفة الصريحة لـ `CON-10`. | **لا** (لكن تعديل ونشر `firestore.rules` يمسّ مورداً خارجياً — محظور دون موافقة المالك بموجب `AGENTS.md §9`) | **بانتظار قرار المالك:** الموافقة على تقسية `firestore.rules` (تقييد المجموعات المالية بـ `allow write: if false;`) وتحديث `firestore.test.js` لاحقاً. |
| `AUD-09` | **MEDIUM** | `CompanyProvisioningRepository.kt:223` مقابل `MoneyEngine.kt:83,112` مقابل `05-ACCOUNTING-ENGINE.md` | **تباين الثوابت المحاسبية:** `CompanyProvisioningRepository` يقيد `minorUnitScale` بـ `0..4` بينما `MoneyEngine` يسمح بـ `0..6` ويستخدم `QTY_SCALE = 100L` ثابتاً (منزلتان للكميات) مقابل `unit_scale` المرن و`NUMERIC(24,6)` في المواصفة. | **لا** لتوحيد `minorUnitScale`؛ تغيير `QTY_SCALE` يؤثر على البيانات القائمة في Room v8! | إدراج توحيد نطاق `minorUnitScale` (`0..4` أم `0..6`) وسياسة دقة الكميات (`QTY_SCALE`) ضمن قرارات المالك المطلوبة قبل الدفعة 2. |
| `AUD-10` | **MEDIUM** | `app/build.gradle.kts:112`؛ `README.md` *(محميان في الدفعة 1)* | استمرار تضمين حزمة `implementation(libs.firebase.ai)` في Gradle رغم إزالة استدعاءات Gemini من العميل (`TD-03`)، وتقادم `README.md` (لا يذكر `ADR-023`). | **لا** (لكنهما محميان في الدفعة 1) | رفع طلب قرار للمالك لتنظيف `libs.firebase.ai` وتحديث `README.md` في الدفعة 2. |
| `AUD-11` | **LOW** | `DocumentExporter.kt` (`SpreadsheetSanitizer.kt`), `MoneyEngine.kt`, `RbacEngine.kt`, `DocumentAttachmentRepository.kt` | **ضوابط إيجابية تم التحقق منها (`CODE PRESENT` + `TEST VERIFIED`):** صفر `Float/Double` في الحسابات المالية؛ `SpreadsheetSanitizer.formatSafeCsvCell` يحمي CSV Formula Injection؛ `PBKDF2WithHmacSHA256` (`32,000` دورة) لـ PIN؛ حماية Path Traversal + عزل `companyId` في المرفقات؛ `enforceMakerChecker` في الموافقات. | **لا** | الحفاظ عليها وتوسيع تغطية الاختبارات السلبية حولها في الدفعة 2. |

---

## 5. إعادة التقييم المستقل لـ `TD-01` حتى `TD-06` (فحص مستقل كامل)

| المعرّف | الوصف | الحالة المُدَّعاة سابقاً | النتيجة المستقلة الفعلية | تصنيف الأدلة الدقيق | الثغرات المتبقية إن وجدت |
|---|---|---|---|---|---|
| `TD-01` | إيقاف استخدام Firestore كدفتر مالي (`CloudSyncRepository.kt`) | `CLOSED` | **مغلق جزئياً (العميل مغلق بوضع Fail-Closed؛ خادم `firestore.rules` ما زال يخالف `CON-10` للأعضاء النشطين المخوّلين!)** | العميل: `CODE PRESENT` + `BUILD VERIFIED` + `TEST VERIFIED`؛ الخادم: **`ARCHITECTURAL/POLICY GAP OPEN`** | دوال `syncLocalCompanyToCloud` والدعوات والأعضاء والاستعادة تعيد `FIRESTORE_FINANCIAL_LEDGER_PROHIBITED`؛ وتبقى 4 دوال غير مالية (`users`, `subscription`, `quotaUsage`, `beta_feedback`). **لكن `firestore.rules:327-452` لا يزال يسمح للأعضاء النشطين ذوي الأدوار المخوّلة (`owner/admin/accountant/operator`) بالكتابة المالية المباشرة (`AUD-08`)!** |
| `TD-02` | فرض `requestHash` وفصل الدفتر المحلي في `SyncOutboxRepository.kt` | `CLOSED` | **مغلق محلياً (`Fail-Closed` حقيقي) — التكامل السحابي غير منفّذ بعد** | محلياً: `CODE PRESENT` + `BUILD VERIFIED` + `TEST VERIFIED`؛ التكامل السحابي: **`NOT VERIFIED`** | `enqueueMutation` يرفض `idempotencyKey` أو `requestHash` الفارغين؛ `flushNow` يعزل `LOCAL_COMMITTED` (`STANDALONE_LOCAL_LEDGER_ISOLATED`). لكن لم يُربط بعد بعميل REST نحو PostgreSQL، ودالة `clearSyncedHistory` بلا RBAC. |
| `TD-03` | إزالة Gemini من العميل وتوجيهه عبر `ServerAiGateway` | `CLOSED` | **مغلق على مستوى كود Kotlin — التبعية والتكامل الخادمي مفتوحان** | كود Kotlin: `CODE PRESENT` + `BUILD VERIFIED` + `TEST VERIFIED`؛ التكامل الخادمي: **`NOT VERIFIED`** | صفر استدعاءات `Firebase.ai.generativeModel` في Kotlin؛ `AiPrivacySanitizer` و`UnconfiguredServerAiGateway` يعملان Fail-Closed. **لكن `app/build.gradle.kts:112` ما زال يضمّن `libs.firebase.ai` (`AUD-10`)، وبوابة الخادم الحقيقية لم تُبنَ بعد (الدفعة 3/4).** |
| `TD-04` | إزالة الأكواد الاحتياطية الصلبة وافتراضي `"owner"` في الحوكمة | `CLOSED` | **مغلق جزئياً فقط — عيب مفتوح (`PARTIALLY CLOSED / OPEN DEFECT`)!** | CoA + Variance: `TEST VERIFIED`؛ باقي المستودعات: **`OPEN DEFECT`** | أُغلق فقط `resolveInventoryVarianceAccountId` و`createLedgerAccount`/`toggleArchiveAccount`. **بينما لا تزال 5 دوال في `InventoryAndGovernanceRepository.kt` (`L83,129,183,228,280`) تحمل `actorUserId = "owner"` بلا RBAC، ولا تزال `RentalLeaseRepository.kt:183` و`ImportStagingRepository.kt:260` تستخدم أكواد حسابات صلبة (`AUD-02`, `AUD-05`)!** |
| `TD-05` | الحياد العالمي للقوالب والضرائب (`CompanyProvisioningRepository.kt`) | `CLOSED` | **مغلق (`CLOSED`) مع ملاحظة تباين `minorUnitScale`** | `CODE PRESENT` + `BUILD VERIFIED` + `TEST VERIFIED` | `ProvisioningTemplateOptions.EMPTY` و`includeOptionalPresetTaxRates = false` يعملان بصورة صحيحة. تبقى ملاحظة تباين `minorUnitScale in 0..4` مقابل `0..6` في `MoneyEngine` (`AUD-09`). |
| `TD-06` | `src/pwa/offlineDrafts.ts` و`src/pwa/offlineSync.ts` في الويب | اعتُبر محسوماً ضمنياً في مسودات سابقة | **مفتوح / غير محسوم (`OPEN / UNDECIDED`)** | `NOT VERIFIED` / `PROHIBITED WITHOUT OWNER DECISION` | الملفان لا يوجدان في مستودع Android الحالي، ولا يوجد قرار مالك صريح ومستقل يأمر بحذف وظائف أوفلاين قائمة في الأرشيف القديم. **يُمنع تنفيذه ضمنياً في أي دفعة حتى قرار مالك مستقل.** |

---

## 6. الثوابت المحاسبية ومطابقتها للمصادر المعتمدة

التحقق المباشر من `public/assets/aistudio/MIZAN_Codex_Sourcebook_Full_fef3356b.md` (`05-ACCOUNTING-ENGINE.md`، الأسطر `1545–1605`، `2936`، `3109`، `8579`) و`docs/v2_migration/GOLDEN_ACCOUNTING_VECTORS_22.json`:
- **مثبَت في المصادر المعتمدة (`05-ACCOUNTING-ENGINE.md` + `GOLDEN_ACCOUNTING_VECTORS_22.json`):**
  - تمثيل المبالغ بـ `BIGINT` للوحدات الصغرى (`minor_units`) ومنع `FLOAT/REAL/DOUBLE`.
  - دقة أسعار الصرف: `NUMERIC(18,6)` مع تثبيت تاريخي (`Append-Only`) واتجاه تسعير `Base Major / Foreign Major`.
  - قاعدة التقريب في المتجهات الذهبية (`FX-REALIZED`, `FX-UNREALIZED`, `ROUNDING`): `HALF_AWAY_FROM_ZERO`.
- **غير محسوم نهائياً ويُرفع للمالك قبل الدفعة 2/3:**
  1. توحيد السقف الأعلى لـ `minor_unit_scale` بين `CompanyProvisioningRepository` (`0..4`) و`MoneyEngine` (`0..6`).
  2. إبقاء `QTY_SCALE = 100L` (منزلتان) على Android `Room v8` لحماية البيانات القائمة مقابل دعم `unit_scale` المتغير (`NUMERIC(24,6)`) في PostgreSQL وكيفية الربط بينهما عند المزامنة.

---

## 7. قرارات المالك المطلوبة قبل بدء الدفعة الثانية (`Batch 2`)

1. **إغلاق فجوة `firestore.rules` (`AUD-08`):** هل توافق على تقييد كتابات المجموعات المالية في `firestore.rules` بـ `allow write: if false;` وتحديث `firestore.test.js` في الدفعة 2 (دون نشر تلقائي للإنتاج)؟
2. **تنظيف `libs.firebase.ai` وتحديث `README.md` (`AUD-10`):** هل توافق على إزالة/تعليق `implementation(libs.firebase.ai)` من `app/build.gradle.kts` وتحديث `README.md` في الدفعة 2؟
3. **قرار `minor_unit_scale` و`QTY_SCALE` (`AUD-09`):** هل يُوحَّد النطاق على `0..6` في `CompanyProvisioningRepository` مع إبقاء `QTY_SCALE = 100L` في `Room v8` (حفاظاً على التجميد) وتوثيق محوّل الدقة عند المزامنة؟
4. **قرار `TD-06`:** يبقى `OPEN / UNDECIDED` إلى أن يصدر قرار مالك صريح بشأن التعامل مع ملفات الأوفلاين التاريخية في مستودع الويب المنفصل.
5. **قاعدة التصعيد الصارم لـ `Room v8`:** إذا تبيّن عند تنفيذ الدفعة 2 أن إصلاح `AUD-07` (`requestHash` على `stock_movements` / `depreciation_runs`) أو `AUD-04` (`@ForeignKey`) يتطلب تعديل مخطط `Room v8` (`8.json`)، يُوقَف ذلك البند فوراً ويُرفع للمالك بقرار مستقل دون أي حلول شكلية.
