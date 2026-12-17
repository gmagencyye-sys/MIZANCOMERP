# ميزان ERP — MIZAN ERP

منصة محاسبة وإدارة موارد مؤسسية عالمية محايدة (`Global-Neutral ERP`) مبنية على القيد المزدوج الصارم (`Double-Entry Accounting`) والدفتر غير القابل للتعديل (`Append-Only Ledger`) وبحسابات مالية خالية تماماً من الفواصل العائمة (`BIGINT / Long / BigDecimal` فقط).

تعتمد المنصة المعمارية الثنائية الأصلية الموحّدة المعتمدة في **[`ADR-023`](docs/v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md)**:
- **عميل Android الأصلي (`app/`):** `Kotlin + Jetpack Compose + Material 3 + Room v8` (`63` جدولاً مجمّداً، `15` مشغل SQLite) بوضعين منفصلين تماماً (`Standalone Local Mode` و`Cloud-Linked Mode`).
- **منصة الويب المستقلة (مجدولة في `Batch 8`):** `React + TypeScript + Vite + PWA` بنمط `Online-Only` صارم وعربية `RTL` أصلية مع تبديل فوري إلى الإنجليزية `LTR`.
- **النواة الخلفية الموحّدة (`backend-core/`):** `Node.js + TypeScript + REST (/api/v1) + Zod + OpenAPI 3.1 + Drizzle ORM + PostgreSQL` (`7` ترحيلات SQL أمامية تضم `32` جدولاً منها `24` جدولاً بـ `ENABLE/FORCE RLS`، و`15` مسار OpenAPI).
- **المصادقة والذكاء الاصطناعي:** `Firebase Authentication` كهوية موحدة (مع حظر `Firestore` كدفتر مالي وفق `CON-10`) + `Gemini` عبر الخادم حصراً خلف `AiPrivacySanitizer` وبحظر مطلق للترحيل المالي التلقائي (`CON-07`).

---

## بوابة الوثائق الموحّدة والحوكمة (`Single Source of Truth`)

تُعدّ الوثائق التالية المرجع الرسمي الوحيد والنشط للمشروع (مع حفظ جميع الوثائق التاريخية والأرشيفات المرفقة كما هي دون تعديل):

| الوثيقة | الدور الحصري |
|---|---|
| **[المواصفة التشغيلية الموحدة العليا (`MIZAN_MASTER_SPEC_V2_0_UNIFIED.md`)](docs/unified_spec/MIZAN_MASTER_SPEC_V2_0_UNIFIED.md)** | المواصفة التشغيلية الوحيدة للوحدات والضوابط المحاسبية والأمنية وتكامل الجهاز والوسائط |
| **[القرار المعماري الأعلى النشط (`ADR-023`)](docs/v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md)** | المرجعية المعمارية العليا النافذة (نسخ `ADR-022`) |
| **[سجل حالة المشروع والأدلة (`PROJECT_MASTER_STATUS.md`)](docs/PROJECT_MASTER_STATUS.md)** | لوحة الحقائق والأرقام المستخرجة من الملفات الفعلية بتصنيفات الصدق الدليلي المشدّدة |
| **[سجل السلطات المرجعية (`MIZAN_REFERENCE_AUTHORITY_REGISTER.md`)](docs/governance/MIZAN_REFERENCE_AUTHORITY_REGISTER.md)** | الجرد الجنائي الكامل لـ `54` ملفاً توثيقياً ومرجعياً وبصمات `SHA-256` وإثبات `8` أزواج مكررة |
| **[سجل التعارضات والملاحظات المفتوحة (`MIZAN_REFERENCE_CONFLICT_REGISTER.md`)](docs/governance/MIZAN_REFERENCE_CONFLICT_REGISTER.md)** | سجل البنود المفتوحة (`TD-06`, `AUD-08..10`, `CONF-05..09`) والتعارضات المحسومة |
| **[خطة التنفيذ الموحدة (`MIZAN_UNIFIED_EXECUTION_PLAN.md`)](docs/governance/MIZAN_UNIFIED_EXECUTION_PLAN.md)** | خارطة الدفعات المنجزة محلياً (`Phase 0` و`Batches 1..5`) والدفعات القادمة المحكومة ببوابات المالك (`Batches 6..11`) |
| **[فهرس خطط AI Studio (`MIZAN_AISTUDIO_PLANS_INDEX.md`)](docs/governance/MIZAN_AISTUDIO_PLANS_INDEX.md)** | أرشيف الخطط السبع السابقة دون حذفها أو تعديلها |
| **[مصفوفة التقاطع وحفظ الميزات (`MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md`)](docs/v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md)** | تقاطع كيانات `Room v8` الـ `63` وجداول `PostgreSQL` والوحدات الـ `60` ومتطلبات الإثراء المرجعية |
| **[المتجهات المحاسبية الذهبية الـ 22 (`GOLDEN_ACCOUNTING_VECTORS_22.json`)](docs/v2_migration/GOLDEN_ACCOUNTING_VECTORS_22.json)** | حزمة التكافؤ الحسابي المحمية (صفر فواصل عائمة) |

---

## أوامر البناء والتحقق المحلية

> **ملاحظة صدق دليلي:** تشغيل الأوامر أدناه يثبت الحالة المحلية فقط؛ بينما تبقى حالة `GitHub Actions CI`، التطبيق على `Cloud SQL` الحي (`CON-06`)، والاختبار على جهاز أندرويد فيزيائي (`DEVICE VERIFIED`) خاضعة لتحقق مستقل كما هو مفصّل في [`docs/PROJECT_MASTER_STATUS.md`](docs/PROJECT_MASTER_STATUS.md).

```bash
# 1. تطبيق Android (Kotlin + Jetpack Compose + Room v8)
./gradlew :app:assembleDebug
./gradlew :app:testDebugUnitTest

# 2. النواة الخلفية الموحدة (backend-core: Node.js + TypeScript)
npm --prefix backend-core run typecheck
npm --prefix backend-core run build
npm --prefix backend-core run sql:audit
npm --prefix backend-core test
npm --prefix backend-core run test:pg

# 3. قواعد أمان Firestore (عند توفر Firebase Emulator)
node --test firestore.test.js
```
