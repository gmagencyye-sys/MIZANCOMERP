# المواصفة الموحدة العليا لمنصة ميزان — `MIZAN MASTER SPECIFICATION v2.0` (`CANONICAL UNIFIED EDITION — ALIGNED WITH ADR-023`)

- **الإصدار:** `v2.1.1-reconciled` *(محدّث بعد اعتماد بوابة `Wave 1 = ACCEPTED` — التشغيل `49174797018` على `gmagencyye-sys/MIZAN_COM-ERP` — وقرارَي المالك `OD-2026-12-13-05` و`OD-2026-12-13-06`)* — المواصفة التشغيلية الموحدة الوحيدة لمنصة `MIZAN ERP` تحت `ADR-023` و`CON-01..CON-15`.
- **تاريخ التحديث:** `2026-12-13`
- **مساحة العمل المتحقّق منها قرائياً:** `/app/applet` (مجلد `.git` غير موجود محلياً؛ مع التمييز الصارم بين المستودعات المستقلة: `gmagencyye-sys/MIZAN_COM-ERP` بوصفه المستودع الحصري لأدلة `Wave 1` في التشغيل `49174797018`، و`gmagencyye-sys/MIZAN-ERP`، مع فصل مطلق عن `gmagencyye-sys/mizan-accounting-pwa` بموجب `CON-15`).
- **حالة الاعتماد والصدق الدليلي:**
  - **عمود سلطة القرار (`Normative Authority`):** `ADR-023` + `CON-01..CON-15` + `OD-2026-12-13-01` و`OD-2026-12-13-02` + `OD-2026-12-13-05` (`CONF-06 / CON-04` — اعتماد كتالوج `187` صلاحية) + `OD-2026-12-13-06` (`CONF-05` — اعتماد `hono` على Node.js `node:http` دون Cloudflare Workers) (**مثبتة من النص الأصلي للمالك**). أما التفاصيل الوسيطة لـ `OD-2026-12-13-03` و`OD-2026-12-13-04` فتصنّف **`NOT VERIFIED`** بسبب بتر سجل المحادثة وغياب ملف قرار أصلي مستقل على القرص (`CONF-08`).
  - **عمود الدليل التقني (`Empirical Evidence`):** لا تثبت هذه المواصفة وجود تنفيذ أو نجاح اختبار؛ ويُرجع في ذلك حصراً إلى [`docs/PROJECT_MASTER_STATUS.md`](../PROJECT_MASTER_STATUS.md) والملفات التنفيذية الفعلية على القرص. وتُصنّف أدلة GitHub Actions للتشغيل `49174797018` بوصفها **`INDEPENDENT GITHUB CI VERIFIED EVIDENCE`** حصرية لمستودع `gmagencyye-sys/MIZAN_COM-ERP` مع إبقاء `DEVICE VERIFIED = NOT VERIFIED` و`LIVE CLOUD SQL = NOT VERIFIED` (`CON-06`).
- **منظومة الحوكمة والوثائق النشطة المرتبطة (صفر مراجع متنافسة):**
  - القرار المعماري الأعلى النشط: [`docs/v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md`](../v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md) *(نسخ `ADR-022`)*
  - جدول قرارات المالك (`CON-01..CON-15`): [`docs/v2_migration/OWNER_CONFLICT_DECISION_TABLE.md`](../v2_migration/OWNER_CONFLICT_DECISION_TABLE.md)
  - سجل السلطات المرجعية (`54` ملفاً + `8` أزواج مكررة): [`docs/governance/MIZAN_REFERENCE_AUTHORITY_REGISTER.md`](../governance/MIZAN_REFERENCE_AUTHORITY_REGISTER.md)
  - سجل التعارضات والملاحظات المفتوحة (`CONF-01..CONF-09`): [`docs/governance/MIZAN_REFERENCE_CONFLICT_REGISTER.md`](../governance/MIZAN_REFERENCE_CONFLICT_REGISTER.md)
  - خطة التنفيذ الموحدة الوحيدة: [`docs/governance/MIZAN_UNIFIED_EXECUTION_PLAN.md`](../governance/MIZAN_UNIFIED_EXECUTION_PLAN.md)
  - فهرس خطط AI Studio التاريخية السبع: [`docs/governance/MIZAN_AISTUDIO_PLANS_INDEX.md`](../governance/MIZAN_AISTUDIO_PLANS_INDEX.md)
  - سجل حالة المشروع والأدلة المشدّد: [`docs/PROJECT_MASTER_STATUS.md`](../PROJECT_MASTER_STATUS.md)
  - مصفوفة الجرد والتقاطع وحفظ الميزات وإثراء التطبيقات المرجعية: [`docs/v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md`](../v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md)
  - حزمة المتجهات المحاسبية الذهبية الـ `22`: [`docs/v2_migration/GOLDEN_ACCOUNTING_VECTORS_22.json`](../v2_migration/GOLDEN_ACCOUNTING_VECTORS_22.json)
  - تقرير التدقيق الأمني والامتثال: [`docs/v2_migration/ANDROID_COMPLIANCE_AND_SECURITY_AUDIT_REPORT.md`](../v2_migration/ANDROID_COMPLIANCE_AND_SECURITY_AUDIT_REPORT.md)
  - مخطط البيانات وDrizzle: [`docs/v2_migration/POSTGRES_DRIZZLE_SCHEMA_BLUEPRINT.md`](../v2_migration/POSTGRES_DRIZZLE_SCHEMA_BLUEPRINT.md)
  - كتالوج REST/Zod/OpenAPI: [`docs/v2_migration/OPENAPI_REST_ZOD_CONTRACT_CATALOG.md`](../v2_migration/OPENAPI_REST_ZOD_CONTRACT_CATALOG.md)
  - دليل إقلاع الويب والخادم الموحّد: [`docs/v2_migration/WEB_FULLSTACK_BOOTSTRAP_HANDOFF.md`](../v2_migration/WEB_FULLSTACK_BOOTSTRAP_HANDOFF.md)
- **إفصاح غياب ملفات الحوكمة الجذرية:** تم التحقق قرائياً من غياب `AGENTS.md` و`GEMINI.md` كملفين أصليين في جذر `/app/applet`؛ وتُعامل نصوصهما الواردة داخل أرشيفات `public/assets/aistudio/` كـ `HISTORICAL / COPIED REFERENCE` فقط. وتبقى [`ADR_022_SUPREME_WEB_ARCHITECTURE.md`](../v2_migration/ADR_022_SUPREME_WEB_ARCHITECTURE.md) و[`MIZAN_EXECUTIVE_REPORT_AND_UNIFIED_SPEC.md`](./MIZAN_EXECUTIVE_REPORT_AND_UNIFIED_SPEC.md) محفوظتين حرفياً دون تعديل بتصنيف `HISTORICAL / SUPERSEDED`.

---

## 1. هوية النظام والمعمارية العليا المعتمدة (`ADR-023`)

منصة **MIZAN ERP** نظام محاسبي ومالي وإداري محايد عالمياً (`Global-Neutral` مع قوالب وضرائب اختيارية — `CON-13`) يعمل بمبدأ القيد المزدوج الصارم والدفتر غير القابل للتعديل، ويُبنى على المعمارية الثنائية الأصلية الموحدة المعتمدة من المالك:

- **عميل Android الأصلي (`app/`):** `Kotlin + Jetpack Compose + Room v8` (`63` جدولاً مجمّداً في `8.json`، `15` مشغل SQLite في `MizanDatabase.kt`)؛ بوضعين منفصلين تماماً: `Standalone Local Mode` (`LOCAL_COMMITTED`) و`Cloud-Linked Mode` (`CLOUD_POSTED`) وفق `CON-02` و`CON-11`.
- **منصة الويب المستقلة (`Frontend` — مجدولة في `Phase 2-H` / التسمية التاريخية `Batch 8`):** `React + TypeScript + Vite + PWA` (`Online-Only` صارم، عربي `RTL` أصلي + تبديل فوري إلى الإنجليزية `LTR`).
- **الخادم الموحّد (`backend-core/`):** `Node.js + TypeScript` فوق موجّه `hono` العامل حصراً على Node.js (`node:http` و`app.fetch(Request)` مع محول Node، ودون أي `Cloudflare Workers` — **`CONF-05 = RESOLVED BY OWNER DECISION`** بموجب `OD-2026-12-13-06`). تخدم بنية الطبقات الموحدة العميلين دون أي محرك محاسبي موازٍ.
- **العقود (`API`):** `REST (/api/v1) + Zod (إدخال وإخراج) + OpenAPI 3.1` (`15` مساراً مولّداً حالياً في `backend-core/openapi/mizan-v2.openapi.json` قبل `Phase 2-D`) و`17` رمز خطأ معياري.
- **قاعدة البيانات السحابية (`Database`):** `Google Cloud SQL for PostgreSQL` *(مؤجلة التفعيل والفوترة بموجب `CON-06`)* + `Drizzle ORM` + ترحيلات SQL `Forward-Only` (`0001..0007.sql` تضم `32` جدولاً منها `24` بـ `ENABLE/FORCE RLS` و`0` أعمدة `FLOAT/REAL/DOUBLE`؛ **`LIVE CLOUD SQL = NOT VERIFIED`**؛ وتم التحقق من `39/39` Backend + `7/7` PG في حاويات PostgreSQL 16/17 المؤقتة ضمن `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` للتشغيل `49174797018` على `MIZAN_COM-ERP`). **Firestore محظور مالياً وفق `CON-10`** (`AUD-08 / CONF-02 = CLOSED` في `Wave 1` بعد قفل `firestore.rules` ونجاح `5/5` اختبارات محاكي Firestore في التشغيل `49174797018`).
- **المصادقة (`Authentication`):** `Firebase Authentication` بهوية موحدة للتطبيقين (تحقق خادمي إلزامي عبر `Firebase Admin SDK` وربط `uid` بـ `principals`؛ **ممنوع `signInAnonymously`**).
- **الاستضافة (`Hosting`):** `Google Cloud Run` *(مؤجلة بموجب `CON-06`)*.
- **الذكاء الاصطناعي (`AI`):** `Gemini API` عبر خادم Backend حصراً (`Server Gemini` في `V1.0`) خلف `AiPrivacySanitizer` والصلاحيات، مع حظر مطلق للترحيل المالي التلقائي (`CON-07`؛ أُغلقت `AUD-10 / CONF-04` في `Wave 1` بإزالة `libs.firebase.ai` من `app/build.gradle.kts` والتحقق من `107/107` في التشغيل `49174797018`).

### سياسة العمل دون اتصال وحدود `TD-06` (`CON-02` + `OD-2026-12-13-02`)
- **عميل الويب (`React PWA`):** `Online-Only` صارم لكافة الأوامر المالية والدفترية الجديدة؛ لا دفتر أستاذ محلي ولا `IndexedDB Outbox` مالية؛ يُحسم الغموض الشبكي عبر `GET /api/v1/entities/{ae_id}/idempotency/{key}`.
- **حدود المسودات الأوفلاين المثبتة من نص المالك (`OD-2026-12-13-02`):** يُسمح بحفظ العمليات دون اتصال بالإنترنت كمسودات محلية فقط، ولا تُعد قيوداً مالية مرحّلة أو أرصدة معتمدة، ولا تُرحّل تلقائياً قبل اعتماد سياسة المزامنة والتحقق من الصلاحيات ومنع التكرار.
- **إبقاء `TD-06` مفتوحاً (`OPEN / UNDECIDED`):** يبقى `TD-06` مفتوحاً حتى صدور قرار مالك مستقل بشأن دورة حياة المسودات والمزامنة المالية والتعامل مع ملفات الأوفلاين التاريخية في أرشيف الويب المنفصل.

---

## 2. حدود الملكية والحياد العالمي وتوثيق العمليات (`CON-01`, `CON-13`)

### أ. التسلسل الهرمي للكيانات (`CON-01`)
1. **`Principal`:** هوية مستخدم داخلية (`UUID`) مربوطة بمعرّف `Firebase Auth UID` الخارجي.
2. **`Workspace`:** جذر التعاون والعضوية والمشاركة الاختيارية لهويات الأطراف (`workspace_party_identities`).
3. **`Accounting Entity (AE)`:** حدود الدفتر المحاسبي والمالي والتجاري (دفتر أستاذ، عملة أساس، شجرة حسابات، فترات مالية، مخزون وخزينة مستقلة؛ يدعم دفتراً شخصياً بلا كيان قانوني أو شركة وهمية).
4. **`Legal Entity` (`0..1` لكل AE):** كيان قانوني اختياري يرتبط بالـ AE عبر `accounting_entity_legal_entity_links`.
5. **`Site / Branch`:** بُعد تشغيلي ومكاني داخل AE واحد وليس دفتر أستاذ مستقلاً.
- *توضيح التوافق مع `Room v8`:* يبقى عمود `companyId` في `Room v8` مجمّداً دون كسر، مع خريطة تقاطع صريحة نحو `accounting_entity_id` في الخادم.

### ب. الحياد العالمي وبوابة عملة الأساس (`CON-13` / `ADR-007`)
- يبدأ كل AE جديد بإعداد فارغ (`Empty Setup`): لا دولة، لا عملة، لا ضريبة، ولا شجرة حسابات مفروضة تلقائياً. القوالب والضرائب (`EXEMPT-0 / TAX-5 / VAT-15` و`ZATCA QR`) اختيارية وقابلة للتهيئة.
- يُحظر ترحيل أي قيد أو رصيد افتتاحي قبل ضبط عملة أساس واحدة، وبعد أول قيد مرحّل يُقفل تغيير عملة الأساس ودقتها في الموقع.

### ج. مبدأ توثيق الفواتير والعمليات (`OD-2026-12-13-03` — حالة التحقق المشددة)
- **المبدأ العام المثبت (`PARTIALLY VERIFIED`):** أقرّ المالك (`2026-12-13`) إلزامية تضمين بيانات التوثيق لكل فاتورة أو مستند أو سجل عملية يُنشئه أو يعدّله أي مستخدم.
- **التفاصيل الفرعية (`NOT VERIFIED — CONF-08`):** نظراً لبتر `1,146` بايت من نص القرار الثالث في سجل الجلسة، فإن تفصيل الحقول المنسوبة إليه في `OWNER_CONFLICT_DECISION_TABLE.md §3` و`backend-core` (`DocumentAttributionSchema`: بيانات المنشأة والكيان القانوني والفرع، هوية المستخدم المشتقة خادمياً، توقيت UTC، المنشئ/المعدل/المعتمد، ورقم المستند الفريد) يُوثّق كـ **`CODE PRESENT / DESIGN CONTRACT PENDING FULL OWNER TEXT CONFIRMATION`**.

---

## 3. الثوابت المحاسبية والرياضية غير القابلة للكسر (`ADR-004`, `ADR-005`, `OD-2026-12-13-01`)

1. **صفر فواصل عائمة (`Zero Floating-Point`):**
   - جميع المبالغ تُخزّن كـ `BIGINT` (`64-bit signed integer`) في PostgreSQL و`Long` في Android بالوحدة الصغرى، والعمليات الوسيطة بـ `BigInt` / `BigInteger` / `BigDecimal` مع حراس `Overflow`.
   - تُنقل المبالغ في REST JSON كنصوص عشرية صحيحة ويُرفض أي رقم عشري أو صيغة علمية (`422 VALIDATION_FAILED`).
   - *بند مفتوح (`CONF-03 / AUD-09`):* توحيد سقف `minor_unit_scale` (`0..4` مقابل `0..6`) ومواءمة `QTY_SCALE = 100L` في `Room v8` مع `unit_scale` ينتظر قرار المالك قبل المزامنة.
2. **أسعار الصرف `Append-Only` (`OD-2026-12-13-01` — مثبت من النص الأصلي للمالك):**
   - تُخزّن بدقة `NUMERIC(18,6)` موجبة (`> 0`) وباتجاه تسعير مباشر موحّد `Base Major / Foreign Major`.
   - **يُمنع تعديل أو حذف أسعار الصرف المسجلة سابقاً؛** ويكون التصحيح بإضافة سجل جديد (`revision + 1`, `supersedes_id`) مع الاحتفاظ بالسجل القديم لأغراض التدقيق. تُطبّق الحماية برمجياً واختبارياً دون تغيير مخطط `Room v8` أو ترحيلاته، وأي حاجة لتغيير المخطط تتطلب موافقة مستقلة.
   - التقريب الحتمي في المتجهات المحاسبية الذهبية الـ `22`: `HALF_AWAY_FROM_ZERO` مع توجيه فروق التقريب صراحةً دون تسويات صامتة.
3. **دفتر الأستاذ الصارم (`Append-Only Double-Entry Ledger`):**
   - فصل المسودات عن القيود المرحّلة؛ فرض توازن تام لكل عملة وبعملة الأساس (`SUM = 0`)، سطرين على الأقل، عدم صفرية السطور، صلاحية الحساب (`is_postable = true`)، ووقوع التاريخ ضمن فترة مالية مفتوحة (`EXCLUDE USING gist` في PostgreSQL).
   - منع `UPDATE / DELETE / TRUNCATE` على القيود والسطور وسجل التدقيق، وحصر التصحيح في قيد عكسي مرتبط (`reversal_of_id UNIQUE`) في معاملة ذرية واحدة.
4. **حزمة التكافؤ المحاسبي (`22 Golden Accounting Vectors`):**
   - مرجعها [`GOLDEN_ACCOUNTING_VECTORS_22.json`](../v2_migration/GOLDEN_ACCOUNTING_VECTORS_22.json) (`22` متجهاً محاسبياً محاذياً لـ `ADR-023`، محمية بالكامل دون تعديل).

---

## 4. خارطة الوحدات الـ `60` والتوزيع المرحلي (`CON-03: ALL`)

تحتفظ الخارطة بجميع الـ **60 وحدة** (`M01..M60`) وكافة كيانات Android (`63` جدول `Room v8`)، ومصفوفة تقاطعها الكاملة في [`MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md`](../v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md):
- **الإصدار الأول `V1.0_FIRST_RELEASE` (`33` وحدة):** `P0` (`4`: الأستاذ، شجرة الحسابات، اليوميات والفترات، التدقيق) + `P1` (`6`: الاعتمادات، الصلاحيات — النص التاريخي `CON-04` ذكر `173` ثم اعتُمد `187` معيارياً بموجب `OD-2026-12-13-05`، التقارير المالية الأساسية، النسخ والاستعادة، عقود المزامنة، التصدير الآمن) + `P2A` (`9`: العملاء، الموردون، الأطراف، المخزون، المستودعات بضوابط `CON-05`، التحويلات، الجرد والتسويات، الوحدات، التقييم) + `P2B` (`11`: فواتير ومرتجعات البيع والشراء، النقدية، الخزينة، البنوك، السندات، التسوية البنكية، الذمم المدينة والدائنة) + `P2C` (`3`: الأصول الثابتة، الإهلاك، المصروفات).
- **الوحدات المؤجلة رسمياً (`DEFERRED_POST_V1_0` — `27` وحدة محفوظة):** `V1.x` (`16` وحدة) و`V2+` (`11` وحدة)، مع حفظ وحدات Android العاملة حالياً (`POS`, `HR/Payroll`, `Rentals`, `Branches`, `Attachments`, `A4/80mm Printing`, `MonetizationConfig` بموجب `CON-12`).
- **ملاحظة عيب الصلاحيات واعتماد المالك (`CONF-06 / CON-04` — `OD-2026-12-13-05 = OWNER DECISION RATIFIED`):**
  - **الحالة الفعلية قبل `Phase 2-B`:** يحتوي `backend-core/src/security/permissions.ts` على `184` مفتاحاً معرّفاً قُصّت عبر `.slice(0, 173)` مما أسقط `11` مفتاحاً (`export.backup.*`, `attachment.*`, `ai.*`, `device.*`) ليصبح المعترف به قبل الإصلاح **`176`** مفتاحاً (`173 + 3` وسائط).
  - **الهدف المعياري المعتمد (`OD-2026-12-13-05`):** **`187`** صلاحية معيارية (`184` أساسية + `3` للوسائط والهوية: `profile.avatar.write`, `entity.logo.write`, `media_asset.read`) مع الحفاظ على النص التاريخي لـ `CON-04` (`173`) دون طمسه.
  - **تمييز التسميات التنفيذية:** يُنفّذ هذا الإصلاح في **`Phase 2-B`** من المرحلة الثانية (المقابلة للتسمية التاريخية `Batch 6` في الخطة الأصلية؛ ولا يُعاد تنفيذ أي من مهام `Wave 1`).

---

## 5. حوكمة الذكاء الاصطناعي الخادمي (`CON-07`) وتحصينات الدفعة الأولى (`CON-05`)

- **الذكاء الاصطناعي الخادمي (`CON-07`):** استدعاء Gemini يتم من الخادم حصراً (`/api/v1/entities/{ae_id}/ai/*`) خلف `AiPrivacySanitizer` وصلاحيات صريحة (`ai.advisor.read`, `ai.scanner.extract`)، مع **حظر مطلق للترحيل المالي التلقائي** (اقتراح مسودات وتحليلات للقراءة فقط). أُغلقت `CONF-04 / AUD-10` في `Wave 1` بإزالة `libs.firebase.ai` من `app/build.gradle.kts` (`INDEPENDENT GITHUB CI VERIFIED EVIDENCE` — Run `49174797018`).
- **تحصينات الدفعة الأولى (`CON-05`):** تعميم حالات المستودع الأربع (`draft → active → suspended → closed`)، حارس المخزون السالب، الحماية المرجعية من الحذف والإغلاق بعمليات معلقة، التحقق الحي للعضوية داخل المعاملة، عرض أخطاء `409/422` داخل النوافذ الحوارية دون مسح المدخلات، وفحص `is_postable` لحسابات التسوية.

---

## 6. خدمات تكامل الجهاز والوسائط (`MIZAN — Device Integration & User Media Services`)

> **إفصاح الحوكمة والأدلة (`CONF-08`):** العنوان العام معتمد من المالك (`2026-12-13`), بينما التفاصيل الفرعية مبتورة في سجل المحادثة (`NOT VERIFIED FROM COMPLETE PRIMARY OWNER TEXT`). الكود التالي مصنّف **`CODE PRESENT`** في `app/` و`backend-core/`، ونتائج تشغيله في [`BATCH5_BUILD_AND_TEST_EVIDENCE.md`](../v2_migration/BATCH5_BUILD_AND_TEST_EVIDENCE.md) مصنفة **`EXECUTOR REPORT`**، مع بقاء **`DEVICE VERIFIED = NOT VERIFIED`** و**`GITHUB CI = NOT VERIFIED`**:

1. **الآلة الحاسبة المالية الدقيقة (`FinancialCalculatorEngine.kt` / `FinancialCalculatorDialog.kt`):** حسابات عشرية دقيقة بـ `BigDecimal` (صفر `Float/Double`) دون أي ترحيل محاسبي تلقائي.
2. **صورة الملف الشخصي وشعار المنشأة (`0007_media_assets_and_profiles.sql`, `media-validator.ts`, `MediaIdentityRepository.kt`, `ProfileAndLogoCard.kt`):** تخزين خاص محمي بالصلاحيات (`profile.avatar.write`, `entity.logo.write`, `media_asset.read`) وفحص `Magic Bytes` (`JPEG/PNG/WEBP`) وحد `5 MiB` وعزل المنشآت (`FORCE RLS`) دون تغيير `Room v8` ودون تفعيل تخزين سحابي مدفوع (`CON-06`).
3. **استيراد جهة اتصال (`ContactPickerParser.kt`):** عبر منتقي النظام دون طلب صلاحية `READ_CONTACTS` أو `WRITE_CONTACTS`.
4. **التقاط صورة بالكاميرا داخل شاشة المرفقات (`DocumentAttachmentsSheet.kt`):** بطلب صلاحية `CAMERA` عند الحاجة فقط وعبر `FileProvider` محصور دون صلاحيات تخزين عامة (`READ_EXTERNAL_STORAGE / READ_MEDIA_*`).

---

## 7. حفظ رؤى الدراسات المرجعية (`2.745` و`دفترة 2.4.5`) بحدود الملكية الفكرية

تحتفظ منظومة `MIZAN ERP` بالمتطلبات التشغيلية وتجربة الاستخدام المستخلصة من الدراستين المحليتين حول التطبيقين المرجعيين («نظام محاسبي متكامل 2.745» في `b0e98054.md` و`6b15300a.md`، ودراسات منافسة «دفترة 2.4.5» في الخطتين `554a1367` و`71a9e525`) ضمن الحدود الصارمة التالية:
1. **هوية `MIZAN` مستقلة وأصيلة:** يُحظر نسخ أي كود أو أصول أو تصميم واجهة حرفي أو علامة تجارية من أي تطبيق مرجعي.
2. **عدم تضخيم الأدلة:** لا تُعامل مؤشرات تحليل APK أو التوصيفات المرجعية كدليل تشغيلي؛ بل تُصاغ كمتطلبات منتج أصلية متوافقة مع `ADR-023` والقيد المزدوج الصارم (`BIGINT` / `Append-Only` / `RBAC`).
3. **التتبع المرحلي:** تُفصَّل جميع مجالات الإثراء (`14` محوراً تشغيلياً + المحاور التنافسية) مع أثرها على `Room v8` و`PostgreSQL` وأولويات إصدارها في [`MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md §6`](../v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md).

---

## 8. تجربة المستخدم لواجهة `React PWA` وبوابات القبول

- **نظام التصميم للويب (`Phase 2-H` / التسمية التاريخية `Batch 8`):** عربية `RTL` أصلية وتبديل فوري لـ `LTR`، خطا `IBM Plex Sans Arabic` و`IBM Plex Mono` بأرقام مجدولة (`tabular-nums`)، تباين `WCAG 2.2 AA`، شريط سياق دائم (`Workspace / AE / Period / Site`)، وتصفير فوري لذاكرة React/Query Cache عند تبديل المنشأة أو تسجيل الخروج.
- **سجل التغييرات والبنود المفتوحة:**
  - **`v2.1.0-unified (2026-12-13)`:** ربط المواصفة بسجلات الحوكمة الموحدة (`docs/governance/*`) وسجل حالة المشروع (`docs/PROJECT_MASTER_STATUS.md`)، فصل عمود القرار عن الدليل التقني، توثيق مصدر `OD-2026-12-13-01..04` بأمانة، إدراج نطاق `Batch 5` وحدود الدراسات المرجعية، وتصحيح الأرقام الفعلية (`15` مشغل SQLite، `32` جدول SQL منها `24` بـ `FORCE RLS`، `15` مسار OpenAPI، وعيب `CONF-06`).
  - **`v2.1.1-reconciled (2026-12-13)`:** توحيد الحوكمة بعد اعتماد بوابة **`Wave 1 = ACCEPTED`** (`INDEPENDENT GITHUB CI VERIFIED EVIDENCE` — التشغيل `49174797018` على `gmagencyye-sys/MIZAN_COM-ERP`)، وإغلاق `CONF-02 / AUD-08` (`firestore.rules` + `5/5` Emulator) و`CONF-04 / AUD-10` (إزالة `libs.firebase.ai`)، وتثبيت `OD-2026-12-13-05` (`CONF-06 = OWNER DECISION RATIFIED` لـ `187` صلاحية مقابل `176` قبل `Phase 2-B`) و`OD-2026-12-13-06` (`CONF-05 = RESOLVED BY OWNER DECISION` لـ `hono` على Node.js `node:http` دون Cloudflare Workers)، مع التمييز الصريح بين `Phase 2-B` والتسمية التاريخية `Batch 6` وإبقاء `DEVICE = NOT VERIFIED` و`LIVE CLOUD SQL = NOT VERIFIED` (`CON-06`) و`TD-06 = OPEN / UNDECIDED`.
  - **`v2.2.0-wave2b1 (2026-12-17)`:** توثيق خط أساس `Run 49` (`50136076571` عند `202d2b29d3bca1568ee780185273ff25f2f57b9a` — `8/8 PASS`) وإضافة ملحق `Wave 2B-1` (القسم `9`) لترحيل `0019` وواجهة الويب الكاملة (`Onboarding`, `Team`, `Multi-Barcode & Packaging`, `Batches & Expiry FEFO`, `M51 Notifications Center`) وبناء حزمة `mizan-debug-apk` في CI، مع الحفاظ على `DEVICE = NOT VERIFIED` و`LIVE CLOUD SQL = NOT VERIFIED` (`CON-06`).
  - **البنود المفتوحة الإلزامية (`CONF-01, CONF-03, CONF-07, CONF-08, CONF-09`):** تبقى مفتوحة دون إغلاق ضمني كما هو موثّق في [`MIZAN_REFERENCE_CONFLICT_REGISTER.md`](../governance/MIZAN_REFERENCE_CONFLICT_REGISTER.md).

---

## 9. ملحق `Wave 2B-1` — التوسّع التشغيلي والواجهة العامة والضوابط المعمارية (`0019` + `Web UX`)

- **المرجعية المتحقّق منها لخط الأساس:** `gmagencyye-sys/MIZAN_COM-ERP` (`main` @ `202d2b29d3bca1568ee780185273ff25f2f57b9a`) — `Run 49` (`50136076571`, **`8/8 PASS`**: `83/83` Unit، `37/37` PG16، `37/37` PG17، `26/26` Web، `7/7` Firestore، Android + Room v8، و`3` اختبارات E2E بمتصفح حقيقي).
- **مرجعية سجل الفروقات المحدّث:** [`docs/governance/MIZAN_Functional_Diff_Register_v1.0.2_ADR023_Run49.md`](../governance/MIZAN_Functional_Diff_Register_v1.0.2_ADR023_Run49.md).

### 9.1 التسجيل الذاتي والأوضاع الثلاثة وإدارة الفريق (`CON-13` / `Wave 2A + 2B-1`)
1. **التسجيل الذاتي بالبريد الحقيقي (`Email / Password`):** يتم إنشاء الحساب والتحقق via `Firebase Auth` حصراً مع حظر `signInAnonymously` وحظر التخزين المحلي في المتصفح (`inMemoryPersistence` فقط؛ لا `localStorage`/`sessionStorage`/`IndexedDB`).
2. **معالج التأسيس الثلاثي (`3-Mode Onboarding`):** يدعم الأوضاع `PERSONAL` و`SMALL_BUSINESS` و`ENTERPRISE` عبر `POST /api/v1/onboarding/bootstrap`، مع الالتزام الصارم بقاعدة الحياد العالمي (`CON-13`): لا عملة افتراضية مفروضة؛ يختار المستخدم عملة الأساس من كتالوج `ISO-4217` المعتمد (`0/2/3` خانات صغرى)، ويبقى حقل الكيان القانوني والرقم الضريبي اختيارياً (مطلوب فقط عند إدخال `country_code` أو `tax_number`).
3. **الترقية التراكمية والانضمام للفريق:** الترقية عبر `PATCH /api/v1/entities/:aeId/profile-mode` تضيف حسابات شجرة الحسابات وخرائط الترحيل (`posting_maps`) دون حذف أي بيانات تاريخية. دعوات الفريق تخزّن `SHA-256` فقط للرمز، وتعيد الرمز الخام مرة واحدة عند الإنشاء (مع حجبه عند إعادة التشغيل التماثلي `replayed: true`)، وتشترط `email_verified === true` عند القبول، وتحمي آخر مالك نشط (`LAST_ACTIVE_OWNER_REQUIRED`) وتمنع تصعيد الصلاحيات.

### 9.2 تعدد الباركود والعبوات والماسح الضوئي (`M18 / M22` — `item_barcodes`)
1. **توسعة جدول `public.item_barcodes` القائم من `0009`:** يُضاف عبر ترحيل `0019` (`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`) الحقول المعيارية: `package_name`، `uom_id` (مفتاح خارجي مركّب مع `(accounting_entity_id, id)` في `units_of_measure`)، معاملا التحويل الصحيحان الموجبان `conversion_numerator BIGINT > 0` و`conversion_denominator BIGINT > 0` (صفر فواصل عائمة)، `unit_price_minor BIGINT >= 0`، `unit_cost_minor BIGINT >= 0`، `is_active BOOLEAN NOT NULL DEFAULT true`، و`created_at_utc`.
2. **التكافؤ والخصوصية:** يبقى الباركود فريداً على مستوى المنشأة `UNIQUE (accounting_entity_id, barcode)` مع إبقاء `ENABLE + FORCE RLS`. مسار البحث `GET /api/v1/entities/:aeId/items/by-barcode/:barcode` يطابق الباركود الفعال فقط ويُسقط `unit_cost_minor` خادمياً عبر `projectSensitiveFields` لمن لا يملك صلاحية `item.cost.read`.
3. **حوكمة المسح بالماسح والكاميرا (`Hardware & Camera Scanning Policy`):** تدعم واجهة الويب ماسحات `USB / Bluetooth HID` (التقاط تدفق لوحة المفاتيح المنتهي بـ `Enter`) ومسح الكاميرا الاختياري عند دعم المتصفح (`BarcodeDetector`) مع بديل إدخال يدوي آمن (`Fail-Closed` دون أعطال). **يُحظر قطعاً تخزين صور مسح الباركود أو لقطات الكاميرا كصور للأصناف أو كمرفقات مستندات (`Document Attachments`).**

### 9.3 تتبّع الدفعات وتواريخ الصلاحية وأولوية `FEFO` (`M18 / M23` — `item_batches`)
1. **إعدادات الصنف في `public.items`:** تُضاف الأعمدة `track_batches`، `track_expiry`، `expiry_policy IN ('ALLOW','WARN','BLOCK')`، و`min_stock_scaled BIGINT >= 0`.
2. **جدول الدفعات المعزول `public.item_batches`:** محمي بـ `ENABLE + FORCE RLS` ومفاتيح خارجية مركبة مع `items` و`warehouses` وقيود فريدة `(accounting_entity_id, item_id, warehouse_id, lot_number)`، ويخزن الكميات الصغرى كـ `BIGINT` (`quantity_on_hand_scaled`, `reserved_quantity_scaled`, `unit_scale`) وحالة الدفعة (`active | quarantined | expired | exhausted`).
3. **فصل أولوية الصرف التشغيلي (`FEFO`) عن التقييم المالي (`FIFO / WAVG`):**
   - يعمل مسار `POST /api/v1/entities/:aeId/batches/fefo-allocate-preview` بترتيب الصرف وفق `FEFO` (`expiry_date ASC NULLS LAST, received_at_utc ASC, id ASC`) وتطبيق سياسة الصلاحية: `BLOCK` يرفض الدفعات المنتهية بـ `409 EXPIRY_POLICY_BLOCKED`، بينما `WARN` يُصدر تحذيرات صريحة دون صمت، و`ALLOW` يسمح مع الإفصاح.
   - **ثابت مالي صارم:** تحكم `FEFO` اختيار الدفعة الفيزيائية/التشغيلية فقط، **ولا تُعد أساس تقييم محاسبي مستقلّ في الأستاذ العام**؛ يظل تقييم تكلفة البضاعة المباعة والمخزون محكوماً حصراً بطريقة تقييم الصنف الثابتة (`fifo` أو `wavg`) وطبقات `stock_movements`.

### 9.4 مركز الإشعارات وتفضيلات المستخدم (`M51 — Notifications Center & Per-User Preferences`)
1. **نطاق التنفيذ والأمان (`Principal-Scoped FORCE RLS`):** يُنشأ جدولَا `public.notification_preferences` و`public.notifications` بترحيل `0019` مع `ENABLE + FORCE RLS` معزولَين بهوية المتصل (`principal_id = public.fn_current_principal_id()`), ومنع التكرار عبر `UNIQUE (principal_id, dedupe_key)`.
2. **التخصيص الفردي وحماية القنوات:** يدعم الإعداد الشخصي تعطيل/تفعيل الإشعارات، تنبيهات الصلاحية، أيام التنبيه المخصصة (`lead_days_json`)، ساعة التذكير (`reminder_time_local`) والمنطقة الزمنية (`timezone`)، ساعات الهدوء (`quiet_hours_start` / `quiet_hours_end`)، تفضيلات الفئات (`EXPIRY_SOON`, `EXPIRED_STOCK`, `LOW_STOCK`, `APPROVAL_PENDING`, `INVITATION`, `SECURITY_ALERT`, `PERIOD_CLOSE`, `RECONCILIATION_ALERT`, `SYSTEM`)، والقنوات (`in_app`, `email`, `push`).
3. **ضوابط عدم التعطل الصامت والخصوصية:**
   - قناة `in_app` لفئة `SECURITY_ALERT` **غير قابلة للتعطيل أبداً** (يفرضها الخادم حتى لو أُرسلت `false`).
   - تفشل القنوات الخارجية غير المهيأة (`email` / `push` عند غياب مزود مضبوط) بشكل صريح مغلق **`PROVIDER_NOT_CONFIGURED`** دون ادعاء إرسال وهمي.
   - **يُحظر** إرسال بيانات شخصية حساسة (`PII`) أو رموز دعوة أو مبالغ مالية غير محجوبة عبر أي قناة خارجية غير موثقة.
   - مسار تقييم التنبيهات `POST /api/v1/entities/:aeId/notifications/evaluate-alerts` خالٍ تماماً من أي أثر على الأستاذ العام (`Zero GL Impact`).
4. **حد التغطية الصادق لوحدة `M51`:** يغطي `Wave 2B-1` مركز الإشعارات الداخلي في الخادم والويب وتقييم تنبيهات الصلاحية وانخفاض المخزون؛ أما الإشعارات الفورية لنظام Android والإرسال الفعلي عبر مزود بريد/Push خارجي فتبقى مؤجلة لما بعد تهيئة المزودات.

### 9.5 حوكمة إثراء التطبيقات المرجعية (`V1.0` مقابل `V1.x / V2.0`)
- تحافظ المواصفة على ثبات وحدات `V1.0` الـ `33` مقابل الوحدات الـ `27` المؤجلة (`V1.x / V2.0`):
  - توسيعات `item_barcodes` والعبوات (`M18/M22`) والدفعات/الصلاحية (`M18/M23`) وتدفق التأسيس والدعوات (`M48`) واختصارات لوحة التحكم وتلميحات الاستخدام (`Web UX`) تعزّز وحدات `V1.0` التشغيلية ومواصفات `V1.1` دون المساس بـ `Room v8` أو `187` صلاحية.
  - وحدة `M51 (Notifications)` تبقى مصنفة بصدق **`🟡 محفوظ جزئياً`** في سجل الفروقات (`v1.0.2`) لحين إغلاق الإشعارات الأصلية في Android ومزودات الإرسال الخارجي.

