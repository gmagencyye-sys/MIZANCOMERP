# MIZAN ERP — سجل حالة المشروع والأدلة الموحّد (`Project Master Status & Evidence Ledger`)

- **معرّف الوثيقة:** `MIZAN-MASTER-STATUS-v1.0`
- **تاريخ التحديث:** `2026-12-13`
- **مساحة العمل المحلية المتحقّق منها قرائياً:** `/app/applet` (`LOCAL VERIFIED` عبر `os.getcwd()`).
- **هوية المستودع البعيد:** مجلد `.git` **غير موجود محلياً** (`os.path.exists(".git") == False`)؛ لذا فإن ربط المساحة بمستودع `gmagencyye-sys/MIZAN-ERP` مُثبَت وفق الوثائق وتعليمات المالك فقط (**`REMOTE REPO IDENTITY = NOT VERIFIED LOCALLY`**)، مع إبقاء `gmagencyye-sys/mizan-accounting-pwa` مستبعداً بالكامل وفق `CON-15`.
- **المراجع الموحّدة المرتبطة:** [`MIZAN_MASTER_SPEC_V2_0_UNIFIED.md`](./unified_spec/MIZAN_MASTER_SPEC_V2_0_UNIFIED.md) | [`MIZAN_REFERENCE_AUTHORITY_REGISTER.md`](./governance/MIZAN_REFERENCE_AUTHORITY_REGISTER.md) | [`MIZAN_REFERENCE_CONFLICT_REGISTER.md`](./governance/MIZAN_REFERENCE_CONFLICT_REGISTER.md) | [`MIZAN_UNIFIED_EXECUTION_PLAN.md`](./governance/MIZAN_UNIFIED_EXECUTION_PLAN.md)

---

## 1. معجم تصنيفات الصدق الدليلي المشدّد (مُلزِم في كل التقارير)

| الوسم الرسمي | المعنى الدقيق وغير القابل للتوسيع |
|---|---|
| `CODE PRESENT` | شفرة مصدرية أو ملف SQL أو ملف اختبار موجود فعلياً على القرص — **لا يثبت وحده نجاح البناء أو الاختبار أو التشغيل الحي**. |
| `STATIC FILE INSPECTED` | ملف JSON / OpenAPI / SQL / Kotlin فُحص برمجياً أو نصياً في هذه الجولة دون تشغيل محرك قواعد بيانات أو بناء جديد. |
| `PRIOR LOCAL ARTIFACT ON DISK` | ناتج محفوظ مسبقاً على القرص (مثل ملفات `JUnit XML` بطابع `2026-12-13T18:10..18:11Z`) — **لا يعني إعادة تشغيل الاختبارات في هذه الجولة الوثائقية**. |
| `EXECUTOR REPORT` | نتيجة موثّقة في تقرير سابق أعدّه المنفذ (`BATCH1..5_BUILD_AND_TEST_EVIDENCE.md`) — **لا تُعامل وحدها كإثبات مستقل**. |
| `LOCAL VERIFIED (CURRENT ROUND)` | فحص مباشر نُفذ فعلياً داخل `/app/applet` في هذه الجولة (مثل جرد الـ `54` ملفاً، حساب `SHA-256`، تدقيق `permissions.ts`، فحص الروابط). |
| `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` | أدلة تحقق مستقل قدّمها المالك والمهندس المعماري بعد فحص مباشر لسجل GitHub Actions (لا يدّعي المنفذ الوصول لـ GitHub بنفسه)، وتُحصر حصرياً بالمستودع والـ Commit والتشغيل المذكورين فقط، ولا تشمل `Cloud SQL` الإنتاجية أو الأجهزة الحقيقية. |
| `GITHUB CI VERIFIED` | تحقق مستقل عبر GitHub Actions للمهام والفحوص التي نجحت فعلياً فقط (تاريخياً في التشغيل `49153275616` على `MIZAN-ERP`: مهمتا `PostgreSQL 17/16` فقط؛ وفي بوابة `Wave 1 = ACCEPTED` بالتشغيل `49174797018` على `MIZAN_COM-ERP`: المهام الأربع بالكامل في بيئة CI المؤقتة فقط). |
| `ANDROID BUILD BLOCKED` | توقّف بناء Android في تشغيل CI محدد قبل الوصول إلى الاختبارات بسبب قيد مانع (`BLOCKED`)؛ ينطبق تاريخياً على التشغيل `49153275616`، وقد أُغلق عملياً في التشغيل `49174797018` على `MIZAN_COM-ERP`. |
| `LIVE DB VERIFIED` | تطبيق فعلي للترحيلات والاختبارات على `Cloud SQL` / PostgreSQL إنتاجي خارجي — **حالياً `NOT VERIFIED` (`CON-06`)**، ويُفصل صراحةً عن حاويات PostgreSQL المؤقتة في GitHub Actions. |
| `DEVICE VERIFIED` | تحقق عملي على جهاز أندرويد فيزيائي (كاميرا، منتقي جهات اتصال، طباعة حرارية، أوفلاين) — **حالياً `DEVICE VERIFIED: NO` (`NOT VERIFIED`)**. |
| `OPEN` / `BLOCKED` | بند غير محسوم أو مؤجّل بقرار مالك (لا يجوز إغلاقه وثائقياً). |
| `HISTORICAL` / `PROHIBITED` | وثيقة تاريخية محفوظة للقراءة فقط / إجراء محظور دون موافقة صريحة مستقلة. |

---

## 2. لوحة الأرقام التقنية المستخرجة مباشرة من الملفات الفعلية ومسارات أدلتها

> **تنبيه منهجي:** جميع القيم التالية استُخرجت برمجياً ومباشرة من الملفات الخام في `/app/applet` خلال هذه الجولة، مع تصحيح الفروقات التي وُجدت في تقارير سابقة.

| المكون / المؤشر | القيمة المثبتة من القرص | مسار الدليل المباشر | التصنيف المشدّد (محلياً) | `GitHub CI` / البيئة الحية |
|---|---|---|---|---|
| **مخطط Android `Room v8`** | `version = 8`، **`63`** جدولاً، `identityHash = a1d6dc6388c58bf16c170de1c4e3c6c3` | `app/schemas/com.example.data.local.MizanDatabase/8.json` (`sha256: c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d`) | `STATIC FILE INSPECTED` (`FROZEN`) | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (Run `49174797018` على `MIZAN_COM-ERP`: Checksum مطابق + `BUILD VERIFIED` + `107/107`) |
| **مشغلات SQLite في Android** | **`15`** مشغلاً فريداً (`CREATE TRIGGER`) *(تصحيح لرقم `13` في وثائق قديمة)* | `app/src/main/java/com/example/data/local/MizanDatabase.kt` | `CODE PRESENT / STATIC SOURCE INSPECTION` | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (ضمن `107/107` في Run `49174797018` على `MIZAN_COM-ERP`) |
| **ملفات ترحيل SQL (`backend-core`)** | **`7`** ملفات أمامية (`0001..0007`) *(قبل `Phase 2-D`)* | `backend-core/src/db/migrations/0001..0007*.sql` | `CODE PRESENT / STATIC SQL FILE` *(لا يثبت التطبيق على قاعدة إنتاجية)* | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (حاويات CI مؤقتة PG16/PG17 في Run `49174797018` على `MIZAN_COM-ERP`) / `LIVE CLOUD SQL = NOT VERIFIED` |
| **جداول SQL و`FORCE RLS`** | **`32`** `CREATE TABLE` (`10+9+6+6+1`)، منها **`24`** جدولاً بـ `ENABLE + FORCE RLS` (`23` في `0005` + `1` `media_assets` في `0007`) + **`8`** جداول عامة/عضويات/أدوار، و**`0`** أعمدة `FLOAT/REAL/DOUBLE` | `backend-core/src/db/migrations/0001..0007*.sql` | `CODE PRESENT / STATIC SQL INSPECTION` | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (PG16/PG17 مؤقتة في Run `49174797018`) / `LIVE CLOUD SQL = NOT VERIFIED` |
| **عقد `OpenAPI 3.1.0`** | **`15`** مساراً / **`15`** عملية *(قبل `Phase 2-D`)* | `backend-core/openapi/mizan-v2.openapi.json` | `STATIC FILE INSPECTED` | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (Run `49174797018` على `MIZAN_COM-ERP`) |
| **مصفوفة الصلاحيات (`permissions.ts`)** | **الحالة الفعلية قبل `Phase 2-B`:** **`184`** معرّفة ← **`173`** بعد `.slice(0, 173)` (**`11` مسقطة**) + **`3`** وسائط = **`176`** معترف بها. **الهدف المعتمد (`OD-2026-12-13-05`):** **`187`** معيارية (`184 + 3`) تُنفّذ في **`Phase 2-B`** *(التسمية التاريخية `Batch 6`)* | `backend-core/src/security/permissions.ts` + `backend-core/src/http/app.ts` + `backend-core/src/contracts/openapi-generator.ts` | **`CONF-06 = OWNER DECISION RATIFIED`** (`OD-2026-12-13-05`؛ الكود قبل `Phase 2-B` ما زال `176`) | بانتظار تنفيذ والتحقق من `Phase 2-B` |
| **اعتمادية `hono` في `backend-core`** | `"hono": "^4.7.6"` ضمن `dependencies` فوق Node.js (`node:http`) حصراً دون Cloudflare Workers | `backend-core/package.json` | **`CONF-05 = RESOLVED BY OWNER DECISION`** (`OD-2026-12-13-06`) | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (PG16/PG17 في Run `49174797018`) |
| **اختبارات Android (`JUnit XML` + `Robolectric`)** | **`16`** ملف XML بإجمالي **`107/107`** اختباراً (`0` فشل / `0` خطأ / `0` تخطي)، منها حزم Robolectric الست (**`32/32`**) | `app/src/test/` + Artifact `android-debug-unit-test-reports` (`ID: 16701558760`) | `CODE PRESENT` | **`INDEPENDENT GITHUB CI VERIFIED EVIDENCE`** (`Run 49174797018` على `MIZAN_COM-ERP` مع `Java 21`: `BUILD VERIFIED` + `TEST VERIFIED`؛ **`DEVICE VERIFIED: NO`**) |
| **اختبارات `backend-core` وPostgreSQL** | **`39/39`** اختبار Backend + **`7/7`** اختبار PG حي (PG16 وPG17) | `backend-core/test/*.test.ts` + `backend-core/test-pg/*.test.ts` | `CODE PRESENT` | **`INDEPENDENT GITHUB CI VERIFIED EVIDENCE`** (`Run 49174797018` على `MIZAN_COM-ERP` في حاويات CI مؤقتة فقط؛ `LIVE CLOUD SQL = NOT VERIFIED`) |
| **المتجهات المحاسبية الذهبية** | **`22`** متجهاً محاسبياً، `targetArchitecture = ADR-023` | `docs/v2_migration/GOLDEN_ACCOUNTING_VECTORS_22.json` (`sha256: a974e51193ad1c2694933458b189cf594a084751e01bc871d7b9839a18cc22a4`) | `STATIC FILE INSPECTED` (`UNCHANGED`) | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (ضمن `39/39` Backend في Run `49174797018`) |
| **قواعد `Firestore` واختباراتها** | قفل شامل للمسارات المالية في `firestore.rules` + اختبارات محاكي `firestore.test.js` (`5/5`) | `firestore.rules` + `firestore.test.js` | **`CONF-02 / AUD-08 = CLOSED`** (`Wave 1`) | **`INDEPENDENT GITHUB CI VERIFIED EVIDENCE`** (`Run 49174797018` على `MIZAN_COM-ERP`: `5/5` Emulator `TEST VERIFIED`؛ **لا نشر حي وفق `CON-06`**) |
| **جرد الوثائق المحلية والتوحيد** | **`54`** ملفاً أساسياً + توحيد الحوكمة لبوابة `Wave 1 = ACCEPTED` وقراري `OD-2026-12-13-05/06` | [`MIZAN_REFERENCE_AUTHORITY_REGISTER.md`](./governance/MIZAN_REFERENCE_AUTHORITY_REGISTER.md) | **`LOCAL VERIFIED (CURRENT ROUND)`** | — |

---

## 3. ملخص حالة المسارات والوحدات الكبرى

| المسار / القدرة | الحالة الحالية الدقيقة | الدليل / المرجع | الفجوة المتبقية |
|---|---|---|---|
| **بوابة `Wave 1` (التحصين والأدلة)** | **`WAVE 1 = ACCEPTED`** (`Run 49174797018` على `gmagencyye-sys/MIZAN_COM-ERP`: `4/4` مهام ناجحة) | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (القسم أدناه) | `DEVICE VERIFIED = NOT VERIFIED`؛ `LIVE CLOUD SQL = NOT VERIFIED` (`CON-06`)؛ مسار Retry `HTTP 429` غير مختبر تشغيلياً |
| **تطبيق Android (`Kotlin/Compose + Room v8`)** | `BUILD VERIFIED` + `TEST VERIFIED` (`107/107` منها `32/32` Robolectric في CI `Run 49174797018` على `MIZAN_COM-ERP`) + `Room v8` مجمّد | `app/` + Artifact `16701558760` + `AUD-10 CLOSED` | `DEVICE VERIFIED = NOT VERIFIED`؛ إكمال تكامل REST وذيول `Phase 2-E` مع بقاء `Room v8` مجمّداً؛ `AUD-09` و`TD-06` |
| **النواة الخلفية (`backend-core`)** | `BUILD VERIFIED` + `TEST/INTEGRATION VERIFIED` في حاويات CI PG16/PG17 المؤقتة (`39/39 + 7/7` في `Run 49174797018`) | `backend-core/` + `CONF-05 RESOLVED` + `CONF-06 RATIFIED` | تنفيذ `Phase 2-B` (`187` صلاحية) ثم `Phase 2-D` (وحدات `V1.0` الـ `33` + `debit_note` + تسوية Subledger-to-GL)؛ `LIVE CLOUD SQL = NOT VERIFIED` (`CON-06`) |
| **منصة الويب المستقلة (`React + TS + Vite + PWA`)** | `PENDING — SCHEDULED IN PHASE 2-H` *(التسمية التاريخية `Batch 8`)* | [`WEB_FULLSTACK_BOOTSTRAP_HANDOFF.md`](./v2_migration/WEB_FULLSTACK_BOOTSTRAP_HANDOFF.md) + [`MIZAN_UNIFIED_EXECUTION_PLAN.md`](./governance/MIZAN_UNIFIED_EXECUTION_PLAN.md) | تُنشأ وتُختبر ضمن `Phase 2-H` في المسار المتواصل بعد `B → D → E` |
| **مزامنة Android `Cloud-Linked`** | `PARTIAL / FAIL-CLOSED` (`TD-02` مغلق محلياً؛ تكامل REST مجدول في `Phase 2-E`) | `SyncOutboxRepository.kt` + `CON-11` | `TD-06 = OPEN / UNDECIDED` (صفر ترحيل تلقائي لمسودات أوفلاين) |
| **المنظومة الوثائقية الموحدة** | **`LOCAL VERIFIED (PART 1 GOVERNANCE RECONCILIATION)`** (`8` وثائق نشطة متصالحة، `0` تعديل كود/تاريخ) | `docs/governance/*`, `MIZAN_MASTER_SPEC_V2_0_UNIFIED.md`, `ADR_023`, `PROJECT_MASTER_STATUS.md`, `MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md`, `MIZAN_EXECUTION_PROGRESS.md` | مراجعة المالك النهائية بعد تسليم المرحلة الثانية |

---

## GitHub Actions — Independent CI Evidence

- **المستودع (`Repository`):** `gmagencyye-sys/MIZAN-ERP`
- **الفرع (`Branch`):** `main`
- **الـ Commit المختبَر (`head_sha`):** `a2e4bc0d1781670efc19f99f262b80c8c86a2ae3`
- **معرّف التشغيل (`GitHub Actions Run ID`):** `49153275616`
- **سير العمل (`Workflow`):** `MIZAN ERP — Batch 4 PostgreSQL (17 & 16) RLS + Android Room v8 Guard CI`
- **التاريخ والوقت الفعليان للتشغيل على GitHub (`UTC` — مُتحقق منهما مباشرة عبر GitHub Actions API):**
  - بداية التشغيل (`created_at` / `run_started_at`): `2026-12-13T19:27:08Z`
  - اكتمال التشغيل (`updated_at`): `2026-12-13T19:28:12Z`
- **رابط التشغيل:** `https://github.com/gmagencyye-sys/MIZAN-ERP/actions/runs/49153275616`
- **نتيجة سير العمل الإجمالية (`Overall Workflow Conclusion`):** **`FAILURE`** (بسبب فشل مهمة Android عند خطوة البناء، رغم نجاح مهمتي PostgreSQL 17 وPostgreSQL 16 بصورة مستقلة).

### أ. ملخص نتائج المهام الثلاث في التشغيل `49153275616`

| المهمة (`Job`) | النتيجة (`Conclusion`) | النافذة الزمنية (`UTC`) | التفاصيل والخطوات المثبتة في سجل GitHub Actions | التصنيف الدقيق |
|---|---|---|---|---|
| **A. `Android Build, Robolectric Suite & Room v8 Freeze Check`** | **`FAILURE`** | `19:27:10Z` → `19:28:12Z` | • نجحت خطوة `Verify Room v8 8.json Freeze Checksum` (تحققت من بصمة `app/schemas/com.example.data.local.MizanDatabase/8.json` قبل فشل البناء).<br>• فشلت خطوة `Assemble Debug & Run All Unit/Robolectric Tests` بسبب `Execution failed for task ':app:processDebugGoogleServices'.` و`File google-services.json is missing.` (غياب `app/google-services.json`)، فتوقف التنفيذ قبل الوصول إلى اختبارات الوحدة وRobolectric. | • `ANDROID BUILD BLOCKED`<br>• `BUILD VERIFIED: NO`<br>• `ROBOLECTRIC TESTS VERIFIED: NO`<br>• `DEVICE VERIFIED: NO`<br>• `ROOM V8 FREEZE CHECK: VERIFIED FOR THIS CI STEP ONLY` |
| **B. `Backend Core + Live PostgreSQL 17 RLS & Concurrency`** | **`SUCCESS`** | `19:27:10Z` → `19:27:54Z` | نجحت كافة خطوات المهمة على حاوية PostgreSQL 17 المؤقتة في GitHub Actions:<br>• `Install backend-core dependencies` + `Security dependency audit (0 vulnerabilities)`<br>• `Typecheck, Build, OpenAPI & Static SQL Audit` (`Typecheck`, `Build`, `OpenAPI`, `Static SQL Audit`)<br>• `Run Unit, Contract, Golden-22, JWT & AI Gateway Tests` (`Backend Tests`)<br>• `Run Live Multi-Connection PostgreSQL 17 RLS & Adversarial Tests` (`Live Multi-Connection PostgreSQL Tests`, `RLS Tests`, `Adversarial Tests`) | **`GITHUB CI VERIFIED — PostgreSQL 17 JOB ONLY`** |
| **C. `Backend Core + Live PostgreSQL 16 RLS & Concurrency`** | **`SUCCESS`** | `19:27:11Z` → `19:27:54Z` | نجحت كافة الخطوات والفحوص المقابلة على حاوية PostgreSQL 16 المؤقتة في GitHub Actions:<br>• `Install backend-core dependencies` + `Security dependency audit (0 vulnerabilities)`<br>• `Typecheck, Build, OpenAPI & Static SQL Audit`<br>• `Run Unit, Contract, Golden-22, JWT & AI Gateway Tests`<br>• `Run Live Multi-Connection PostgreSQL 16 RLS & Adversarial Tests` | **`GITHUB CI VERIFIED — PostgreSQL 16 JOB ONLY`** |
| **D. النتيجة الإجمالية (`Overall Workflow`)** | **`FAILURE`** | `19:27:08Z` → `19:28:12Z` | نجاح مستقل لمهمتي `PostgreSQL 17` و`PostgreSQL 16`، مع فشل إجمالي للـ Workflow بسبب `ANDROID BUILD BLOCKED`. | **`FAILURE` / `BLOCKED` (Android)** |

### ب. ضوابط التمييز وحدود الدليل (عدم التوسيع)
1. **التمييز الصارم بين CI المؤقت وبيئة الإنتاج (`Cloud SQL`):** نجاح مهمتي `PostgreSQL 17` و`PostgreSQL 16` يثبت نجاح الاختبارات داخل **حاويات PostgreSQL المؤقتة في بيئة GitHub Actions فقط**، و**لا يثبت** نشر الترحيلات أو اتصالاً إنتاجياً أو تكاملاً إنتاجياً مع `Google Cloud SQL for PostgreSQL` (`CON-06` — لا يزال **`NOT VERIFIED`**)، ولا يثبت جميع وظائف النظام أو يغلق أي فجوة برمجية/أمنية/محاسبية قائمة (`TD-06`, `AUD-08`, `AUD-09`, `AUD-10`, `CONF-05..09`).
2. **عدم ادعاء نجاح Android أو الأجهزة:** لا يجوز استخدام `BUILD VERIFIED` أو `TEST VERIFIED` لبناء Android أو اختبارات Robolectric في هذا التشغيل، كما يبقى **`DEVICE VERIFIED: NO`** (`NOT VERIFIED`).

---

## GitHub Actions — `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (`Wave 1 Gate ACCEPTED` — Run `49174797018` / `gmagencyye-sys/MIZAN_COM-ERP`)

> **ضابط أمانة صارم:** هذه النتائج قدّمها المالك والمهندس المعماري بعد مراجعة مستقلة مباشرة لـ GitHub. المنفذ البرمجي **لم** يتصل بـ GitHub ولم يشغّل GitHub Actions بنفسه. وتُحصر هذه الأدلة **حصرياً** بمستودع `gmagencyye-sys/MIZAN_COM-ERP` ولا يجوز نقلها إلى `gmagencyye-sys/MIZAN-ERP` أو `gmagencyye-sys/mizan-accounting-pwa`.

- **المستودع الحصري (`Exclusive Repository`):** `gmagencyye-sys/MIZAN_COM-ERP`
- **الفرع (`Branch`):** `main`
- **الـ Commit المختبَر (`head_sha`):** `d9151eeb7557fd4d2a6568df8745a7db1f2e9d77`
- **معرّف التشغيل (`GitHub Actions Run ID`):** `49174797018`
- **النتيجة الإجمالية (`Overall Conclusion`):** **`completed / success`** (**الوظائف الأربع نجحت بالكامل — بوابة `Wave 1 = ACCEPTED`**)

| الوظيفة (`Job`) | النتيجة | الأدلة المثبتة من المراجعة المستقلة | التصنيف المشدّد |
|---|---|---|---|
| **1. Android Build + Robolectric + Room v8** | **`SUCCESS`** | `:app:assembleDebug` ناجح مع `Java 21`؛ `16` ملف JUnit XML = **`107/107`** اختبارات ناجحة (`0` إخفاق، `0` خطأ، `0` تخطي)، منها حزم Robolectric الست (**`32/32`**)؛ Artifact `android-debug-unit-test-reports` ID **`16701558760`**؛ بصمة `Room v8` (`app/schemas/com.example.data.local.MizanDatabase/8.json`) = `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d` | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (`BUILD VERIFIED` + `TEST VERIFIED` في CI؛ **`DEVICE VERIFIED = NOT VERIFIED`**) |
| **2. Backend PostgreSQL 16** | **`SUCCESS`** | **`39/39`** اختبار Backend + **`7/7`** اختبار PG حي في حاوية CI مؤقتة | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (`TEST/INTEGRATION VERIFIED` في حاوية CI المؤقتة فقط؛ **`LIVE CLOUD SQL = NOT VERIFIED`**) |
| **3. Backend PostgreSQL 17** | **`SUCCESS`** | **`39/39`** اختبار Backend + **`7/7`** اختبار PG حي في حاوية CI مؤقتة | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (`TEST/INTEGRATION VERIFIED` في حاوية CI المؤقتة فقط؛ **`LIVE CLOUD SQL = NOT VERIFIED`**) |
| **4. Firestore Rules Emulator** | **`SUCCESS`** | **`5/5`** اختبارات قفل `firestore.rules` (إغلاق `CONF-02 / AUD-08`) | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (`TEST VERIFIED`؛ **لا نشر إنتاجي وفق `CON-06`**) |

### مؤهلات الصدق غير القابلة للإسقاط (التشغيل `49174797018`)
1. **`DEVICE VERIFIED = NOT VERIFIED`:** لم يُجرَ اختبار على جهاز Android فيزيائي أو طابعة حرارية `80mm` أو كاميرا/منتقي جهات اتصال حية.
2. **`LIVE CLOUD SQL = NOT VERIFIED` (`CON-06`):** نجاح PG 16/17 جرى داخل حاويات GitHub Actions المؤقتة فقط، ولا يوجد تفعيل أو نشر أو فوترة على `Cloud SQL / Cloud Run / Firebase Production`.
3. **مسار إعادة المحاولة `HTTP 429`:** محفوظ بالكامل في `.github/workflows/mizan-ci-postgres-and-android.yml` لكنه **غير مختبر تشغيلياً** لأن التشغيل `49174797018` نجح من المحاولة الأولى (`Attempt 1`).
4. **استقلال المستودعات:** يبقى التشغيل التاريخي `49153275616` أعلاه خاصاً بـ `gmagencyye-sys/MIZAN-ERP`، بينما يختص التشغيل `49174797018` حصرياً بـ `gmagencyye-sys/MIZAN_COM-ERP`.

---

## 4. ما لم يُتحقق منه بصدق (`NOT VERIFIED` — قائمة صريحة)

1. **الأجهزة الحقيقية (`DEVICE VERIFIED: NO`):** لا يوجد جهاز أندرويد فعلي أو محاكي تفاعلي لاختبار الكاميرا أو منتقي جهات الاتصال أو الطباعة الحرارية `80mm` أو سيناريوهات انقطاع الشبكة الحية.
2. **قاعدة بيانات `Cloud SQL` الإنتاجية والنشر الخارجي (`Cloud SQL / Cloud Run / GCS`):** محظور حالياً بموجب `CON-06`؛ ونجاح اختبارات PostgreSQL 16 و17 داخل حاويات GitHub Actions المؤقتة (في Run `49153275616` وRun `49174797018`) **لا يثبت** نشر الترحيلات أو اتصالاً أو تكاملاً إنتاجياً مع `Cloud SQL`.
3. **مسار إعادة المحاولة `HTTP 429` في CI Android:** الكود محفوظ في الـ Workflow لكنه غير مختبر تشغيلياً في Run `49174797018` لنجاح المحاولة الأولى.
4. **بيئة `Git` المحلية داخل `/app/applet` (`NO .git`):** التحقق من الفروقات المحلية يعتمد على نسخ الأساس والـ `diff -u` والبصمات (`SHA-256`) وليس `git status/diff`.
5. **التفاصيل الفرعية المبتورة لـ `OD-2026-12-13-03` و`OD-2026-12-13-04`:** مصنفة `NOT VERIFIED` حتى يثبّت المالك نصها الكامل (`CONF-08`).
6. **البنود المفتوحة (`TD-06`, `CONF-03 / AUD-09`, `TD-07 / CON-14`):** تبقى مفتوحة وموثقة دون إغلاق ضمني.

---

## 5. إقرار عدم الاعتماد الذاتي
هذا السجل أعدّه المنفذ البرمجي بناءً على الأدلة المحلية المقروءة داخل `/app/applet` فقط، **ولا يُعد اعتماداً نهائياً**؛ ويظل الاعتماد والقرار النهائي لمالك المشروع والمراجعة الهندسية المستقلة.
