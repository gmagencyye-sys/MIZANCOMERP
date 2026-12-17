# ADR-022 — اعتماد المعمارية العليا الجديدة لمنصة MIZAN (`React PWA + Node.js/TS + REST/Zod/OpenAPI + PostgreSQL/Drizzle + Firebase Auth + Cloud Run + Server Gemini`)

> **تنويه حوكمة — `SUPERSEDED BY ADR-023` (`2026-12-12`):** تم نسخ قرار تجميد تطبيق Android/Kotlin الوارد في هذه الوثيقة رسمياً بقرار المالك في **`docs/v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md`** (اعتماد المعمارية الثنائية الأصلية: Android Kotlin/Compose + Web React/TS PWA + Backend موحد + Cloud SQL PostgreSQL + Firebase Auth + Server Gemini + حسم `CON-01..CON-15`). تُحفظ هذه الوثيقة هنا كمرجع تاريخي فقط (`HISTORICAL — SUPERSEDED`) دون حذف.

- **معرّف القرار:** `ADR-022` (امتداد تاريخي لسلسلة `ADR-001..ADR-021`)
- **تاريخ الاعتماد التاريخي:** `2026-12-12`
- **سلطة القرار:** موافقة المالك السابقة (منسوخة لاحقاً بـ `ADR-023`)
- **الحالة:** `SUPERSEDED BY ADR-023 (HISTORICAL RECORD ONLY)`
- **الوثائق المتأثرة:** تم استيعاب ثوابت المجال والمحاسبة والأمان ومكدس الويب/الخادم منها داخل `ADR-023` مع التراجع عن تجميد عميل Android الأصلي.

---

## 1. السياق والدافع

امتلك مشروع MIZAN تاريخياً مسارين هندسيين منفصلين:
1. **مرجع Codex (`v1.0.1 — APPROVED` بتاريخ `2026-12-07`):** مواصفة شاملة من 21 وثيقة (`00..20`) بـ 60 وحدة (33 `V1.0` + 27 مؤجلة) و173 مفتاح صلاحية و22 متجهاً ذهبياً و41 جدول PostgreSQL 18 مع RLS، لكنها مبنية على مكدس تقني قديم (`Flutter + Hono + Cloudflare Workers + Neon PostgreSQL + Managed Better Auth + Neon Object Storage`).
2. **مرجع تطبيق Android/Kotlin (`Room v8`):** تطبيق أندرويد محلي مكتوب بـ Kotlin/Jetpack Compose (`63` جدول Room، `13` مشغل SQLite، `87/87` اختباراً ناجحاً بعد تحصين الدفعة 1)، يعمل في بيئة Android Gradle ولا يدعم بناء Web Full-Stack أو خادم Node/PostgreSQL حي داخل نفس الحاوية.

بموجب التوجيه الاستراتيجي للمالك، تقرر توحيد المشروع على **مرجعية معمارية عليا واحدة** متوافقة أصلاً مع منظومة **Google AI Studio Full-Stack Web** ومنظومة Google Cloud بميزانية ابتدائية مضبوطة (`$0` / بدون خدمات مدفوعة غير معتمدة)، مع **تجميد `/app/` (Kotlin)** كمرجع للقراءة فقط (`KOTLIN_FREEZE_CERTIFICATE.md`).

---

## 2. القرار المعماري المُلزِم (الفصل الصارم بين الثوابت والمكدس)

### أ. المكدس التقني الأعلى الجديد (ينسخ مزودي التقنية السابقين)

| الطبقة | المكدس السابق (`v1.0.1` المنسوخ) | المرجعية العليا الجديدة (`ADR-022`) | حالة الـ ADR السابق |
|---|---|---|---|
| عميل الواجهة | Flutter (Web / Android / Windows) | **React + TypeScript + Vite + PWA** (واجهة عربية `RTL` أصلية + `LTR` فوري، `IBM Plex Sans Arabic` + `IBM Plex Mono tnum`) | ينسخ `ADR-001` و`OD-10` |
| خادم API | Hono على Cloudflare Workers | **Node.js + TypeScript** (خادم HTTP معياري منظم على طبقة Domain/Service/Repository) | ينسخ طبقة Runtime في `07-BACKEND` |
| عقد API والتحقق | Zod + Hono OpenAPI جزئي | **REST (`/api/v1`) + Zod (إدخال وإخراج) + OpenAPI 3.1 مولّد ومفحوص آلياً** مع غلاف الأوامر الموحد (`20-DATA §5`) | يوسّع ويُثبّت `20-DATA` |
| قاعدة البيانات المالية | Neon PostgreSQL + Drizzle | **PostgreSQL (Cloud SQL / معزول محلياً في الاختبارات) + Drizzle ORM + ترحيلات SQL Forward-Only** | يحافظ على `ADR-004/005/006` وينسخ المزود `Neon` |
| المصادقة والهوية | Managed Better Auth / Neon Auth | **Firebase Authentication** (تحقق خادمي إلزامي عبر `Firebase Admin SDK` وربط `uid` بـ `principals` داخلية — ممنوع `signInAnonymously`) | ينسخ مزود المصادقة في `08-SECURITY §2` |
| الاستضافة والتشغيل | Cloudflare Workers Free | **Google Cloud Run** *(عند توافر الاستحقاق والتكلفة المقبولة وبموافقة نشر مستقلة)* | ينسخ مزود الاستضافة في `ADR-019 (Q-11)` |
| الذكاء الاصطناعي | غير مشمول في `v1.0.1` | **Server-Side Gemini API عبر خادم Backend حصراً** خلف `AiPrivacySanitizer` (للقراءة والتحليل واقتراح المسودات فقط — **حظر مطلق للترحيل المالي الآلي**) | إضافة جديدة معمارياً (`CON-07`) |
| تخزين المرفقات | Neon Object Storage (`uploads`, `forcePathStyle`) | **طبقة تجريد `StorageAdapter`** (تؤجل `Google Cloud Storage` حتى موافقة الفوترة، ويبقى `M49 Attachments` مؤجلاً في `V1.x` ما لم يقرر المالك خلاف ذلك) | ينسخ `ADR-008` |

### ب. الثوابت غير القابلة للكسر (محفوظة بالكامل من `v1.0.1` وتحصينات `Kotlin`)

تغيير المكدس التقني **لا يمس ولا يخفف** أياً من الثوابت التالية:
1. **المصدر الوحيد للحقيقة المالية (`ADR-004`):** `PostgreSQL` هو السلطة المالية المركزية. كافة المبالغ المالية `BIGINT` موقّعة بالوحدة الصغرى (وتُنقل في JSON كنصوص عشرية دقيقة فقط)، وأسعار الصرف `NUMERIC(18,6)` بالتسعير المباشر (`Base Major / Foreign Major`)، مع **حظر مطلق** لـ `Float / Double / REAL / Number` في الحسابات المالية.
2. **دفتر الأستاذ الصارم غير القابل للتعديل (`ADR-005`):** توازن القيد المزدوج (`SUM = 0`) لكل عملة على حدة ولعملة الأساس عند `COMMIT` بمشغلات PostgreSQL مؤجلة (`DEFERRABLE INITIALLY DEFERRED`). قيود الأستاذ والسطور وسجل التدقيق (`audit_logs → /audit-events`) **Append-Only** مع منع `UPDATE / DELETE / TRUNCATE`. التصحيح حصراً بقيد عكسي فريد (`reversal_of_id UNIQUE`) بتاريخ `>=` تاريخ القيد الأصلي.
3. **العزل متعدد المستأجرين (`ADR-002`, `ADR-006`):** `ENABLE + FORCE ROW LEVEL SECURITY` على كافة جداول المستأجرين، فصل أدوار `NOSUPERUSER NOBYPASSRLS` (`mizan_owner`, `mizan_internal`, `mizan_app`)، مفاتيح خارجية مركبة `(accounting_entity_id, id)`، وعدم قبول هوية المستأجر أو الدور من العميل كسلطة.
4. **الحياد العالمي وبوابة عملة الأساس (`ADR-007`, `ADR-014 / Q-03`):** البدء بإعداد فارغ (`Empty Setup`) بلا دولة أو عملة أو ضريبة أو شجرة مفروضة. يُحظر أول قيد مرحّل قبل تثبيت عملة أساس واحدة للكيان المحاسبي، وتُقفل العملة ودقتها (`minor_unit_scale`) بعد أول قيد مرحّل.
5. **بوابة القبول المزدوجة (`ADR-021 / Q-12`):** فصل تام بين اعتماد المواصفة (`READY FOR OWNER APPROVAL`) وبين بوابة تنفيذ كل وحدة (`READY FOR MODULE IMPLEMENTATION`) التي تتطلب DDL/RLS/Zod/OpenAPI/SQL واختبارات عدائية حقيقية قبل أول سطر تنفيذ للوحدة.
6. **عدم التكرار وغلاف الأوامر (`20-DATA §§5–8`):** رأس `Idempotency-Key` هو المفتاح الوحيد، مع بصمة `SHA-256` معيارية (`UTF-8`، مفاتيح مرتبة أبجدياً، `Unicode NFC`، نصوص عشرية دقيقة) وفشل مغلق `409 IDEMPOTENCY_CONFLICT` عند إعادة الاستخدام ببصمة مختلفة أو مفقودة، وتثبيت `PERIOD_CLOSED = 409 Conflict` دائماً.
7. **سياسة الأوفلاين للويب (`ADR-011 / Q-06` — خاضعة للتأكيد النهائي في `CON-02`):** تطبيق الويب `React PWA` يعمل بنمط **`Online-Only`** للترحيل المالي (لا دفتر أستاذ محلي في المتصفح ولا طابور ترحيل مالي أوفلاين؛ `Service Worker` للأصول الثابتة فقط، ومعالجة الغموض الشبكي عبر `GET /api/v1/entities/{ae_id}/idempotency/{key}`).

---

## 3. ضوابط التكلفة الصفرية (`$0`) والشفافية السحابية

- **لا افتراض للاستحقاق المجاني دون تحقق حي:** يُمنع بدء أي نشر إنتاجي على `Google Cloud Run` أو `Cloud SQL` أو `GCS` يفرض تفعيل بطاقة فوترة دون موافقة مسبقة من المالك.
- **البدء الآمن داخل مشروع Google AI Studio Full-Stack Web:**
  - التطوير والاختبارات الآلية: `PostgreSQL 18` المعزول في بيئة الاختبار + `Drizzle ORM` + `Vitest` (مع اشتراط تشغيل اختبارات `RLS / NOBYPASSRLS` على محرك PostgreSQL فعلي قبل اعتماد أي وحدة).
  - الذكاء الاصطناعي: استدعاء `Gemini` من الخادم الخلفي فقط وفق حصص `Google AI Studio` / الطبقة المجانية مع فشل صريح `503 QUOTA_EXCEEDED` أو `429 RATE_LIMITED` دون إيقاف أي وظيفة محاسبية أساسية.
  - لا وعود رقمية لـ `RPO/RTO` قبل تنفيذ تمرين استعادة معزول فعلي (`Isolated Restore Drill`) على الطبقة المستضافة المختارة.

---

## 4. العواقب ونقاط القرار المفتوحة للمالك

1. **إلغاء الحاجة لمشروع Flutter أو Cloudflare Workers أو Neon** في خط الإنتاج الجديد؛ وتبقى وثائقها في `MIZAN_Codex_Sourcebook_Full` كمصدر للمجال المحاسبي والعقود فقط.
2. **تجميد تطبيق Kotlin (`/app/`)** كمرجع للقراءة فقط مع نقل قواعده المحصّنة (مثل تحصينات المستودعات السبعة و`AiPrivacySanitizer`) إلى المواصفة الموحدة `v2.0`.
3. **حسم التعارضات التسعة (`CON-01..CON-09`):** لا يبدأ بناء مشروع الويب قبل مراجعة وتوقيع المالك على وثيقة `docs/v2_migration/OWNER_CONFLICT_DECISION_TABLE.md`.
