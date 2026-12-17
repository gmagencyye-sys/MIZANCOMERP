# MIZAN v2.0 — دليل الإقلاع والانتقال إلى مسار `Web + Unified Backend` (`ADR-023`)

- **الغرض:** خارطة إقلاع عملية لمشروع منصة الويب المستقلة والخادم الموحّد (`React/TS/Vite/PWA + Node.js/TS + Drizzle/PostgreSQL + Firebase Auth + Server Gemini`) بالتكامل مع عميل Android الأصلي المستقل في `gmagencyye-sys/MIZAN-ERP` وفق **`ADR-023`** وقرارات المالك المحسومة **`CON-01..CON-15`**.
- **مبدأ الصدق التحقّقي:** لا يجوز تخطي أي بوابة من البوابات أدناه أو وسمها `VERIFIED` دون تنفيذ فعلي، كما يُحظر تفعيل خدمات سحابية مدفوعة أو فوترة دون موافقة صريحة (`CON-06`).

---

## المرحلة أ — الحزمة المرجعية المعتمدة (مكتملة الحسم: `CON-01..CON-15 OWNER DECIDED`)

1. كافة القرارات الـ 15 محسومة ومعتمدة في `docs/v2_migration/OWNER_CONFLICT_DECISION_TABLE.md` (`CON-01..CON-15`)، ويبقى `MIZAN-ERP` مستودعاً مستقلاً (`CON-15`).
2. الحزمة التوثيقية المرجعية المعتمدة لفتح مسار `Web + Unified Backend`:
   - `docs/v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md` *(المرجعية المعمارية العليا النشطة)*
   - `docs/v2_migration/OWNER_CONFLICT_DECISION_TABLE.md` *(جدول القرارات المكتمل `CON-01..CON-15`)*
   - `docs/v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md` *(جرد `63` Room + `41` PostgreSQL + `60` وحدة + الديون التقنية `TD-01..TD-07`)*
   - `docs/unified_spec/MIZAN_MASTER_SPEC_V2_0_UNIFIED.md`
   - `docs/v2_migration/POSTGRES_DRIZZLE_SCHEMA_BLUEPRINT.md`
   - `docs/v2_migration/OPENAPI_REST_ZOD_CONTRACT_CATALOG.md`
   - `docs/v2_migration/GOLDEN_ACCOUNTING_VECTORS_22.json`
   - `docs/v2_migration/ANDROID_COMPLIANCE_AND_SECURITY_AUDIT_REPORT.md` *(تقرير التدقيق المستقل لتطبيق Android ومصفوفة `AGENTS.md`)*
   - `docs/v2_migration/KOTLIN_FREEZE_CERTIFICATE.md` *(سجل بصمات الأساس `188` التاريخي + ملحق النسخ الحوكمي — أُلغي التجميد الدائم بموجب `ADR-023` وبقي `Room v8` مجمّداً)*
3. **تنبيه إلزامي عند استخدام أرشيف `mizan-accounting-pwa` (`0001..0039`):** جرى فحص نصوص SQL الخام الـ `39` (`41` جدولاً، `0` Float، `RLS + 75 Triggers`) كمرجع معياري؛ ويُحظر نسخ ملفات المستودع الأقدم عشوائياً. أما البند **`TD-06`** المتعلق بملفّي `src/pwa/offlineDrafts.ts` و`src/pwa/offlineSync.ts` في أرشيف الويب المنفصل فيبقى **`OPEN / UNDECIDED`** ولا يُنفّذ حذفه ضمنياً قبل قرار مالك مستقل وصريح.

---

## المرحلة ب — التحقق من بيئة التكلفة الصفرية (`$0`) والبنية التحتية في المشروع الجديد

قبل كتابة أول سطر كود أو تفعيل أي خدمة سحابية في مشروع **Google AI Studio Full-Stack Web**:

| المكون | مسار الإعداد الموصى به | شرط التحقق المالي (`$0`) |
|---|---|---|
| بيئة التطبيق (`React + Vite + Node.js/TS`) | مشروع Google AI Studio Full-Stack Web قياسي | يعمل داخل الحصة المجانية / `AI Studio Starter Tier` |
| المصادقة (`Firebase Authentication`) | Firebase Auth (`Email/Password` + `Google Sign-In`) + `Firebase Admin SDK` في الخادم | خطة Spark المجانية تدعم Firebase Auth دون بطاقة (التحقق من عدم تفعيل SMS/MFA المدفوعة في V1.0 وفق `Q-10`) |
| قاعدة البيانات (`PostgreSQL 16/17/18 + Drizzle`) | 1) التحقق أولاً من توافق الترحيلات وDrizzle والأدوات ثم تشغيل الاختبارات العدائية على خادم `PostgreSQL` معزول (`NOBYPASSRLS` + `FORCE RLS`)؛ 2) ربط `Cloud SQL for PostgreSQL` فقط بعد موافقة صريحة منفصلة (`CON-06`) | **توقف واستأذن المالك** قبل أي تفعيل أو ربط فوترة |
| الذكاء الاصطناعي (`Server Gemini`) | استدعاء `Gemini API` من خادم Node.js فقط عبر مفتاح سري في Secrets Panel (`GEMINI_API_KEY`) خلف `AiPrivacySanitizer` | العمل ضمن الحصة المجانية مع فشل صريح `503 QUOTA_EXCEEDED` / `429 RATE_LIMITED` |
| تخزين المرفقات (`StorageAdapter`) | واجهة تجريد `StorageAdapter` مع تأجيل تفعيل `Google Cloud Storage` حتى `M49 (V1.x)` أو موافقة فوترة صريحة | صفر تكلفة تخزين في `V1.0` |
| النشر (`Google Cloud Run`) | تجهيز `Dockerfile` و`healthcheck` نظيفين، وتأجيل النشر الفعلي على Cloud Run حتى التحقق من الاستحقاق وموافقة المالك | لا نشر صامت ولا تفعيل فوترة تلقائية |

---

## المرحلة ج — هيكل المستودع المقترح لمشروع الويب الجديد (`Monorepo Clean Layout`)

```text
mizan-web/
├── docs/spec/                         # الحزمة الموحدة المعتمدة من MIZAN-ERP (ADR-023)
├── packages/
│   ├── contracts/                     # Zod schemas (Envelope, 17 Errors, DTOs) + OpenAPI 3.1 generator
│   └── accounting-core/               # MoneyEngineTS (BigInt), FX NUMERIC(18,6), 22 Golden Vectors tests
├── apps/
│   ├── api/                           # Node.js + TypeScript REST API (/api/v1)
│   │   ├── src/auth/                  # Firebase Admin SDK + Principal & Active Membership middleware
│   │   ├── src/db/                    # Drizzle schema, SQL migrations (0001..), mizan_app/internal/owner roles
│   │   ├── src/modules/               # Modular bounded contexts (ledger, coa, periods, warehouses, sales, ...)
│   │   ├── src/ai/                    # Server Gemini gateway + AiPrivacySanitizer (read/draft-only)
│   │   └── tests/pg/                  # Hostile RLS & concurrency tests as mizan_app (NOBYPASSRLS — PG 16/17/18)
│   └── web/                           # React + TypeScript + Vite + PWA (Static-asset-only SW)
│       ├── src/design-system/         # RTL/LTR tokens, IBM Plex Sans Arabic + IBM Plex Mono (tnum)
│       ├── src/features/              # Adaptive UI (360px mobile to wide desktop), in-dialog errors
│       └── src/api-client/            # Typed client with Idempotency-Key + Lookup on ambiguous network error
└── vitest.config.ts
```

---

## المرحلة د — تسلسل التنفيذ الإلزامي وبوابة `Q-12` لكل دفعة

يُحظر البدء بكتابة شيفرة أي وحدة قبل استيفاء بوابتها (`READY FOR MODULE IMPLEMENTATION`):

1. **الدفعة `W0` — النواة الرياضية والعقود (`Zero-DB / Pure Deterministic`):**
   - تنفيذ `MoneyEngineTS` (`BigInt` مع حارس 64-bit overflow، تقريب `HALF_AWAY_FROM_ZERO`، تحويل `NUMERIC(18,6)`).
   - تشغيل اختبار **جميع المتجهات الذهبية الـ 22** (`GOLDEN_ACCOUNTING_VECTORS_22.json`) + عكسها التام + اختبارات `canonicalRequestHash (SHA-256)` من `20-DATA §8`.
   - تنفيذ `CommandEnvelope` و`ResponseEnvelope` وجدول الأخطاء الـ 17 والتحقق من توليد `OpenAPI 3.1`.
2. **الدفعة `W1` — النواة المحاسبية والعزل (`P0`: الوحدات `1, 2, 3, 55`):**
   - إنشاء ترحيلات `0001..` (الأدوار الثلاثة `mizan_owner/internal/app`، `principals/workspaces/accounting_entities`، `currencies/exchange_rates/ledger_accounts/journals/fiscal_periods` مع `GiST`، `journal_entries/postings/audit_logs` مع مشغلات `SUM=0` و`Append-Only`، و`ENABLE + FORCE RLS`).
   - تشغيل مصفوفة الاختبارات العدائية الـ 8 بدور `mizan_app (NOBYPASSRLS)` على خادم PostgreSQL حقيقي معزول (إصدار متوافق ومُختبَر فعلياً `16/17/18`).
3. **الدفعة `W2` — المنصة والأمان والتقارير (`P1`: الوحدات `45, 48, 52, 56, 57, 58`):**
   - تنفيذ مصفوفة الصلاحيات (`173` مفتاحاً)، بوابة الموافقات `Maker-Checker`، تقارير SQL (الأستاذ العام، ميزان المراجعة)، التصدير الآمن (`CSV` محمي من Formula Injection + `PDF A4` عربي `RTL`)، تمرين استعادة معزول (`Restore Drill`)، والتحقق من سياسة `Online-Only` للعمليات المالية الجديدة في `React PWA`.
4. **الدفعة `W3` — الأطراف والمخزون والمستودعات (`P2A`: الوحدات `4, 5, 6, 18..23`):**
   - تطبيق `OD-15` للأطراف المشتركة المعزولة مالياً، وتقييم `FIFO/WAVG`، و**كافة حراس تحصين المستودعات السبعة الموروثة من دفعة Kotlin 1 (`CON-05`)**.
5. **الدفعة `W4` — الفوترة والمرتجعات والخزينة والذمم (`P2B`: الوحدات `10, 12, 16, 17, 25..31`):**
   - استكمال دورات `O2C` و`P2P` والمطابقة البنكية ومطابقة حسابات الرقابة (`GL - Subledger = 0`).
6. **الدفعة `W5` — الأصول الثابتة والإهلاك والمصروفات وبوابة AI (`P2C`: الوحدات `32, 33, 34` + `Server Gemini`):**
   - إغلاق `V1.0` بالكامل بـ `33` وحدة مختبرة + بوابة `Server Gemini` خلف `AiPrivacySanitizer` (محسوم في `CON-07`).
7. **ما بعد `V1.0` (`V1.x` و`V2+`):**
   - فتح الوحدات المؤجلة الـ `27` (أو أي وحدة مرقّاة بقرار المالك في `CON-03`) فقط بعد إعداد بطاقة عقدها من المستوى الثالث واجتياز بوابة `Q-12`.
