# MIZAN ERP — خطة التنفيذ الموحدة الشاملة (`Unified Master Execution Plan`)

- **معرّف الوثيقة:** `MIZAN-GOV-UNIFIED-EXECUTION-PLAN-v1.0`
- **تاريخ الإنشاء:** `2026-12-13`
- **المكانة الحوكمية:** **خطة التنفيذ الموحدة الوحيدة** لمشروع `MIZAN ERP` تحت المرجعية المعمارية [`ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md`](../v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md). تستوعب هذه الخطة ما أنجز في خطط AI Studio السبع التاريخية المفهرسة في [`MIZAN_AISTUDIO_PLANS_INDEX.md`](./MIZAN_AISTUDIO_PLANS_INDEX.md) ودليل [`WEB_FULLSTACK_BOOTSTRAP_HANDOFF.md`](../v2_migration/WEB_FULLSTACK_BOOTSTRAP_HANDOFF.md)، دون فتح أي دفعة برمجية جديدة قبل موافقة المالك الصريحة.
- **الروابط الحاكمة:** [`MIZAN_MASTER_SPEC_V2_0_UNIFIED.md`](../unified_spec/MIZAN_MASTER_SPEC_V2_0_UNIFIED.md) | [`MIZAN_REFERENCE_AUTHORITY_REGISTER.md`](./MIZAN_REFERENCE_AUTHORITY_REGISTER.md) | [`MIZAN_REFERENCE_CONFLICT_REGISTER.md`](./MIZAN_REFERENCE_CONFLICT_REGISTER.md) | [`PROJECT_MASTER_STATUS.md`](../PROJECT_MASTER_STATUS.md)

---

## 1. القيود الهندسية والحوكمية غير القابلة للتجاوز

1. **معمارية `ADR-023`:** عميل Android أصلي (`Kotlin + Jetpack Compose + Room v8`) + منصة Web مستقلة (`React + TypeScript + Vite + PWA`, `Online-Only`) + خادم موحّد (`Node.js + TypeScript`, `REST /api/v1`, `Zod`, `OpenAPI 3.1`) + قاعدة سحابية (`PostgreSQL + Drizzle`) + مصادقة موحدة (`Firebase Auth`) + ذكاء اصطناعي خادمي (`Server Gemini`).
2. **تجميد مخطط `Room v8` (`8.json`):** `version = 8`, `63` جدولاً, `identityHash = a1d6dc6388c58bf16c170de1c4e3c6c3`. يُحظر إنشاء `Room v9` أو تعديل مخطط الجداول أو الترحيلات دون قرار مالك مستقل وخطة انتقال غير مدمرة.
3. **استقلال المستودع (`CON-15`):** العمل حصراً على مشروع `MIZAN-ERP` (المساحة المحلية `/app/applet`؛ مع ملاحظة عدم وجود `.git` محلياً)، ويُحظر استيراد أو دمج ملفات `gmagencyye-sys/mizan-accounting-pwa` فوقه.
4. **تأجيل الفوترة والنشر الخارجي (`CON-06`):** يُحظر تفعيل `Cloud SQL` أو `Cloud Run` أو `GCS` أو أي خدمة مدفوعة أو نشر إنتاجي دون موافقة صريحة ومستقلة.
5. **بوابات القبول الصارمة:** لا تبدأ أي دفعة برمجية مستقبلية قبل اعتماد المالك لنطاقها وقراراتها المفتوحة، ولا يُعد تقرير المنفذ اعتماداً نهائياً؛ بل يخضع لمراجعة مستقلة بعد المزامنة على GitHub.

---

## 2. السجل المرحلي الموحد للدفعات المنجزة محلياً (`Phase 0` و`Batches 1..5` ودفعة التوحيد)

| المرحلة / الدفعة | النطاق المحدد | ملف الدليل على القرص | حالة التنفيذ والأدلة (بالتصنيف المشدّد) | بوابة المراجعة المستقلة |
|---|---|---|---|---|
| **Phase 0 (`Baseline`)** | توثيق خط الأساس وحماية الملفات | [`PHASE0_BASELINE_REPORT.md`](../baseline/PHASE0_BASELINE_REPORT.md) + `BASELINE_SHA256.json` | `HISTORICAL EVIDENCE` | مكتملة تاريخياً |
| **Phase 1 — Warehouses Hardening** | تحصين وحدة المستودعات (`M19`) وضوابط الدفعة الأولى السبعة (`CON-05`) | [`BATCH1_HARDENING_REPORT.md`](../phase1/BATCH1_HARDENING_REPORT.md) + [`BATCH1_INDEPENDENT_REVIEW.md`](../phase1/BATCH1_INDEPENDENT_REVIEW.md) | `HISTORICAL EVIDENCE` (مدمج في `CON-05`) | روجعت مستقلاً تاريخياً |
| **V2 Batch 1 (`Audit & Architecture Gate`)** | اعتماد `ADR-023` و`CON-01..15` وتدقيق الامتثال والأمان الشامل لـ Android (`15` مستودعاً) وتحديث `GOLDEN_ACCOUNTING_VECTORS_22.json` | [`ANDROID_COMPLIANCE_AND_SECURITY_AUDIT_REPORT.md`](../v2_migration/ANDROID_COMPLIANCE_AND_SECURITY_AUDIT_REPORT.md) + [`BATCH1_BUILD_AND_TEST_EVIDENCE.md`](../v2_migration/BATCH1_BUILD_AND_TEST_EVIDENCE.md) | `EXECUTOR EVIDENCE LOG` (روجعت من المالك وقُبلت بشروط أُغلقت) | مقبولة من المالك |
| **V2 Batch 2 (`Android Security & Accounting Hardening`)** | إغلاق `AUD-01/02/03/05/06/07`، تشديد RBAC والعضوية الحية، وإصدار دراسة `AUD-04` | [`BATCH2_BUILD_AND_TEST_EVIDENCE.md`](../v2_migration/BATCH2_BUILD_AND_TEST_EVIDENCE.md) + [`AUD04_EXCHANGE_RATES_APPEND_ONLY_STUDY.md`](../v2_migration/AUD04_EXCHANGE_RATES_APPEND_ONLY_STUDY.md) | `EXECUTOR EVIDENCE LOG` + اعتماد المالك لبوابة الدفعة الثانية (`2026-12-13`) | معتمدة من المالك |
| **V2 Batch 3 (`Unified Backend Core & AUD-04`)** | تأسيس `backend-core/` (`0001..0005.sql`, Zod/OpenAPI, `MoneyEngineTS` + `22` متجهاً محاسبياً, `AUD-04` في Android) وتقييم `PG 16/17/18` | [`BATCH3_BUILD_AND_TEST_EVIDENCE.md`](../v2_migration/BATCH3_BUILD_AND_TEST_EVIDENCE.md) + [`POSTGRESQL_16_17_18_COMPATIBILITY_REPORT.md`](../v2_migration/POSTGRESQL_16_17_18_COMPATIBILITY_REPORT.md) | `CODE PRESENT` + `EXECUTOR REPORT` (**عيب `PERM-SLICE` وملاحظة `HONO-COMPAT` مفتوحان في §5**) | بانتظار التحقق على GitHub CI |
| **V2 Batch 4 (`Live PG RLS & Adversarial Hardening`)** | ترحيل `0006` وحزمة `test-pg/` على محرك محلي مضمّن (`PGlite`) لاختبار `FORCE RLS` والعمليات العدائية | [`BATCH4_BUILD_AND_TEST_EVIDENCE.md`](../v2_migration/BATCH4_BUILD_AND_TEST_EVIDENCE.md) | `CODE PRESENT` (`test-pg/` على القرص) + `EXECUTOR REPORT` (`LIVE CLOUD DB = NOT VERIFIED`) | بانتظار المراجعة على GitHub CI |
| **V2 Batch 5 (`Device Integration & User Media Services`)** | آلة حاسبة مالية دقيقة، صورة الملف وشعار المنشأة (`0007_media_assets_and_profiles.sql`), استيراد جهات اتصال دون `READ_CONTACTS`, وكاميرا المرفقات عند الطلب مع ثبات `Room v8` | [`BATCH5_BUILD_AND_TEST_EVIDENCE.md`](../v2_migration/BATCH5_BUILD_AND_TEST_EVIDENCE.md) | `CODE PRESENT` + `PRIOR LOCAL ARTIFACT ON DISK` (`16` XML / `106` اختباراً بتاريخ `2026-12-13T18:10..18:11Z`) + `EXECUTOR REPORT` (`GITHUB CI / DEVICE = NOT VERIFIED`) | **تنتظر المزامنة والمراجعة المستقلة على GitHub + تأكيد نص `OD-2026-12-13-04`** |
| **Doc Unification Batch (`Historical`)** | توحيد كافة الوثائق والخطط وسجلات الحوكمة والأدلة (`8` مخرجات وثائقية فقط، صفر تعديل كود) | [`MIZAN_REFERENCE_AUTHORITY_REGISTER.md`](./MIZAN_REFERENCE_AUTHORITY_REGISTER.md) + [`PROJECT_MASTER_STATUS.md`](../PROJECT_MASTER_STATUS.md) | `HISTORICAL — DOCUMENT UNIFICATION COMPLETE` | اكتملت وروجعت |
| **Wave 1 (`F → A → B-Audit → C → G` + CI JDK 21 & Artifacts)** | تثبيت بناء Android وعزل Release Guard، قفل `firestore.rules` (`CON-10`)، تدقيق RBAC، مدخل Node.js الحقيقي لـ `backend-core`، إزالة `libs.firebase.ai`، وحل `JDK 21` لـ Robolectric SDK 36 ورفع تقارير CI | [`MIZAN_EXECUTION_PROGRESS.md`](../../MIZAN_EXECUTION_PROGRESS.md) + [`PROJECT_MASTER_STATUS.md`](../PROJECT_MASTER_STATUS.md) | **`INDEPENDENT GITHUB CI VERIFIED EVIDENCE`** (مقدمة من المراجعة المستقلة على **`gmagencyye-sys/MIZAN_COM-ERP`** حصراً، `main` @ `d9151eeb7557fd4d2a6568df8745a7db1f2e9d77`، Run `49174797018`، Artifact `16701558760`): Android `107/107` (`32/32` Robolectric) + Room v8 Checksum + PG 16 (`39/39+7/7`) + PG 17 (`39/39+7/7`) + Firestore Emulator (`5/5`) — مع بقاء `DEVICE = NOT VERIFIED` و`LIVE CLOUD SQL = NOT VERIFIED` | **`WAVE 1 = ACCEPTED` (معتمدة رسمياً من المالك)** |

---

## 3. خارطة التنفيذ للمرحلة الثانية (`Phase 2: B → D → E → H → I → J`) وتوضيح التسمية أمام `Batch 6..11`

> **توضيح حوكمي إلزامي حول التسمية:** يعتمد أمر التنفيذ الموحّد المعتمد من المالك بعد قبول `Wave 1` التسلسل التنفيذي **`Phase 2 (B → D → E → H → I → J)`**، وهو **مسار متميز في تسميته وتجميعه** عن مسميات `Batch 6..11` التاريخية المدرجة أدناه في جدول التخطيط الأولي؛ ولا يُفترض تطابق `Phase 2-B` مع `Batch 6` حرفياً (إذ كانت `Batch 6` تجمع إصلاح `CONF-06` ومراجعة `CONF-05` وإغلاق عقود Backend معاً، بينما تفرّع أمر التنفيذ المعتمد القرارات بعد حسم `CONF-05` بـ `OD-2026-12-13-06` وحسم `CONF-06` بـ `OD-2026-12-13-05` إلى `Phase 2-B` لصلاحيات الـ `187`، ثم `Phase 2-D` لاستكمال Backend V1.0، ثم `Phase 2-E` لتكامل Android REST وذيول Android، ثم `Phase 2-H` لبناء `web-app/`، ثم `Phase 2-I/J` لـ `V1.1/V1.2/V2.0`).

### أ. جدول التخطيط التاريخي (`Batch 6..11` — محفوظ مرجعياً مع تحديث حالة القرارات)

| الدفعة التاريخية | الهدف والنطاق | حالة القرارات بعد اعتماد `Wave 1` و`OD-2026-12-13-05/06` | المسار النشط المقابل في `Phase 2` |
|---|---|---|---|
| **Batch 6 — Backend Remediation & Contract Closure** | (1) إصلاح `CONF-06 (PERM-SLICE)`؛ (2) معالجة `CONF-05 (HONO-COMPAT)`؛ (3) استكمال عقود واختبارات `backend-core`. | `CONF-05 = RESOLVED BY OWNER DECISION (OD-2026-12-13-06)`؛ `CONF-06 = OWNER DECISION RATIFIED (OD-2026-12-13-05: 187 صلاحية — الكود قبل Phase 2-B = 176)`؛ `CONF-08` ما زال مفتوحاً جزئياً. | موزّع على **`Phase 2-B`** (صلاحيات `187`) و**`Phase 2-D`** (استكمال Backend V1.0) |
| **Batch 7 — Open Security & Precision Closures (`AUD-08 / AUD-09 / AUD-10`)** | (1) قفل `firestore.rules` (`AUD-08`)؛ (2) توحيد `minor_unit_scale` و`QTY_SCALE` (`AUD-09`)؛ (3) إزالة `libs.firebase.ai` (`AUD-10`). | `AUD-08` أُغلق محلياً وCI في Wave 1-A (`5/5`، النشر الإنتاجي محظور بـ `CON-06`)؛ `AUD-10` أُغلق في Wave 1-G؛ `AUD-09` ما زال `OPEN`. | منجز جزئياً في `Wave 1`؛ يبقى `AUD-09` مفتوحاً لقرار مستقل |
| **Batch 8 — Standalone Web ERP (`React + TS + Vite + PWA` — `V1.0 Core`)** | بناء منصة الويب `Online-Only` المتصلة بـ `backend-core` بـ `RTL/LTR` و`IBM Plex Sans Arabic + Mono` و`WCAG 2.2 AA`. | معتمد للتنفيذ بعد `Phase 2-E` | **`Phase 2-H`** (`web-app/`) |
| **Batch 9 — Controlled Android `Cloud-Linked` Sync & `TD-06` Closure** | ربط عميل Android بـ `backend-core` عبر REST مع فصل `LOCAL_COMMITTED != CLOUD_POSTED` دون إرسال مسودات `TD-06` تلقائياً. | `TD-06` ما زال **`OPEN / UNDECIDED`**؛ طبقة عميل REST وذيول Android المعتمدة تنفّذ مع احترام `TD-06` وتجميد `Room v8`. | **`Phase 2-E`** (عميل REST وذيول Android دون إغلاق `TD-06`) |
| **Batch 10 — Phased ERP Enrichment & `V1.1 / V1.2 / V2.0` Expansion** | استكمال الوحدات الـ `27` المتبقية والفجوات في `MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md` مع حفظ ميزات Android وتأجيل `SQLCipher` (`CON-14`). | معتمد بالتتابع بعد التحقق من `V1.0` | **`Phase 2-I` و`Phase 2-J`** |
| **Batch 11 — Cloud Infrastructure Activation & Production Readiness (`CON-06`)** | تفعيل `Cloud SQL` و`Cloud Run` و`GCS` والنشر الإنتاجي واختبارات الأجهزة الفعلية (`DEVICE VERIFIED`). | **محظور حالياً (`BLOCKED / PROHIBITED` بقرار `CON-06`)** حتى موافقة مستقلة على الفوترة والنشر | محظور خارج نطاق التطوير المحلي |

---

## 4. بوابة القبول القياسية لكل دفعة مستقبلية
1. لا يُعتمد أي ادعاء اختبار أو بناء دون أمر حقيقي منّفذ على نفس الحالة وبصمات `SHA-256` قبل وبعد التنفيذ.
2. التمييز الدائم بين: `CODE PRESENT`، `STATIC FILE INSPECTED`، `PRIOR LOCAL ARTIFACT ON DISK`، `EXECUTOR REPORT`، `LOCAL VERIFIED`، `INDEPENDENT GITHUB CI VERIFIED`، `LIVE DB VERIFIED`، `DEVICE VERIFIED`، و`NOT VERIFIED`.
3. إقرار دائم بأن المنفذ يقدّم الأدلة فقط، بينما يظل الاعتماد النهائي بيد مالك المشروع والمراجعة الهندسية المستقلة.
