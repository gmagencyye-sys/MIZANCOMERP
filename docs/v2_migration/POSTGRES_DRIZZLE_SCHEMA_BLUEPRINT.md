# MIZAN v2.0 — مخطط قاعدة البيانات المستهدفة (`PostgreSQL 16/17/18 Compatibility-Gated + Drizzle ORM + RLS + Triggers`)

- **الحالة التحقّقية:** `DESIGN / BLUEPRINT — ALIGNED WITH ADR-023 & CON-01..CON-15` *(مخطط معماري وتصميمي لبدء بوابة `READY FOR MODULE IMPLEMENTATION` في الخادم الموحد — لا يدّعي تشغيل الترحيلات على قاعدة سحابية حية بعد)*
- **مرجعية القرار المعماري الأعلى:** `docs/v2_migration/ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md` + `docs/v2_migration/OWNER_CONFLICT_DECISION_TABLE.md` (`CON-01..CON-15 OWNER DECIDED`) + `docs/v2_migration/MASTER_CROSSWALK_AND_FEATURE_INVENTORY.md`.
- **تحديث التحقق من ترحيلات `0001..0039` الخام (`2026-12-12`):** جرى فحص نصوص SQL الخام للترحيلات الـ `39` (`0001_core_tenant_and_rbac.sql` حتى `0039_cleanup_legacy_commercial_rls_policies.sql`) وملف `src/db/schema.ts` داخل الأرشيف المرفق (`mizan-accounting-pwa @ 226c7c1a`): **`CODE PRESENT — RAW SQL VERIFIED`** (`41` جدولاً فيزيائياً مطابقة `41/41` مع Drizzle، **`0` أعمدة `FLOAT/REAL/DOUBLE`**، `3` أدوار `mizan_owner/mizan_internal/mizan_app`، `51` `ENABLE RLS`، `73` `FORCE RLS`، `86` `SECURITY DEFINER`، و`75` Trigger). يظل التنفيذ الفعلي على PostgreSQL حي مصنفاً **`NOT VERIFIED`** في هذه البيئة، كما يُمنع تفعيل Cloud SQL أو الفوترة قبل قرار مستقل (`CON-06`).

---

## 1. اصطلاحات الأنواع والمفاتيح المركبة (`ADR-002`, `ADR-004`, `20-DATA §1`)

| المفهوم | نوع PostgreSQL الإلزامي | نوع Drizzle / TypeScript | القاعدة الملزِمة |
|---|---|---|---|
| المعرّفات الخارجية | `UUID PRIMARY KEY` | `uuid().primaryKey()` | معرّفات غير متسلسلة؛ لا تُكشف للعميل عبر أرقام متتابعة |
| المبالغ المالية | `BIGINT NOT NULL` | `bigint({ mode: 'bigint' })` | بالوحدة الصغرى الموقّعة؛ **ممنوع `REAL/FLOAT/DOUBLE/NUMERIC` للمبالغ** |
| أسعار الصرف | `NUMERIC(18,6) NOT NULL CHECK (rate > 0)` | `numeric({ precision: 18, scale: 6 })` | تسعير مباشر (`Base Major / Foreign Major`)، غير قابل للتعديل التاريخي |
| الكميات الدقيقة | `BIGINT` (`quantity_scaled`) أو `NUMERIC(24,6)` | `bigint` / `numeric` | مرتبطة بـ `unit_scale` مستقل عن دقة العملة |
| التوقيتات والتواريخ | `TIMESTAMPTZ NOT NULL` / `DATE NOT NULL` | `timestamp({ withTimezone: true })` / `date()` | توقيتات `UTC` وتواريخ محاسبية `YYYY-MM-DD` |
| عزل الكيان | `accounting_entity_id UUID NOT NULL` + `UNIQUE (accounting_entity_id, id)` | Composite unique + composite FK | كل علاقة داخل AE تستخدم مفتاحاً خارجياً مركباً `(accounting_entity_id, ref_id)` |
| التزامن المتفائل | `version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0)` | `bigint` | للجداول القابلة للتعديل والمسودات فقط؛ يُحذف من السطور المرحّلة غير القابلة للتعديل |

> **ملاحظة التنظيف في Greenfield (`CON-01` — معتمد):** بموجب اعتماد الخيار (أ) في `CON-01`، تبدأ قاعدة الويب والخادم الموحّد بملكية `accounting_entity_id` أصلياً منذ الترحيل `0001` دون الحاجة لأعمدة `legacy_company_id` التوافقية إلا عند تفعيل بروتوكول الربط/الترحيل الصريح من عميل Android (`Room v8`).

---

## 2. نموذج الأدوار الثلاثة وعزل `NOBYPASSRLS` على Cloud SQL (`CON-09`)

يحافظ المخطط على نموذج الفصل الأمني الكامل من `06 §4` و`08 §4` مع تكييفه لـ **Cloud SQL for PostgreSQL** (استبدال `neondb_owner` بدور ترحيل مستقل `mizan_migrator`):

1. **`mizan_owner` (`NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`):** يملك كافة الجداول، الأنواع، المشاهد (`security_invoker = true`)، والدوال العادية.
2. **`mizan_internal` (`NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`):** يملك فقط دوال `SECURITY DEFINER` المدقّقة (مثل الترحيل الذري، تخصيص السندات، وإدراج سجل التدقيق) مع تثبيت إلزامي لـ `SET search_path = pg_catalog, pg_temp` وتحديد اسم الـ Schema صراحةً في كل كائن وسحب `EXECUTE` من `PUBLIC`.
3. **`mizan_app` (`LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`):** دور التشغيل الوحيد لخادم Node.js؛ لا يملك أي جدول، لا ينتمي لـ `mizan_owner` أو `mizan_internal`، ممنوع من `TRUNCATE` و`DDL`، ومقيّد بأقل صلاحيات `SELECT/INSERT/UPDATE/DELETE/EXECUTE`.
4. **ربط سياق المعاملة (`Transaction-Local Context`):** بعد تحقق خادم Node.js من `Firebase ID Token` وعضوية المستخدم النشطة، يضبط داخل نفس معاملة PostgreSQL (`set_config(..., true)`):
   - `app.principal_id`
   - `app.workspace_id`
   - `app.accounting_entity_id`
   - `app.request_id`

---

## 3. خريطة الجداول الأساسية للـ `33` وحدة في `V1.0` (وتقابلها مع `Room v8` و`20-DATA`) `[محسوم: CON-01, CON-08 — معتمد]`

### أ. الهوية والوصول (`P0 / P1`)
- `principals` (`id`, `firebase_uid UNIQUE`, `email`, `status`, `created_at`)
- `workspaces` (`id`, `workspace_type`, `display_name`, `status`, `created_by`, `version`)
- `workspace_memberships` (`id`, `workspace_id`, `principal_id`, `role_code`, `membership_status`, حارس آخر مالك نشط تحت قفل صف)
- `accounting_entities` (`id`, `workspace_id`, `entity_type`, `display_name`, `status`, `setup_state`, `base_currency_code NULL`, `first_posted_at NULL`) — `UNIQUE (workspace_id, id)`
- `accounting_entity_memberships` (`id`, `accounting_entity_id`, `principal_id`, `role_code`, `status`, حارس آخر مالك نشط)
- `legal_entities` + `accounting_entity_legal_entity_links` (`UNIQUE (accounting_entity_id)` لفرض `0..1 Legal Entity`)
- `sites` (`UNIQUE (accounting_entity_id, code)`, نفس AE للأب)
- `role_definitions`, `role_permissions`, `permission_grants` (`173` مفتاح `resource.action` — `CON-04`)
- `devices` *(عقد مستقبلي محفوظ وفق `20 §7.1`: `registered/active/suspended/revoked`)*

### ب. النواة المحاسبية والتدقيق (`P0` — الوحدات `1, 2, 3, 55`)
- `currencies` (`PK (accounting_entity_id, code)`, `minor_unit_scale`, `display_scale <= minor_unit_scale`, `is_base`, قفل بعد أول قيد مرحّل)
- `exchange_rates` (`Append-Only`, `NUMERIC(18,6) > 0`, `revision`, `supersedes_id`, بلا تعديل تاريخي)
- `ledger_accounts` (`UNIQUE (accounting_entity_id, code)`, `account_class`, `normal_side`, `parent_id` مع منع الدورات، `is_postable`, `control_kind`)
- `journals` (`UNIQUE (accounting_entity_id, code)`, `journal_type`)
- `fiscal_periods` (`start_date <= end_date`, `status: open/closing/closed/locked`, قيد **`EXCLUDE USING gist (accounting_entity_id WITH =, daterange(start_date, end_date, '[]') WITH &&)`** لمنع أي تداخل)
- `accounting_entity_entry_counters` (عداد تسلسلي ذري محمي بقفل `SELECT ... FOR UPDATE`)
- `journal_drafts` + `journal_draft_lines` (قابلة للتعديل فقط في حالة `draft`)
- `journal_entries` (`Append-Only`, `entry_number UNIQUE per AE`, `idempotency_key UNIQUE per AE`, `request_hash NOT NULL`, `posted_txid XID8`, `reversal_of_id UNIQUE per AE`, `entry_date >= original.entry_date`)
- `postings` (`Append-Only`, `amount_minor BIGINT <> 0`, `base_amount_minor BIGINT <> 0`, `exchange_rate NUMERIC(18,6)`, `exchange_rate_revision_id`)
- `posting_maps` + `posting_map_versions` (إصدارات غير قابلة للتعديل بعد النشر لكل AE)
- `audit_logs` (**الجدول الفيزيائي الوحيد المرتبط حصراً بـ `/audit-events`**، `Append-Only`، الإدراج عبر `mizan_internal` فقط)
- `idempotency_records` (`UNIQUE (accounting_entity_id, idempotency_key)`, `request_hash NOT NULL`, `request_hash_version`, `state`, `response_digest`)
- `document_state_events` (سجل تاريخ انتقال حالات المستندات)
- `approval_instances`, `approval_steps`, `approval_decisions` (`M45` — فصل مهام `Maker-Checker` ومنع `self-approval`)

### ج. الأطراف والمخزون والتقييم (`P2A` — الوحدات `4, 5, 6, 18..23`)
- `workspace_party_identities` (`Workspace-owned`، بيانات هوية معتمدة فقط بلا أي حقول مالية — `OD-15`)
- `accounting_entity_party_links` (`UNIQUE (accounting_entity_id, workspace_party_id)`، الحد الائتماني، الشروط، حسابات AR/AP، `cost_visibility` — معزولة تماماً لكل AE)
- `units_of_measure` + `uom_conversions` (تحويلات نسبية بسط/مقام بتاريخ سريان)
- `items` + `item_variants` (سياسة التقييم `FIFO / WAVG` تُثبت قبل أول حركة مخزنية)
- `warehouses` + `warehouse_locations` (**حالات `draft/active/suspended/closed` + حراس الدفعة 1 من Kotlin — `CON-05`**)
- `stock_movements` (`Append-Only`، الأرصدة مشتقة وليست قابلة للتعديل المباشر)
- `stock_reservations`, `inventory_fifo_layers` (`/inventory-fifo-layers`), `stock_transfers` (`/stock-transfers`), `stock_counts`, `stock_adjustments`

### د. الفوترة والمرتجعات والخزينة والذمم (`P2B` — الوحدات `10, 12, 16, 17, 25..31`)
- `tax_components` + `tax_policy_versions` (محايدة عالمياً، تبدأ فارغة؛ تقع قواعد الضريبة المحلية داخل حزم سياسات مرقّمة)
- `sales_invoices` + `sales_invoice_lines` (`M10`)؛ `sales_returns` + `sales_return_lines` (`M12` — `/sales-returns`)
- `supplier_invoices` + `supplier_invoice_lines` (`M16`)؛ `purchase_returns` + `purchase_return_lines` (`M17` — `/purchase-returns`)
- `cash_accounts`, `bank_accounts`, `cash_receipts` (`/cash-receipts`), `payments`, `treasury_transfers`
- `bank_statements`, `bank_statement_lines`, `reconciliation_sessions`, `reconciliation_matches` (`/reconciliation-matches`)
- `receivable_open_items`, `payable_open_items`, `invoice_payment_allocations` (سحب صلاحية الإدراج المباشر من `mizan_app`؛ التنفيذ عبر `mizan_internal` فقط كما في ترحيل `0037`)

### هـ. الأصول الثابتة والإهلاك والمصروفات (`P2C` — الوحدات `32, 33, 34`)
- `asset_classes`, `fixed_assets`, `asset_events` (`Append-Only`), `depreciation_books`, `depreciation_runs`, `depreciation_run_lines`, `asset_disposals`
- `expense_claims`, `expense_lines`

### و. جداول عميل Android (`Room v8`) المجدولة في الخادم لما بعد `V1.0` (`CON-03 / CON-08`)
- `pos_terminals`, `pos_sessions`, `pos_sales` (`M24 — V2+`)
- `rental_contracts`, `rental_events` (`M44 — V2+`)
- `employees`, `employment_contracts`, `payroll_runs`, `payslips` (`M36..38 — V2+`)
- `attachments` + `document_links` (`M49 — V1.x` خلف `StorageAdapter`)
- `installment_plans` / `recurring_schedules` (تُدرج كملحق عند فتح `V1.x`)

---

## 4. المشغلات الوقائية الإلزامية (`PostgreSQL Triggers & Constraints`)

1. **`trg_journal_postings_balanced` (`CONSTRAINT TRIGGER ... AFTER INSERT DEFERRABLE INITIALLY DEFERRED`):**
   - يتحقق عند `COMMIT` أن كل قيد مرحّل يضم سطرين على الأقل، وأن `SUM(amount_minor) = 0` لكل `(journal_entry_id, currency_code)`، وأن `SUM(base_amount_minor) = 0` لكل `journal_entry_id`، وأن `accounting_entities.base_currency_code IS NOT NULL` ومطابق لـ `currencies.is_base = true`.
2. **`trg_append_only_immutable` (`BEFORE UPDATE OR DELETE OR TRUNCATE`):**
   - مطبّق على `journal_entries`، `postings`، `audit_logs`، `exchange_rates`، `stock_movements`، `asset_events`، `document_state_events` — يرفع استثناءً فورياً ويُدعّم بسحب `TRUNCATE` من `mizan_app` و`PUBLIC`.
3. **`trg_fiscal_period_open_guard`:**
   - يرفض ترحيل أي قيد إذا كان `entry_date` خارج فترة مفتوحة (`status = 'open'`) أو متعارضاً مع إغلاق متزامن (تحت قفل `FOR KEY SHARE` على صف الفترة).
4. **`trg_base_currency_post_lock`:**
   - يمنع تعديل `base_currency_code` أو `minor_unit_scale` أو إلغاء `is_base` بعد تعيين `first_posted_at IS NOT NULL`.
5. **`trg_warehouse_hardening_guards` (`CON-05`):**
   - يمنع تعديل مستودع في حالة `closed`؛ يمنع `allow_negative_stock = false` مع وجود رصيد سالب؛ يمنع الانتقال إلى `closed` مع وجود رصيد أو حجز أو تحويل أو جرد مفتوح.

---

## 5. مصفوفة الاختبارات العدائية الإلزامية (`PostgreSQL NOBYPASSRLS — Compatibility-Gated 16/17/18`)

> **بوابة إصدار PostgreSQL:** لا يُثبَّت إصدار `PostgreSQL 18` كشرط صارم قبل التحقق الفعلي من توافق جميع ترحيلات SQL (`0001..0039` وما بعدها) ومكتبة `Drizzle ORM` وأدوات الاختبار مع الإصدار المستهدف في بيئة اختبار معزولة (`PostgreSQL 16/17/18`).

لا تُقبل أي وحدة في بوابة `READY FOR MODULE IMPLEMENTATION` إلا بعد نجاح الاختبارات التالية بدور `mizan_app` الفعلي (وليس `postgres` أو `mizan_owner` أو محاكاة Mock):
1. محاولة `SELECT/INSERT/UPDATE/DELETE` عبر مستأجرين (`AE-A` ضد `AE-B`، و`Workspace-1` ضد `Workspace-2`) → تتوقع `SQLSTATE 42501` أو صفر صفوف دون تسريب وجود.
2. محاولة ربط مفتاح خارجي مزوّر عبر كيان آخر (`Composite FK cross-AE attack`) → رفض قيد FK.
3. محاولة إدراج قيد غير متوازن بالعملة الأجنبية أو بعملة الأساس → فشل عند `COMMIT`.
4. محاولة `UPDATE` أو `DELETE` أو `TRUNCATE` على `journal_entries` / `postings` / `audit_logs` → رفض فوري.
5. محاولة عكس نفس القيد مرتين بالتزامن (`reversal_of_id UNIQUE`) أو بتاريخ أسبق من الأصل → رفض فوري.
6. سباق إغلاق فترة مالية (`close`) بالتزامن مع ترحيل قيد (`post`) → أحدهما ينجح والآخر يفشل بـ `409 PERIOD_CLOSED`.
7. سباق إزالة آخر مالك نشط في `Workspace` أو `AE` → رفض مضمون تحت قفل صف.
8. اختبار تلوث تجمع الاتصالات (`Connection Pool Context Leakage`) → التحقق من أن `set_config(..., true)` لا يتسرب للمعاملة التالية على نفس الاتصال.
