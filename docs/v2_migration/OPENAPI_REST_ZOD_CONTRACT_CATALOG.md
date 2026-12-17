# MIZAN v2.0 — كتالوج عقود `REST + Zod + OpenAPI 3.1`

- **الحالة التحقّقية:** `DESIGN / BINDING CONTRACT CATALOG — ALIGNED WITH ADR-023` (مشتق من `20-DATA-AND-API-CONTRACT-CATALOG.md §§4–9` و`07-BACKEND-API-AND-INTEGRATIONS.md` ومواءَم مع `ADR-023` وقرارات `CON-01..CON-15`: عميلان أصليان `Android Kotlin/Compose` + `Web React/TS PWA` فوق خادم `Node.js/TS` واحد + `Firebase Auth` + `Server Gemini`)
- **المسار الأساسي الموحّد:** `/api/v1` *(يخدم عميل Android في وضع `Cloud-Linked` ومنصة الويب `Online-Only` بنفس العقود دون أي محرك محاسبي موازٍ؛ Firestore محظور مالياً وفق `CON-10`)*
- **صيغة البيانات:** `application/json; charset=utf-8` (يُمنع استخدام الفواصل العائمة `number` لأي مبلغ مالي؛ كافة المبالغ نصوص عشرية دقيقة لـ `BIGINT`).
- **التحقق الثنائي:** `Zod` يتحقق من **الإدخال والإخراج** عند كافة حدود الثقة مع رفض الحقول غير المعرّفة (`z.strictObject` / `additionalProperties: false`)، وتوليد وثيقة **OpenAPI 3.1** آلياً من مخططات Zod وفحص تطابقها في CI.

---

## 1. سلسلة المصادقة والسياق (`Firebase Auth + Server RBAC`)

1. **التحقق من الهوية (`Authentication`):**
   - يرسل كل من عميل `React PWA` وعميل `Android (Cloud-Linked)` رمز `Authorization: Bearer <Firebase ID Token>` (أو جلسة Cookie آمنة `HttpOnly; Secure; SameSite=Lax` على الويب مصحوبة بحماية `CSRF/Origin` لطلبات التعديل).
   - يتحقق خادم Node.js عبر **`Firebase Admin SDK`** (`verifyIdToken(token, /* checkRevoked */ true)`)، ويرفض أي جلسة مجهولة (`signInAnonymously` محظور تماماً).
2. **ربط الهوية الداخلية (`Principal Resolution`):**
   - يُحوَّل `firebase_uid` إلى `principal_id (UUID)` داخلي من جدول `principals`.
3. **التحقق من النطاق والصلاحيات (`Deny-by-Default RBAC` — `CON-04`):**
   - يُقرأ `workspace_id` و`ae_id` من مسار الطلب، ويُعاد التحقق من العضوية النشطة في قاعدة البيانات داخل نفس المعاملة (تحصين الدفعة 1 من Kotlin).
   - تُفحص صلاحية الأمر ضمن مفاتيح `resource.action` الـ `173`، ويُطبّق إسقاط الحقول (`Field Projection`) لحجب التكلفة والهامش وبيانات الرواتب عن غير المخوّلين.
   - تُربط متغيرات `set_config(..., true)` داخل المعاملة لتفعيل `PostgreSQL ENABLE + FORCE RLS` بدور `mizan_app`.

---

## 2. غلاف الأوامر المعياري (`Canonical Command Envelope — JSON Schema Draft 2020-12`)

كافة عمليات الإنشاء والتعديل والترحيل والعكس والاعتماد تستعمل هذا الغلاف الوحيد دون بديل:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "MIZAN Command Envelope",
  "type": "object",
  "additionalProperties": false,
  "required": ["command_id", "execution_mode", "schema_version", "payload"],
  "properties": {
    "command_id": { "type": "string", "format": "uuid" },
    "execution_mode": {
      "enum": ["STANDALONE_LOCAL", "CLOUD_LINKED_LOCAL_DRAFT", "CLOUD_LINKED_ONLINE_CENTRAL"]
    },
    "local_operation_id": { "type": "string", "format": "uuid" },
    "resource_id": { "type": "string", "format": "uuid" },
    "expected_version": { "type": "integer", "minimum": 1 },
    "base_server_version": { "type": "integer", "minimum": 1 },
    "schema_version": { "type": "integer", "minimum": 1 },
    "payload": { "type": "object" }
  },
  "allOf": [
    {
      "if": { "properties": { "execution_mode": { "const": "CLOUD_LINKED_ONLINE_CENTRAL" } }, "required": ["execution_mode"] },
      "then": { "not": { "anyOf": [{ "required": ["local_operation_id"] }, { "required": ["base_server_version"] }] } }
    },
    {
      "if": { "required": ["resource_id"] },
      "then": { "required": ["expected_version"] }
    }
  ]
}
```

- **قاعدة عميل الويب `React PWA` (`CON-02`):** يرسل `execution_mode = "CLOUD_LINKED_ONLINE_CENTRAL"` حصراً، ويُمنع إرسال `local_operation_id` أو `base_server_version` أو `null` صريح.
- **مفتاح عدم التكرار (`Idempotency-Key`):**
  - الرأس `Idempotency-Key` هو المصدر الوحيد (تكراره داخل `payload` مرفوض بـ `422 VALIDATION_FAILED`).
  - تُحسب بصمة `request_hash` (`SHA-256` بإصدار محفوظ) على JSON معياري (`UTF-8`، مفاتيح مرتبة أبجدياً، ترتيب المصفوفات محفوظ، `Unicode NFC`، نصوص عشرية قياسية بدون صيغة علمية) شاملاً جميع الحقول المالية والكميات والضرائب وأسعار الصرف و`expected_version`.
  - إعادة نفس المفتاح بنفس البصمة تعيد النتيجة الملتزمة الأصلية؛ إعادة نفس المفتاح ببصمة مختلفة أو مع بصمة مفقودة/NULL تفشل مغلقاً بـ **`409 IDEMPOTENCY_CONFLICT`**.
  - استعلام النتيجة عند انقطاع الاتصال: **`GET /api/v1/entities/{ae_id}/idempotency/{key}`**.

---

## 3. غلاف الاستجابات المعياري (`Canonical Response Envelope`)

- **النجاح (`HTTP 2xx`):**
```json
{
  "ok": true,
  "command_id": "55555555-5555-4555-8555-555555555555",
  "resource_id": "66666666-6666-4666-8666-666666666666",
  "result_version": 4,
  "operation_state": "CLOUD_POSTED",
  "data": { "document_number": "JE-000042" },
  "effects": [],
  "meta": {
    "correlation_id": "corr_opaque",
    "trace_id": "trace_opaque",
    "request_id": "req_opaque"
  }
}
```
> **قاعدة الحالات:** `CLOUD_POSTED` تُعاد **فقط** بعد `COMMIT` في PostgreSQL للأوامر المالية؛ و`SERVER_ACCEPTED` للأوامر غير المالية الملتزمة.

- **الفشل (`HTTP status === error.http_status`):**
```json
{
  "ok": false,
  "command_id": "55555555-5555-4555-8555-555555555555",
  "resource_id": "66666666-6666-4666-8666-666666666666",
  "current_version": 3,
  "error": {
    "code": "STALE_VERSION",
    "http_status": 409,
    "message": "The resource version is stale.",
    "details": { "current_version": 3 }
  },
  "meta": {
    "correlation_id": "corr_opaque",
    "trace_id": "trace_opaque",
    "request_id": "req_opaque"
  }
}
```

---

## 4. جدول رموز الأخطاء المعيارية الـ 17 (`20-DATA §6` — المرجع الوحيد)

| الرمز (`code`) | `HTTP` | شرط الإصدار | `retryable` | `editable_resubmit` | بنية `details` المسموحة |
|---|---:|---|---|---|---|
| `UNAUTHENTICATED` | `401` | غياب أو بطلان أو انتهاء رمز Firebase / الجلسة | `false` | `false` | `{reason}` |
| `FORBIDDEN` | `403` | نقص صلاحية/نطاق أو جهاز معلّق | `false` | `false` | `{required_action?}` |
| `DEVICE_REVOKED` | `403` | استخدام جهاز ملغى نهائياً | `false` | `false` | `{device_id,device_state}` |
| `NOT_FOUND_OR_FORBIDDEN` | `404` | مورد غير موجود أو مخفي خارج نطاق المستأجر | `false` | `false` | `{resource_type?}` |
| `CONFLICT` | `409` | تعارض حالة/قيد مجال (مثل `WAREHOUSE_ARCHIVED_EDIT_FORBIDDEN`, `WAREHOUSE_HAS_NEGATIVE_STOCK`, `WAREHOUSE_HAS_PENDING_OPERATIONS`) | `false` | `true` | `{resource_state?,conflict_reason}` |
| `STALE_VERSION` | `409` | اختلاف `expected_version` عن النسخة الحالية | `false` | `true` | `{current_version,resource_id}` (إن جاز القراءة) |
| `IDEMPOTENCY_CONFLICT` | `409` | إعادة `Idempotency-Key` ببصمة مختلفة أو مفقودة | `false` | `false` | `{conflict:"KEY_REUSE",request_hash_version?}` |
| `PERIOD_CLOSED` | **`409`** | استهداف فترة مغلقة/مقفلة أو تاريخ خارج فترة مفتوحة (**ممنوع `422`**) | `false` | `true` | `{period_id,period_status,accounting_date}` |
| `STOCK_UNAVAILABLE` | `409` | طلب صرف/حجز يتجاوز المتاح المصرح به | `false` | `true` | `{item_id,warehouse_id,available_quantity,unit_code}` |
| `APPROVAL_REQUIRED` | `409` | موافقة مطلوبة مفقودة أو منتهية أو لإصدار آخر | `false` | `true` | `{approval_state,required_role?}` |
| `VALIDATION_FAILED` | `422` | خطأ غلاف/نوع/حقل مجهول/مدخلات مجال أو فواصل عائمة | `false` | `true` | `{field_errors:[{path,code,message}]}` |
| `CURSOR_INVALID` | `422` | مؤشر صفحات تالف أو منتهي السياق أو لا يطابق الفلتر | `false` | `true` | `{field,path?}` |
| `MATCH_TOLERANCE_EXCEEDED` | `422` | تفاوت المطابقة الثلاثية يتجاوز الحد المسموح | `false` | `true` | `{variance_minor,currency_code,tolerance_minor}` |
| `RATE_LIMITED` | `429` | تجاوز حد المعدل (`Retry-After` إلزامي) | `true` | `false` | `{retry_after_seconds}` |
| `INTERNAL` | `500` | خطأ خادمي غير متوقع بلا كشف تفاصيل داخلية | `false` | `false` | `{correlation_id}` |
| `QUOTA_EXCEEDED` | `503` | نفاد حصة الطبقة المجانية أو حصة Gemini قبل المعاملة | `true` | `false` | `{quota_class,retry_after_seconds}` |
| `DEPENDENCY_UNAVAILABLE` | `503` | تعذر اعتمادية مطلوبة قبل التزام المعاملة | `true` | `false` | `{dependency,retry_after_seconds?}` |

---

## 5. المسارات المعيارية المُلزِمة (`Canonical Resource Paths — CON-08`)

> **حظر التسميات الغامضة:** تُمنع المسارات العامة `/receipts` و`/returns` و`/audit`؛ الربط بين جدول `audit_logs` ومسار `/audit-events` حصري ومغلق.

| المجموعة | المسارات المعيارية تحت `/api/v1` |
|---|---|
| الجلسة والسياق والعضويات | `GET /session`, `GET/POST /workspaces`, `GET/POST /workspaces/{w}/members`, `GET/POST /entities`, `GET/POST /entities/{ae}/members`, `POST /context/resolve`, `GET /entities/{ae}/idempotency/{key}` |
| التأسيس المحاسبي (`P0`) | `/entities/{ae}/currencies`, `/entities/{ae}/exchange-rates`, `/entities/{ae}/accounts`, `/entities/{ae}/journals`, `/entities/{ae}/periods` (`POST /close`, `POST /reopen`), `/entities/{ae}/sites` |
| دفتر الأستاذ والتدقيق (`P0`) | `/entities/{ae}/journal-drafts` (`POST /validate`, `POST /post`), `/entities/{ae}/journal-entries` (`POST /{id}/reverse`), `GET /entities/{ae}/ledger`, `GET /entities/{ae}/trial-balance`, **`GET /entities/{ae}/audit-events`** |
| الموافقات والتقارير والتصدير (`P1`) | `/entities/{ae}/approvals/inbox` (`POST /approve`, `POST /reject`), `/entities/{ae}/roles`, `/entities/{ae}/reports/{report_id}`, `/entities/{ae}/exports` (`CSV/PDF A4`), `/entities/{ae}/backups` |
| الأطراف والمخزون (`P2A`) | `/workspaces/{w}/party-identities`, `/entities/{ae}/parties`, `/entities/{ae}/units-of-measure`, `/entities/{ae}/items`, `/entities/{ae}/warehouses`, `/entities/{ae}/stock-transfers`, `/entities/{ae}/stock-counts`, `/entities/{ae}/stock-adjustments`, `/entities/{ae}/inventory-fifo-layers` |
| الفوترة والخزينة والذمم (`P2B`) | `/entities/{ae}/sales-invoices`, **`/entities/{ae}/sales-returns`**, `/entities/{ae}/supplier-invoices`, **`/entities/{ae}/purchase-returns`**, `/entities/{ae}/cash-accounts`, `/entities/{ae}/bank-accounts`, **`/entities/{ae}/cash-receipts`**, `/entities/{ae}/payments`, `/entities/{ae}/treasury-transfers`, `/entities/{ae}/allocations`, `/entities/{ae}/bank-statements/import`, **`/entities/{ae}/reconciliation-matches`**, `/entities/{ae}/receivables`, `/entities/{ae}/payables` |
| الأصول والمصروفات (`P2C`) | `/entities/{ae}/fixed-assets`, `/entities/{ae}/depreciation-runs`, `/entities/{ae}/expenses` |
| بوابة الذكاء الاصطناعي الخادمية (`CON-07`) | `POST /entities/{ae}/ai/financial-advisor` (`ai.advisor.read` — قراءة وتحليل فقط)، `POST /entities/{ae}/ai/invoice-draft-extract` (`ai.scanner.extract` — إرجاع مسودة مقترحة للمراجعة البشرية فقط؛ **لا ترحيل آلي**) |
| مسارات مستقبلية غير مفعّلة في الويب | `/entities/{ae}/goods-receipts` (`M15 V1.x`), `/entities/{ae}/devices`, `/sync/batches`, `/sync/operations/{id}`, `/sync/cursor` |

---

## 6. حدود الموارد والمعدل والترقيم (`Bounded Quotas & Pagination`)

- **الصفحات (`Cursor Pagination`):** حجم الصفحة الافتراضي `50` والأقصى `100`؛ مؤشر `cursor` موقّع ومربوط بـ `ae_id` وبصمة الفلتر (المؤشر التالف أو المتغير سياقه يعيد `422 CURSOR_INVALID`).
- **حدود المعدل (نافذة متحركة `60` ثانية):**
  - `IP`: `120/min` (اندفاع `30`)
  - `Principal`: `300/min` (اندفاع `60`)
  - `Integration`: `600/min` (اندفاع `120`)
  - `Heavy Reports`: `10` تشغيل/دقيقة وبحد أقصى عمليتان متزامنتان لكل `Principal`
  - `Server Gemini AI`: حصة مستقلة مقيّدة لكل `Principal / AE` مع مهلة قياسية وفشل صريح `503 QUOTA_EXCEEDED`
- **المهل الزمنية:** `10s` للطلبات القياسية، و`30s` للتقارير الثقيلة (وبعدها تصدير غير متزامن مقيّد).
