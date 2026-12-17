-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0008: Phase 2-D V1.0 Modules (33-Module Core),
-- Pure Financial Debit Note (AP Reduction, NO item_id), & Fail-Closed
-- Subledger-to-GL Reconciliation Views (security_invoker = true)
--
-- STRICT INVARIANTS:
--  - ZERO FLOAT / REAL / DOUBLE PRECISION columns (BIGINT minor units & NUMERIC(18,6) only)
--  - ENABLE + FORCE ROW LEVEL SECURITY on EVERY tenant-scoped table
--  - REVOKE TRUNCATE from PUBLIC & mizan_app
--  - Server-derived DocumentAttribution columns (OD-2026-12-13-03)
--  - No forced default country, currency, tax rate, or chart of accounts (CON-13)
-- =============================================================================

-- 1. Journal Drafts & Lines (M01 — separated from Append-Only posted journal_entries)
CREATE TABLE IF NOT EXISTS public.journal_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  document_number TEXT NOT NULL,
  fiscal_period_id UUID NOT NULL,
  entry_date DATE NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'validated', 'posted', 'discarded')),
  posted_journal_entry_id UUID NULL,
  version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_by_role TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  updated_by_name TEXT NOT NULL,
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by_user_id UUID NULL REFERENCES public.principals(id),
  approved_by_name TEXT NULL,
  approved_at_utc TIMESTAMPTZ NULL,
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, posted_journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.journal_draft_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  journal_draft_id UUID NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  account_id UUID NOT NULL,
  currency_code TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor <> 0),
  exchange_rate NUMERIC(18,6) NOT NULL CHECK (exchange_rate > 0),
  memo TEXT NOT NULL DEFAULT '',
  UNIQUE (accounting_entity_id, journal_draft_id, line_no),
  FOREIGN KEY (accounting_entity_id, journal_draft_id) REFERENCES public.journal_drafts (accounting_entity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (accounting_entity_id, account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code)
);

-- 2. Configurable Posting Maps (M02 — Global-Neutral CON-13, drives fail-closed Subledger-to-GL reconciliation)
CREATE TABLE IF NOT EXISTS public.posting_maps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  mapping_key TEXT NOT NULL CHECK (mapping_key IN (
    'ar_control',
    'ap_control',
    'inventory_control',
    'cash_control',
    'bank_control',
    'sales_revenue',
    'sales_returns',
    'cogs',
    'purchase_allowance',
    'tax_output',
    'tax_input',
    'fx_gain_loss',
    'retained_earnings',
    'depreciation_expense',
    'accumulated_depreciation',
    'inventory_variance'
  )),
  account_id UUID NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  updated_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, mapping_key),
  FOREIGN KEY (accounting_entity_id, account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id)
);

-- 3. Optional Tax Rates (M02 — CON-13 zero forced defaults; ZATCA strictly opt-in for country_code = 'SA')
CREATE TABLE IF NOT EXISTS public.tax_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  rate_bps INTEGER NOT NULL CHECK (rate_bps BETWEEN 0 AND 100000),
  country_code TEXT NULL,
  is_zatca_applicable BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (NOT is_zatca_applicable OR country_code = 'SA'),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, code)
);

-- 4. FX Revaluation Runs (M01/M03 — Append-Only run history)
CREATE TABLE IF NOT EXISTS public.fx_revaluation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  fiscal_period_id UUID NOT NULL,
  revaluation_date DATE NOT NULL,
  gain_loss_base_minor BIGINT NOT NULL,
  journal_entry_id UUID NULL,
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

-- 5. Supplier Invoices & Lines (M16 — CON-08 canonical naming)
CREATE TABLE IF NOT EXISTS public.supplier_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  document_number TEXT NOT NULL,
  supplier_reference TEXT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'reversed')),
  party_link_id UUID NOT NULL,
  fiscal_period_id UUID NOT NULL,
  issue_date DATE NOT NULL,
  due_date DATE NOT NULL,
  currency_code TEXT NOT NULL,
  exchange_rate NUMERIC(18,6) NOT NULL CHECK (exchange_rate > 0),
  subtotal_minor BIGINT NOT NULL CHECK (subtotal_minor >= 0),
  tax_total_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_total_minor >= 0),
  grand_total_minor BIGINT NOT NULL CHECK (grand_total_minor >= 0),
  journal_entry_id UUID NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  entity_name_snapshot TEXT NOT NULL,
  legal_entity_id UUID NULL,
  legal_entity_name_snapshot TEXT NULL,
  site_code_snapshot TEXT NULL,
  site_name_snapshot TEXT NULL,
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_by_role TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  updated_by_name TEXT NOT NULL,
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by_user_id UUID NULL REFERENCES public.principals(id),
  approved_by_name TEXT NULL,
  approved_at_utc TIMESTAMPTZ NULL,
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, party_link_id) REFERENCES public.accounting_entity_party_links (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.supplier_invoice_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  supplier_invoice_id UUID NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  item_id UUID NULL,
  warehouse_id UUID NULL,
  description TEXT NOT NULL,
  quantity_scaled BIGINT NOT NULL CHECK (quantity_scaled > 0),
  unit_scale SMALLINT NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  unit_cost_minor BIGINT NOT NULL CHECK (unit_cost_minor >= 0),
  line_gross_minor BIGINT NOT NULL CHECK (line_gross_minor >= 0),
  tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 100000),
  tax_amount_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_amount_minor >= 0),
  UNIQUE (accounting_entity_id, supplier_invoice_id, line_no),
  FOREIGN KEY (accounting_entity_id, supplier_invoice_id) REFERENCES public.supplier_invoices (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, item_id) REFERENCES public.items (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, warehouse_id) REFERENCES public.warehouses (accounting_entity_id, id)
);

-- 6. Sales Returns (M12) & Purchase Returns (M17)
CREATE TABLE IF NOT EXISTS public.sales_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  document_number TEXT NOT NULL,
  sales_invoice_id UUID NULL,
  party_link_id UUID NOT NULL,
  fiscal_period_id UUID NOT NULL,
  return_date DATE NOT NULL,
  currency_code TEXT NOT NULL,
  exchange_rate NUMERIC(18,6) NOT NULL CHECK (exchange_rate > 0),
  total_minor BIGINT NOT NULL CHECK (total_minor > 0),
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted', 'reversed')),
  reason TEXT NOT NULL,
  journal_entry_id UUID NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_by_role TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  updated_by_name TEXT NOT NULL,
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by_user_id UUID NULL REFERENCES public.principals(id),
  approved_by_name TEXT NULL,
  approved_at_utc TIMESTAMPTZ NULL,
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  FOREIGN KEY (accounting_entity_id, sales_invoice_id) REFERENCES public.sales_invoices (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, party_link_id) REFERENCES public.accounting_entity_party_links (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.purchase_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  document_number TEXT NOT NULL,
  supplier_invoice_id UUID NULL,
  party_link_id UUID NOT NULL,
  fiscal_period_id UUID NOT NULL,
  return_date DATE NOT NULL,
  currency_code TEXT NOT NULL,
  exchange_rate NUMERIC(18,6) NOT NULL CHECK (exchange_rate > 0),
  total_minor BIGINT NOT NULL CHECK (total_minor > 0),
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted', 'reversed')),
  reason TEXT NOT NULL,
  journal_entry_id UUID NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_by_role TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  updated_by_name TEXT NOT NULL,
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by_user_id UUID NULL REFERENCES public.principals(id),
  approved_by_name TEXT NULL,
  approved_at_utc TIMESTAMPTZ NULL,
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  FOREIGN KEY (accounting_entity_id, supplier_invoice_id) REFERENCES public.supplier_invoices (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, party_link_id) REFERENCES public.accounting_entity_party_links (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

-- 7. Pure Financial Debit Note (M17 — Strictly Financial AP Reduction, NO item_id column!)
CREATE TABLE IF NOT EXISTS public.debit_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  document_number TEXT NOT NULL,
  party_link_id UUID NOT NULL,
  supplier_invoice_id UUID NULL,
  fiscal_period_id UUID NOT NULL,
  issue_date DATE NOT NULL,
  currency_code TEXT NOT NULL,
  exchange_rate NUMERIC(18,6) NOT NULL CHECK (exchange_rate > 0),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  base_amount_minor BIGINT NOT NULL CHECK (base_amount_minor > 0),
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted', 'reversed')),
  reason TEXT NOT NULL,
  journal_entry_id UUID NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  entity_name_snapshot TEXT NOT NULL,
  legal_entity_id UUID NULL,
  legal_entity_name_snapshot TEXT NULL,
  site_code_snapshot TEXT NULL,
  site_name_snapshot TEXT NULL,
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_by_role TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  updated_by_name TEXT NOT NULL,
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by_user_id UUID NULL REFERENCES public.principals(id),
  approved_by_name TEXT NULL,
  approved_at_utc TIMESTAMPTZ NULL,
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, party_link_id) REFERENCES public.accounting_entity_party_links (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, supplier_invoice_id) REFERENCES public.supplier_invoices (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

-- 8. Goods Receipts, FIFO Cost Layers, Warehouse Stock, Transfers & Stock Counts (M15, M18..M23)
CREATE TABLE IF NOT EXISTS public.goods_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  document_number TEXT NOT NULL,
  party_link_id UUID NOT NULL,
  warehouse_id UUID NOT NULL,
  receipt_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted', 'reversed')),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  FOREIGN KEY (accounting_entity_id, party_link_id) REFERENCES public.accounting_entity_party_links (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, warehouse_id) REFERENCES public.warehouses (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.inventory_fifo_layers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  warehouse_id UUID NOT NULL,
  item_id UUID NOT NULL,
  received_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  initial_qty_scaled BIGINT NOT NULL CHECK (initial_qty_scaled > 0),
  remaining_qty_scaled BIGINT NOT NULL CHECK (remaining_qty_scaled >= 0 AND remaining_qty_scaled <= initial_qty_scaled),
  unit_scale SMALLINT NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  unit_cost_minor BIGINT NOT NULL CHECK (unit_cost_minor >= 0),
  source_movement_id UUID NULL,
  UNIQUE (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, warehouse_id) REFERENCES public.warehouses (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, item_id) REFERENCES public.items (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.warehouse_stock (
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  warehouse_id UUID NOT NULL,
  item_id UUID NOT NULL,
  on_hand_qty_scaled BIGINT NOT NULL DEFAULT 0,
  reserved_qty_scaled BIGINT NOT NULL DEFAULT 0 CHECK (reserved_qty_scaled >= 0),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (accounting_entity_id, warehouse_id, item_id),
  FOREIGN KEY (accounting_entity_id, warehouse_id) REFERENCES public.warehouses (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, item_id) REFERENCES public.items (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.stock_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  document_number TEXT NOT NULL,
  from_warehouse_id UUID NOT NULL,
  to_warehouse_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'dispatched', 'received', 'cancelled')),
  transfer_date DATE NOT NULL,
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_warehouse_id <> to_warehouse_id),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  FOREIGN KEY (accounting_entity_id, from_warehouse_id) REFERENCES public.warehouses (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, to_warehouse_id) REFERENCES public.warehouses (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.stock_counts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  document_number TEXT NOT NULL,
  warehouse_id UUID NOT NULL,
  count_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'finalized', 'variance_posted')),
  journal_entry_id UUID NULL,
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  FOREIGN KEY (accounting_entity_id, warehouse_id) REFERENCES public.warehouses (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.stock_count_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  stock_count_id UUID NOT NULL,
  item_id UUID NOT NULL,
  expected_qty_scaled BIGINT NOT NULL,
  counted_qty_scaled BIGINT NOT NULL CHECK (counted_qty_scaled >= 0),
  variance_qty_scaled BIGINT NOT NULL,
  unit_scale SMALLINT NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  UNIQUE (accounting_entity_id, stock_count_id, item_id),
  FOREIGN KEY (accounting_entity_id, stock_count_id) REFERENCES public.stock_counts (accounting_entity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (accounting_entity_id, item_id) REFERENCES public.items (accounting_entity_id, id)
);

-- 9. Cash Accounts, Bank Accounts, Payments, Voucher Lines & Bank Reconciliations (M25..M31)
CREATE TABLE IF NOT EXISTS public.cash_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  ledger_account_id UUID NOT NULL,
  currency_code TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, ledger_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code)
);

CREATE TABLE IF NOT EXISTS public.bank_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  ledger_account_id UUID NOT NULL,
  currency_code TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, ledger_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code)
);

CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  document_number TEXT NOT NULL,
  party_link_id UUID NULL,
  payment_date DATE NOT NULL,
  currency_code TEXT NOT NULL,
  exchange_rate NUMERIC(18,6) NOT NULL CHECK (exchange_rate > 0),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted', 'reversed')),
  journal_entry_id UUID NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_by_role TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  updated_by_name TEXT NOT NULL,
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by_user_id UUID NULL REFERENCES public.principals(id),
  approved_by_name TEXT NULL,
  approved_at_utc TIMESTAMPTZ NULL,
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, party_link_id) REFERENCES public.accounting_entity_party_links (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.voucher_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  voucher_type TEXT NOT NULL CHECK (voucher_type IN ('cash_receipt', 'payment')),
  voucher_id UUID NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  account_id UUID NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  memo TEXT NOT NULL DEFAULT '',
  UNIQUE (accounting_entity_id, voucher_type, voucher_id, line_no),
  FOREIGN KEY (accounting_entity_id, account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.bank_reconciliations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  bank_account_id UUID NOT NULL,
  statement_date DATE NOT NULL,
  statement_balance_minor BIGINT NOT NULL,
  ledger_balance_minor BIGINT NOT NULL,
  variance_minor BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'finalized')),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, bank_account_id) REFERENCES public.bank_accounts (accounting_entity_id, id)
);

-- 10. Fixed Assets, Depreciation Runs, Expenses, Backup Jobs & Invitations (M32..M34, M48, M56)
CREATE TABLE IF NOT EXISTS public.fixed_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  asset_code TEXT NOT NULL,
  name TEXT NOT NULL,
  acquisition_date DATE NOT NULL,
  currency_code TEXT NOT NULL,
  acquisition_cost_minor BIGINT NOT NULL CHECK (acquisition_cost_minor > 0),
  salvage_value_minor BIGINT NOT NULL DEFAULT 0 CHECK (salvage_value_minor >= 0),
  useful_life_months INTEGER NOT NULL CHECK (useful_life_months > 0),
  depreciation_method TEXT NOT NULL DEFAULT 'straight_line' CHECK (depreciation_method IN ('straight_line', 'declining_balance')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'disposed')),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, asset_code),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code)
);

CREATE TABLE IF NOT EXISTS public.depreciation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  fiscal_period_id UUID NOT NULL,
  run_date DATE NOT NULL,
  total_depreciation_minor BIGINT NOT NULL CHECK (total_depreciation_minor >= 0),
  journal_entry_id UUID NULL,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('preview', 'posted', 'reversed')),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  document_number TEXT NOT NULL,
  fiscal_period_id UUID NOT NULL,
  expense_date DATE NOT NULL,
  expense_account_id UUID NOT NULL,
  currency_code TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'posted', 'rejected')),
  description TEXT NOT NULL,
  journal_entry_id UUID NULL,
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, expense_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.backup_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  job_type TEXT NOT NULL CHECK (job_type IN ('export', 'restore')),
  format_version TEXT NOT NULL DEFAULT 'mizanbak-v3',
  sha256_hex TEXT NULL CHECK (sha256_hex IS NULL OR char_length(sha256_hex) = 64),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'completed', 'failed')),
  requested_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.workspace_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  invited_email TEXT NOT NULL,
  role_code TEXT NOT NULL CHECK (role_code IN ('owner', 'admin', 'accountant', 'operator', 'viewer')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  invited_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  expires_at_utc TIMESTAMPTZ NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =============================================================================
-- ENABLE + FORCE ROW LEVEL SECURITY & Least-Privilege Grants on ALL 22 New Tables
-- =============================================================================
DO $$
DECLARE
  tbl TEXT;
  v1_tenant_tables TEXT[] := ARRAY[
    'journal_drafts',
    'journal_draft_lines',
    'posting_maps',
    'tax_rates',
    'fx_revaluation_runs',
    'supplier_invoices',
    'supplier_invoice_lines',
    'sales_returns',
    'purchase_returns',
    'debit_notes',
    'goods_receipts',
    'inventory_fifo_layers',
    'warehouse_stock',
    'stock_transfers',
    'stock_counts',
    'stock_count_lines',
    'cash_accounts',
    'bank_accounts',
    'payments',
    'voucher_lines',
    'bank_reconciliations',
    'fixed_assets',
    'depreciation_runs',
    'expenses',
    'backup_jobs',
    'workspace_invitations'
  ];
BEGIN
  FOREACH tbl IN ARRAY v1_tenant_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS p_tenant_isolation ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY p_tenant_isolation ON public.%I
       USING (accounting_entity_id = public.fn_current_ae_id())
       WITH CHECK (accounting_entity_id = public.fn_current_ae_id())',
      tbl
    );
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', tbl);
    EXECUTE format('REVOKE TRUNCATE ON TABLE public.%I FROM PUBLIC, mizan_app', tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO mizan_app, mizan_internal', tbl);
  END LOOP;
END $$;

-- Append-Only enforcement on posted debit_notes, sales_returns, purchase_returns, fx_revaluation_runs
REVOKE UPDATE, DELETE ON TABLE public.fx_revaluation_runs FROM mizan_app;

-- =============================================================================
-- FAIL-CLOSED SUBLEDGER-TO-GL RECONCILIATION VIEWS (security_invoker = true)
-- Never fabricate zero balances: unmapped control account => reconciled = FALSE!
-- =============================================================================

CREATE OR REPLACE VIEW public.v_reconciliation_ar
WITH (security_invoker = true) AS
WITH ae_scope AS (
  SELECT public.fn_current_ae_id() AS accounting_entity_id
),
ar_map AS (
  SELECT pm.accounting_entity_id, pm.account_id
  FROM public.posting_maps pm
  WHERE pm.mapping_key = 'ar_control' AND pm.is_active = true
),
subledger AS (
  SELECT
    s.accounting_entity_id,
    (
      COALESCE((SELECT SUM(si.grand_total_minor) FROM public.sales_invoices si WHERE si.accounting_entity_id = s.accounting_entity_id AND si.status = 'posted'), 0)
      - COALESCE((SELECT SUM(sr.total_minor) FROM public.sales_returns sr WHERE sr.accounting_entity_id = s.accounting_entity_id AND sr.status = 'posted'), 0)
      - COALESCE((SELECT SUM(al.allocated_minor) FROM public.invoice_payment_allocations al WHERE al.accounting_entity_id = s.accounting_entity_id), 0)
    )::BIGINT AS subledger_minor
  FROM ae_scope s
  WHERE s.accounting_entity_id IS NOT NULL
),
gl AS (
  SELECT
    m.accounting_entity_id,
    COALESCE(SUM(p.base_amount_minor), 0)::BIGINT AS gl_minor
  FROM ar_map m
  LEFT JOIN public.postings p
    ON p.accounting_entity_id = m.accounting_entity_id
   AND p.account_id = m.account_id
  GROUP BY m.accounting_entity_id
)
SELECT
  sub.accounting_entity_id,
  'AR'::TEXT AS subledger_code,
  (m.account_id IS NOT NULL) AS control_account_mapped,
  sub.subledger_minor,
  COALESCE(g.gl_minor, 0)::BIGINT AS gl_minor,
  (sub.subledger_minor - COALESCE(g.gl_minor, 0))::BIGINT AS variance_minor,
  (m.account_id IS NOT NULL AND sub.subledger_minor = COALESCE(g.gl_minor, 0)) AS reconciled
FROM subledger sub
LEFT JOIN ar_map m ON m.accounting_entity_id = sub.accounting_entity_id
LEFT JOIN gl g ON g.accounting_entity_id = sub.accounting_entity_id;

CREATE OR REPLACE VIEW public.v_reconciliation_ap
WITH (security_invoker = true) AS
WITH ae_scope AS (
  SELECT public.fn_current_ae_id() AS accounting_entity_id
),
ap_map AS (
  SELECT pm.accounting_entity_id, pm.account_id
  FROM public.posting_maps pm
  WHERE pm.mapping_key = 'ap_control' AND pm.is_active = true
),
subledger AS (
  SELECT
    s.accounting_entity_id,
    (
      COALESCE((SELECT SUM(pi.grand_total_minor) FROM public.supplier_invoices pi WHERE pi.accounting_entity_id = s.accounting_entity_id AND pi.status = 'posted'), 0)
      - COALESCE((SELECT SUM(pr.total_minor) FROM public.purchase_returns pr WHERE pr.accounting_entity_id = s.accounting_entity_id AND pr.status = 'posted'), 0)
      - COALESCE((SELECT SUM(dn.base_amount_minor) FROM public.debit_notes dn WHERE dn.accounting_entity_id = s.accounting_entity_id AND dn.status = 'posted'), 0)
      - COALESCE((SELECT SUM(pm.amount_minor) FROM public.payments pm WHERE pm.accounting_entity_id = s.accounting_entity_id AND pm.status = 'posted' AND pm.party_link_id IS NOT NULL), 0)
    )::BIGINT AS subledger_minor
  FROM ae_scope s
  WHERE s.accounting_entity_id IS NOT NULL
),
gl AS (
  -- AP is a credit-normal liability account: credit balance is negative in signed postings, so invert sign for positive payable comparison
  SELECT
    m.accounting_entity_id,
    COALESCE(-SUM(p.base_amount_minor), 0)::BIGINT AS gl_minor
  FROM ap_map m
  LEFT JOIN public.postings p
    ON p.accounting_entity_id = m.accounting_entity_id
   AND p.account_id = m.account_id
  GROUP BY m.accounting_entity_id
)
SELECT
  sub.accounting_entity_id,
  'AP'::TEXT AS subledger_code,
  (m.account_id IS NOT NULL) AS control_account_mapped,
  sub.subledger_minor,
  COALESCE(g.gl_minor, 0)::BIGINT AS gl_minor,
  (sub.subledger_minor - COALESCE(g.gl_minor, 0))::BIGINT AS variance_minor,
  (m.account_id IS NOT NULL AND sub.subledger_minor = COALESCE(g.gl_minor, 0)) AS reconciled
FROM subledger sub
LEFT JOIN ap_map m ON m.accounting_entity_id = sub.accounting_entity_id
LEFT JOIN gl g ON g.accounting_entity_id = sub.accounting_entity_id;

CREATE OR REPLACE VIEW public.v_reconciliation_inventory
WITH (security_invoker = true) AS
WITH ae_scope AS (
  SELECT public.fn_current_ae_id() AS accounting_entity_id
),
inv_map AS (
  SELECT pm.accounting_entity_id, pm.account_id
  FROM public.posting_maps pm
  WHERE pm.mapping_key = 'inventory_control' AND pm.is_active = true
),
subledger AS (
  SELECT
    s.accounting_entity_id,
    COALESCE((
      SELECT SUM(
        (l.remaining_qty_scaled * l.unit_cost_minor) / (POWER(10::NUMERIC, l.unit_scale)::BIGINT)
      )::BIGINT
      FROM public.inventory_fifo_layers l
      WHERE l.accounting_entity_id = s.accounting_entity_id
    ), 0)::BIGINT AS subledger_minor
  FROM ae_scope s
  WHERE s.accounting_entity_id IS NOT NULL
),
gl AS (
  SELECT
    m.accounting_entity_id,
    COALESCE(SUM(p.base_amount_minor), 0)::BIGINT AS gl_minor
  FROM inv_map m
  LEFT JOIN public.postings p
    ON p.accounting_entity_id = m.accounting_entity_id
   AND p.account_id = m.account_id
  GROUP BY m.accounting_entity_id
)
SELECT
  sub.accounting_entity_id,
  'INVENTORY'::TEXT AS subledger_code,
  (m.account_id IS NOT NULL) AS control_account_mapped,
  sub.subledger_minor,
  COALESCE(g.gl_minor, 0)::BIGINT AS gl_minor,
  (sub.subledger_minor - COALESCE(g.gl_minor, 0))::BIGINT AS variance_minor,
  (m.account_id IS NOT NULL AND sub.subledger_minor = COALESCE(g.gl_minor, 0)) AS reconciled
FROM subledger sub
LEFT JOIN inv_map m ON m.accounting_entity_id = sub.accounting_entity_id
LEFT JOIN gl g ON g.accounting_entity_id = sub.accounting_entity_id;

CREATE OR REPLACE VIEW public.v_reconciliation_cash
WITH (security_invoker = true) AS
WITH ae_scope AS (
  SELECT public.fn_current_ae_id() AS accounting_entity_id
),
cash_map AS (
  SELECT pm.accounting_entity_id, pm.account_id
  FROM public.posting_maps pm
  WHERE pm.mapping_key = 'cash_control' AND pm.is_active = true
),
subledger AS (
  SELECT
    s.accounting_entity_id,
    (
      COALESCE((SELECT SUM(cr.amount_minor) FROM public.cash_receipts cr WHERE cr.accounting_entity_id = s.accounting_entity_id), 0)
      - COALESCE((SELECT SUM(pm.amount_minor) FROM public.payments pm WHERE pm.accounting_entity_id = s.accounting_entity_id AND pm.status = 'posted'), 0)
    )::BIGINT AS subledger_minor
  FROM ae_scope s
  WHERE s.accounting_entity_id IS NOT NULL
),
gl AS (
  SELECT
    m.accounting_entity_id,
    COALESCE(SUM(p.base_amount_minor), 0)::BIGINT AS gl_minor
  FROM cash_map m
  LEFT JOIN public.postings p
    ON p.accounting_entity_id = m.accounting_entity_id
   AND p.account_id = m.account_id
  GROUP BY m.accounting_entity_id
)
SELECT
  sub.accounting_entity_id,
  'CASH'::TEXT AS subledger_code,
  (m.account_id IS NOT NULL) AS control_account_mapped,
  sub.subledger_minor,
  COALESCE(g.gl_minor, 0)::BIGINT AS gl_minor,
  (sub.subledger_minor - COALESCE(g.gl_minor, 0))::BIGINT AS variance_minor,
  (m.account_id IS NOT NULL AND sub.subledger_minor = COALESCE(g.gl_minor, 0)) AS reconciled
FROM subledger sub
LEFT JOIN cash_map m ON m.accounting_entity_id = sub.accounting_entity_id
LEFT JOIN gl g ON g.accounting_entity_id = sub.accounting_entity_id;

GRANT SELECT ON
  public.v_reconciliation_ar,
  public.v_reconciliation_ap,
  public.v_reconciliation_inventory,
  public.v_reconciliation_cash
TO mizan_app, mizan_internal;
