# ADR-023 — اعتماد المعمارية الثنائية الأصلية الموحّدة لمنصة MIZAN ERP (`Android Native Kotlin/Compose + Standalone Web React/TS/Vite/PWA + Unified Node.js/TS Backend + Cloud SQL PostgreSQL + Firebase Auth + Server Gemini`)

- **معرّف القرار:** `ADR-023` (المرجعية المعمارية العليا النشطة والنافذة لمشروع MIZAN ERP)
- **تاريخ الاعتماد:** `2026-12-12`
- **سلطة القرار:** قرار المالك الرسمي المكتمل (`CON-01..CON-15` + اعتماد خطة التنفيذ `implementation_plan.md`)
- **الحالة:** `OWNER APPROVED DESIGN — SUPREME ACTIVE ARCHITECTURAL REFERENCE`
- **ما ينسخه هذا القرار (مع حفظه تاريخياً دون حذف):**
  1. ينسخ قرار التجميد النهائي لتطبيق Kotlin/Android في `docs/v2_migration/ADR_022_SUPREME_WEB_ARCHITECTURE.md` و`KOTLIN_FREEZE_CERTIFICATE.md` (يبقيان كسجل تاريخي وبصمة أساس `188/188` للتدقيق).
  2. ينسخ قرار المكدس التقني القديم في أرشيف `gmagencyye-sys/mizan-accounting-pwa` (`00-INDEX.md` و`AGENTS.md §1` بتاريخ `2026-12-07`: `Flutter + Hono/Cloudflare Workers + Neon PostgreSQL + Managed Better Auth + Neon Object Storage`)، **مع الإبقاء التام على سلطة `AGENTS.md §§0, 2..9` التنفيذية والمحاسبية والأمنية** وكافة ثوابت المجال والعزل (`ADR-002..ADR-007`، `ADR-011..ADR-018`، `ADR-020..ADR-021`) وأصول SQL الـ 41 جدولاً في `migrations/0001..0039` كمرجع معياري (انظر مصفوفة الصلاحيات الكاملة في `ANDROID_COMPLIANCE_AND_SECURITY_AUDIT_REPORT.md §2`).
- **نطاق الصدق التحقّقي (`ADR-021 / Q-12`):** هذا القرار يثبت التصميم المعماري والحدود الملزِمة، **ولا يمثّل شهادة تنفيذ أو نشر أو تشغيل سحابي**؛ كما لا يفوّض تفعيل الفوترة أو إنشاء موارد Cloud SQL / Cloud Run (`CON-06`)، وتظل كل وحدة خاضعة لبوابة `READY FOR MODULE IMPLEMENTATION` قبل تعديل أي كود.

---

## 1. السياق والدافع الهندسي (مقارنة المسارات المعمارية)

مرّ المشروع بثلاث مراحل وثائقية وهندسية متراكمة:
1. **تطبيق Android الأصلي (`MIZAN-ERP` — `/app/`):** `Kotlin + Jetpack Compose + Room v8` (`63` جدولاً، `13` مشغل SQLite، `128` ملف مصدر + `13` حزمة اختبار، `BUILD VERIFIED` و**`93/93 TEST VERIFIED`** في التحقق المستقل الأحدث).
2. **أرشيف مواصفة وتنفيذ Codex (`mizan-accounting-pwa` عند `226c7c1a`):** `268` ملفاً (`21` وثيقة مواصفة، `60` وحدة، `173` صلاحية، `39` ترحيل PostgreSQL خام ينشئ `41` جدولاً مع `RLS + 75 Triggers + 0 Float`، `66` مسار Hono API، `15` حزمة اختبار PostgreSQL، و`43` ملف Flutter).
3. **قرار `ADR-022` المؤقت:** اقترح تجميد Android نهائياً والاكتفاء بـ React Web، قبل أن يقرر المالك التراجع عن التجميد للحفاظ على عميل Android الأصلي وبناء منصة Web مستقلة فوق نواة خلفية وقاعدة بيانات سحابية واحدة.

### تقييم الخيارين المعماريين (بوابة القرار المعماري)

| معيار التقييم | الخيار A — الحفاظ على Flutter الموحد (مسار أرشيف `mizan-accounting-pwa`) | الخيار B — المعمارية الثنائية الأصلية المتوافقة مع Google AI Studio (`ADR-023` — **المعتمد**) |
|---|---|---|
| التوافق الأصلي مع Google AI Studio Build | غير مدعوم أصلياً كمسار بناء ومعاينة Flutter داخل AI Studio | متوافق أصلياً في المسارين المدعومين رسمياً: **Android (Kotlin/Compose)** و**Web (React/TS + Node.js)** |
| حفظ أعمال تطبيق Android الحالية (`63` جدولاً) | يتطلب إعادة كتابة كاملة لكل ميزات Kotlin/Room v8 داخل Flutter من الصفر | **يحفظ 100%** من استثمار Kotlin/Compose وRoom v8 واختبارات الدفعة 1 (`87/87`) مع معالجة الديون التقنية تراكمياً |
| حفظ أصول PostgreSQL (`0001..0039` — `41` جدولاً) | محفوظة على Neon + Cloudflare Workers | **محفوظة بالكامل** كمخطط SQL/Drizzle ونواة محاسبية واحدة مع تكييفها لـ Node.js/TS وCloud SQL PostgreSQL |
| قابلية التطوير والمعاينة المستمرة | تعتمد على بيئة Flutter SDK / CI خارج AI Studio | تطوير ومعاينة Android وWeb مباشرة ضمن تدفق Google AI Studio + GitHub |
| صيانة عميلين ومنع ازدواج المحاسبة | عميل واحد لكن يفرض ترحيل Android القائم | عميلان (`Android` + `Web`) **بشرط صارم:** محرك محاسبي وقواعد ترحيل وصلاحيات واحدة في الخادم/PostgreSQL للعمل السحابي، وفصل صارم بين `Standalone` و`Cloud-Linked` |
| نموذج Offline-First والأمان | محدد في المواصفة ولم يُبنَ محرك Flutter المحلي بعد | Android يمتلك Room v8 فعلياً مع فصل `LOCAL_COMMITTED != CLOUD_POSTED`، والويب `Online-Only` صارم (`CON-02`) |
| المخاطر وتكلفة الانتقال | مخاطرة عالية بفقدان وحدات Android العاملة (التأجير، POS، الطباعة، المحافظ المحلية) | مخاطرة منضبطة تُحكم بعقود `OpenAPI 3.1 + Zod` الموحدة و`22` متجهاً محاسبياً ذهبياً |

**القرار:** اعتماد **الخيار B (`ADR-023`)** كمرجعية عليا وحيدة، مع حفظ جميع أصول المسارين السابقين دون إهدار.

---

## 2. المعمارية العليا المعتمدة (`Dual-Native + Unified Backend`)

```text
+----------------------------------+       +-----------------------------------+
|      Android Native Client       |       |        Web ERP Platform           |
|   Kotlin + Jetpack Compose       |       |   React + TypeScript + Vite + PWA |
|                                  |       |        (Online-Only Strict)       |
|  [A] Standalone Local Mode       |       |  - No local financial ledger      |
|      Room v8 (Independent Book)  |       |  - No local posting / outbox      |
|      State: LOCAL_COMMITTED      |       |  - Responsive RTL/LTR Desktop+Mob |
|                                  |       +-----------------+-----------------+
|  [B] Cloud-Linked Mode           |                         |
|      Controlled Sync Client      |                         | HTTPS / REST (/api/v1)
|      LOCAL_COMMITTED !=          |                         | Firebase ID Token
|      CLOUD_POSTED                |                         |
+----------------+-----------------+                         |
                 | HTTPS / REST (/api/v1)                    |
                 | Firebase ID Token                         |
                 v                                           v
+------------------------------------------------------------------------------+
|                  Unified Backend Core (Node.js + TypeScript)                 |
|        REST API (/api/v1) + Zod Strict + OpenAPI 3.1 + Drizzle ORM           |
|                                                                              |
|  * Single Double-Entry Accounting Engine & Posting Rules (PostgreSQL Truth)  |
|  * Live DB Membership + 173 Granular Permissions (Deny-by-Default + RLS)     |
|  * Idempotency-Key + SHA-256 Request Hash + Atomic Concurrency Numbering     |
|  * Server-Only Gemini Gateway (AiPrivacySanitizer, Zero Auto-Posting)        |
+-------------------------------+----------------------------------------------+
                                |
          +---------------------+---------------------+
          |                                           |
          v                                           v
+-----------------------------+       +----------------------------------------+
|  Google Cloud SQL Postgres  |       |        Firebase Authentication         |
|  (Single Cloud Truth)       |       |        (Unified Identity Only)         |
|                             |       |                                        |
|  * 3 Roles: mizan_owner /   |       |  * Verified via Firebase Admin SDK     |
|    mizan_internal / app     |       |  * signInAnonymously PROHIBITED        |
|  * NOBYPASSRLS + FORCE RLS  |       |  * Firestore STRICTLY PROHIBITED       |
|  * Append-Only + Triggers   |       |    as a financial ledger (CON-10)      |
|  * BIGINT / NUMERIC Only    |       |  * No billing/activation yet (CON-06)  |
+-----------------------------+       +----------------------------------------+
```

---

## 3. حدود كل مكون والضوابط المُلزِمة

### أ. تطبيق Android الأصلي (`Kotlin + Jetpack Compose + Room v8`)
1. **إلغاء التجميد النهائي مع الإبقاء على تجميد المخطط (`Room v8`) وقاعدة التصعيد الصارم:** يعود تطبيق Android كعميل أصلي معتمد، بينما يبقى مخطط **`Room v8` (`63` جدولاً، `8.json`) مجمّداً** لا يُرقّى إلى `Room v9` إلا بقرار مستقل وخطة ترحيل غير مدمرة. وإذا استلزم إصلاح عيب محاسبي أو أمني حرج تغيير مخطط `Room v8`، يُوقَف الإصلاح ويُرفع قرار مستقل للمالك؛ ويُمنع تقديم حل شكلي أو تخفيف الضوابط لمجرد الحفاظ على المخطط.
2. **الفصل الصارم بين وضعي التشغيل (`CON-02` و`CON-11`):**
   - **`Standalone Local Mode`:** دفتر محلي مستقل داخل Room v8؛ التزامه هو `LOCAL_COMMITTED` فقط ولا يُعرض أبداً كترحيل سحابي.
   - **`Cloud-Linked Mode`:** دفتر سحابي مرجعيته الوحيدة `PostgreSQL` عبر Backend؛ يُمنع الترحيل المحلي للعمليات السحابية المشتركة الحساسة، ويُعرض القبول السحابي بحالة منفصلة `CLOUD_POSTED` بعد التحقق المركزي.
   - يُمنع الدمج الصامت بين دفترين؛ وأي انتقال من `Standalone` إلى `Cloud-Linked` يتم عبر بروتوكول ربط/ترحيل صريح مع تصحيح `requestHash` في `SyncOutbox`.
3. **إنهاء الدور المالي لـ Firestore (`CON-10`):** يُحظر استخدام Firestore كدفتر أستاذ أو مستودع فواتير/قيود/سندات/مخزون، مع تخطيط تفكيك المسارات المالية في `CloudSyncRepository` و`SyncOutboxRepository` ضمن دفعة برمجية مستقلة.
4. **المحافظ المحلية والتسييل والقوالب الاختيارية (`CON-12` و`CON-13`):**
   - يُحتفظ بـ `MonetizationConfig` والمحافظ المحلية والتراخيص القائمة (`CON-12`) دون حذف، وتُضبط ضمن سياسات تهيئة واضحة.
   - تُحوّل القوالب والضرائب (`EXEMPT-0 / TAX-5 / VAT-15`، `ZATCA QR`، وشجرة الحسابات) من فرض تلقائي إلى **تهيئة اختيارية يختارها المستخدم/المنشأة** (`CON-13`).
5. **التشفير المحلي أثناء السكون (`CON-14`):** غياب `SQLCipher` حالياً على قاعدة Room الحية مخاطرة أمنية معروفة ومجدولة لمرحلة لاحقة (`V2.0`)، مع الإبقاء على تشفير النسخ الاحتياطية `.mizanbak v3` (`PBKDF2-SHA256 210k + AES-256-GCM`).

### ب. منصة الويب المستقلة (`React + TypeScript + Vite + PWA`)
1. **منصة ERP كاملة وليست واجهة مساعدة:** تدعم شاشات الحاسوب والهاتف، والعربية `RTL` والإنجليزية `LTR`، والوضع الفاتح والداكن، والطباعة والتصدير الآمن (`A4 / CSV المحمي من Formula Injection / QR القابل للتهيئة`).
2. **صرامة `Online-Only` (`CON-02`) وتحفّظ `TD-06`:** لا دفتر أستاذ محلي في المتصفح، لا `IndexedDB` مالي، ولا `Outbox` مالية للعمليات السحابية الجديدة. **بند مفتوح غير محسوم (`TD-06: OPEN / UNDECIDED`):** التعامل مع ملفّي `src/pwa/offlineDrafts.ts` و`src/pwa/offlineSync.ts` في أرشيف الويب المنفصل (`mizan-accounting-pwa`) لا يُنفّذ ضمنياً ولا تُحذف أي وظائف أوفلاين قائمة دون قرار مالك مستقل وصريح.
3. **لا منطق ترحيل ولا صلاحيات حاسمة في العميل:** كافة الحسابات الترحيلية وقرارات الصلاحية تُفرض في الخادم وPostgreSQL.

### ج. النواة الخلفية الموحّدة وقاعدة البيانات (`Node.js/TS + Drizzle + PostgreSQL`)
1. **مصدر حقيقة سحابي واحد (`ADR-004/005/006`):** `PostgreSQL` (هدفها `Google Cloud SQL for PostgreSQL` عند موافقة `CON-06`) بترحيلات SQL `Forward-Only`، ومبالغ `BIGINT` موقّعة بالوحدة الصغرى وأسعار صرف `NUMERIC(18,6)` (**صفر `FLOAT/REAL/DOUBLE`**).
2. **ثلاثة أدوار منفصلة (`CON-09`):** `mizan_owner`, `mizan_internal`, `mizan_app` جميعها `NOSUPERUSER NOBYPASSRLS` + `ENABLE/FORCE ROW LEVEL SECURITY` + `SECURITY DEFINER SET search_path = pg_catalog, pg_temp`.
3. **الهوية والصلاحيات (`CON-01`, `CON-04`, `Firebase Auth`):** التحقق الخادمي عبر `Firebase Admin SDK` (`checkRevoked = true`)، ربط `firebase_uid → principals.id`، فصل `Principal → Workspace → Accounting Entity → 0..1 Legal Entity + Sites`، وتطبيق الـ `173` مفتاح صلاحية (`resource.action`) مع التحقق الحي من العضوية داخل نفس المعاملة.
4. **بوابة Gemini الخادمية (`CON-07`):** استدعاء Gemini يتم **من الخادم حصراً** خلف `AiPrivacySanitizer` والصلاحيات، للقراءة واقتراح المسودات فقط، مع **حظر مطلق للترحيل المالي التلقائي** ونقل استدعاءات العميل الموجودة حالياً في Android (`AiInvoiceScannerViewModel` و`AiFinancialAdvisorViewModel`) إلى الخادم في دفعة التنفيذ المختصة.

### د. طوبولوجيا المستودعات والحفظ المرحلي (`CON-03` و`CON-15`)
1. **استقلال المستودع (`CON-15`):** يبقى مستودع `gmagencyye-sys/MIZAN-ERP` مستقلاً؛ ويُستفاد من أرشيف `gmagencyye-sys/mizan-accounting-pwa` (`226c7c1a`) كمرجع مقروء للترحيلات (`0001..0039`) والعقود فقط دون نسخ أعمى أو استبدال لملفات `MIZAN-ERP`.
2. **سياسة حفظ كافة الوظائف (`CON-03: ALL`):** لا تُدفن أي ميزة من الـ `63` كياناً في Android ولا من الـ `60` وحدة في المواصفة؛ بل تُوزّع مرحلياً (`V1.0 → V1.1 → V1.2 → V2.0`) وفق `docs/v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md`.

---

## 4. سجل الأدلة وحالة التحقق عند صدور `ADR-023`

| العنصر | التصنيف الرسمي | الدليل الموثق |
|---|---|---|
| تطبيق Android (`Kotlin/Compose/Room v8`) وبناء Gradle | `BUILD VERIFIED` / `TEST VERIFIED` | `./gradlew :app:assembleDebug :app:testDebugUnitTest --rerun-tasks --console=plain` (خروج `0`، **`93/93 PASS`** عبر `13` ملف JUnit XML)، ومطابقة `181/188` مقابل `KOTLIN_FROZEN_SHA256.json` (+ `7` ملفات من معالجة `TD-01..TD-05` + ثبات `8.json` بنسبة `100%`). |
| أرشيف `mizan-accounting-pwa` (`0001..0039`, `41` جدولاً، `66` مساراً، `15` حزمة اختبار PG) | `CODE PRESENT` (فحص نصي خام) / التشغيل `NOT VERIFIED` | فُحصت الشيفرات الخام الـ `268` مباشرة (`0 Float`، `3` أدوار، `51` `ENABLE RLS`، `73` `FORCE RLS`، `75` Trigger)، لكنها لم تُشغّل هنا لعدم وجود محرك PostgreSQL حي. |
| التوافق مع `Cloud SQL / Cloud Run / Billing` | `PROHIBITED` (مؤجل بقرار `CON-06`) | يمنع أي تفعيل أو نشر أو فوترة دون موافقة صريحة مستقلة. |
| الأجهزة الحقيقية والطابعات الحرارية | `NOT VERIFIED` (`DEVICE VERIFIED: FALSE`) | لا يوجد جهاز فعلي أو محاكي ADB متاح للوكيل في هذه البيئة. |

---

## 5. الوثائق المرجعية المرتبطة وبوابة التنفيذ القادمة

- **تقرير التدقيق المستقل الشامل لتطبيق Android ومصفوفة `AGENTS.md`:** `docs/v2_migration/ANDROID_COMPLIANCE_AND_SECURITY_AUDIT_REPORT.md`
- **جدول القرارات المكتمل (`CON-01..CON-15`):** `docs/v2_migration/OWNER_CONFLICT_DECISION_TABLE.md`
- **مصفوفة الجرد والتقاطع والحفظ المرحلي:** `docs/v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md`
- **مخطط PostgreSQL وDrizzle:** `docs/v2_migration/POSTGRES_DRIZZLE_SCHEMA_BLUEPRINT.md`
- **كتالوج عقود REST/Zod/OpenAPI 3.1:** `docs/v2_migration/OPENAPI_REST_ZOD_CONTRACT_CATALOG.md`
- **المتجهات المحاسبية الذهبية الـ 22:** `docs/v2_migration/GOLDEN_ACCOUNTING_VECTORS_22.json`
- **دليل الإقلاع والانتقال التنفيذي:** `docs/v2_migration/WEB_FULLSTACK_BOOTSTRAP_HANDOFF.md`

**بوابة ما بعد `ADR-023`:** لا يبدأ أي تعديل برمجي في Kotlin أو Backend/Web إلا بعد موافقة مستقلة من المالك على الدفعة التنفيذية المختارة واجتياز بوابة `READY FOR MODULE IMPLEMENTATION`.

---

## 6. ملحق التوافق والاعتماد المحدّث (`2026-12-13` — `OD-2026-12-13-05/06` واعتماد بوابة `Wave 1`)

> **قاعدة الحفظ التاريخي:** يبقى النص الأصلي أعلاه (`§§1..5` بتاريخ `2026-12-12`) محفوظاً حرفياً دون حذف أو طمس لأي صياغة تاريخية (بما في ذلك الإشارة التاريخية إلى `173` صلاحية). ويوثّق هذا الملحق قرارات المالك المعتمدة بتاريخ `2026-12-13` وأدلة بوابة `Wave 1` المستقلة:

1. **قرار المالك `OD-2026-12-13-05` (`CONF-06 / CON-04 = OWNER DECISION RATIFIED`):**
   - يُعتمد كتالوج الصلاحيات المعياري على **`187` صلاحية** (`184` أساسية + `3` للوسائط والهوية: `profile.avatar.write`, `entity.logo.write`, `media_asset.read`) بدلاً من القصّ البرمجي `.slice(0, 173)` الذي كان ينتج **`176`** صلاحية معترفاً بها فقط (`173 + 3` مع إسقاط `11` مفتاحاً) قبل `Phase 2-B`.
   - يُنفّذ التوسيع والاختبار الكامل للمصفوفة في **`Phase 2-B`** (المقابلة للتسمية التاريخية `Batch 6`) دون منح أي صلاحيات زائدة تلقائياً لأدوار غير مخوّلة.
2. **قرار المالك `OD-2026-12-13-06` (`CONF-05 = RESOLVED BY OWNER DECISION`):**
   - يُعتمد استخدام موجّه **`hono`** داخل `backend-core` **فوق بيئة Node.js (`node:http`) حصراً** مع الإبقاء على واجهة `app.fetch(Request)` ومحول Node، و**حظر مطلق لـ Cloudflare Workers أو أي تبعيات Cloudflare**؛ ولا يتعارض ذلك مع إلغاء مكدس `Hono + Cloudflare Workers + Neon + Flutter` التاريخي في `§0`.
3. **اعتماد بوابة `Wave 1 = ACCEPTED` (`INDEPENDENT GITHUB CI VERIFIED EVIDENCE`):**
   - **المستودع الحصري لهذه الأدلة:** `gmagencyye-sys/MIZAN_COM-ERP` *(لا تُنقل إلى `gmagencyye-sys/MIZAN-ERP` أو `gmagencyye-sys/mizan-accounting-pwa`)* | **الفرع:** `main` | **Commit:** `d9151eeb7557fd4d2a6568df8745a7db1f2e9d77` | **GitHub Actions Run:** `49174797018` (`completed / success` — المهام الأربع نجحت):
     - **Android + Robolectric + Room v8:** `:app:assembleDebug` ناجح (`Java 21`)؛ `16` ملف JUnit XML = **`107/107`** (`0` إخفاق/خطأ/تخطي)، منها حزم Robolectric الست (**`32/32`**)؛ Artifact `android-debug-unit-test-reports` ID `16701558760`؛ بصمة `Room v8` (`8.json`) = `c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d`؛ إغلاق `AUD-10 / CONF-04` (إزالة `libs.firebase.ai`).
     - **Backend PostgreSQL 16 & 17 (حاويات CI مؤقتة فقط):** `39/39` Backend + `7/7` PG لكل إصدار.
     - **Firestore Rules Emulator:** `5/5` ناجحة (إغلاق `AUD-08 / CONF-02` بقفل المسارات المالية في `firestore.rules`).
   - **مؤهلات الصدق الإلزامية:** `DEVICE VERIFIED = NOT VERIFIED`؛ `LIVE CLOUD SQL = NOT VERIFIED`؛ `CON-06` سارٍ (لا نشر إنتاجي ولا فوترة ولا خدمات سحابية)؛ `TD-06 = OPEN / UNDECIDED`؛ ومسار إعادة المحاولة `HTTP 429` محفوظ برمجياً في الـ Workflow لكنه غير مختبر تشغيلياً لنجاح التشغيل `49174797018` من المحاولة الأولى.
   - **إذن الانتقال للمرحلة الثانية:** أُطلق تنفيذ المرحلة الثانية المتواصل (`Phase 2: B → D → E → H → I → J`) بتفويض صريح من المالك بعد إغلاق توحيد الحوكمة والأدلة.

