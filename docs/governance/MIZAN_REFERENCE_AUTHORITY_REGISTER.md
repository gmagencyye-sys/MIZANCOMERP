# MIZAN ERP — سجل السلطات المرجعية الشامل (`Reference Authority Register`)

- **معرّف الوثيقة:** `MIZAN-GOV-AUTHORITY-REGISTER-v1.0`
- **تاريخ الإنشاء:** `2026-12-13`
- **مساحة العمل المتحقّق منها قرائياً:** `/app/applet` (مجلد `.git` غير موجود محلياً؛ الارتباط بمستودع `gmagencyye-sys/MIZAN-ERP` مُثبَت وفق وثائق المشروع وتوجيهات المالك فقط — `REMOTE REPO IDENTITY = NOT VERIFIED LOCALLY`؛ مع فصل مطلق عن `gmagencyye-sys/mizan-accounting-pwa` وفق `CON-15`).
- **الحالة:** `ACTIVE GOVERNANCE REGISTER`
- **الوثائق النشطة المرتبطة:**
  - المواصفة التشغيلية الموحدة الوحيدة: [`MIZAN_MASTER_SPEC_V2_0_UNIFIED.md`](../unified_spec/MIZAN_MASTER_SPEC_V2_0_UNIFIED.md)
  - القرار المعماري الأعلى النشط: [`ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md`](../v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md)
  - سجل التعارضات المرجعية: [`MIZAN_REFERENCE_CONFLICT_REGISTER.md`](./MIZAN_REFERENCE_CONFLICT_REGISTER.md)
  - خطة التنفيذ الموحدة الوحيدة: [`MIZAN_UNIFIED_EXECUTION_PLAN.md`](./MIZAN_UNIFIED_EXECUTION_PLAN.md)
  - فهرس خطط AI Studio: [`MIZAN_AISTUDIO_PLANS_INDEX.md`](./MIZAN_AISTUDIO_PLANS_INDEX.md)
  - سجل حالة المشروع والأدلة: [`PROJECT_MASTER_STATUS.md`](../PROJECT_MASTER_STATUS.md)

---

## 1. فصل سلطة القرار عن سلطة الدليل التقني

يعتمد مشروع **MIZAN ERP** مبدأ الفصل الصارم بين عمودين غير متداخلين:
1. **عمود سلطة القرار والمعمارية (`Normative Authority`):** يحكم *ما يجب بناؤه وما تقرر اعتماده* فقط، ويتدرج تنازلياً:
   - المستوى 1: قرارات المالك المثبتة من مصدر أصلي (`ADR-023` + `CON-01..CON-15` + `OD-2026-12-13-01` و`OD-2026-12-13-02` المثبتان نصياً من رسائل المالك).
   - المستوى 2: المواصفة التشغيلية الموحدة الوحيدة ([`MIZAN_MASTER_SPEC_V2_0_UNIFIED.md`](../unified_spec/MIZAN_MASTER_SPEC_V2_0_UNIFIED.md)).
   - المستوى 3: سجلات الحوكمة وخطة التنفيذ الموحدة ومصفوفة الميزات والتقاطع (`docs/governance/*` + `MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md`).
   - المستوى 4: الوثائق التاريخية والمنسوخة والأرشيفات المرفقة (`HISTORICAL / SUPERSEDED / SOURCEBOOK / DUPLICATE`) — للقراءة والتدقيق فقط، محفوظة حرفياً بلا تعديل.
2. **عمود سلطة الدليل التقني (`Empirical Evidence`):** يحكم وحده *ما هو منفّذ فعلياً وما جرى التحقق منه*. لا يجوز لأي مواصفة أو خطة أو تقرير سابق (بما في ذلك تقارير Gemini السابقة) أن يجعل ميزة موجودة أو اختباراً ناجحاً دون مسار ملف تنفيذي أو دليل فحص مباشر على القرص.

---

## 2. الإفصاح الصريح عن الملفات الجذرية الغائبة والنسخ التاريخية

- **غياب `AGENTS.md` و`GEMINI.md` في جذر `/app/applet`:** أثبت الفحص القرائي المباشر عدم وجود `AGENTS.md` ولا `GEMINI.md` كملفين أصليين في جذر مساحة العمل (`ABSENT IN ROOT`).
- **موضع النسخ المنقولة/التاريخية:** ترد نصوص مقتبسة أو منقولة تاريخياً تشير إلى `AGENTS.md` و`GEMINI.md` داخل الأرشيفين المرفقين [`MIZAN_Codex_Sourcebook_Full_fef3356b.md`](../../public/assets/aistudio/MIZAN_Codex_Sourcebook_Full_fef3356b.md) و[`MIZAN_ALL_REQUESTED_CONTENTS_SINGLE_FILE_AR_c8ae41b6.md`](../../public/assets/aistudio/MIZAN_ALL_REQUESTED_CONTENTS_SINGLE_FILE_AR_c8ae41b6.md).
- **الحكم الحوكمي:** لا يُنشأ ملف `AGENTS.md` جديد بدعوى أنه أصلي، وتُعامل أي نصوص منقولة عنه كـ `HISTORICAL / COPIED REFERENCE`، بينما تظل قواعد الأمان والمحاسبة السارية مضمّنة صراحةً في [`ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md`](../v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md) و[`MIZAN_MASTER_SPEC_V2_0_UNIFIED.md`](../unified_spec/MIZAN_MASTER_SPEC_V2_0_UNIFIED.md).

---

## 3. مطابقة قرارات `OD-2026-12-13-01..04` مع مصادرها الأصلية

لا يوجد ملف قرارات مستقل موقّع من المالك على القرص؛ فالموجود في [`OWNER_CONFLICT_DECISION_TABLE.md`](../v2_migration/OWNER_CONFLICT_DECISION_TABLE.md) (§3) هو سجل وسيط أنشأه المنفذ. تبيّن المطابقة المباشرة مع رسائل المالك في سجل الجلسة الآتي:

| الرمز (تسمية فهرسة للمنفذ) | النطاق | نتيجة المطابقة مع النص الأصلي المتاح | التصنيف الرسمي |
|---|---|---|---|
| `OD-2026-12-13-01` | `AUD-04` أسعار الصرف `Append-Only` دون تعديل مخطط `Room v8` | مطابق حرفياً للقرار الأول في رسالة المالك (`2026-12-13` — اعتماد بوابة الدفعة الثانية) | **`VERIFIED FROM PRIMARY OWNER TEXT`** |
| `OD-2026-12-13-02` | `TD-06` السماح بمسودات أوفلاين غير مرحّلة مع بقاء `TD-06` مفتوحاً | مطابق حرفياً للقرار الثاني في رسالة المالك (`2026-12-13` — اعتماد بوابة الدفعة الثانية) | **`VERIFIED FROM PRIMARY OWNER TEXT`** |
| `OD-2026-12-13-03` | توثيق الفواتير والعمليات (`DOC-ATTRIBUTION`) | مطلع القرار الثالث موجود، لكن `1,146` بايت من التفاصيل مبتورة في سجل الجلسة ولا يوجد أصل كامل على القرص | **المبدأ العام: `PARTIALLY VERIFIED` / التفاصيل الوسيطة: `NOT VERIFIED`** |
| `OD-2026-12-13-04` | خدمات تكامل الجهاز والوسائط (`DEVICE-MEDIA`) | اعتماد المالك للعنوان موجود (`2026-12-13`)، لكن نص المواصفة السابق مبتور (`11,693` بايت) ولا يوجد أصل مستقل على القرص | **العنوان العام: `PARTIALLY VERIFIED` / البنود التفصيلية الوسيطة: `NOT VERIFIED`** |

---

## 4. الجرد الجنائي الكامل للملفات التوثيقية والمرجعية القائمة مسبقاً (`54` ملفاً)

تم فحص وقراءة وحساب بصمة `SHA-256` لجميع الملفات الـ **`54`** القائمة مسبقاً (`0` ملفات متعذرة القراءة؛ وأي ملف يتعذر فحصه مستقبلاً يُصنّف فوراً `NOT VERIFIED`). تُسجَّل أدناه بصمات ما قبل التوحيد للملفات الـ `3` المحدّثة، وبصمات الثبات الحرفي للملفات الـ `51` المحمية بنسبة `100%`:

| # | الفئة | المسار النسبي | الحجم (بايت) | بصمة `SHA-256` (Baseline) | تصنيف السلطة المرجعية | حالة الحماية في التوحيد |
|---:|---|---|---:|---|---|---|
| 1 | `ROOT` | `README.md` | `3,316` | `51516a166920f36dc6612b140393258ccef4cf98a641734ae5b2332a2485e0cf` | `ACTIVE ENTRYPOINT` (محدّث ليعكس `ADR-023` وروابط الحوكمة) | `UPDATED (1/3)` |
| 2 | `ROOT` | `metadata.json` | `326` | `815bbfcceb052c7606399fde998d456b28bb29e466ef57aa17df8a62a0b40571` | `PLATFORM IDENTITY (ACTIVE)` | `PROTECTED (UNCHANGED)` |
| 3 | `DOCS` | `docs/baseline/BASELINE_SHA256.json` | `59,571` | `7c3f67b4c021bc179ae52ffab8d73fe7aa3e89ba5b17b37b7a43d8b14aec82f0` | `HISTORICAL EVIDENCE` (لقطة المرحلة 0) | `PROTECTED (UNCHANGED)` |
| 4 | `DOCS` | `docs/baseline/PHASE0_BASELINE_REPORT.md` | `8,724` | `9dee9a88c23ac0dadf46c2e6e371a591f5a11d44b7427726caeb12b3a48bb5d9` | `HISTORICAL EVIDENCE` | `PROTECTED (UNCHANGED)` |
| 5 | `DOCS` | `docs/phase1/BATCH1_HARDENING_POST_SHA256.json` | `8,042` | `81e2ed0f72972032b508e7dd82efd28054361eb981e86b76e6342a4fe36b8251` | `HISTORICAL EVIDENCE` (تحصين المستودعات المرحلة 1) | `PROTECTED (UNCHANGED)` |
| 6 | `DOCS` | `docs/phase1/BATCH1_HARDENING_REPORT.md` | `33,092` | `ceb39a1283757977dfc7894454c8d46f565ca530f1ccfaed0bc12cd4faced316` | `HISTORICAL EVIDENCE` | `PROTECTED (UNCHANGED)` |
| 7 | `DOCS` | `docs/phase1/BATCH1_INDEPENDENT_REVIEW.md` | `37,013` | `2f31546e7b97382f354505f2d9fa22b5e76a3097bc14b44c81a3c6f26cb2b361` | `HISTORICAL EVIDENCE` | `PROTECTED (UNCHANGED)` |
| 8 | `DOCS` | `docs/phase1/BATCH1_POST_SHA256.json` | `3,588` | `3da95eac6be8765902ef1aa8f51e2e6ef6eafaadd563dbf089b31370c93dab04` | `HISTORICAL EVIDENCE` | `PROTECTED (UNCHANGED)` |
| 9 | `DOCS` | `docs/phase1/BATCH1_PRE_SHA256.json` | `41,607` | `d22ca4873e8babf32762ea6d5398913b9dc08334109cf99eebd79bdb4d05c0a4` | `HISTORICAL EVIDENCE` | `PROTECTED (UNCHANGED)` |
| 10 | `DOCS` | `docs/phase1/PHASE1_CHANGE_LOG.md` | `10,698` | `fcdde399dd012b0ef5a65976c46201a17fce343bfd22fc11ce357a64a69863e0` | `HISTORICAL EVIDENCE` | `PROTECTED (UNCHANGED)` |
| 11 | `DOCS` | `docs/unified_spec/MIZAN_EXECUTIVE_REPORT_AND_UNIFIED_SPEC.md` | `49,678` | `b825be3521502d9d58614157e63a1408ec3ebea2cb085f710f84c50f01780813` | `HISTORICAL / SUPERSEDED` (نُسخت بـ `MIZAN_MASTER_SPEC_V2_0_UNIFIED.md`) | `PROTECTED (UNCHANGED)` |
| 12 | `DOCS` | `docs/unified_spec/MIZAN_MASTER_SPEC_V2_0_UNIFIED.md` | `23,333` | `e798639b32aaa71b53a23279ee3734e175ce5861a4a379c7baca367f9d45ef14` | **`ACTIVE CANONICAL SPEC`** (المواصفة التشغيلية الموحدة الوحيدة) | `UPDATED (2/3)` |
| 13 | `DOCS` | `docs/v2_migration/ADR_022_SUPREME_WEB_ARCHITECTURE.md` | `10,973` | `402668a4241c1a14fce88b0a93f9f69c269dab5f60669238e5e735e756679f34` | `HISTORICAL / SUPERSEDED` (نُسخ بـ `ADR-023`) | `PROTECTED (UNCHANGED)` |
| 14 | `DOCS` | `docs/v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md` | `18,480` | `962f8c5a75e76b5a2a46ca630262f6424d9c26f89d59b322a90197a54df65cfc` | **`ACTIVE SUPREME ARCHITECTURE`** | `PROTECTED (UNCHANGED)` |
| 15 | `DOCS` | `docs/v2_migration/ANDROID_COMPLIANCE_AND_SECURITY_AUDIT_REPORT.md` | `43,242` | `45138293853e25feef82bb283a19d8eb7ed1f2826b3f1da14d87c510b89b6dd2` | `ACTIVE AUDIT REFERENCE` (تدقيق Batch 1؛ تطور لاحقاً في Batch 2..5) | `PROTECTED (UNCHANGED)` |
| 16 | `DOCS` | `docs/v2_migration/AUD04_EXCHANGE_RATES_APPEND_ONLY_STUDY.md` | `10,279` | `c287a45a592fd130cf3ed3bc54fb3455a86182b67c599f55924d756c23b77076` | `TECHNICAL STUDY (CLOSED BY OD-2026-12-13-01)` | `PROTECTED (UNCHANGED)` |
| 17 | `DOCS` | `docs/v2_migration/BATCH1_BUILD_AND_TEST_EVIDENCE.md` | `17,115` | `35011f0e4d2d31770b125cf70f7810476a839b9d7d247347fbd238c5e26e8204` | `EXECUTOR EVIDENCE LOG (BATCH 1)` | `PROTECTED (UNCHANGED)` |
| 18 | `DOCS` | `docs/v2_migration/BATCH2_BUILD_AND_TEST_EVIDENCE.md` | `12,676` | `47c3a40b37767784543cf30bba455560789ef05e6e55b0eb85b53d0a7e775e68` | `EXECUTOR EVIDENCE LOG (BATCH 2)` | `PROTECTED (UNCHANGED)` |
| 19 | `DOCS` | `docs/v2_migration/BATCH3_BUILD_AND_TEST_EVIDENCE.md` | `12,703` | `b7e0ce0446351973adecf105ebbbb024f4c3d7d2ceb1ac43fbbc3112b18037ab` | `EXECUTOR EVIDENCE LOG (BATCH 3)` | `PROTECTED (UNCHANGED)` |
| 20 | `DOCS` | `docs/v2_migration/BATCH4_BUILD_AND_TEST_EVIDENCE.md` | `10,529` | `8f1c304f311752311aa7be49672fa4623c74a74346657cc473651eb076a25625` | `EXECUTOR EVIDENCE LOG (BATCH 4)` | `PROTECTED (UNCHANGED)` |
| 21 | `DOCS` | `docs/v2_migration/BATCH5_BUILD_AND_TEST_EVIDENCE.md` | `7,958` | `f1f17eeb0a880990130d4c93c9f135d5486b3786b2fda3fdec79bb637f94d9d6` | `EXECUTOR EVIDENCE LOG (BATCH 5 — NOT INDEPENDENTLY VERIFIED ON GITHUB)` | `PROTECTED (UNCHANGED)` |
| 22 | `DOCS` | `docs/v2_migration/GOLDEN_ACCOUNTING_VECTORS_22.json` | `15,741` | `a974e51193ad1c2694933458b189cf594a084751e01bc871d7b9839a18cc22a4` | **`ACTIVE ACCOUNTING PARITY CONTRACT (PROTECTED)`** | `PROTECTED (UNCHANGED)` |
| 23 | `DOCS` | `docs/v2_migration/KOTLIN_FREEZE_CERTIFICATE.md` | `11,479` | `52efe17812bfdceb1b392d81bc95ae5916e1dc75e1b031af0e437e109ee639f9` | `HISTORICAL / SUPERSEDED` (نُسخ تجميد Kotlin بـ `ADR-023`؛ يبقى `Room v8` مجمّداً) | `PROTECTED (UNCHANGED)` |
| 24 | `DOCS` | `docs/v2_migration/KOTLIN_FROZEN_SHA256.json` | `38,006` | `8014a49cd05e5c6b2ae09bc623ac015d33b91894ffc3c900bb159aa5e36672ef` | `HISTORICAL BASELINE SNAPSHOT` (`188` بصمة تاريخية) | `PROTECTED (UNCHANGED)` |
| 25 | `DOCS` | `docs/v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md` | `25,651` | `d0e97817acf48db799e6c71fafe78339a737a4dc22213d5883e6ba1c8ca33c27` | **`ACTIVE FEATURE CROSSWALK`** | `UPDATED (3/3)` |
| 26 | `DOCS` | `docs/v2_migration/OPENAPI_REST_ZOD_CONTRACT_CATALOG.md` | `13,933` | `5778b965009e8840e744ac4e3d0031f4f350decea9f43b9d1fec301a938737fd` | `DESIGN BLUEPRINT` (يُقرأ بموازاة `backend-core/openapi/mizan-v2.openapi.json`) | `PROTECTED (UNCHANGED)` |
| 27 | `DOCS` | `docs/v2_migration/OWNER_CONFLICT_DECISION_TABLE.md` | `20,671` | `85dd0a792501c78bc8909d5a75fcabe5bcf9f7683149d32c64eecf05fbca29e9` | **`ACTIVE DECISION LEDGER`** (`CON-01..15` معتمدة + §3 سجل وسيط لـ `OD-2026-12-13-01..04`) | `PROTECTED (UNCHANGED)` |
| 28 | `DOCS` | `docs/v2_migration/POSTGRESQL_16_17_18_COMPATIBILITY_REPORT.md` | `4,862` | `79d72b1687348da18f447c87c912daacf848507511b5e51f24c985be64bdb4bc` | `ACTIVE TECHNICAL ASSESSMENT` | `PROTECTED (UNCHANGED)` |
| 29 | `DOCS` | `docs/v2_migration/POSTGRES_DRIZZLE_SCHEMA_BLUEPRINT.md` | `15,436` | `ece2840dc9a83189595cb29b3883e20f12e397709453266f9b882ae7f9a0bda6` | `DESIGN BLUEPRINT` (الواقع التنفيذي الحالي في `backend-core/src/db/migrations/0001..0007.sql`) | `PROTECTED (UNCHANGED)` |
| 30 | `DOCS` | `docs/v2_migration/WEB_FULLSTACK_BOOTSTRAP_HANDOFF.md` | `10,228` | `019358db31acefcee956cbd7a3e784a4cfc3ffe2a67bec5bfe7e1052055edbbf` | `HANDOFF REFERENCE` (مدمج مرجعياً في خطة التنفيذ الموحدة) | `PROTECTED (UNCHANGED)` |
| 31 | `ASSETS` | `public/assets/aistudio/MIZAN_ALL_REQUESTED_CONTENTS_SINGLE_FILE_AR_c8ae41b6.md` | `16,271,924` | `c8ae41b621fe296435aa9ce0476a84d4bb5b0a00f22b0b270b43464187de1308` | `SOURCEBOOK / ARCHIVE (READ-ONLY)` | `PROTECTED (UNCHANGED)` |
| 32 | `ASSETS` | `public/assets/aistudio/MIZAN_Codex_Sourcebook_Full_fef3356b.md` | `1,296,150` | `fef3356b0f5d99a1111e57aa7c7c6bea9add7c99ead24817389527b3fe697538` | `SOURCEBOOK / ARCHIVE (mizan-accounting-pwa @ 226c7c1a)` | `PROTECTED (UNCHANGED)` |
| 33 | `ASSETS` | `public/assets/aistudio/MIZAN_GOOGLE_ONLY_MASTER_REFERENCE-1_db98a23c.md` | `24,455` | `db98a23cfffcd6580fb096be4766b54e5967df15a90e3b9a13e73b1b84124f6c` | `HISTORICAL DRAFT` | `PROTECTED (UNCHANGED)` |
| 34 | `ASSETS` | `public/assets/aistudio/MIZAN_GOOGLE_ONLY_MASTER_REFERENCE_v1.0.0_DRAFT_a0a9e85a.md` | `128,221` | `a0a9e85a224c1e8c61ea2006f0ef80cdff94f3e1009bbd0db8227a5476a8cedc` | `HISTORICAL DRAFT (SUPERSEDED)` | `PROTECTED (UNCHANGED)` |
| 35 | `ASSETS` | `public/assets/aistudio/MIZAN_GOOGLE_ONLY_MASTER_REFERENCE_v1.0.1_DRAFT_a4a5f051.md` | `143,481` | `a4a5f0514a6a3c7377541f0cc8b292b976fc04457250d531bbc4fe78e6ad7ab2` | `HISTORICAL DRAFT (SUPERSEDED)` | `PROTECTED (UNCHANGED)` |
| 36 | `ASSETS` | `public/assets/aistudio/MIZAN_Unified_ReadOnly_Audit_and_Architecture_Prompt_c2925bbe.md` | `92,874` | `c2925bbe4aaf26cab91d8e3c273dd2bc2b3d90243591c68d926dff77a9e90d19` | `HISTORICAL PROMPT` | `PROTECTED (UNCHANGED)` |
| 37 | `ASSETS` | `public/assets/aistudio/Paste_December_12__2026_-_10_55PM_0dbd9cf6` | `52,957` | `0dbd9cf66896fbc5d7ad3c51626c1853e6b0b495f1739810f8711c8ab73a0542` | `HISTORICAL INDEPENDENT REVIEW NOTE (2026-12-12)` | `PROTECTED (UNCHANGED)` |
| 38 | `ASSETS` | `public/assets/aistudio/_________________MIZAN__________________________b0e98054.md` | `78,591` | `b0e98054bfa973e32db1234862eeda89d35d7a87c9efbbe314d034874435ea7d` | `REFERENCE-APP STUDY INPUT (2.745 — REQUIREMENTS ONLY)` | `PROTECTED (UNCHANGED)` |
| 39 | `ASSETS` | `public/assets/aistudio/_____________________MIZAN__________________________________6b15300a.md` | `57,438` | `6b15300a848baefc73d84265341d7e9b8a04a05aedd579c212b22e27b626b9ae` | `REFERENCE-APP STUDY INPUT (2.745 — REQUIREMENTS ONLY)` | `PROTECTED (UNCHANGED)` |
| 40 | `AISTUDIO_PLAN` | `.aistudio/artifacts/brain/3400efe1-1b4d-4842-9299-75eca4c9003c/implementation_plan.md` | `33,298` | `e2fc354f373e69b3be13bd7e3d83f7b597d1688f895390a7bcd3bd0e0bdb8810` | `HISTORICAL AI STUDIO PLAN` (فهرس في `MIZAN_AISTUDIO_PLANS_INDEX.md`) | `PROTECTED (UNCHANGED)` |
| 41 | `AISTUDIO_PLAN` | `.aistudio/artifacts/brain/3f6678c9-3e61-4cf2-a302-c7cb142bfe0d/implementation_plan.md` | `44,123` | `f6e28bba6ba59be5cfbe900fa29f8e4a91da738c88ab0e76a631d80294f036bb` | `HISTORICAL AI STUDIO PLAN (SUPERSESSION ABSORBED IN UNIFIED PLAN)` | `PROTECTED (UNCHANGED)` |
| 42 | `AISTUDIO_PLAN` | `.aistudio/artifacts/brain/412de792-02e7-4524-a131-e5ec34a4d95c/implementation_plan.md` | `27,530` | `f773ae28b3bc0e5fd05dd1694b51b2fca7e421957d49276c77550d7cc40b19d4` | `HISTORICAL / SUPERSEDED AI STUDIO PLAN` (خطة تجميد Kotlin / ADR-022) | `PROTECTED (UNCHANGED)` |
| 43 | `AISTUDIO_PLAN` | `.aistudio/artifacts/brain/554a1367-ae9d-44e6-8d3d-4d2a10adaf90/implementation_plan.md` | `26,317` | `7bad5402cc19e222d7beeeaee6233771fdbf00189b888cdd52179988d715a581` | `HISTORICAL AI STUDIO PLAN` (دفترة التنافسية v1) | `PROTECTED (UNCHANGED)` |
| 44 | `AISTUDIO_PLAN` | `.aistudio/artifacts/brain/71a9e525-6d00-4f0b-8e42-fd0a75a8a9d1/implementation_plan.md` | `36,347` | `6c0be75452cfb881cf47bd8eda0832f3e649abbeb0622c3c1d34f4f705446c48` | `HISTORICAL AI STUDIO PLAN` (دفترة التنافسية v2) | `PROTECTED (UNCHANGED)` |
| 45 | `AISTUDIO_PLAN` | `.aistudio/artifacts/brain/9474ab71-711e-48f3-bc76-86c63e748135/implementation_plan.md` | `41,092` | `eda29d3cff6d8b19626f471544ae45f4b8084e609823dd926373e4a5e803790c` | `HISTORICAL AI STUDIO PLAN` (خطة إثراء 22 مجالاً) | `PROTECTED (UNCHANGED)` |
| 46 | `AISTUDIO_PLAN` | `.aistudio/artifacts/brain/d2f1bc1e-7940-46ee-87f5-646a32c4fe8d/implementation_plan.md` | `20,329` | `dbf3f9240cdb5133fe875055bf70a8f8f841ae7326fb697803ad9d214d1477ea` | `HISTORICAL AI STUDIO PLAN` (التأسيس الأولي لـ Android) | `PROTECTED (UNCHANGED)` |
| 47 | `AISTUDIO_MEDIA` | `.aistudio/artifacts/brain/412de792-02e7-4524-a131-e5ec34a4d95c/.system_generated/logs/media/step_1604_media_0.md` | `1,296,150` | `fef3356b0f5d99a1111e57aa7c7c6bea9add7c99ead24817389527b3fe697538` | `EXACT BINARY DUPLICATE` (مطابق للملف #32) | `PROTECTED (UNCHANGED)` |
| 48 | `AISTUDIO_MEDIA` | `.aistudio/artifacts/brain/412de792-02e7-4524-a131-e5ec34a4d95c/.system_generated/logs/media/step_794_media_0.md` | `92,874` | `c2925bbe4aaf26cab91d8e3c273dd2bc2b3d90243591c68d926dff77a9e90d19` | `EXACT BINARY DUPLICATE` (مطابق للملف #36) | `PROTECTED (UNCHANGED)` |
| 49 | `AISTUDIO_MEDIA` | `.aistudio/artifacts/brain/412de792-02e7-4524-a131-e5ec34a4d95c/.system_generated/logs/media/step_913_media_0.md` | `24,455` | `db98a23cfffcd6580fb096be4766b54e5967df15a90e3b9a13e73b1b84124f6c` | `EXACT BINARY DUPLICATE` (مطابق للملف #33) | `PROTECTED (UNCHANGED)` |
| 50 | `AISTUDIO_MEDIA` | `.aistudio/artifacts/brain/412de792-02e7-4524-a131-e5ec34a4d95c/.system_generated/logs/media/step_913_media_1.md` | `143,481` | `a4a5f0514a6a3c7377541f0cc8b292b976fc04457250d531bbc4fe78e6ad7ab2` | `EXACT BINARY DUPLICATE` (مطابق للملف #35) | `PROTECTED (UNCHANGED)` |
| 51 | `AISTUDIO_MEDIA` | `.aistudio/artifacts/brain/412de792-02e7-4524-a131-e5ec34a4d95c/.system_generated/logs/media/step_913_media_2.md` | `128,221` | `a0a9e85a224c1e8c61ea2006f0ef80cdff94f3e1009bbd0db8227a5476a8cedc` | `EXACT BINARY DUPLICATE` (مطابق للملف #34) | `PROTECTED (UNCHANGED)` |
| 52 | `AISTUDIO_MEDIA` | `.aistudio/artifacts/brain/770cb506-5a9e-4148-9430-4934d55da2e5/.system_generated/logs/media/step_516_media_0.txt` | `52,957` | `0dbd9cf66896fbc5d7ad3c51626c1853e6b0b495f1739810f8711c8ab73a0542` | `EXACT BINARY DUPLICATE` (مطابق للملف #37) | `PROTECTED (UNCHANGED)` |
| 53 | `AISTUDIO_MEDIA` | `.aistudio/artifacts/brain/9474ab71-711e-48f3-bc76-86c63e748135/.system_generated/logs/media/step_928_media_0.md` | `78,591` | `b0e98054bfa973e32db1234862eeda89d35d7a87c9efbbe314d034874435ea7d` | `EXACT BINARY DUPLICATE` (مطابق للملف #38) | `PROTECTED (UNCHANGED)` |
| 54 | `AISTUDIO_MEDIA` | `.aistudio/artifacts/brain/9474ab71-711e-48f3-bc76-86c63e748135/.system_generated/logs/media/step_928_media_1.md` | `57,438` | `6b15300a848baefc73d84265341d7e9b8a04a05aedd579c212b22e27b626b9ae` | `EXACT BINARY DUPLICATE` (مطابق للملف #39) | `PROTECTED (UNCHANGED)` |

---

## 5. جدول إثبات التطابق الثنائي للأزواج المكررة الـ `8`

جميع النسخ الـ `8` داخل `.aistudio/artifacts/brain/*/.system_generated/logs/media/*` متطابقة ثنائياً بنسبة `100%` (الحجم + `SHA-256`) مع `8` ملفات في `public/assets/aistudio/`، وتُحفظ كلها كما هي دون حذف:

| الزوج | بصمة `SHA-256` المشتركة | الحجم (بايت) | المرجع في `public/assets/aistudio/` | النسخة المكررة الثنائية |
|---:|---|---:|---|---|
| 1 | `fef3356b0f5d99a1111e57aa7c7c6bea9add7c99ead24817389527b3fe697538` | `1,296,150` | `MIZAN_Codex_Sourcebook_Full_fef3356b.md` | `412de792-.../media/step_1604_media_0.md` |
| 2 | `db98a23cfffcd6580fb096be4766b54e5967df15a90e3b9a13e73b1b84124f6c` | `24,455` | `MIZAN_GOOGLE_ONLY_MASTER_REFERENCE-1_db98a23c.md` | `412de792-.../media/step_913_media_0.md` |
| 3 | `a0a9e85a224c1e8c61ea2006f0ef80cdff94f3e1009bbd0db8227a5476a8cedc` | `128,221` | `MIZAN_GOOGLE_ONLY_MASTER_REFERENCE_v1.0.0_DRAFT_a0a9e85a.md` | `412de792-.../media/step_913_media_2.md` |
| 4 | `a4a5f0514a6a3c7377541f0cc8b292b976fc04457250d531bbc4fe78e6ad7ab2` | `143,481` | `MIZAN_GOOGLE_ONLY_MASTER_REFERENCE_v1.0.1_DRAFT_a4a5f051.md` | `412de792-.../media/step_913_media_1.md` |
| 5 | `c2925bbe4aaf26cab91d8e3c273dd2bc2b3d90243591c68d926dff77a9e90d19` | `92,874` | `MIZAN_Unified_ReadOnly_Audit_and_Architecture_Prompt_c2925bbe.md` | `412de792-.../media/step_794_media_0.md` |
| 6 | `0dbd9cf66896fbc5d7ad3c51626c1853e6b0b495f1739810f8711c8ab73a0542` | `52,957` | `Paste_December_12__2026_-_10_55PM_0dbd9cf6` | `770cb506-.../media/step_516_media_0.txt` |
| 7 | `b0e98054bfa973e32db1234862eeda89d35d7a87c9efbbe314d034874435ea7d` | `78,591` | `_________________MIZAN__________________________b0e98054.md` | `9474ab71-.../media/step_928_media_0.md` |
| 8 | `6b15300a848baefc73d84265341d7e9b8a04a05aedd579c212b22e27b626b9ae` | `57,438` | `_____________________MIZAN__________________________________6b15300a.md` | `9474ab71-.../media/step_928_media_1.md` |

---

## 6. المنظومة المرجعية النشطة الموحدة (المخرجات الـ `8` فقط — صفر مراجع متنافسة)

| # | الوثيقة النشطة | الإجراء | الدور الحصري |
|---:|---|---|---|
| 1 | [`docs/unified_spec/MIZAN_MASTER_SPEC_V2_0_UNIFIED.md`](../unified_spec/MIZAN_MASTER_SPEC_V2_0_UNIFIED.md) | `UPDATE` | المواصفة التشغيلية الموحدة الوحيدة |
| 2 | [`docs/governance/MIZAN_REFERENCE_AUTHORITY_REGISTER.md`](./MIZAN_REFERENCE_AUTHORITY_REGISTER.md) | `CREATE` | سجل السلطات المرجعية وجرد الـ `54` ملفاً |
| 3 | [`docs/governance/MIZAN_REFERENCE_CONFLICT_REGISTER.md`](./MIZAN_REFERENCE_CONFLICT_REGISTER.md) | `CREATE` | سجل التعارضات والملاحظات المفتوحة والمحسومة |
| 4 | [`docs/governance/MIZAN_UNIFIED_EXECUTION_PLAN.md`](./MIZAN_UNIFIED_EXECUTION_PLAN.md) | `CREATE` | خطة التنفيذ الموحدة الوحيدة |
| 5 | [`docs/governance/MIZAN_AISTUDIO_PLANS_INDEX.md`](./MIZAN_AISTUDIO_PLANS_INDEX.md) | `CREATE` | فهرس خطط AI Studio التاريخية السبع |
| 6 | [`docs/PROJECT_MASTER_STATUS.md`](../PROJECT_MASTER_STATUS.md) | `CREATE` | سجل حالة المشروع والأدلة المشددة الوحيد |
| 7 | [`docs/v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md`](../v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md) | `UPDATE` | مصفوفة التقاطع وحفظ الميزات وإثراء التطبيقات المرجعية |
| 8 | [`README.md`](../../README.md) | `UPDATE` | المدخل الجذري المحدّث لمشروع MIZAN ERP |

---

## 7. ملحق توحيد الحوكمة وقرارات المالك اللاحقة (`2026-12-13` — Append-Only)

*(يحفظ هذا الملحق جدول الجرد التاريخي الـ `54` أعلاه كما هو دون تعديل، ويوثّق التحديثات المعتمدة بعد بوابة الموجة الأولى):*

1. **قرارات المالك المثبتة لاحقاً في عمود سلطة القرار (`VERIFIED FROM PRIMARY OWNER TEXT`):**
   - **`OD-2026-12-13-05` (`CONF-06` / تحديث لاحق صريح لـ `CON-04`):** إلغاء `.slice(0, 173)` واعتماد **`187` صلاحية معيارية** (`184` نواة من `CORE_RESOURCE_ACTIONS` + `3` وسائط وهوية: `profile.avatar.write`, `entity.logo.write`, `media_asset.read`) مع حفظ النص التاريخي لـ `CON-04`. الحالة قبل بدء `Phase 2-B`: `OWNER DECISION = RATIFIED` | الكود الحالي = `176` (`173 + 3` مع إسقاط `11` مفتاحاً).
   - **`OD-2026-12-13-06` (`CONF-05 = RESOLVED BY OWNER DECISION`):** اعتماد `hono` موجّهاً داخلياً لـ HTTP فوق `Node.js node:http` (`app.fetch(Request)` ومحول Node.js) وحظر نقله إلى Cloudflare Workers أو إضافة اعتماديات Cloudflare Runtime.
2. **سجل التنفيذ النشط وفصل المستودعات:**
   - يُعد [`MIZAN_EXECUTION_PROGRESS.md`](../../MIZAN_EXECUTION_PROGRESS.md) سجل التقدم التنفيذي التراكمي المرتبط ببوابة `Wave 1 = ACCEPTED` (استناداً إلى `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` لـ `Run 49174797018` على المستودع الحصري `gmagencyye-sys/MIZAN_COM-ERP`، فرع `main`، Commit `d9151eeb7557fd4d2a6568df8745a7db1f2e9d77`، Artifact `16701558760`).
   - يُحظر نقل أدلة `gmagencyye-sys/MIZAN_COM-ERP` إلى المستودعين المستقلين `gmagencyye-sys/MIZAN-ERP` أو `gmagencyye-sys/mizan-accounting-pwa` أو افتراض تطابقهما.

