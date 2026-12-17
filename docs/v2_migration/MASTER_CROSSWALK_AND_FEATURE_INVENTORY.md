# MIZAN ERP — مصفوفة الجرد الموحّد والتقاطع وحفظ الميزات (`Master Crosswalk & Feature Preservation Matrix`)

- **تاريخ التحديث:** `2026-12-13` (موحّدة ضمن دفعة `Master Documentation Unification`)
- **المرجعية العليا:** [`ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md`](./ADR_023_DUAL_NATIVE_UNIFIED_ARCHITECTURE.md) + [`OWNER_CONFLICT_DECISION_TABLE.md`](./OWNER_CONFLICT_DECISION_TABLE.md) (`CON-01..CON-15`) + [`MIZAN_MASTER_SPEC_V2_0_UNIFIED.md`](../unified_spec/MIZAN_MASTER_SPEC_V2_0_UNIFIED.md)
- **سجلات الحوكمة والأدلة المرتبطة:** [`MIZAN_REFERENCE_AUTHORITY_REGISTER.md`](../governance/MIZAN_REFERENCE_AUTHORITY_REGISTER.md) | [`MIZAN_REFERENCE_CONFLICT_REGISTER.md`](../governance/MIZAN_REFERENCE_CONFLICT_REGISTER.md) | [`PROJECT_MASTER_STATUS.md`](../PROJECT_MASTER_STATUS.md)
- **القاعدة الحاكمة (`CON-03: ALL`):** حفظ جميع الميزات الموجودة في تطبيق Android (`63` جدول `Room v8`) وكافة الوحدات الـ `60` في مواصفة Codex (`v1.0.1`) وقدرات `Batch 5`، إلى جانب حفظ متطلبات الإثراء المستلهمة من الدراسات المرجعية (`2.745` و`دفترة 2.4.5`) دون نسخ كود أو واجهات، مع توزيع مرحلي منضبط (`V1.0 → V1.1 → V1.2 → V2.0`) وتصنيف دليلي صارم.

---

## 1. ملخص الجرد المقاس مباشرة من الملفات الفعلية على القرص (`/app/applet`)

> **تصحيح دليلي مشدّد:** أُعيد استخراج كافة الأرقام أدناه مباشرة من الملفات الفعلية في `/app/applet`؛ ولا يُعامل وجود ملف SQL أو اختبار أو XML محفوظ على القرص دليلاً على إعادة التشغيل في هذه الجولة أو على التطبيق الحي في Cloud SQL أو GitHub CI.

| الأصل التقني | العدد المقاس فعلياً | مسار الدليل المباشر على القرص | التصنيف المشدّد للدليل |
|---|---:|---|---|
| كيانات Android `Room v8` (`@Entity`) | **`63`** جدولاً (`version=8`, `identityHash=a1d6dc6388c58bf16c170de1c4e3c6c3`) | `app/schemas/com.example.data.local.MizanDatabase/8.json` | `STATIC FILE INSPECTED` (`UNCHANGED`) |
| مشغلات SQLite في Android | **`15`** مشغلاً فريداً (`CREATE TRIGGER`) *(تصحيح لرقم `13` في تقارير سابقة)* | `app/src/main/java/com/example/data/local/MizanDatabase.kt` | `CODE PRESENT / STATIC SOURCE INSPECTION` |
| تقارير واختبارات Android (`JUnit XML` + `Robolectric`) | **`16`** ملف XML بإجمالي **`107/107`** (`32/32` Robolectric، `0` إخفاق/خطأ/تخطي) | `app/src/test/` + Artifact `16701558760` (`Run 49174797018` على `gmagencyye-sys/MIZAN_COM-ERP`) | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (`BUILD/TEST VERIFIED` في CI؛ **`DEVICE = NOT VERIFIED`**) |
| ترحيلات SQL النشطة في `backend-core` | **`7`** ملفات (`0001..0007`) ← **`32`** جدولاً منها **`24`** بـ `ENABLE + FORCE RLS` و**`0`** `FLOAT/REAL/DOUBLE` *(قبل `Phase 2-D`)* | `backend-core/src/db/migrations/0001..0007*.sql` | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (حاويات CI PG16/PG17 المؤقتة فقط في Run `49174797018`؛ **`LIVE CLOUD SQL = NOT VERIFIED`**) |
| مسارات عقد `OpenAPI 3.1.0` في `backend-core` | **`15`** مساراً / **`15`** عملية *(قبل `Phase 2-D`)* | `backend-core/openapi/mizan-v2.openapi.json` | `STATIC FILE INSPECTED` / `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` |
| مصفوفة الصلاحيات في `backend-core` | **قبل `Phase 2-B`:** **`184`** معرّفة ← **`173`** بعد `.slice(0, 173)` (**`11` مسقطة**) + **`3`** وسائط = **`176`** معترف بها. **المعتمد (`OD-2026-12-13-05`):** **`187`** (`184 + 3`) تُنفّذ في **`Phase 2-B`** *(التسمية التاريخية `Batch 6`)* | `backend-core/src/security/permissions.ts` | **`CONF-06 = OWNER DECISION RATIFIED`** (`OD-2026-12-13-05`؛ `CONF-05` `hono/node:http` = `RESOLVED BY OWNER DECISION` بموجب `OD-2026-12-13-06`) |
| اختبارات `backend-core` على القرص | **`39/39`** Backend + **`7/7`** PG (PG16/PG17) + **`5/5`** Firestore Emulator | `backend-core/test/*.test.ts` + `backend-core/test-pg/*.test.ts` + `firestore.test.js` | `INDEPENDENT GITHUB CI VERIFIED EVIDENCE` (`Run 49174797018` على `MIZAN_COM-ERP`؛ **`LIVE CLOUD SQL = NOT VERIFIED`**) |
| المتجهات المحاسبية الذهبية | **`22`** متجهاً محاسبياً (`targetArchitecture = ADR-023`) | `docs/v2_migration/GOLDEN_ACCOUNTING_VECTORS_22.json` | `STATIC FILE INSPECTED` (`UNCHANGED` — ضمن `39/39` في Run `49174797018`) |
| أرشيف Codex المرجعي المقروء فقط (`mizan-accounting-pwa @ 226c7c1a`) | `39` SQL (`41` جدولاً) + `66` مساراً + `15` حزمة اختبار + `60` وحدة | `public/assets/aistudio/MIZAN_Codex_Sourcebook_Full_fef3356b.md` | `SOURCEBOOK / ARCHIVE (READ-ONLY — CON-15 SEPARATE REPO)` |

---

## 2. الجرد الكامل لكيانات Android `Room v8` الـ `63` ومطابقتها مع PostgreSQL والإصدارات

> **ملاحظة هيكلية:** كافة الـ `63` جدولاً التالية موجودة فعلياً في `app/src/main/java/com/example/data/local/entity/` (`Room v8`, `identityHash = a1d6dc6388c58bf16c170de1c4e3c6c3`, `15` مشغل SQLite في `MizanDatabase.kt`، `0` Physical `@ForeignKey`).

| # | ملف المصدر في Android | جدول `Room v8` | المقابل المعياري في PostgreSQL (`CON-08`) | حالته في `backend-core` (`0001..0007.sql`) | المرحلة المجدولة (`CON-03`) |
|---:|---|---|---|---|---|
| 1 | `CoreLedgerEntities.kt` | `companies` | `workspaces` + `accounting_entities` + `legal_entities` (`CON-01`) | موجود (`0001`) | `V1.0` |
| 2 | `CoreLedgerEntities.kt` | `currencies` | `currencies` | موجود (`0002`) | `V1.0` |
| 3 | `CoreLedgerEntities.kt` | `exchange_rates` | `exchange_rates` (`Append-Only` — `OD-2026-12-13-01`) | موجود (`0002`) | `V1.0` |
| 4 | `CoreLedgerEntities.kt` | `fiscal_periods` | `fiscal_periods` (`EXCLUDE USING gist`) | موجود (`0002`) | `V1.0` |
| 5 | `CoreLedgerEntities.kt` | `ledger_accounts` | `ledger_accounts` | موجود (`0002`) | `V1.0` |
| 6 | `CoreLedgerEntities.kt` | `entry_counters` | `document_sequence_counters` | موجود (`0002`) | `V1.0` |
| 7 | `CoreLedgerEntities.kt` | `journal_entries` | `journal_entries` (`Append-Only`) | موجود (`0002`) | `V1.0` |
| 8 | `CoreLedgerEntities.kt` | `postings` | `postings` (`Append-Only`) | موجود (`0002`) | `V1.0` |
| 9 | `CoreLedgerEntities.kt` | `audit_logs` | `audit_logs` (`/audit-events`) | موجود (`0002`) | `V1.0` |
| 10 | `CoreLedgerEntities.kt` | `journal_drafts` | `journal_drafts` | مخطط لاحقاً في `V1.0` | `V1.0` |
| 11 | `CoreLedgerEntities.kt` | `journal_draft_lines` | `journal_draft_lines` | مخطط لاحقاً في `V1.0` | `V1.0` |
| 12 | `CoreLedgerEntities.kt` | `posting_maps` | `posting_maps` (قابل للتهيئة `CON-13`) | مخطط لاحقاً في `V1.0` | `V1.0` |
| 13 | `CoreLedgerEntities.kt` | `period_close_logs` | `period_close_logs` / `audit_logs` | جزئياً عبر `audit_logs` | `V1.0` |
| 14 | `CoreLedgerEntities.kt` | `fx_revaluation_runs` | `fx_revaluation_runs` | مخطط لاحقاً في `V1.0` | `V1.0` |
| 15 | `CommercialEntities.kt` | `tax_rates` | `tax_rates` (تهيئة اختيارية `CON-13`) | مخطط لاحقاً في `V1.0` | `V1.0` |
| 16 | `CommercialEntities.kt` | `parties` | `workspace_party_identities` + `accounting_entity_party_links` | موجود (`0003`) | `V1.0` |
| 17 | `CommercialEntities.kt` | `warehouses` | `warehouses` (4 حالات + حراس `CON-05`) | موجود (`0003`) | `V1.0` |
| 18 | `CommercialEntities.kt` | `inventory_items` | `items` | موجود (`0003`) | `V1.0` |
| 19 | `CommercialEntities.kt` | `warehouse_stock` | `warehouse_stock` / `stock_movements` | جزئي (`stock_movements` في `0003`) | `V1.0` |
| 20 | `CommercialEntities.kt` | `fifo_layers` | `inventory_fifo_layers` (`CON-08`) | مخطط لاحقاً في `V1.0` | `V1.0` |
| 21 | `CommercialEntities.kt` | `stock_movements` | `stock_movements` | موجود (`0003`) | `V1.0` |
| 22 | `CommercialEntities.kt` | `invoices` | `sales_invoices` + `supplier_invoices` (`CON-08`) | `sales_invoices` موجود (`0004`) | `V1.0` |
| 23 | `CommercialEntities.kt` | `invoice_lines` | `sales_invoice_lines` + `supplier_invoice_lines` (`CON-08`) | `sales_invoice_lines` موجود (`0004`) | `V1.0` |
| 24 | `CommercialEntities.kt` | `treasury_accounts` | `cash_accounts` / `bank_accounts` | مخطط لاحقاً في `V1.0` | `V1.0` |
| 25 | `CommercialEntities.kt` | `vouchers` | `cash_receipts` + `payments` (`CON-08`) | `cash_receipts` موجود (`0004`) | `V1.0` |
| 26 | `CommercialEntities.kt` | `bank_reconciliations` | `bank_reconciliations` + `reconciliation_matches` | مخطط لاحقاً في `V1.0` | `V1.0` |
| 27 | `CommercialEntities.kt` | `fixed_assets` | `fixed_assets` | مخطط لاحقاً في `V1.0` | `V1.0` |
| 28 | `CommercialEntities.kt` | `depreciation_runs` | `depreciation_runs` | مخطط لاحقاً في `V1.0` | `V1.0` |
| 29 | `CommercialGrowthEntities.kt` | `local_accounts` | `principals` (Firebase Auth UID) + ملف محلي لوضع `Standalone` | موجود (`principals` في `0001`) | `V1.0` |
| 30 | `CommercialGrowthEntities.kt` | `branches` | `sites` (`CON-01`, `M47`) | موجود (`sites` في `0001`) | `V1.1` |
| 31 | `CommercialGrowthEntities.kt` | `recurring_invoice_templates` | `recurring_templates` | مخطط لاحقاً | `V1.1` |
| 32 | `CommercialGrowthEntities.kt` | `installment_plans` | `installment_plans` | مخطط لاحقاً | `V1.1` |
| 33 | `CommercialGrowthEntities.kt` | `installment_items` | `installment_schedules` | مخطط لاحقاً | `V1.1` |
| 34 | `CommercialGrowthEntities.kt` | `workspace_invites` | `workspace_invitations` | مخطط لاحقاً | `V1.0` |
| 35 | `CommercialV6Entities.kt` | `document_counters` | `document_sequence_counters` (`M50`) | موجود (`0002`) | `V1.0` |
| 36 | `CommercialV6Entities.kt` | `payment_allocations` | `invoice_payment_allocations` | موجود (`0004`) | `V1.0` |
| 37 | `CommercialV6Entities.kt` | `voucher_lines` | `cash_receipt_lines` + `payment_lines` | مخطط لاحقاً | `V1.0` |
| 38 | `CommercialV6Entities.kt` | `item_barcodes` | `item_barcodes` | مخطط لاحقاً | `V1.1` |
| 39 | `CommercialV6Entities.kt` | `item_price_tiers` | `item_price_tiers` | مخطط لاحقاً | `V1.1` |
| 40 | `CommercialV6Entities.kt` | `stock_count_sessions` | `stock_counts` (`M21`) | مخطط لاحقاً | `V1.0` |
| 41 | `CommercialV6Entities.kt` | `stock_count_lines` | `stock_count_lines` (`M21`) | مخطط لاحقاً | `V1.0` |
| 42 | `EnterpriseEntities.kt` | `cash_sessions` | `pos_sessions` / `cash_sessions` (`M24`, `M25`) | مخطط لاحقاً | `V1.1` |
| 43 | `EnterpriseEntities.kt` | `trade_orders` | `quotations`, `sales_orders`, `purchase_orders` (`M08/09/14`) | مخطط لاحقاً | `V1.1` |
| 44 | `EnterpriseEntities.kt` | `trade_order_lines` | سطور العروض وأوامر البيع/الشراء | مخطط لاحقاً | `V1.1` |
| 45 | `EnterpriseEntities.kt` | `credit_debit_notes` | `sales_returns` + `purchase_returns` (`M12/M17`) | مسارات API في OpenAPI (`sales/purchase-returns`) | `V1.0` |
| 46 | `EnterpriseEntities.kt` | `units_of_measure` | `units_of_measure` (`M22`) | موجود (`0003`) | `V1.0` |
| 47 | `EnterpriseEntities.kt` | `employees` | `employees` (`M36`, `M37`) | مخطط لاحقاً | `V1.2` |
| 48 | `EnterpriseEntities.kt` | `payroll_runs` | `payroll_runs` (`M38`) | مخطط لاحقاً | `V1.2` |
| 49 | `EnterpriseEntities.kt` | `payroll_lines` | `payroll_lines` (`M38`) | مخطط لاحقاً | `V1.2` |
| 50 | `EnterpriseEntities.kt` | `expense_claims` | `expense_claims` (`M34`) | مخطط لاحقاً | `V1.2` |
| 51 | `EnterpriseEntities.kt` | `local_users` | `workspace_memberships` + `accounting_entity_memberships` | موجود (`0001`) | `V1.0` |
| 52 | `EnterpriseEntities.kt` | `approval_requests` | `approval_instances` (`M45`) | موجود (`0004`) | `V1.2` |
| 53 | `EnterpriseEntities.kt` | `backup_records` | `backup_jobs` (`M56`) | مخطط لاحقاً | `V1.0` |
| 54 | `PrintingAndAttachmentsV7Entities.kt` | `printer_profiles` | إعدادات طباعة العميل `A4/80mm` (`M59/M60`) | مخصص للعميل | `V1.1` |
| 55 | `PrintingAndAttachmentsV7Entities.kt` | `document_attachments` | `attachments` + `media_assets` (`0007`) | `media_assets` موجود (`0007` — `FORCE RLS`) | `V1.1` |
| 56 | `RentalAndMonetizationEntities.kt` | `rental_assets` | `rental_assets` (`M44`) | مخطط لاحقاً | `V1.2` |
| 57 | `RentalAndMonetizationEntities.kt` | `rental_contracts` | `rental_contracts` (`M44`) | مخطط لاحقاً | `V1.2` |
| 58 | `RentalAndMonetizationEntities.kt` | `rental_installments` | `rental_installments` (`M44`) | مخطط لاحقاً | `V1.2` |
| 59 | `RentalAndMonetizationEntities.kt` | `rental_maintenance_logs` | `rental_maintenance_logs` (`M44`) | مخطط لاحقاً | `V1.2` |
| 60 | `RentalAndMonetizationEntities.kt` | `quota_usage_counters` | `quota_usage_counters` (`CON-12`) | مخطط لاحقاً | `V1.1` |
| 61 | `RentalAndMonetizationEntities.kt` | `local_license_state` | `license_grants` (`CON-12`) | مخطط لاحقاً | `V1.1` |
| 62 | `RentalAndMonetizationEntities.kt` | `pending_feedback_queue` | `feedback_submissions` | مخطط لاحقاً | `V1.1` |
| 63 | `SyncOutboxV8Entity.kt` | `sync_outbox` | `/api/v1/sync/*` (`M57` — Android `Cloud-Linked` بعد `TD-06`) | مخطط في `Batch 9` | `V2.0` |

---

## 3. الجرد الكامل لجداول `backend-core` الحالية (`32` جدولاً في `0001..0007.sql`)

- **`0001_roles_and_tenant_hierarchy.sql` (`10` جداول):** `principals`, `workspaces`, `workspace_memberships`, `accounting_entities`, `accounting_entity_memberships` *(RLS)*, `legal_entities`, `accounting_entity_legal_entity_links` *(RLS)*, `sites` *(RLS)*, `role_definitions`, `role_permissions`.
- **`0002_accounting_core_and_append_only.sql` (`9` جداول — جميعها `FORCE RLS`):** `currencies`, `exchange_rates`, `ledger_accounts`, `fiscal_periods`, `document_sequence_counters`, `journal_entries`, `postings`, `idempotency_records`, `audit_logs`.
- **`0003_parties_inventory_and_warehouses.sql` (`6` جداول — `5` `FORCE RLS` + `workspace_party_identities`):** `workspace_party_identities`, `accounting_entity_party_links` *(RLS)*, `units_of_measure` *(RLS)*, `items` *(RLS)*, `warehouses` *(RLS)*, `stock_movements` *(RLS)*.
- **`0004_commercial_treasury_and_attribution.sql` (`6` جداول — جميعها `FORCE RLS`):** `sales_invoices`, `sales_invoice_lines`, `cash_receipts`, `invoice_payment_allocations`, `document_state_events`, `approval_instances`.
- **`0005` و`0006`:** تطبيق `ENABLE + FORCE RLS` على `23` جدولاً معزولاً + `v_trial_balance (security_invoker = true)` وتحصينات وقت التشغيل.
- **`0007_media_assets_and_profiles.sql` (`1` جدول — `FORCE RLS`):** `media_assets` (صورة الملف الشخصي وشعار المنشأة مع فحص الصلاحيات وعزل المستأجرين).
- **المجموع المقاس:** **`32`** جدولاً (`24` بـ `ENABLE + FORCE RLS` + `8` جداول عالمية/عضويات/أدوار، `0` أعمدة `FLOAT/REAL/DOUBLE`). **حالة التطبيق على Cloud SQL حي:** `NOT VERIFIED` (`CON-06`).

---

## 4. مصفوفة التقاطع الكاملة للوحدات الستين (`M01..M60`) + الامتدادات (`EXT-*`)

| # | الوحدة | المسار المعياري | Android `Room v8` | `backend-core` (`0001..0007`) | المرحلة المستهدفة |
|---|---|---|---|---|---|
| `M01` | General Ledger | `/ledger`, `/journal-entries` | `CODE PRESENT` | `CODE PRESENT` (`0002`, OpenAPI) | `V1.0` |
| `M02` | Chart of Accounts | `/accounts` | `CODE PRESENT` | `CODE PRESENT` (`0002`) | `V1.0` |
| `M03` | Journals & Financial Periods | `/journals`, `/periods` | `CODE PRESENT` | `CODE PRESENT` (`fiscal_periods`) | `V1.0` |
| `M04..M06` | Customers, Suppliers & Unified Parties | `/parties` | `CODE PRESENT` | `CODE PRESENT` (`0003`) | `V1.0` |
| `M07` | CRM | `/leads`, `/opportunities` | غير موجود | غير موجود | `V2.0` |
| `M08..M09` | Quotations & Sales Orders | `/quotations`, `/orders` | `CODE PRESENT` (`trade_orders`) | غير موجود | `V1.1` |
| `M10..M12` | Sales Invoices, Delivery & Returns | `/sales-invoices`, `/sales-returns` | `CODE PRESENT` | `CODE PRESENT` (`0004`, OpenAPI) | `V1.0` |
| `M13..M17` | Purchasing, PO, Receiving, Supplier Invoices & Returns | `/supplier-invoices`, `/purchase-returns` | `CODE PRESENT` (جزئي للطلبات) | جزئي (`purchase-returns` OpenAPI) | `V1.0 / V1.1` |
| `M18..M23` | Inventory, Warehouses (`CON-05`), Transfers, Counts, UoM, Costing | `/warehouses`, `/items`, `/stock` | `CODE PRESENT` (`M19` محصّن) | `CODE PRESENT` (`0003`) | `V1.0` |
| `M24` | POS | `/pos/sessions`, `/pos/sales` | `CODE PRESENT` (`cash_sessions`) | غير موجود | `V1.1` |
| `M25..M31` | Cash, Treasury, Banks, Receipts/Payments, Reconciliation, AR/AP | `/cash-receipts`, `/allocations` | `CODE PRESENT` | جزئي (`cash_receipts` + `allocations` في `0004`) | `V1.0` |
| `M32..M33` | Fixed Assets & Depreciation | `/assets`, `/depreciation-runs` | `CODE PRESENT` | غير موجود | `V1.0` |
| `M34..M38` | Expenses, Revenues, HR, Employees, Payroll | `/expenses`, `/payroll-runs` | `CODE PRESENT` | غير موجود | `V1.2` |
| `M39..M43` | Projects, Time, Work Orders, Manufacturing, Bookings | `/projects`, `/bookings` | غير موجود | غير موجود | `V1.2 / V2.0` |
| `M44` | Rentals & Lease-to-Own | `/rentals` | `CODE PRESENT` (`4` جداول) | غير موجود | `V1.2` |
| `M45..M46` | Approvals & Workflows | `/approvals`, `/workflows` | `CODE PRESENT` (`approval_requests`) | `CODE PRESENT` (`approval_instances` في `0004`) | `V1.2 / V2.0` |
| `M47` | Branch Management (`Sites`) | `/sites` | `CODE PRESENT` (`branches`) | `CODE PRESENT` (`sites` في `0001`) | `V1.1` |
| `M48` | Roles & Permissions (`187` معتمد بـ `OD-2026-12-13-05`؛ `173` تاريخياً في `CON-04`) | `/roles`, `/permission-grants` | `CODE PRESENT` (محصّن في Batch 2) | `CODE PRESENT` (`CONF-06 = OWNER DECISION RATIFIED`؛ `176` قبل `Phase 2-B` → `187` في `Phase 2-B`) | `V1.0` |
| `M49..M50` | Attachments & Document Centre | `/attachments`, `/document-sequences` | `CODE PRESENT` | `CODE PRESENT` (`0002`, `0007`) | `V1.1` |
| `M51..M54` | Notifications, Reports, Integrations, API Management | `/reports/{id}` | جزئي (التقارير موجودة) | `v_trial_balance` (`0005`) | `V1.0..V2.0` |
| `M55..M56` | Audit & Compliance, Backup & Restore | `/audit-events`, `.mizanbak v3` | `CODE PRESENT` | `CODE PRESENT` (`audit_logs`, OpenAPI) | `V1.0` |
| `M57` | Offline Operations & Sync | `/sync/*` (`Cloud-Linked` فقط) | جزئي (`Fail-Closed` — `TD-06 OPEN`) | غير موجود | `V2.0` |
| `M58..M60` | PDF/CSV Export, A4 & 80mm Thermal Printing | طباعة وتصدير آمن | `CODE PRESENT` (`DEVICE = NOT VERIFIED`) | مخطط للويب في `Phase 2-H` *(التسمية التاريخية `Batch 8`)* | `V1.0 / V1.1` |
| `EXT-AI` | Server Gemini Governance (`CON-07`) | `/entities/{ae_id}/ai/*` | `ServerAiGateway` Fail-Closed (**`AUD-10 CLOSED`** في `Wave 1`) | `CODE PRESENT` (`ai.*` يُفتح في `Phase 2-B` ضمن `187` مع بقاء `503` وفق `CON-06/07`) | `V1.0` |
| `EXT-MON` | Local Wallets & Licensing (`CON-12`) | إعدادات محلية قابلة للتهيئة | `CODE PRESENT` (`MonetizationConfig`) | مخطط لاحقاً | `V1.1` |
| **`EXT-DEV`** | **Device Integration & User Media (`Batch 5`)** | `/profile/avatar`, `/entities/{ae_id}/logo`, `/media-assets/{asset_id}` | `CODE PRESENT` (`FinancialCalculator`, `MediaIdentityRepository`, `ContactPickerParser`, `Camera` — `DEVICE = NOT VERIFIED`) | `CODE PRESENT` (`0007`, `media-validator.ts`, OpenAPI) | `V1.0 / V1.1` |

---

## 5. سجل الديون التقنية المرقّمة (`TD-01..TD-07`)

تبقى حالة الديون التقنية المرجعية متسقة مع [`MIZAN_REFERENCE_CONFLICT_REGISTER.md`](../governance/MIZAN_REFERENCE_CONFLICT_REGISTER.md):
- **`TD-01` (`CON-10`):** **`CLOSED` في `Wave 1`** — عميل Android `Fail-Closed` + قفل `firestore.rules` ونجاح `5/5` اختبارات المحاكي (`AUD-08 CLOSED` في `Run 49174797018` على `MIZAN_COM-ERP`؛ لا نشر حي وفق `CON-06`).
- **`TD-02` (`CON-11`):** مغلق محلياً (`requestHash` إلزامي وعزل `Standalone`)؛ تكامل REST لعميل Android مجدول في **`Phase 2-E`** دون مساس بـ `TD-06`.
- **`TD-03` (`CON-07`):** **`CLOSED` في `Wave 1`** — أُزيل استدعاء Gemini المباشر وأُزيلت تبعية `libs.firebase.ai` من `app/build.gradle.kts` (`AUD-10 CLOSED` في `Run 49174797018` على `MIZAN_COM-ERP`).
- **`TD-04` (`CON-04`):** حُصّنت مستودعات Android في `Batch 2`؛ وفجوة `CONF-06 (PERM-SLICE)` أصبحت **`OWNER DECISION RATIFIED`** (`OD-2026-12-13-05`: من `176` قبل `Phase 2-B` إلى **`187`** معيارياً في **`Phase 2-B`** المقابلة تاريخياً لـ `Batch 6`).
- **`TD-05` (`CON-13`):** القوالب والضرائب الاختيارية منفّذة في `CompanyProvisioningRepository`؛ **`AUD-09` مفتوح (`OPEN`)** لتوحيد `minor_unit_scale` و`QTY_SCALE`.
- **`TD-06` (`CON-02`):** **`OPEN / UNDECIDED`** مع حفظ حد `OD-2026-12-13-02` المثبت (المسودات الأوفلاين غير مرحّلة).
- **`TD-07` (`CON-14`):** **`OPEN` (مجدول لـ `V2.0`)** — تشفير `SQLCipher` لقاعدة Room الحية دون كسر `Room v8`.

---

## 6. مصفوفة متطلبات الإثراء المستلهمة من التطبيقات المرجعية (`2.745` و`دفترة 2.4.5`)

> **ضابط الملكية الفكرية والأدلة:** الجدول التالي يوثّق **الأفكار والمتطلبات التشغيلية فقط** المستلهمة من الدراسات المحلية (`b0e98054.md`, `6b15300a.md`, `9474ab71`, `554a1367`, `71a9e525`) دون نسخ أي كود أو أصول أو تصميم واجهة، ودون اعتبار تحليل APK دليلاً تشغيلياً.

| المجال / الميزة المستلهمة | المصدر المرجعي | الهدف التشغيلي داخل `MIZAN ERP` | التوافق مع `ADR-023` | أولوية الإصدار | المنصة | الأثر على `Room v8` و`PostgreSQL` | قرار مالك مطلوب؟ |
|---|---|---|---|---|---|---|---|
| لوحة تحكم واختصارات يومية قابلة للتخصيص + دليل «تعلّم ميزان» | `2.745` (`§3.1`) + `دفترة` (`71a9e525`) | تسريع الوصول لعمليات التاجر اليومية وتبسيط الإعداد الأولي | متوافق 100% (طبقة UI فقط) | `V1.1` | Android + Web | صفر تغيير على `Room v8` أو PG | لا |
| تحسين دورة الفواتير وحالات المستند (`Draft → Approved → Posted → Reversed`) | `2.745` (`§3.2`) + `دفترة` | وضوح سير العمل ومنع تعديل المرحّل والربط بـ `document_state_events` | متوافق 100% (قيد مزدوج + `Append-Only`) | `V1.0 / V1.1` | Android + Web + Backend | `0004` موجود؛ `Room v8` ثابت | تأكيد `CONF-08` لتفاصيل التوثيق |
| المدفوعات المختلطة والدفعات الجزئية في الفاتورة وPOS | `2.745` (`§3.3`) | السداد بأكثر من وسيلة (نقدي + بنكي + آجل) مع توزيع آلي بـ `BIGINT` | متوافق بشرط سطور تخصيص ذرية (`invoice_payment_allocations`) | `V1.1` | Android + Web + Backend | لا تغيير على `Room v8` (`payment_allocations` موجود)؛ توسعة PG | لا |
| السندات متعددة الحسابات والتوزيعات | `2.745` (`§3.4`) | سند قبض/صرف واحد يوزّع على عدة حسابات أو أطراف بتوازن صارم | متوافق (`voucher_lines` + `postings` متوازنة) | `V1.1` | Android + Web + Backend | `voucher_lines` موجود في `Room v8`؛ ترحيل PG لاحق | لا |
| كشوف الحساب التفصيلية والرصيد الافتتاحي وتحليلات الأعمار (`AR/AP Aging`) | `2.745` (`§3.5`, `§3.9`) + `دفترة` | تقارير SQL حية دقيقة مع عزل المنشأة والعملات | متوافق (`security_invoker` views + `BIGINT`) | `V1.0` | Android + Web + Backend | صفر تغيير على `Room v8`؛ Views في PG | لا |
| الأصناف متعددة الوحدات والباركود وشرائح الأسعار | `2.745` (`§3.6`) | تسريع البيع والجرد مع ضبط `unit_scale` دون فواصل عائمة | متوافق بعد حسم `CONF-03 (AUD-09)` | `V1.1` | Android + Web + Backend | `item_barcodes` و`item_price_tiers` موجودة في `Room v8` | نعم (`CONF-03 / AUD-09`) |
| المخازن وحركة الأصناف والجرد الدوري | `2.745` (`§3.7`) | حراس المستودعات السبعة (`CON-05`) ومطابقة فروق الجرد مع GL | متوافق (مُثبّت كمعيار `CON-05`) | `V1.0` | Android + Web + Backend | `0003` موجود؛ `Room v8` ثابت | لا |
| الصرافة السريعة والتحويلات متعددة العملات مع `Append-Only` | `2.745` (`§3.8`) | تحويل عملات سريع بسعر صرف مثبت تاريخياً وحساب فروق الصرف | متوافق (`OD-2026-12-13-01` + `22` متجهاً محاسبياً) | `V1.0 / V1.1` | Android + Web + Backend | `0002` + `Room v8` ثابتان | لا |
| تصدير PDF / CSV المحمي من `Formula Injection` ومشاركة المستندات | `2.745` (`§3.10`, `§3.14`) | مشاركة الفواتير والكشوف بأمان دون صلاحيات تخزين عامة | متوافق (`Photo Picker` + `FileProvider` + CSV Guard) | `V1.0 / V1.1` | Android + Web | صفر تغيير على `Room v8` | لا |
| الطباعة الحرارية `80mm` وإدارة ملفات الطابعات | `2.745` (`§3.11`) | دعم طابعات الإيصالات `ESC/POS` بملفات تعريف محفوظة | متوافق (Android أصلي + Web عبر Print/Bridge) | `V1.1` | Android (موجود) + Web | `printer_profiles` موجود في `Room v8` | اختبار جهاز فعلي (`DEVICE VERIFIED`) |
| مؤشر حالة الاتصال والنسخ الاحتياطي المشفر والاستعادة المعزولة | `2.745` (`§3.12`) | شفافية `LOCAL_COMMITTED` مقابل `CLOUD_POSTED` + `.mizanbak v3` | متوافق (`CON-02`, `CON-11`, `OD-2026-12-13-02`) | `V1.0 / V2.0` | Android + Web | يتأثر بقرار `TD-06` و`TD-07 (SQLCipher)` | نعم (`CONF-01 / TD-06`) |
| الآلة الحاسبة المالية وهوية المستخدم وشعار المنشأة واستيراد جهات الاتصال | `Batch 5` + متطلبات المالك | أدوات مساعدة دقيقة وسريعة دون المساس بالدفتر أو صلاحيات Google Play | متوافق (`BigDecimal`, صفر `READ_CONTACTS`, `0007` RLS) | `V1.0 / V1.1` | Android + Web + Backend | `0007` موجود؛ `Room v8` ثابت | تأكيد `CONF-08 (OD-04)` + جهاز فعلي |
