# MIZAN ERP — شهادة تجميد مرجع تطبيق Android/Kotlin (`HISTORICAL FREEZE BASELINE — SUPERSEDED BY ADR-023`)

> **تحديث حوكمة (`2026-12-12` — `ADR-023`):** أُلغي التجميد الدائم لتطبيق Android/Kotlin بقرار المالك في **`docs/v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md`** ليعود التطبيق عميلاً أصلياً معتمداً إلى جانب منصة الويب المستقلة. تبقى هذه الشهادة وسجل البصمات **`KOTLIN_FROZEN_SHA256.json` (`188/188`)** مرجعاً للتحقق من سلامة خط الأساس، ويظل مخطط **`Room v8` مجمّداً** ولا يُعدَّل أي ملف تحت `/app/` قبل موافقة صريحة على الدفعة البرمجية القادمة.

- **تاريخ التجميد التاريخي:** `2026-12-12T00:51:00Z`
- **الحالة التنظيمية الحالية:** `HISTORICAL BASELINE SNAPSHOT — ACTIVE ANDROID CLIENT RESTORED UNDER ADR-023 (ROOM v8 SCHEMA REMAINS FROZEN)`
- **سجل البصمات الكامل:** `docs/v2_migration/KOTLIN_FROZEN_SHA256.json`
- **بصمة SHA-256 لسجل التجميد:** `8014a49cd05e5c6b2ae09bc623ac015d33b91894ffc3c900bb159aa5e36672ef`
- **مرجعية القرار المعماري الأعلى النشط:** `docs/v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md` *(نسخ `ADR-022`)*

---

## 1. نطاق التجميد والإحصائيات المثبتة

بموجب قرار المالك الرسمي باعتماد معمارية **`React PWA + Node.js/TS + REST/Zod/OpenAPI + PostgreSQL (Drizzle) + Firebase Auth + Cloud Run + Server Gemini`** مرجعيةً معماريةً عليا جديدة لمشروع MIZAN، جرى تجميد شجرة تطبيق Android/Kotlin الحالية وملفات البناء ووثائق خط الأساس والمرحلة 1 كأصل مرجعي للقراءة فقط (**صفر تعديلات لاحقة**).

| البند | القيمة المقاسة فعلياً | حالة التحقق |
|---|---|---|
| إجمالي الملفات المجمّدة في السجل | `188` ملفاً (`5,597,494` بايت) | `BUILD VERIFIED` (مسح SHA-256 فعلي) |
| ملفات مجلد التطبيق (`app/`) | `170` ملفاً | `CODE PRESENT` + `BUILD VERIFIED` |
| ملفات مصدر Kotlin (`app/src/main/**/*.kt`) | `128` ملفاً | `BUILD VERIFIED` (`compile_applet` ناجح) |
| ملفات اختبارات Kotlin/Robolectric (`app/src/test/**/*.kt`) | `12` حزمة اختبار | `TEST VERIFIED` (`87/87 PASS` قبل التجميد) |
| إصدار قاعدة Room SQLite | `version = 8` (`63` جدولاً، `identityHash = a1d6dc6388c58bf16c170de1c4e3c6c3`) | `TEST VERIFIED` |
| مشغلات SQLite الوقائية (`MizanDatabase.kt`) | `13` مشغلاً (توازن القيد، منع التعديل/الحذف، حماية التدقيق، إلخ) | `TEST VERIFIED` (اختبارات Room حقيقية) |
| الدفعة المنفّذة والمعتمدة من المرحلة 1 | الدفعة 1 — `Warehouses CRUD Final Hardening` | `TEST VERIFIED` (`25/25` اختباراً للدفعة 1 + `62/62` قديمة) |
| الدفعة 2 (الخزينة والبنوك) وما بعدها في Kotlin | **لم تبدأ** (متوقفة نهائياً بالتجميد) | `NOT VERIFIED` / `FROZEN` |
| توفر مستودع Git داخل الحاوية | غير موجود (`Has .git: false`) | موثّق للشفافية |

> **المستثنيات من الجرد (ملفات بناء/ذاكرة مؤقتة/أسرار):** `.gradle/`، `build/`، `.build-outputs/`، `node_modules/`، `.git/`، `.idea/`، `.kotlin/`، `.env`، `local.properties`.

---

## 2. البصمات المرجعية المثبّتة (`Anchored SHA-256 Checksums`)

تمت مطابقة البصمات أدناه في لحظة التجميد وإثبات بقائها مطابقةً للبت الواحد دون أي تعديل:

| الملف المرجعي | الحجم (بايت) | بصمة SHA-256 المثبّتة | الحالة |
|---|---:|---|---|
| `app/schemas/com.example.data.local.MizanDatabase/8.json` | `208,537` | `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` | مطابق للبت مع المرحلة 0 والدفعة 1 |
| `docs/baseline/BASELINE_SHA256.json` | `59,571` | `7c3f67b4c021bc179ae52ffab8d73fe7aa3e89ba5b17b37b7a43d8b14aec82f0` | محمي وغير معدّل |
| `docs/baseline/PHASE0_BASELINE_REPORT.md` | `8,724` | `9dee9a88c23ac0dadf46c2e6e371a591f5a11d44b7427726caeb12b3a48bb5d9` | محمي وغير معدّل |
| `docs/phase1/BATCH1_HARDENING_POST_SHA256.json` | `8,042` | `81e2ed0f72972032b508e7dd82efd28054361eb981e86b76e6342a4fe36b8251` | محمي وغير معدّل |
| `docs/phase1/BATCH1_HARDENING_REPORT.md` | `33,092` | `ceb39a1283757977dfc7894454c8d46f565ca530f1ccfaed0bc12cd4faced316` | محمي وغير معدّل |
| `public/assets/aistudio/MIZAN_Codex_Sourcebook_Full_fef3356b.md` | `1,296,150` | `fef3356b0f5d99a1111e57aa7c7c6bea9add7c99ead24817389527b3fe697538` | مرجع Codex المقروء بالكامل |

---

## 3. ما يُنقَل من مرجع Kotlin المجمّد إلى منصة الويب الجديدة (الأصول الهندسية المثبتة)

يمثل تطبيق Kotlin المجمّد مرجعاً عملياً عالي القيمة يجب الحفاظ على دروسه الهندسية عند بناء منصة **MIZAN v2.0 Web Full-Stack**:

1. **تحصينات الدفعة 1 للمستودعات (`Batch 1 Hardening`):**
   - فحص الصلاحية والعضوية الحية داخل قاعدة البيانات ضمن نفس المعاملة (وليس الاعتماد على ذاكرة الجلسة فقط).
   - عزل صارم للمنشأة والفرع عند الإنشاء والتعديل والأرشفة والحذف.
   - حراسة منع تعديل مستودع مؤرشف (`WAREHOUSE_ARCHIVED_EDIT_FORBIDDEN`).
   - حراسة منع تعطيل السماح بالمخزون السالب عند وجود رصيد سالب قائم (`WAREHOUSE_HAS_NEGATIVE_STOCK`).
   - فحص مرجعي عبر `7` جداول قبل السماح بالحذف الصلب (`inventory_movements`, `inventory_fifo_layers`, `stock_transfers`, `stock_counts`, `invoices`, `purchase_orders`, `pos_sessions`) ومنع الأرشفة مع وجود عمليات معلقة (`WAREHOUSE_HAS_PENDING_OPERATIONS`).
   - عرض أخطاء الأعمال داخل النافذة الحوارية مع حفظ مدخلات المستخدم ومنع الإرسال المزدوج.
   - اختيار حساب فروق الجرد من حسابات قابلة للترحيل فقط (`isPostable == true` في `resolveInventoryVarianceAccountId`).
2. **قدرات ميدانية وتجارية منفّذة كمرجع مستقبلي (خارج دفعة V1.0 إلا بقرار مالك في `CON-03`):**
   - نقاط البيع (`POS`)، عقود التأجير والتأجير المنتهي بالتمليك (`Rentals / Lease-to-Own`)، الموارد البشرية والرواتب (`HR/Payroll`)، إدارة الفروع (`Branches`)، الأقساط (`Installments`)، الفواتير الدورية (`Recurring`)، محرك طباعة `A4 / 80mm` مع `TLV QR`، وبوابة الذكاء الاصطناعي (`AiPrivacySanitizer` + ماسح فواتير + مستشار مالي غير مرحّل).

---

## 4. قيود التجميد المُلزِمة

1. يُمنع تعديل أو حذف أي ملف تحت `app/` أو `gradle/` أو `build.gradle.kts` أو `settings.gradle.kts` أو `firestore.rules` أو `debug.keystore*` أو `docs/baseline/*` أو `docs/phase1/*` إلا بأمر فك تجميد صريح ومكتوب من المالك.
2. لا يُعد وجود هذا التطبيق المجمّد بديلاً عن اجتياز بوابات التحقق الفعلية (`PostgreSQL 18 NOBYPASSRLS`, `Vitest`, `Playwright`, `OpenAPI parity`) في مشروع الويب الجديد.
3. تظل حالة الفحص على الأجهزة الفيزيائية والطابعات الحقيقية `NOT VERIFIED` / `DEVICE VERIFIED: FALSE`.

---

## 5. ملحق النسخ الحوكمي وإعادة التحقق المستقل (`Governance Supersession Addendum — 2026-12-12`)

> **مبدأ حفظ التاريخ:** أُبقيت الأقسام `1..4` أعلاه بنصها التاريخي الأصلي وتاريخها (`2026-12-12T00:51:00Z`) دون إعادة كتابة أو إخفاء للتعارض السابق؛ ويوثّق هذا الملحق المؤرّخ الوضع الحوكمي النافذ حالياً بناءً على قرار المالك والتدقيق المستقل في الدفعة الأولى (`Batch 1`).

1. **نسخ التجميد الدائم لكود Android/Kotlin:** بموجب `docs/v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md` وقرارات المالك `CON-01..CON-15`، أُلغي التجميد الدائم لشجرة `/app/` وعاد تطبيق Android عميلاً أصلياً معتمداً بالتوازي مع منصة الويب المستقلة، مع إبقاء سجل البصمات `docs/v2_migration/KOTLIN_FROZEN_SHA256.json` (`188` مدخلاً) خطّ أساس تاريخياً للمقارنة والتدقيق فقط.
2. **استمرار تجميد مخطط `Room v8` مع قاعدة التصعيد الصارم:** يظل مخطط `Room v8` (`app/schemas/com.example.data.local.MizanDatabase/8.json`, `version = 8`, `63` جدولاً, `identityHash = a1d6dc6388c58bf16c170de1c4e3c6c3`, `SHA-256 = c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d`) **مجمّداً**. وإذا استلزم إصلاح عيب محاسبي أو أمني حرج تعديل هذا المخطط، يُوقَف الإصلاح ويُرفع قرار مستقل للمالك دون تقديم حلول شكلية.
3. **الفارق المثبت مستقلاً مقابل `KOTLIN_FROZEN_SHA256.json` (`188` مدخلاً):**
   - `matched = 181` | `changed = 7` | `missing = 0` (بالإضافة إلى ملف اختبار واحد جديد `app/src/test/java/com/example/Adr023TechnicalDebtClosureTest.kt`).
   - الملفات السبعة المعدّلة بعد خط الأساس تعود لدفعة معالجة `TD-01..TD-05` السابقة: `CloudSyncRepository.kt`, `CompanyProvisioningRepository.kt`, `InventoryAndGovernanceRepository.kt`, `SyncOutboxRepository.kt`, `AiFinancialDomain.kt`, `AiFinancialAdvisorViewModel.kt`, `AiInvoiceScannerViewModel.kt`.
4. **أمر البناء والاختبار الفعلي المعاد تشغيله مستقلاً** *(بدلاً من الإشارة التاريخية السابقة في §1)*:
   - الأمر الحقيقي في المشروع: `./gradlew :app:assembleDebug :app:testDebugUnitTest --rerun-tasks --console=plain`
   - النتيجة المثبتة: `Exit Code = 0` (`BUILD VERIFIED`) و**`93/93 PASS`** عبر **`13`** ملف JUnit XML (`TEST VERIFIED`) — انظر التفاصيل الكاملة والعيوب المفتوحة في `docs/v2_migration/ANDROID_COMPLIANCE_AND_SECURITY_AUDIT_REPORT.md`.
5. **توافق إصدار PostgreSQL:** الإشارة التاريخية في §4.2 إلى `PostgreSQL 18` تخضع لشرط التحقق الفعلي من توافق الترحيلات وDrizzle والأدوات قبل تثبيت الإصدار النهائي (`PostgreSQL 16/17/18`).

