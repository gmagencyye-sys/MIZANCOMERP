# MIZAN ERP — التقرير التنفيذي الموحّد والمواصفة المرجعية الموحدة للمنصة المتكاملة

- **تاريخ الإعداد والتحقق المباشر من الكود:** `2026-12-11`
- **الحالة:** `PRE_EXECUTION_REVIEW` — توثيق وتخطيط فقط (**صفر تعديلات** على `/app/` أو ملفات Gradle أو قاعدة البيانات أو Firebase أو المصادر المرجعية القديمة).
- **مسار الحفظ المستقل:** `docs/unified_spec/MIZAN_EXECUTIVE_REPORT_AND_UNIFIED_SPEC.md`

---

## منهجية وسوم التحقق المعتمدة في هذه الوثيقة

لا يُعتبر وجود الشيفرة دليلاً على اكتمال الوظيفة أو سلامتها. تُقاس كل وحدة بالوسوم الخمسة الصارمة التالية:

| الوسم | المعنى المُلزِم |
|---|---|
| `CODE PRESENT` | الشيفرة موجودة فعلياً على القرص بعد الفحص المباشر؛ **لا يثبت** تشغيلها أو خلوها من الأخطاء. |
| `BUILD VERIFIED` | تم تجميع الكود بنجاح عبر أداة البناء (`compile_applet`, `EXIT_CODE=0`). |
| `TEST VERIFIED` | تم تشغيل اختبار وحدة فعلي (JVM JUnit) ونجح (`RUN` و`0` فشل). |
| `INTEGRATION VERIFIED` | تم تشغيل اختبار تكامل حقيقي ضد قاعدة بيانات حقيقية (`SQLite/Room` أو `PostgreSQL` حقيقي) أو واجهة/خادم فعلي ونجح. |
| `NOT VERIFIED` | لم يُشغَّل اختبار يثبت السلوك الفعلي في وقت التشغيل أو تعذّر الوصول للمصدر. |

---

## 1. الحالة الفعلية الحالية للمشروع (بفحص الملفات المباشر — دون اعتماد ملخصات قديمة)

### 1.1 جرد مساحة العمل الفعلية (`/app/applet`)
- **الهوية الفعلية:** تطبيق **Android Native (`Kotlin + Jetpack Compose + Material 3`)**؛ `applicationId = "com.aistudio.mizanerp.qvrkzm"`، `versionName = "3.3.0"`، `compileSdk = 36`، `minSdk = 26`.
- **حجم الشيفرة الفعلي:** `126` ملف Kotlin إنتاجي + `9` ملفات اختبار (`8` ملفات كيانات، `9` DAOs، `16` مستودعاً، `24` ملف domain، `23` ViewModel، `30` شاشة/نافذة + `MizanAppRoot.kt`).
- **قاعدة البيانات الحالية:** `Room SQLite` (`MizanDatabase`, `version = 8`) تضم **63 جدولاً** و**13 مشغّلاً (`SQLite Triggers`)** تمنع `UPDATE/DELETE` على القيود والسطور وسجل التدقيق وتقفل دقة العملة والعملة الأساس والحسابات والفترات بعد الترحيل.
- **المخططات المصدرة المتوفرة:** `app/schemas/.../{6.json, 7.json, 8.json}` فقط (`1.json..5.json` غير موجودة على القرص).
- **طبقة السحابة الحالية:** `Firebase Auth` + `Cloud Firestore` (`firestore.rules`, `firestore.test.js`, `firebase-blueprint.json`, `CloudSyncRepository.kt`) + `SyncOutboxEntity` + `Firebase AI Logic` (`Firebase.ai`). اعتماد `Firestore` كمصدر حقيقة مالية (`CLOUD_POSTED`) مصنّف **`BLOCKED`**.
- **الاعتماديات الاختبارية المثبتة في `app/build.gradle.kts`:** تحتوي السطر `117` على `testImplementation(libs.junit)` فقط — **لا يوجد `Robolectric` ولا `room-testing` ولا اختبارات UI**.
- **ملحوظة نظافة بناء مرصودة بالفحص المباشر:** `libs.play.services.ads` لا تزال موجودة في `app/build.gradle.kts:104` رغم تعطيل الإعلانات (`ADMOB_ENABLED = false`) وإزالة `MobileAdsInitProvider` من `AndroidManifest.xml`.

### 1.2 إعادة الفحص المباشر للنواقص الستة المحددة سابقاً (حالة اليوم)

| النقص المرصود | نتيجة إعادة الفحص المباشر في الكود اليوم | الحالة |
|---|---|---|
| **1. CRUD للمستودعات** | `CommercialDao.insertWarehouse` مستدعى فقط في `CompanyProvisioningRepository.kt:475` و`MizanDemoSeeder.kt`. **لا يوجد** `createWarehouse` / `updateWarehouse` / `archiveWarehouse` ولا شاشة إنشاء مستودع بعد التأسيس. | **ما زال قائماً** |
| **2. CRUD للصناديق والحسابات البنكية** | `CommercialDao.insertTreasuryAccount` مستدعى فقط في `CompanyProvisioningRepository.kt:488,503` و`MizanDemoSeeder.kt`. **لا يوجد** إنشاء أو تعديل صناديق أو بنوك إضافية بعد التأسيس. | **ما زال قائماً** |
| **3. إدارة معدلات الضرائب والإقرارات الضريبية** | `CommercialDao.insertTaxRate` مستدعى فقط عند التأسيس/الديمو. **لا يوجد** شاشة/دالة إدارة معدلات الضريبة ولا تقرير **إقرار ضريبي (`VAT Return`)** ولا ضريبة استقطاع. | **ما زال قائماً** |
| **4. Idempotency لعقود الإيجار** | `OperationRequestHashGuard.hashRentalContractCreation` مُعرّفة (السطر `54`) لكنها **غير مستدعاة إطلاقاً** في `RentalLeaseRepository.kt`! الدالة `createRentalContract` (الأسطر `294–402`) لا تزال تستخدم مفاتيح مشتقة من `contractId` العشوائي (`rcnt-dep-$contractId`, `rcnt-lto-orig-$contractId`, `rcnt-lto-down-$contractId`, `rcnt-op-adv-$contractId`). كذلك `collectRentalInstallment`, `completeLeaseToOwnOwnershipTransfer`, `settleDepositAndCloseContract` بلا `requestHash`. فقط `createRentalAsset` و`recordAssetMaintenanceExpense` مربوطتان. | **ما زال قائماً** |
| **5. تقارير الفروع** | الفحص المباشر لـ `ReportSqlDao.kt` و`domain/reports/` و`ReportsViewModel.kt` أثبت **صفر استخدام لـ `branchId`** (`NO_BRANCH_FILTER_IN_REPORTS`). | **ما زال قائماً** |
| **6. اختبارات تكامل قاعدة البيانات والأمان والاستعادة وعزل الطباعة** | البحث في `app/src/test/` أثبت **`NONE_FOUND`** لأي `Robolectric` أو `Room.inMemoryDatabaseBuilder` أو استدعاء لـ `ThermalPrinterRepository`. كما أن `firestore.test.js` (`13` اختباراً) لم تُشغّل، و`RbacEngine.PBKDF2_ITERATIONS` لا تزال `32_000` (مقابل `210_000` في النسخ الاحتياطي). | **ما زال قائماً** |

### 1.3 المصادر التي تعذّر الوصول إليها (توثيق صريح دون استنتاج)
- ملفات حزمة Codex التاريخية غير موجودة في `/app/applet` ولا يمكن استنتاج محتواها التفصيلي: `AGENTS.md`، `GEMINI.md`، `docs/PROJECT_MASTER_STATUS.md`، وثائق المواصفة الـ 21 (`00-INDEX.md`..`20-DATA-AND-API-CONTRACT-CATALOG.md`)، `migrations/0001..0039`، `src/` (316 اختباراً قديماً)، `apps/flutter/`، ومجلد `.git`، ومخططات `1.json..5.json`.
- ما هو متاح ومقروء فعلياً من التاريخ هو: الملفات المرجعية الستة في `public/assets/aistudio/` (`515 KB`) + `implementation_plan.md` + كامل كود Android v8.

---

## 2. ما اكتمل وما لم يكتمل (فصل صارم بالأدلة)

| المجال | `CODE PRESENT` | `BUILD VERIFIED` | `TEST VERIFIED` (JVM فقط) | `INTEGRATION VERIFIED` |
|---|---|---|---|---|
| **النواة المحاسبية (`MoneyEngine`, `Ledger`, `Triggers`, `Periods`, `FX`)** | نعم (كامل كودياً) | نعم (`compile_applet`) | جزئي (`MoneyEngineTest`, `Phase1ClosureVerificationTest`) | **`NOT VERIFIED`** (0 اختبارات SQLite/Triggers) |
| **العمليات التجارية (`Sales`, `Purchases`, `POS`, `Parties`, `Recurring/Installments`)** | نعم (مع نواقص CRUD) | نعم | جزئي (`MegaSprint1`, `Phase1SecurityHardening`) | **`NOT VERIFIED`** (0 اختبارات Room/UI) |
| **المخزون والمستودعات (`FIFO/WAVG`, `Barcodes`, `Price Tiers`, `Stock Count`)** | جزئي (بلا إنشاء مستودعات) | نعم | جزئي (`MegaSprint1`, `MizanEnterpriseTest`) | **`NOT VERIFIED`** |
| **التأجير والتمليك (`Rentals & Lease-to-Own`)** | جزئي (فجوة `requestHash` في العقود) | نعم | جزئي (الرياضيات فقط في `MizanV3ReleaseTest`) | **`NOT VERIFIED`** |
| **الخزينة والأصول الثابتة (`Treasury`, `Exchange`, `Reconciliation`, `Fixed Assets`)** | جزئي (بلا إنشاء صناديق/بنوك) | نعم | الصرافة وتحويل العملات فقط (`Fixed Assets`: **0 اختبارات**) | **`NOT VERIFIED`** |
| **الموارد البشرية والرواتب والحوكمة (`HR`, `Payroll`, `Expenses`, `RBAC`, `Maker-Checker`)** | نعم (أدوار 5 × صلاحيات 25) | نعم | المنطق المجرد فقط (`MizanEnterpriseTest`, `Phase1ClosureVerification`) | **`NOT VERIFIED`** |
| **الضرائب (`TaxRate`, `ZATCA Phase-1`)** | محدود (بلا CRUD ضرائب وبلا `VAT Return`) | نعم | حساب `bps` وZATCA `SA`-only فقط | **`NOT VERIFIED`** |
| **التقارير والتصدير والطباعة والمرفقات والنسخ الاحتياطي** | نعم (بلا تقارير فروع وبلا `VAT Return`) | نعم | تعقيم CSV/XLSX، `ESC/POS`، تشفير ومحاكاة الاستعادة (`ThermalPrinterRepository`: **0 اختبارات**) | **`NOT VERIFIED`** (`PRAGMA` الحقيقي والأجهزة الفعلية غير مختبرة) |
| **السحابة والذكاء الاصطناعي (`Firestore`, `Outbox`, `Firebase.ai`)** | نعم (`CLOUD_POSTED BLOCKED`) | نعم | شارة المزامنة، تحليل JSON، RBAC المستشار فقط | **`NOT VERIFIED`** (`firestore.test.js` `NOT RUN`) |
| **الويب `Web PWA` و`Backend REST API` و`PostgreSQL`** | **غير موجود (`0` ملفات)** | **غير موجود** | **غير موجود** | **غير موجود** |

---

## 3. قائمة المخاطر والتعارضات الحرجة

1. **تعارض القالب والبيئة (`Android Applet` مقابل `Full-Stack Web`):** مساحة `/app/applet` الحالية هي قالب **Android Gradle**؛ لا تملك أداة `restart_dev_server` ولا نافذة Web Preview ولا أداة `set_up_cloud_sql` ولا زر نشر `Cloud Run`، ولا تحتوي `psql` أو `postgres` أو `docker` أو `gcloud`.
2. **ثغرة الترحيل السحابي (`CLOUD_POSTED BLOCKED`):** إبقاء `Firestore` كخلفية وحيدة دون خادم `PostgreSQL` يمنع الترحيل المالي المتعدد المستخدمين الموثوق خادمياً.
3. **غياب الاختبار التنفيذي لقواعد البيانات (`INTEGRATION VERIFIED = 0`):** نجاح `62` اختبار JVM ونجاح البناء لا يثبتان سلامة الـ 13 Trigger ولا `MIGRATION_5_6` ولا `FIFO` ولا `ReportSqlDao` ولا `verifyRestoredDatabaseIntegrity`.
4. **ثغرة `Idempotency` في عقود التأجير:** `createRentalContract` وما يليها في `RentalLeaseRepository` معرضة لتكرار الترحيل أو عدم كشف تعديل الحمولة عند إعادة الإرسال.
5. **ثغرات تشغيلية حقيقية للشركات الجديدة:** غياب إنشاء المستودعات والصناديق/البنوك ومعدلات الضرائب بعد التأسيس يقيّد الاستخدام الفعلي فوراً.
6. **مخاطر التكلفة والفوترة (`$0` المستهدف):**
   - `Google Cloud Storage (GCS)` يتطلب `Cloud Billing` حتى لـ `Always Free`.
   - `Cloud SQL` القياسية خارج `AI Studio Starter Tier` لا تملك `Always Free` دائماً.
   - `Google AI Pro` (`$10/شهر`) لا يعني مجانية مفتوحة لكل خدمات Google Cloud ولا يوقف الفوترة تلقائياً في حال ربط `Postpay` دون سقف توقف صلب.
7. **مخاطرة دقة `64-bit` في `JSON/JavaScript`:** استخدام `JS Number` سيفقد الدقة فوق `2^53 - 1`؛ لذا يجب فرض `BigInt` وتسلسل المبالغ كنصوص عشرية صحيحة في كل عقود REST/JSON.
8. **فقدان السياق بسبب ضغط المحادثة وغياب `.git`:** يجب حفظ كل مواصفة وحالة مرحلة في مجلد توثيق مستقل على القرص (`docs/unified_spec/`) مع بصمات `SHA-256`.

---

## 4. المواصفة الموحدة للوحدات المحاسبية والتجارية الـ 19

> **الثوابت العالمية المشتركة الملزمة لكل الـ 19 وحدة (غير قابلة للتنازل):**
> - **الحيادية العالمية:** صفر دولة أو عملة أو ضريبة أو شجرة حسابات أو نشاط مفروض افتراضياً (القوالب اختيارية فقط).
> - **دقة المال:** `Long` (`64-bit`) + `BigInteger` في Kotlin، و`BIGINT` في PostgreSQL، و`BigInt` + نصوص عشرية في JSON/TypeScript — **صفر `FLOAT`/`REAL`/`DOUBLE`**.
> - **أسعار الصرف:** تسعير مباشر بدقة ثابتة `6` خانات (`NUMERIC(18,6)` / مقياس `1_000_000`) مثبّتة تاريخياً في المستند المرحّل؛ قفل دقة العملة وعملة الأساس بعد أول قيد مرحّل.
> - **الأستاذ الصارم:** توازن `SUM = 0` لكل عملة على حدة ولعملة الأساس عبر `fx_position`؛ `Append-Only` (منع `UPDATE/DELETE` بمشغّلات قاعدة البيانات)؛ التصحيح حصراً بقيد عكسي فريد بتاريخ `>=` تاريخ القيد الأصلي؛ وفرض العزل (`workspace_id`, `ae_id`) و`RBAC` على الخادم وقاعدة البيانات.

### مصفوفة المواصفة الموحدة (البنود الـ 8 لكل وحدة)

| # | الوحدة | 1. الوظائف الموجودة فعلياً (Android) | 2. الوظائف الناقصة | 3. قواعد العمل المحاسبية المحفوظة | 4. الجداول والعلاقات المطلوبة | 5. الصلاحيات والموافقات | 6. عمليات `Idempotency + requestHash` | 7. الاختبارات اللازمة | 8. ضمان التكافؤ بين Android وBackend |
|---|---|---|---|---|---|---|---|---|---|
| **1** | **دليل الحسابات والفترات والقيود والعكس** | قيود متعددة العملات، مسودات، عكس، خرائط ترحيل، قائمة تحقق إغلاق فترة، إعادة فتح مدقّقة، إغلاق سنوي، إعادة تقييم FX (`CODE PRESENT` / `TEST VERIFIED` جزئي) | اختبارات SQLite/PG للـ Triggers، مقارنة سنوات مالية، تصنيف `reportCategory`/`cashFlowClass` بدل بادئات الأكواد | `SUM=0` لكل عملة وبالأساس، `Append-Only`، عكس فريد بتاريخ `>=` الأصلي، قفل الحساب والعملة والفترة بعد الترحيل | `companies/aes`, `ledger_accounts`, `fiscal_periods`, `journal_entries`, `postings`, `journal_drafts`, `journal_draft_lines`, `posting_maps`, `period_close_logs`, `fx_revaluation_runs`, `audit_logs`, `entry_counters` | `ledger.post`, `ledger.reverse`, `ledger.draft`, `ledger.close_period`, `ledger.reopen_period` (`Maker-Checker`), `ledger.fx_revalue` | `postJournalEntry`, `reverseJournalEntry`, `postJournalDraft`, `runAnnualClose`, `runUnrealizedFxRevaluation` | اختبارات Triggers الحقيقية (رفض تعديل/حذف، رفض غير متوازن، رفض فترة مغلقة، إعادة إرسال بحمولة معدّلة = `409`) | عقد `Golden Fixtures` مشترك (`JSON`) لمحرك `MoneyEngine` ↔ `MoneyEngineTS` + تطابق أرصدة دفتر اختبار كامل (`0` فرق) |
| **2** | **الأستاذ العام وميزان المراجعة والقوائم المالية** | 8 تبويبات تقارير (`ReportSqlDao` + `ReportCalculator`) + مراجعة حركات يومية (`CODE PRESENT`) | **تقارير مفلترة بالفرع (`branchId`)**، إقرار ضريبي، مقارنة فترتين، اختبارات SQL حقيقية | الرصيد الافتتاحي قبل `fromDate`، معادلة الميزانية `Assets = Liabilities + Equity + NetIncome`، مطابقة الدفاتر الفرعية مع `GL = 0` | قراءة تجميعية مفهرسة من `postings`, `journal_entries`, `ledger_accounts`, `branches` + حقول `report_category` و`cash_flow_class` | `reports.view` + `inventory.view_cost` لكشف الهوامش والتكاليف | قراءة فقط (تتحقق من صحة نطاق التاريخ `fromDate <= toDate`) | اختبارات SQL تقارير مركّبة (افتتاحي + فترة + عملات متعددة + فروع) ومطابقة الميزانية | تشغيل نفس سيناريو الدفتر على Android وPostgreSQL ومقارنة كل صف بالوحدة الصغرى (`Diff = 0`) |
| **3** | **العملاء والموردون (الأطراف والذمم)** | سجل أطراف، كشف حساب تفصيلي، أعمار ذمم `AR/AP`، حوكمة حد الائتمان وشريحة التسعير، `OverpaymentPolicy` (`CODE PRESENT`) | CRUD تعديل/أرشفة شامل للأطراف، مشاركة هوية الطرف عبر `Workspace` مع عزل رصيده لكل `AE` | رصيد الطرف مشتق من القيود والدفعات، مطابقة `AR/AP` مع حسابات المراقبة في `GL`، منع تجاوز حد الائتمان وفق السياسة | `parties`, `payment_allocations` مرتبطة بـ `invoices`, `vouchers`, `postings` | `commercial.invoice`, `commercial.order`, `treasury.voucher`, `reports.view` | `updatePartyGovernance` (سجل تدقيق) + تخصيص الدفعات | اختبارات كشف الحساب بالرصيد الافتتاحي + مطابقة `AR/AP` مع `GL` + عزل `AE` | تطابق رصيد كل طرف وتقسيم فئات الأعمار (`0-30/31-60/61-90/90+`) بين النظامين |
| **4** | **المبيعات والمشتريات (الفواتير والأوامر والإشعارات)** | مسودات وترحيل فواتير ومرتجعات بيع/شراء، عروض أسعار وأوامر، إشعارات دائنة/مدينة، فواتير دورية وأقساط، كمية مجانية ورسوم سطرية (`CODE PRESENT`) | سند استلام بضاعة (`GRN`)، تسليم جزئي للأوامر، جدولة آلية للفواتير الدورية، اختبارات SQLite/PG | معاملة ذرية واحدة: فاتورة + قيد أستاذ + حركة مخزون/COGS + تخصيص دفع + ترقيم فريد؛ تخفيف المتوسط المرجح بالكمية المجانية | `invoices`, `invoice_lines`, `trade_orders`, `trade_order_lines`, `credit_debit_notes`, `payment_allocations`, `document_counters`, `recurring_invoice_templates`, `installment_plans`, `installment_items` | `commercial.invoice`, `commercial.order`, `commercial.credit_note` | `postInvoice`, `convertTradeOrderToInvoice`, `submitCreditDebitNote`, `executeRecurringTemplateNow`, `collectInstallment` | اختبارات `Free Qty`، خصم/رسوم سطرية، تقسيم أقساط بلا فقد، مرتجعات، `IDEMPOTENCY_CONFLICT` | مقارنة قيود الفاتورة وCOGS وصافي الذمم لـ 10 فواتير مرجعية بين Android وBackend |
| **5** | **المخزون والمستودعات والتكلفة والتقييم** | أصناف، وحدات قياس (`BigInteger`), تعدد باركود ومعامل تعبئة، شرائح أسعار، `FIFO`/متوسط مرجح، تسويات، تحويل بين مستودعين، جلسات جرد بـ `Maker-Checker` (`CODE PRESENT`) | **CRUD كامل للمستودعات (`create/update/archive`)**، تتبع `Batch/Expiry/Serial` (اختياري لاحقاً)، اختبارات `FIFO` وتزامن | منع المخزون السالب افتراضياً، الرصيد مشتق من الحركات لا يُعدّل يدوياً، قيمة المخزون تطابق حساب مراقبة المخزون في `GL`، قفل صفوف `FOR UPDATE` في PostgreSQL | `warehouses`, `inventory_items`, `warehouse_stocks`, `fifo_layers`, `stock_movements`, `units_of_measure`, `item_barcodes`, `item_price_tiers`, `stock_count_sessions`, `stock_count_lines` | `inventory.manage`, `inventory.view_cost`, `approval.decide` (`Maker-Checker` للجرد) + صلاحية جديدة `warehouses.manage` | `postStockAdjustment`, `transferInventory`, `postApprovedStockCount` | اختبارات تزامن `FIFO`، تحويل وحدات القياس، تحويل بين مستودعين، رفض تعديل الجرد بعد الاعتماد، ومطابقة `GL = 0` | تطابق تكلفة الوحدة المتبقية وقيمة المخزون النهائية في سيناريو شراء/مرتجع/بيع متعدد الطبقات |
| **6** | **نقاط البيع (`POS`)** | فتح/إغلاق جلسة صندوق مع قيد عجز/زيادة، بيع سريع بباركود، دفع مختلط وحساب الباقي دون ترحيل الفائض للصندوق (`CODE PRESENT`) | تعليق سلة (`Hold Cart`)، مرتجع سريع من POS، اختبار عزل فشل الطباعة (`ThermalPrinterRepository`)، واختبارات DB | الباقي (`change`) يُحسب بدقة دون تضخيم رصيد الصندوق، ترحيل ذري للجلسة والمخزون والأستاذ، فشل الطابعة لا يلغي الفاتورة | `cash_sessions` + ربط بـ `invoices`, `payment_allocations`, `treasury_accounts` | `pos.operate`, `pos.close_session` (دون `inventory.view_cost` افتراضياً للـ `OPERATOR`) | `openCashSession`, `checkoutPosSale`, `closeCashSession` | اختبارات دفع مختلط، عجز/زيادة الإغلاق، عزل فشل الطباعة، وحجب التكلفة عن الكاشير | تطابق مجموع مبيعات الوردية وصافي الصندوق والباقي بين Android وWeb POS |
| **7** | **الخزينة والصناديق والبنوك والتسويات والصرافة** | سندات قبض/صرف/تحويل متعددة السطور ومتعددة العملات مع عمولة، تسوية بنكية يدوية، صرافة سريعة (`CODE PRESENT`) | **CRUD كامل للصناديق والحسابات البنكية**، استيراد كشف بنكي ومطابقة سطراً بسطر، اختبارات DB | توازن القيد لكل عملة وبالأساس عند التحويل بين عملتين مختلفين + ترحيل العمولة، ومنع العمولة السالبة | `treasury_accounts`, `vouchers`, `voucher_lines`, `bank_reconciliations` | `treasury.voucher` + صلاحية جديدة `treasury.manage_accounts` | `postVoucher`, `executeQuickExchange`, `recordBankReconciliation` | اختبارات تحويل `0/2/3` خانات مع عمولة، رفض عمولة سالبة، ومطابقة أرصدة الصناديق مع `GL` | تطابق قيد الصرافة والتحويل متعدد العملات مع `MegaSprint1` و`MegaSprint3` |
| **8** | **الأصول الثابتة والإهلاك والاستبعاد** | تسجيل أصل ثابت، إهلاك شهري خطي، استبعاد وربح/خسارة الاستبعاد، مطابقة أستاذ الأصول (`CODE PRESENT`) | تشغيل إهلاك جماعي، جدول إهلاك مستقبلي، طرق إهلاك إضافية، **والوحدة حالياً بـ 0 اختبارات** | منع تكرار إهلاك نفس الشهر للأصل، عدم تجاوز مجمع الإهلاك للتكلفة القابلة للإهلاك، إقفال التكلفة والمجمع عند الاستبعاد | `fixed_assets`, `depreciation_runs` مرتبطة بـ `journal_entries` | `assets.manage`, `assets.dispose` | `registerFixedAsset`, `runMonthlyDepreciation`, `disposeFixedAsset` | اختبارات دورة كاملة: تسجيل → إهلاك متعدد الأشهر → منع تكرار الشهر → استبعاد → مطابقة `GL = 0` | تطابق صافي القيمة الدفترية ومجمع الإهلاك وربح/خسارة الاستبعاد بين النظامين |
| **9** | **الرواتب والموارد البشرية والمصروفات** | سجل موظفين، توليد وصرف مسير رواتب، مطالبات مصروفات، اعتماد `Maker-Checker` (`CODE PRESENT`) | قسيمة راتب PDF، الحضور والإجازات والسلف (Post-V1)، اختبارات DB | لا يُصرف مسير رواتب أو مطالبة مصروف قبل الاعتماد، وفحص `requestHash` عند الاعتماد يمنع تعديل الحمولة بعد التقديم | `employees`, `payroll_runs`, `payroll_lines`, `expense_claims`, `approval_requests` | `hr.manage`, `payroll.run`, `expense.submit`, `approval.decide` (`Maker-Checker`) | `generatePayrollRun`, `disbursePayrollRun`, `submitExpenseClaim`, `reimburseExpenseClaim` | اختبارات التلاعب بالحمولة بعد التقديم، منع الاعتماد الذاتي، وترحيل الرواتب والمصروفات على DB حقيقية | تطابق صافي مسير الرواتب وقيود الصرف وحالة الاعتماد بين Android وBackend |
| **10** | **الضرائب والعملات وأسعار الصرف** | عملات `0/2/3` خانات، أسعار صرف مؤرخة `6` خانات، حساب ضريبة `bps`، `ZATCA Phase-1` لـ `SA` فقط (`CODE PRESENT`) | **CRUD لمعدلات الضرائب**، **تقرير الإقرار الضريبي (`VAT Return`)**، ضريبة استقطاع و`ZATCA Phase-2` (Post-V1) | الحياد العالمي (صفر دولة/عملة/ضريبة افتراضية)، قفل دقة العملة وعملة الأساس بعد أول قيد، ZATCA محصور بـ `country == "SA"` بوقت UTC حقيقي | `currencies`, `exchange_rates`, `tax_rates` + حقول ضريبة السطور في `invoice_lines` | `settings.manage`, `ledger.fx_revalue` + صلاحية جديدة `taxes.manage` | `addExchangeRateRevision` (مؤرخ) + حفظ/تعديل معدل ضريبة (بلا تعديل أثر فواتير مرحّلة سابقة) | اختبارات `VAT Return` (مخرجات − مدخلات = صافي ضريبة)، قفل العملة بالـ Trigger، وZATCA `SA`-only | تطابق تحويلات FX وقيم الضريبة بالـ `bps` وTLV Base64 بين Kotlin وTypeScript |
| **11** | **العقود والإيجارات والأقساط والودائع** | أصول تأجير، عقود تشغيلي وتمليك، جدولة وتحصيل أقساط، تأمين مسترد، نقل ملكية آمن، صيانة وربحية (`CODE PRESENT`) | **إغلاق ثغرة `requestHash` في `createRentalContract` وتحصيل الأقساط ونقل الملكية وتسوية التأمين**، تنبيهات استحقاق، اختبارات DB | تقسيم أقساط التمليك بلا فقد وحدات صغرى، سقف إلغاء الاعتراف (`1250`) لمنع رصيد أصل سالب، تسوية التأمين المسترد/المصادر بدقة | `rental_assets`, `rental_contracts`, `rental_installments`, `rental_maintenance_logs` | صلاحية مخصصة جديدة `rentals.manage` + `assets.manage`, `treasury.voucher` | `createRentalAsset`, `createRentalContract`, `collectRentalInstallment`, `completeOwnershipTransfer`, `settleDepositAndClose`, `recordMaintenance` | اختبارات دورة العقد الكاملة على DB حقيقية + اختبار `IDEMPOTENCY_CONFLICT` لكل العمليات الست | تطابق جدول الأقساط وصافي استرداد رأس المال وتسوية التأمين مع `MizanV3ReleaseTest` |
| **12** | **الصلاحيات والأدوار والموافقات (`RBAC & Maker-Checker`)** | 5 أدوار × 25 صلاحية (`RbacEngine`), قفل PIN محلي، طلبات اعتماد (`ApprovalRequestEntity`) (`CODE PRESENT`) | رفع تكرارات `PBKDF2` لـ PIN المحلي (حالياً `32k` مقابل `210k`)، إضافة الصلاحيات الأربع الجديدة، عزل `workspace/AE` خادمي في PostgreSQL | `Deny-by-Default`، فرض الصلاحيات في الخادم/المستودع (وليس الواجهة فقط)، حجب التكلفة والهامش عن غير المخوّلين، منع الاعتماد الذاتي | `local_users` / `workspace_members`, `approval_requests`, `audit_logs` | `security.manage_users`, `approval.decide` | `decideApprovalRequest` (تحقق `payloadHash` قبل التنفيذ) | اختبارات أمنية عدائية: `cross-tenant 403`، `RBAC 403`، `self-approval 403`، وفحص عدم تسرب التكلفة في JSON | مصفوفة أدوار وصلاحيات `JSON` واحدة مشتركة يُختبر عليها كل من Kotlin وBackend |
| **13** | **التقارير والتصدير والطباعة والمرفقات** | تصدير `PDF/CSV/XLSX/PNG` مع `SpreadsheetSanitizer`، طباعة حرارية `ESC/POS` وبصمة `COPY`، مرفقات محلية محمية بـ `RBAC` (`CODE PRESENT`) | اختبار عزل فشل الطباعة (`ThermalPrinterRepository`)، بديل مرفقات سحابي آمن بعد موافقة `GCS`، طباعة ويب منظمة | تعقيم حقن الصيغ (`=,+,-,@,\t,\r`) في CSV/XLSX، وسم إعادة الطباعة `COPY`، عزل فشل الطباعة عن الترحيل، منع `path traversal` | `printer_profiles`, `document_attachments` + `StorageAdapter` في Backend | `reports.view`, `commercial.invoice`, `treasury.voucher` + فحص ملكية `companyId/aeId` | لا ترحيل مالي (تصدير/طباعة فقط) + سجل تدقيق لحذف المرفقات | اختبار `ThermalPrinterRepository` بحقن فشل نقل، تعقيم CSV/XLSX، و`RBAC` المرفقات على DB | تطابق مخرجات `SpreadsheetSanitizer` وهياكل التصدير بين النظامين |
| **14** | **النسخ الاحتياطي والاستعادة** | `.mizanbak` مشفّر `AES-256-GCM` + `PBKDF2 210k` + تبديل ملفات ذري + `verifyRestoredDatabaseIntegrity` (`CODE PRESENT`) | اختبار `PRAGMA integrity_check` و`foreign_key_check` على SQLite حقيقي؛ وتصميم نسخة منطقية مشفرة لـ `Workspace/AE` على PostgreSQL | استعادة ذرية (`Rollback` فوري عند أي تلف أو عدم توازن أستاذ)، رفض التلاعب وكلمة المرور الخاطئة ومنع اختراق المسار | `backup_records` + حزمة منطقية مشفرة لكل `AE` (و`Cloud SQL PITR` لاحقاً) | `backup.export`, `settings.manage` (`OWNER/ADMIN`) | سجل تدقيق لكل تصدير واستعادة + `SHA-256 manifest` | دورة كاملة: إنشاء قيود → تصدير مشفر → استعادة في قاعدة نظيفة → تطابق `100%` + رفض ملف تالف | التحقق من تطابق الأرصدة وعدد السجلات قبل التصدير وبعد الاستعادة على كلا المحركين |
| **15** | **الاستيراد الجماعي (`Data Import`)** | معاينة وتصنيف (`Staging`) لأصناف وأطراف من `CSV/XLSX` مع تعقيم الصيغ (`CODE PRESENT`) | استيراد شجرة حسابات وأرصدة افتتاحية، واختبارات التزام ذري على DB حقيقية | التحقق الكامل قبل الالتزام، صفر فواصل عائمة في الأسعار والأرصدة، التزام ذري كامل أو تراجع | `ImportStagingRepository` → `inventory_items`, `parties` | `inventory.manage`, `commercial.invoice`, `settings.manage` | `idempotencyKey` لكل دفعة استيراد معتمدة | اختبارات تصنيف الصفوف، تعقيم الصيغ، ومنع التكرار عند إعادة إرسال نفس الدفعة | نفس ملفات CSV/XLSX الاختبارية تُنتج نفس التصنيف والكميات في Android وBackend |
| **16** | **المزامنة والعمل دون اتصال (`Sync & Offline`)** | `Room Offline-First` + `SyncOutboxEntity` + مرآة `Firestore` (`CLOUD_POSTED BLOCKED`) | عقد مزامنة رسمي مع `Backend PostgreSQL` للأندرويد (معرف جهاز + `idempotencyKey` + `Delta Pull`)، وتشغيل `firestore.test.js` إن بقي أي استخدام لـ Firestore | **مصدر الحقيقة السحابي الوحيد هو `PostgreSQL` عبر الـ Backend**؛ PWA يعمل `Online-Only` للترحيل؛ وAndroid يدفع عملياته بـ `idempotencyKey + requestHash` دون السماح بكتابة سلطوية مزدوجة | `sync_outbox`, `device_registrations`, `idempotency_records`, `sync_cursors` | دورة حياة الأجهزة (`registered→active→suspended→revoked`) + انتهاء تفويض Offline (7 أيام) | كل عملية مدفوعة من Android تحمل `idempotencyKey + requestHash` | اختبارات إعادة الإرسال، انقطاع الشبكة، تعارض الحمولة (`409`)، وإلغاء الجهاز | إثبات أن ترحيل Android ثم المزامنة مع Backend ينتج نفس القيد والأرصدة دون تكرار |
| **17** | **الذكاء الاصطناعي (`AI Scanner & Advisor`)** | ماسح فواتير ومستشار مالي عبر `Firebase.ai` + محلل JSON بأعداد صحيحة (`CODE PRESENT`) | نقل الاستدعاء لخادم Backend (للمنصة الموحدة) + بناء `AiPrivacySanitizer` مختبر في نقطة خروج واحدة + موافقة رفع الصور | AI لا يُرحّل قيوداً ولا يُعدّل أرصدة ولا يعتمد فترات؛ منع إرسال PII أو بيانات مالية خام للنماذج المجانية؛ تعطيل آمن عند نفاد الحصة | `quota_usage_counters` + بوابة `Backend Gemini Gateway` | `ai.financial_advisor` + `inventory.view_cost` | لا عمليات ترحيل مالية (تسجيل استهلاك الحصة فقط) | اختبارات `AiPrivacySanitizer` (منع PII)، محلل JSON بـ `BigInt`، وتعطيل الحصة | نفس محلل JSON وقواعد تنقية PII في Android وBackend |
| **18** | **الإعدادات العامة والتهيئة المحايدة عالمياً** | معالج إنشاء شركة فارغة محايد، حساب محلي بـ PIN، تبديل `RTL/LTR`، فروع (`CODE PRESENT`) | اختبار UX لشاشة المعالج بحقول فارغة على Android Runtime، وقوالب أنشطة اختيارية مؤرخة | لا دولة ولا عملة ولا ضريبة ولا دليل حسابات مفروض عالمياً؛ اختيار العملة الأساسية إلزامي قبل أول قيد | `companies/aes`, `branches`, `local_accounts`, `workspace_invites` | `settings.manage`, `security.manage_users` | إنشاء شركة/فرع بمفتاح منع تكرار | اختبار إثبات فراغ الافتراضيات ومنع الترحيل قبل اختيار العملة الأساسية | تطابق سلوك المعالج والقيود الأولية بين Android وWeb PWA |
| **19** | **منظومة التحقق والاختبارات والتكافؤ** | `62` اختبار وحدة JVM ناجحة (`TEST VERIFIED`) | اختبارات `Robolectric/Room` للأندرويد، اختبارات `ThermalPrinterRepository`، اختبارات `PostgreSQL` حقيقية، اختبارات API عدائية، واختبارات متصفح/جهاز | لا يُعلن اكتمال وحدة قبل اجتياز `BUILD + TEST + INTEGRATION`؛ ولا يُعد `PGlite` بديلاً عن `PostgreSQL` حقيقي في التحقق النهائي | مجلد مشترك لـ `Golden Fixtures` (`JSON`) + حزم اختبار Android وBackend/Web | لا ينطبق | تغطية شاملة لكل عمليات `Idempotency` الواردة أعلاه | 4 مستويات: وحدة + تكامل DB حقيقي (`Room` و`PostgreSQL`) + API عدائي + تكافؤ | حزمة `Golden Fixtures` واحدة تتحقق من تطابق المخرجات بين Android وBackend |

---

## 5. المعمارية النهائية المقترحة وتقييم بيئة Google AI Studio

### 5.1 تقييم دقيق لبيئة Google AI Studio الحالية مقابل اشتراك `Google AI Pro`
- **ما تسمح به بيئة الجلسة الحالية (`/app/applet`) فعلياً:**
  - تطوير وبناء واختبار **تطبيق Android Kotlin/Compose/Room** بالكامل (`Java 21`, `Gradle 9.3.1`, `Android SDK 36`, `compile_applet`, `./gradlew :app:testDebugUnitTest`).
  - تشغيل `Node v22.24.0` / `npm 10.9.9` عبر سطر الأوامر (التثبيت من الإنترنت غير مختبر بعد: `NOT VERIFIED`).
  - **لا تسمح به الجلسة الحالية:** لا توجد معاينة Web حية، لا يوجد `restart_dev_server`، لا يوجد `set_up_cloud_sql`، لا يوجد `psql`/`postgres`/`docker`/`gcloud`، ولا يوجد زر نشر `Cloud Run`.
- **التمييز بين اشتراك `Google AI Pro` وبين أدوات القالب والخدمات السحابية:**
  - `Google AI Pro` يوسّع حدود استخدام أدوات Gemini وAI Studio التفاعلية ويتضمن رصيد مطور شهرياً (`$10/شهر` عبر `Google Developer Program` للخدمات المؤهلة بعد المطالبة وربط حساب فوترة مؤهل).
  - `Google AI Pro` **لا يغطي تلقائياً** كل خدمات Google Cloud ولا يمنع خصم الفوترة عند تجاوز الرصيد على حساب `Postpay`.
  - **`Google AI Studio Starter Tier`** (في مشروع **Web / Full-Stack** جديد لحساب شخصي مؤهل بلا سجل Cloud Billing مدفوع، بحد تطبيقين) يتيح `Cloud Run` + `Cloud SQL PostgreSQL Developer Edition` (`50` وحدة حوسبة/شهر مع `Scale-to-Zero` + `10 GB` تخزين) بـ **`$0`** مبدئياً — **لكن أهلية حسابك الحالي لذلك تحتاج تحققاً مباشراً في Console (`NOT VERIFIED`)**.
  - **`Google Cloud Storage (GCS)`** يتطلب `Cloud Billing` نشطاً حتى لـ `Always Free` (`5 GiB` أمريكا فقط)، لذا يُؤجّل حتى موافقة مستقلة على الفوترة.

### 5.2 المعمارية النهائية المقترحة لمنصة MIZAN المتكاملة (بلا إهدار لتطبيق Android!)

> **المعمارية الموصى بها: منصة ثنائية العميل موحّدة الخلفية (`Dual-Client, Single PostgreSQL Source of Truth`)**
> 1. **مشروع Web / Full-Stack مستقل جديد في Google AI Studio (`MIZAN Platform`):**
>    - **Backend (`Node.js + TypeScript + REST + Zod + OpenAPI`)** على `Google Cloud Run` (يدعم Web PWA وAndroid مستقبلاً عبر نفس الـ API).
>    - **المصدر الوحيد للحقيقة المالية:** **`PostgreSQL` (`Cloud SQL Developer Edition` ثم الإنتاج)** عبر `Drizzle ORM + SQL Migrations` + Triggers التوازن (`SUM=0`) و`Append-Only` وعزل `workspace_id / ae_id`.
>    - **Frontend (`React + TypeScript + Vite + PWA`)** يعمل `Online-Only` للعمليات المالية على المتصفح وAndroid وWindows (تثبيت PWA).
>    - **Authentication:** `Firebase Authentication` (التحقق من ID Token في الخادم عبر Admin SDK).
>    - **AI:** `Gemini API` عبر الخادم فقط خلف `AiPrivacySanitizer`.
>    - **Storage & Backup:** تصدير/استعادة مشفرة على مستوى `Workspace/AE` + واجهة `StorageAdapter` جاهزة لـ `GCS` فور موافقة Billing لاحقاً.
> 2. **مشروع Android الحالي (`/app/applet` — `Kotlin + Jetpack Compose + Room v8`):**
>    - **يُحفظ بالكامل كأصل قائم ورسمي لعميل Android الميداني (`Offline-First POS & Standalone`)** ولا يُحذف ولا يُستبدل.
>    - يُقوّى أولاً بسد فجواته الـ 6 واختباراته الحقيقية (`Robolectric/Room`)، ثم في مرحلة لاحقة يُربط بطبقة مزامنة آمنة (`SyncOutbox → REST API` بمفاتيح `idempotencyKey + requestHash`) ليصبح العميل الأصلي المكمّل للمنصة مع بقاء `PostgreSQL` المصدر السحابي الوحيد للحقيقة عند الربط السحابي (وإلغاء الاعتماد على `Firestore` كدفتر مالي).

**مبررات هذه المعمارية:**
- تحافظ على 100% من استثمار Android Kotlin (63 جدولاً و30 شاشة وPOS والطباعة الحرارية) دون إتلافه أو تكراره.
- تحل مانع `CLOUD_POSTED BLOCKED` نهائياً عبر `PostgreSQL` حقيقية.
- تمنحك معاينة حية واختباراً ونشراً حقيقياً لـ Web/PWA وBackend وCloud SQL في مشروع Web AI Studio المخصص لها، دون الاصطدام بقيود قالب Android.

---

## 6. خطة التنفيذ المرحلية المرتبة حسب الاعتماديات واختبارات القبول

| المرحلة | النطاق والهدف | مكان التنفيذ | الاعتماديات | اختبارات القبول الإلزامية (`Exit Gate`) |
|---|---|---|---|---|
| **المرحلة 0 — الحماية والتوثيق والتثبيت** | تسجيل بصمات `SHA-256` لجميع ملفات `/app/` والوثائق + اعتماد هذه المواصفة الموحدة + جمع ما يتوفر من حزمة Codex (`0001..0039` و`20-DATA` إن وُجدت) | `/app/applet` (مجلد `/docs/unified_spec/` فقط) | موافقة المالك على هذه الخطة | ملف `BASELINE_SHA256.json` كامل + `0` تغييرات في `/app/` + `compile_applet` ناجح |
| **المرحلة 1 — إغلاق النواقص الحرجة واختبارات التكامل في Android الحالي** | 1) ربط `RentalLeaseRepository` (`createRentalContract` وما يليها) بـ `OperationRequestHashGuard`. 2) إضافة `CRUD` للمستودعات والصناديق/البنوك ومعدلات الضرائب. 3) إضافة تقرير `VAT Return` وفلتر `branchId` للتقارير. 4) إضافة `Robolectric` واختبارات `Room/SQLite` حقيقية (الـ 13 Trigger، `MIGRATION_5_6`، `FIFO`، `ReportSqlDao`، `verifyRestoredDatabaseIntegrity`، `FixedAssets`، عزل فشل `ThermalPrinterRepository`). | مشروع Android الحالي (`/app/applet`) | المرحلة 0 + موافقة المالك | `compile_applet` + نجاح `100%` من اختبارات `Robolectric/SQLite` الحقيقية واختبار `ThermalPrinterRepository` (تغطية `INTEGRATION VERIFIED` للقلب المحلي) |
| **المرحلة 2 — فحص أهلية السحابة وتأسيس مشروع `Web / Full-Stack` المستقل** | فحص أهلية الحساب لـ `AI Studio Starter Tier (Cloud SQL Developer Edition)`، وفتح مشروع **Web/Full-Stack** جديد في AI Studio، ونقل هذه المواصفة الموحدة و`Golden Fixtures` إليه وإعداد هيكل `React+TS+Vite+PWA` + `Node+TS+REST+Zod+OpenAPI` + `Drizzle`. | مشروع Web AI Studio مستقل جديد | المرحلة 0 (ويمكن توازيها بعد المرحلة 1) + موافقة المالك | `tsc --noEmit` + `vite build` + معاينة متصفح حية ناجحة + فحص `/api/health` |
| **المرحلة 3 — مخطط `PostgreSQL` والـ Triggers والنواة المحاسبية على الخادم** | تصميم SQL Migrations (من المواصفة الموحدة + `0001..0039` إن توفرت)، Triggers التوازن (`SUM=0`) و`Append-Only`، عزل `workspace/AE`، `MoneyEngineTS (BigInt)`، `Firebase Auth`، `RBAC`، `Idempotency + SHA-256`. | مشروع Web AI Studio | المرحلة 2 | اختبارات `PGlite` (للتطوير السريع) **متبوعة إلزامياً باختبارات ضد `PostgreSQL` حقيقي (`Cloud SQL Developer Edition`)** تثبت رفض عدم التوازن والتعديل والحذف و`409` و`403 cross-tenant` |
| **المرحلة 4 — بناء الوحدات التجارية والتقارير والتصدير والنسخ الاحتياطي وAI على المنصة** | تنفيذ الوحدات الـ 19 تدريجياً (بما فيها CRUD المستودعات/الصناديق/الضرائب، `VAT Return`، تقارير الفروع، التصدير المعقم، النسخ المشفر لكل `AE`، وبوابة Gemini الخادمية خلف `AiPrivacySanitizer`) + واجهات React PWA RTL/LTR. | مشروع Web AI Studio | المرحلة 3 | اختبارات تكامل API+PostgreSQL حقيقي لكل وحدة + مطابقة الدفاتر الفرعية مع `GL = 0` + اختبارات تكافؤ `Golden Fixtures` أمام Android (`Diff = 0`) |
| **المرحلة 5 — ربط Android الحالي بالخادم المشترك (`Sync`) والتحقق الميداني والنشر** | ربط `SyncOutbox` في Android بـ REST API الخادمي (بلا كتابة سلطوية مزدوجة وبلا اعتماد Firestore كدفتر مالي) + اختبار تثبيت PWA على Android/Windows + النشر على `Cloud Run` بعد موافقة نشر مستقلة. | كلا المشروعين | المراحل 1 و4 + موافقة نشر وفوترة مستقلة | اختبار دورة مزامنة Android → PostgreSQL → Web PWA بلا تكرار + اختبار استعادة نسخة مشفرة + تأكيد `$0` (أو التكلفة المعتمدة صراحةً) |

---

## 7. القرارات التي تحتاج موافقتك الصريحة قبل أي تعديل

1. **اعتماد المعمارية الموحدة المقترحة (`Dual-Client, Single PostgreSQL Source of Truth`):**
   - الحفاظ الكامل على تطبيق Android الحالي وتقويته، وبناء `Backend (Node+TS+PostgreSQL) + Web PWA (React+TS)` في **مشروع Web/Full-Stack مستقل في Google AI Studio** يتكامل معه عبر نفس REST API.
2. **قرار ترتيب البداية (أيهما نبدأ به أولاً بعد المرحلة 0):**
   - **المسار (أ — الموصى به):** تنفيذ **المرحلة 0** (تثبيت بصمات `SHA-256`) ثم **المرحلة 1** داخل مشروع Android الحالي (إغلاق النواقص الـ 6 وإضافة اختبارات `Robolectric/SQLite` الحقيقية ليصبح تطبيق Android مكتملاً ومثبتاً اختبارياً 100%)، ثم الانتقال للمرحلة 2 في مشروع Web مستقل.
   - **المسار (ب):** تجميد Android عند حالته الراهنة والاكتفاء بالمرحلة 0 هنا، ثم فتح مشروع Web/Full-Stack مستقل فوراً للبدء ببناء Backend PostgreSQL + Web PWA.
3. **قرار المصادر المفقودة من حزمة Codex:** هل ستزوّدنا بملفات `migrations/0001..0039` و`20-DATA-AND-API-CONTRACT-CATALOG.md` (إن كانت محفوظة لديك) قبل المرحلة 3، أم نعتمد هذه المواصفة الموحدة المستخرجة من Android v8 + الوثائق الستة؟
4. **قرار حدود التكلفة والفوترة:** تأكيد تأجيل **`Google Cloud Storage (GCS)`** وأي مورد يفرض `Cloud Billing` حتى التحقق المباشر من أهلية حسابك لـ **`AI Studio Starter Tier (Cloud SQL Developer Edition)`** وموافقتك المستقلة قبل أي تفعيل فوترة أو نشر.

---

## 8. التوصية الواضحة بالخطوة التالية

**أوصي بوضوح باعتماد «المسار (أ)»:**
1. اعتماد هذه الوثيقة (`docs/unified_spec/MIZAN_EXECUTIVE_REPORT_AND_UNIFIED_SPEC.md`) كمرجعية موحدة.
2. البدء أولاً بـ **المرحلة 0 + المرحلة 1** داخل هذا المشروع (بصمات الحماية + إغلاق الثغرات الـ 6 في Android + إدخال اختبارات `Robolectric/SQLite` الحقيقية واختبار `ThermalPrinterRepository`) — لأن ذلك يحوّل تطبيق Android من `CODE PRESENT` إلى **`INTEGRATION VERIFIED`** فعلياً دون أي تكلفة (`$0`) ودون مغادرة بيئة Android الحالية.
3. فور إغلاق المرحلة 1 بنجاح موثّق، فتح مشروع **Web/Full-Stack مستقل في Google AI Studio** ونقل هذه المواصفة الموحدة + `Golden Fixtures` إليه لبناء `Backend PostgreSQL + Web PWA` مع معاينة حية واختبار ضد `Cloud SQL PostgreSQL` حقيقي.

---

**متوقف تماماً الآن دون أي تعديل في الكود أو قاعدة البيانات أو الخدمات الخارجية، وبانتظار قرارك الصريح.**
