# MIZAN ERP — تقرير المرحلة 0: الحماية المرجعية وتوثيق خط الأساس (`Baseline Protection`)

- **تاريخ التنفيذ:** `2026-12-11` (`UTC`)
- **نطاق الموافقة:** المرحلة 0 فقط (حماية وتوثيق دون تعديل أي ملف إنتاجي أو مرجعي).
- **ملف البصمات المعتمد:** `docs/baseline/BASELINE_SHA256.json`
  - **حجم الملف:** `59,571` بايت
  - **بصمة `SHA-256` لملف البصمات نفسه:** `7c3f67b4c021bc179ae52ffab8d73fe7aa3e89ba5b17b37b7a43d8b14aec82f0`

---

## 1. ملخص الفحص وعدد الملفات المشمولة والاستثناءات

| البند | القيمة المثبتة |
|---|---|
| **الجذر المفحوص** | `/app/applet` |
| **إجمالي الملفات المفحوصة والمبصّمة بـ `SHA-256`** | **`206` ملف** |
| **إجمالي الحجم المفحوص** | **`5,325,077` بايت** (`~5.08 MiB`) |
| **ملفات تعذر فحصها أو قراءتها (`Unreadable`)** | **`0` ملف** |
| **توزيع الملفات حسب النطاق** | `app/`: **165** · `(root)`: **13** · `.aistudio/`: **18** · `public/`: **6** · `gradle/`: **3** · `docs/unified_spec/`: **1** |
| **البصمة الشجرية المجمّعة لمجلد التطبيق (`appTreeSha256`)** | `7bae8301f2f98ce3ea9e2bda70477849fb2c3a45b4ee44061b31fec39e377fad` |
| **البصمة الشجرية المجمّعة لكامل خط الأساس (`fullBaselineTreeSha256`)** | `5d6d9033fef37c701295ca6121bca03a3bd5301059688e17869e9913ef8ebe7e` |

### الاستثناءات الموثقة صراحةً (مجلدات لم تُدرج في التبصيم وأسبابها)

| المسار المستثنى | سبب الاستثناء |
|---|---|
| `.gradle` | كاش بناء Gradle المولّد تلقائياً |
| `.kotlin` | كاش ترجمة Kotlin المولّد تلقائياً |
| `.build-outputs` | مخرجات بناء مؤقتة للحاوية |
| `app/build` | مخرجات ترجمة وبناء Android المؤقتة (ليست ملفات مصدرية) |
| `docs/baseline` | مجلد مخرجات المرحلة 0 نفسه (لمنع التبصيم الدائري لملف البصمات في ذاته) |

---

## 2. توثيق حالة المشروع قبل أي تعديل (`Pre-Modification Snapshot`)

### 2.1 هوية التطبيق وإعدادات البناء (`app/build.gradle.kts`)
- **`applicationId`:** `com.aistudio.mizanerp.qvrkzm`
- **`versionName`:** `3.3.0` (`versionCode = 1`)
- **`compileSdk` / `targetSdk` / `minSdk`:** `36` / `36` / `26`
- **بصمة `app/build.gradle.kts`:** `293db63ef96c41b8a4fba70b1c9ec79d1870c6f15d8b013615d60424c16176e7`

### 2.2 حالة قاعدة بيانات `Room` ومخططاتها ومشغّلاتها
- **إصدار قاعدة البيانات (`MizanDatabase`):** `version = 8`
- **بصمة هوية مخطط `Room` (`8.json identityHash`):** `a1d6dc6388c58bf16c170de1c4e3c6c3`
- **المخططات المصدرة المتوفرة:**
  - `6.json` (`197,566` بايت) — `SHA-256: ca0079178ebdb9558aeb64a60f5958d296ece24c90e2ea5ffa3815a07351addc`
  - `7.json` (`205,190` بايت) — `SHA-256: eb4e2578e22ed9ccb8db13a1f6f26fb641206346d4d08d4ba481294ef5203b74`
  - `8.json` (`208,537` بايت) — `SHA-256: c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d`
- **المخططات التاريخية غير الموجودة على القرص:** `1.json`, `2.json`, `3.json`, `4.json`, `5.json`.
- **عدد الجداول الفعلية (`63` جدولاً في `8.json`):**
  `companies`, `currencies`, `exchange_rates`, `fiscal_periods`, `ledger_accounts`, `entry_counters`, `journal_entries`, `postings`, `audit_logs`, `journal_drafts`, `journal_draft_lines`, `posting_maps`, `period_close_logs`, `fx_revaluation_runs`, `tax_rates`, `parties`, `warehouses`, `inventory_items`, `warehouse_stock`, `fifo_layers`, `stock_movements`, `invoices`, `invoice_lines`, `treasury_accounts`, `vouchers`, `bank_reconciliations`, `fixed_assets`, `depreciation_runs`, `cash_sessions`, `trade_orders`, `trade_order_lines`, `credit_debit_notes`, `units_of_measure`, `employees`, `payroll_runs`, `payroll_lines`, `expense_claims`, `local_users`, `approval_requests`, `backup_records`, `local_accounts`, `branches`, `recurring_invoice_templates`, `installment_plans`, `installment_items`, `workspace_invites`, `rental_assets`, `rental_contracts`, `rental_installments`, `rental_maintenance_logs`, `quota_usage_counters`, `local_license_state`, `pending_feedback_queue`, `document_counters`, `payment_allocations`, `voucher_lines`, `item_barcodes`, `item_price_tiers`, `stock_count_sessions`, `stock_count_lines`, `printer_profiles`, `document_attachments`, `sync_outbox`.
- **عدد مشغّلات `SQLite` الفعلية (`13` مشغّلاً في `MizanDatabase.kt`):**
  1. `trg_journal_entries_no_update`
  2. `trg_journal_entries_no_delete`
  3. `trg_postings_no_update`
  4. `trg_postings_no_delete`
  5. `trg_postings_non_zero`
  6. `trg_audit_logs_no_update`
  7. `trg_audit_logs_no_delete`
  8. `trg_currencies_lock_scale_after_posting`
  9. `trg_currencies_lock_is_base_after_any_posting`
  10. `trg_companies_lock_base_currency_after_posting`
  11. `trg_ledger_accounts_lock_after_posting`
  12. `trg_fiscal_periods_no_shrink_with_entries`
  13. `trg_fiscal_periods_no_unlock_locked`

### 2.3 حالة الاختبارات الموثقة من آخر مخرجات XML على القرص (`app/build/test-results/testDebugUnitTest/`)
- **عدد ملفات اختبار الوحدة (`app/src/test/`):** `9` ملفات (`62` اختبار وحدة JVM ناجح، `0` فشل، `0` أخطاء، `0` متجاوز — بتاريخ `2026-12-11T20:30:39Z..45Z`):
  - `AiFeaturesTest` (3) · `MegaSprint1CommercialInventoryTest` (9) · `MegaSprint2PrintExportImportAttachmentsTest` (5) · `MegaSprint3SyncExchangeReviewTest` (5) · `MizanEnterpriseTest` (8) · `MizanV3ReleaseTest` (8) · `MoneyEngineTest` (9) · `Phase1ClosureVerificationTest` (11) · `Phase1SecurityHardeningTest` (4).
- **الاختبارات غير الموجودة / غير المشغّلة حالياً (`NOT VERIFIED`):**
  - `0` اختبارات `Robolectric / SQLite / Room` (مكتبة `Robolectric` غير مضافة بعد).
  - `0` اختبارات `ThermalPrinterRepository` لعزل فشل الطباعة.
  - `firestore.test.js` (`13` اختباراً — `SHA-256: 555347c8d84d881c1d6c4fa85e5db666d69b3f9e7c2838b9f38279728133da3b`) لم تُشغّل.

### 2.4 بصمات الملفات الحرجة (مقتطف مرجعي من `BASELINE_SHA256.json`)

| المسار | الحجم (بايت) | آخر تعديل (`UTC`) | بصمة `SHA-256` |
|---|---:|---|---|
| `app/src/main/java/com/example/data/local/MizanDatabase.kt` | 45,857 | `2026-12-11T20:09:29.549Z` | `a474254639fd5792aa24c581696067bfd3ebdd27eac36278432c3367143a26e6` |
| `app/src/main/AndroidManifest.xml` | 2,586 | `2026-12-11T20:19:07.566Z` | `6c52c86fe7b3bc7a04b6b551fef59ce80ac67dc27c70b08f979522266849ce2a` |
| `firestore.rules` | 25,936 | `2026-12-11T16:55:25.693Z` | `6702d3aee7836c08fcdc28b38eb3bc7af029ab2f06d9514369a96781317e02de` |
| `firebase-blueprint.json` | 14,454 | `2026-12-11T16:55:25.725Z` | `b2323ded17e4e728d67377ffb9e54409a0ba7ce65d0779226f1e2f2bd5cbabac` |
| `debug.keystore` | 2,650 | `2026-12-11T16:55:30.356Z` | `472339aa118f896d8a8d455650f03801b7375ca5689200a770138cd649cd85e4` |
| `metadata.json` | 326 | `2026-12-11T16:55:25.845Z` | `815bbfcceb052c7606399fde998d456b28bb29e466ef57aa17df8a62a0b40571` |
| `settings.gradle.kts` | 529 | `2026-12-11T16:55:25.753Z` | `0cce2983c7aef9e1dce2db42602a5fa3e492634023d0555b8c87197e1378674f` |

---

## 3. إثبات عدم تعديل أي ملف داخل التطبيق أثناء المرحلة 0

- تم تنفيذ جولة إعادة تحقق آلية مستقلة بعد كتابة `docs/baseline/BASELINE_SHA256.json`:
  - **الملفات المُتحقّق منها:** `206 / 206`
  - **المطابقات التامة (البصمة + الحجم):** `206 / 206`
  - **التعارضات (`Mismatches`):** `0`
  - **الملفات المفقودة (`Missing`):** `0`
- **أحدث طابع تعديل لأي ملف داخل `app/` (`appMaxMtimeUtc`):** `2026-12-11T20:29:34.932Z` (قبل بدء المرحلة 0 بنحو ساعتين)، ما يثبت قطعياً أن **أي ملف داخل `app/` لم يُلمس أو يُعدَّل أو يُحذف أو يُنقل**.
- **الكتابات الوحيدة في المرحلة 0:** إنشاء ملفين فقط داخل مجلد التوثيق المستقل `docs/baseline/` (`BASELINE_SHA256.json` و`PHASE0_BASELINE_REPORT.md`).
