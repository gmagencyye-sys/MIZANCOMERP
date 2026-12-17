-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0014: Batch 2 V1.0 P2P & Inventory Operational Cycle
--
-- Strictly Additive (0001..0013 remain 100% immutable).
-- Enforces:
--  - ZERO floating-point SQL types (BIGINT minor units & NUMERIC(18,6) only)
--  - ENABLE + FORCE ROW LEVEL SECURITY on EVERY new tenant-scoped table
--  - REVOKE DELETE, TRUNCATE on financial & child-line tables from PUBLIC, mizan_app, mizan_internal
--  - Pinned search_path (pg_catalog, pg_temp) on every privileged helper function
--  - DB-level Maker-Checker separation (remittance changes & stock count variance approval)
--  - DB-level normalized duplicate supplier invoice prevention
--  - DB-level return-linked debit note single-application guard
--  - Concurrency-safe FOR UPDATE / FOR SHARE locking on payable allocations & child lines
--  - Global-neutral tax recoverability (CON-13: defaults to false; zero hardcoded defaults)
-- =============================================================================

-- =============================================================================
-- SECTION 1: Configurable Posting Maps & Tax Recoverability (CON-13 Neutral)
-- =============================================================================

DO $$
DECLARE
  v_conname TEXT;
BEGIN
  FOR v_conname IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.posting_maps'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%mapping_key%'
  LOOP
    EXECUTE format('ALTER TABLE public.posting_maps DROP CONSTRAINT %I', v_conname);
  END LOOP;

  ALTER TABLE public.posting_maps
    ADD CONSTRAINT chk_posting_maps_mapping_key CHECK (mapping_key IN (
      'ar_control',
      'ap_control',
      'inventory_control',
      'grni_control',
      'cash_control',
      'bank_control',
      'sales_revenue',
      'sales_returns',
      'cogs',
      'purchase_allowance',
      'purchase_expense',
      'purchase_price_variance',
      'tax_output',
      'tax_input',
      'fx_gain_loss',
      'retained_earnings',
      'depreciation_expense',
      'accumulated_depreciation',
      'inventory_variance',
      'inventory_gain',
      'inventory_loss'
    ));
END $$;

ALTER TABLE public.tax_rates
  ADD COLUMN IF NOT EXISTS is_input_recoverable BOOLEAN NOT NULL DEFAULT false;

-- =============================================================================
-- SECTION 2: Suppliers (Unified Party Link Extensions + Remittance Maker-Checker)
-- =============================================================================

ALTER TABLE public.accounting_entity_party_links
  ADD COLUMN IF NOT EXISTS supplier_status TEXT NOT NULL DEFAULT 'active'
    CHECK (supplier_status IN ('active', 'suspended', 'on_hold', 'closed')),
  ADD COLUMN IF NOT EXISTS address_text TEXT NULL,
  ADD COLUMN IF NOT EXISTS remittance_bank_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS remittance_account_masked TEXT NULL,
  ADD COLUMN IF NOT EXISTS remittance_iban_protected TEXT NULL,
  ADD COLUMN IF NOT EXISTS remittance_beneficiary_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS duplicate_tax_review_flag BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS duplicate_tax_review_note TEXT NULL;

CREATE TABLE IF NOT EXISTS public.supplier_remittance_change_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  party_link_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  proposed_bank_name TEXT NULL,
  proposed_account_masked TEXT NULL,
  proposed_iban_protected TEXT NULL,
  proposed_beneficiary_name TEXT NULL,
  reason TEXT NOT NULL,
  requested_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  requested_by_name TEXT NOT NULL,
  requested_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by_user_id UUID NULL REFERENCES public.principals(id),
  reviewed_by_name TEXT NULL,
  reviewed_at_utc TIMESTAMPTZ NULL,
  review_note TEXT NULL,
  CHECK (reviewed_by_user_id IS NULL OR reviewed_by_user_id <> requested_by_user_id),
  UNIQUE (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, party_link_id)
    REFERENCES public.accounting_entity_party_links (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.p2p_matching_tolerances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  qty_tolerance_bps INTEGER NOT NULL CHECK (qty_tolerance_bps BETWEEN 0 AND 100000),
  price_tolerance_bps INTEGER NOT NULL CHECK (price_tolerance_bps BETWEEN 0 AND 100000),
  tax_tolerance_minor BIGINT NOT NULL CHECK (tax_tolerance_minor >= 0),
  require_maker_checker_above_minor BIGINT NOT NULL DEFAULT 0 CHECK (require_maker_checker_above_minor >= 0),
  block_payment_on_hold BOOLEAN NOT NULL DEFAULT true,
  allow_unallocated_supplier_advance BOOLEAN NOT NULL DEFAULT false,
  updated_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id)
);

-- =============================================================================
-- SECTION 3: Goods Receipts & Lines (Inspection, Quarantine, GRNI, Immutability)
-- =============================================================================

ALTER TABLE public.goods_receipts
  ADD COLUMN IF NOT EXISTS site_id UUID NULL,
  ADD COLUMN IF NOT EXISTS fiscal_period_id UUID NULL,
  ADD COLUMN IF NOT EXISTS currency_code TEXT NULL,
  ADD COLUMN IF NOT EXISTS exchange_rate NUMERIC(18,6) NOT NULL DEFAULT 1.000000 CHECK (exchange_rate > 0),
  ADD COLUMN IF NOT EXISTS external_po_reference TEXT NULL,
  ADD COLUMN IF NOT EXISTS warehouse_location_code TEXT NULL,
  ADD COLUMN IF NOT EXISTS workflow_status TEXT NOT NULL DEFAULT 'draft'
    CHECK (workflow_status IN ('draft', 'inspected', 'accepted', 'partially_accepted', 'rejected', 'posted', 'reversed')),
  ADD COLUMN IF NOT EXISTS notes TEXT NULL,
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS inspected_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS inspected_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS inspected_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS approved_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS approved_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS approved_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS journal_entry_id UUID NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS request_hash TEXT NULL,
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN IF NOT EXISTS created_xid8 XID8,
  ADD COLUMN IF NOT EXISTS entity_name_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS legal_entity_id UUID NULL,
  ADD COLUMN IF NOT EXISTS legal_entity_name_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS site_code_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS site_name_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS created_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS created_by_role TEXT NULL,
  ADD COLUMN IF NOT EXISTS updated_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS updated_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS uq_goods_receipts_ae_idem
  ON public.goods_receipts (accounting_entity_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_goods_receipts_site') THEN
    ALTER TABLE public.goods_receipts
      ADD CONSTRAINT fk_goods_receipts_site
      FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_goods_receipts_period') THEN
    ALTER TABLE public.goods_receipts
      ADD CONSTRAINT fk_goods_receipts_period
      FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_goods_receipts_currency') THEN
    ALTER TABLE public.goods_receipts
      ADD CONSTRAINT fk_goods_receipts_currency
      FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_goods_receipts_je') THEN
    ALTER TABLE public.goods_receipts
      ADD CONSTRAINT fk_goods_receipts_je
      FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id);
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_b_goods_receipts_stamp_created_xid8 ON public.goods_receipts;
CREATE TRIGGER trg_b_goods_receipts_stamp_created_xid8
BEFORE INSERT OR UPDATE ON public.goods_receipts
FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_created_xid8();

CREATE TABLE IF NOT EXISTS public.goods_receipt_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  goods_receipt_id UUID NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  item_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  unit_scale SMALLINT NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  received_qty_scaled BIGINT NOT NULL CHECK (received_qty_scaled > 0),
  accepted_qty_scaled BIGINT NOT NULL DEFAULT 0 CHECK (accepted_qty_scaled >= 0),
  rejected_qty_scaled BIGINT NOT NULL DEFAULT 0 CHECK (rejected_qty_scaled >= 0),
  quarantine_qty_scaled BIGINT NOT NULL DEFAULT 0 CHECK (quarantine_qty_scaled >= 0),
  unit_cost_minor BIGINT NOT NULL CHECK (unit_cost_minor >= 0),
  base_unit_cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (base_unit_cost_minor >= 0),
  accepted_value_base_minor BIGINT NOT NULL DEFAULT 0 CHECK (accepted_value_base_minor >= 0),
  rejection_reason TEXT NULL,
  stock_movement_id UUID NULL,
  fifo_layer_id UUID NULL,
  CHECK (accepted_qty_scaled + rejected_qty_scaled <= received_qty_scaled),
  CHECK (quarantine_qty_scaled = rejected_qty_scaled),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, goods_receipt_id, line_no),
  FOREIGN KEY (accounting_entity_id, goods_receipt_id) REFERENCES public.goods_receipts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, item_id) REFERENCES public.items (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, uom_id) REFERENCES public.units_of_measure (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, stock_movement_id) REFERENCES public.stock_movements (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fifo_layer_id) REFERENCES public.inventory_fifo_layers (accounting_entity_id, id)
);

-- =============================================================================
-- SECTION 4: Supplier Invoices Matching, Exceptions & Append-Only Disputes
-- =============================================================================

ALTER TABLE public.supplier_invoices
  ADD COLUMN IF NOT EXISTS supplier_invoice_date DATE NULL,
  ADD COLUMN IF NOT EXISTS supplier_reference_normalized TEXT NULL,
  ADD COLUMN IF NOT EXISTS workflow_status TEXT NOT NULL DEFAULT 'draft'
    CHECK (workflow_status IN ('draft', 'matched', 'exception', 'approved', 'posted', 'voided')),
  ADD COLUMN IF NOT EXISTS match_status TEXT NOT NULL DEFAULT 'unmatched'
    CHECK (match_status IN ('unmatched', 'matched', 'exception_pending_approval', 'exception_approved')),
  ADD COLUMN IF NOT EXISTS match_exceptions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS discount_minor BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  ADD COLUMN IF NOT EXISTS charges_minor BIGINT NOT NULL DEFAULT 0 CHECK (charges_minor >= 0),
  ADD COLUMN IF NOT EXISTS recoverable_tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (recoverable_tax_minor >= 0),
  ADD COLUMN IF NOT EXISTS non_recoverable_tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (non_recoverable_tax_minor >= 0),
  ADD COLUMN IF NOT EXISTS payment_terms_days INTEGER NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0),
  ADD COLUMN IF NOT EXISTS notes TEXT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_supplier_invoices_ae_supplier_ref_norm
  ON public.supplier_invoices (accounting_entity_id, party_link_id, supplier_reference_normalized)
  WHERE supplier_reference_normalized IS NOT NULL AND reversal_of_id IS NULL;

ALTER TABLE public.supplier_invoice_lines
  ADD COLUMN IF NOT EXISTS line_kind TEXT NOT NULL DEFAULT 'stock'
    CHECK (line_kind IN ('stock', 'service', 'expense', 'asset')),
  ADD COLUMN IF NOT EXISTS goods_receipt_line_id UUID NULL,
  ADD COLUMN IF NOT EXISTS expense_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS uom_id UUID NULL,
  ADD COLUMN IF NOT EXISTS discount_minor BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  ADD COLUMN IF NOT EXISTS charges_minor BIGINT NOT NULL DEFAULT 0 CHECK (charges_minor >= 0),
  ADD COLUMN IF NOT EXISTS tax_rate_id UUID NULL,
  ADD COLUMN IF NOT EXISTS is_tax_recoverable BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_supplier_invoice_lines_ae_id') THEN
    ALTER TABLE public.supplier_invoice_lines
      ADD CONSTRAINT uq_supplier_invoice_lines_ae_id UNIQUE (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_supplier_invoice_lines_gr_line') THEN
    ALTER TABLE public.supplier_invoice_lines
      ADD CONSTRAINT fk_supplier_invoice_lines_gr_line
      FOREIGN KEY (accounting_entity_id, goods_receipt_line_id) REFERENCES public.goods_receipt_lines (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_supplier_invoice_lines_expense_acc') THEN
    ALTER TABLE public.supplier_invoice_lines
      ADD CONSTRAINT fk_supplier_invoice_lines_expense_acc
      FOREIGN KEY (accounting_entity_id, expense_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_supplier_invoice_lines_uom') THEN
    ALTER TABLE public.supplier_invoice_lines
      ADD CONSTRAINT fk_supplier_invoice_lines_uom
      FOREIGN KEY (accounting_entity_id, uom_id) REFERENCES public.units_of_measure (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_supplier_invoice_lines_tax_rate') THEN
    ALTER TABLE public.supplier_invoice_lines
      ADD CONSTRAINT fk_supplier_invoice_lines_tax_rate
      FOREIGN KEY (accounting_entity_id, tax_rate_id) REFERENCES public.tax_rates (accounting_entity_id, id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.supplier_invoice_disputes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  supplier_invoice_id UUID NOT NULL,
  dispute_state TEXT NOT NULL CHECK (dispute_state IN ('disputed', 'resolved')),
  reason TEXT NOT NULL,
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, supplier_invoice_id) REFERENCES public.supplier_invoices (accounting_entity_id, id)
);

CREATE OR REPLACE FUNCTION public.fn_clear_draft_supplier_invoice_lines(
  p_ae_id UUID,
  p_supplier_invoice_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_ae UUID;
  v_status TEXT;
BEGIN
  v_ctx_ae := public.fn_current_ae_id();
  IF v_ctx_ae IS NULL OR v_ctx_ae <> p_ae_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: draft line clear requires active app.accounting_entity_id'
      USING ERRCODE = '42501';
  END IF;

  SELECT status INTO v_status
  FROM public.supplier_invoices
  WHERE accounting_entity_id = p_ae_id AND id = p_supplier_invoice_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: supplier_invoice % not found in entity', p_supplier_invoice_id
      USING ERRCODE = '23503';
  END IF;

  IF v_status <> 'draft' THEN
    RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: cannot clear lines on non-draft supplier_invoice % (status=%)', p_supplier_invoice_id, v_status
      USING ERRCODE = '23514';
  END IF;

  DELETE FROM public.supplier_invoice_lines
  WHERE accounting_entity_id = p_ae_id AND supplier_invoice_id = p_supplier_invoice_id;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_clear_draft_supplier_invoice_lines(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_clear_draft_supplier_invoice_lines(UUID, UUID) TO mizan_app, mizan_internal;

-- =============================================================================
-- SECTION 5: Purchase Returns & Supplier Debit Notes
-- =============================================================================

ALTER TABLE public.purchase_returns
  ADD COLUMN IF NOT EXISTS goods_receipt_id UUID NULL,
  ADD COLUMN IF NOT EXISTS workflow_status TEXT NOT NULL DEFAULT 'draft'
    CHECK (workflow_status IN ('draft', 'requested', 'approved', 'dispatched', 'received', 'posted', 'rejected', 'cancelled')),
  ADD COLUMN IF NOT EXISTS goods_condition TEXT NOT NULL DEFAULT 'defective',
  ADD COLUMN IF NOT EXISTS recoverable_tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (recoverable_tax_minor >= 0),
  ADD COLUMN IF NOT EXISTS non_recoverable_tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (non_recoverable_tax_minor >= 0),
  ADD COLUMN IF NOT EXISTS supplier_note_reference TEXT NULL,
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN IF NOT EXISTS created_xid8 XID8,
  ADD COLUMN IF NOT EXISTS entity_name_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS legal_entity_id UUID NULL,
  ADD COLUMN IF NOT EXISTS legal_entity_name_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS site_code_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS site_name_snapshot TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_purchase_returns_goods_receipt') THEN
    ALTER TABLE public.purchase_returns
      ADD CONSTRAINT fk_purchase_returns_goods_receipt
      FOREIGN KEY (accounting_entity_id, goods_receipt_id) REFERENCES public.goods_receipts (accounting_entity_id, id);
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_b_purchase_returns_stamp_created_xid8 ON public.purchase_returns;
CREATE TRIGGER trg_b_purchase_returns_stamp_created_xid8
BEFORE INSERT OR UPDATE ON public.purchase_returns
FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_created_xid8();

CREATE TABLE IF NOT EXISTS public.purchase_return_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  purchase_return_id UUID NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  goods_receipt_line_id UUID NULL,
  supplier_invoice_line_id UUID NULL,
  item_id UUID NOT NULL,
  warehouse_id UUID NOT NULL,
  quantity_scaled BIGINT NOT NULL CHECK (quantity_scaled > 0),
  unit_scale SMALLINT NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  unit_cost_minor BIGINT NOT NULL CHECK (unit_cost_minor >= 0),
  line_total_minor BIGINT NOT NULL CHECK (line_total_minor >= 0),
  tax_amount_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_amount_minor >= 0),
  is_tax_recoverable BOOLEAN NOT NULL DEFAULT false,
  stock_movement_id UUID NULL,
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, purchase_return_id, line_no),
  FOREIGN KEY (accounting_entity_id, purchase_return_id) REFERENCES public.purchase_returns (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, goods_receipt_line_id) REFERENCES public.goods_receipt_lines (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, supplier_invoice_line_id) REFERENCES public.supplier_invoice_lines (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, item_id) REFERENCES public.items (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, warehouse_id) REFERENCES public.warehouses (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, stock_movement_id) REFERENCES public.stock_movements (accounting_entity_id, id)
);

ALTER TABLE public.debit_notes
  ADD COLUMN IF NOT EXISTS goods_receipt_id UUID NULL,
  ADD COLUMN IF NOT EXISTS purchase_return_id UUID NULL,
  ADD COLUMN IF NOT EXISTS debit_note_kind TEXT NOT NULL DEFAULT 'financial'
    CHECK (debit_note_kind IN ('financial', 'return_linked', 'price_variance', 'tax_variance', 'qty_variance')),
  ADD COLUMN IF NOT EXISTS tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  ADD COLUMN IF NOT EXISTS is_tax_recoverable BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_debit_notes_goods_receipt') THEN
    ALTER TABLE public.debit_notes
      ADD CONSTRAINT fk_debit_notes_goods_receipt
      FOREIGN KEY (accounting_entity_id, goods_receipt_id) REFERENCES public.goods_receipts (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_debit_notes_purchase_return') THEN
    ALTER TABLE public.debit_notes
      ADD CONSTRAINT fk_debit_notes_purchase_return
      FOREIGN KEY (accounting_entity_id, purchase_return_id) REFERENCES public.purchase_returns (accounting_entity_id, id);
  END IF;
END $$;

-- Enforce single-application for return-linked Supplier Debit Notes (no double AP reduction)
CREATE UNIQUE INDEX IF NOT EXISTS uq_debit_notes_ae_purchase_return
  ON public.debit_notes (accounting_entity_id, purchase_return_id)
  WHERE purchase_return_id IS NOT NULL AND reversal_of_id IS NULL;

-- =============================================================================
-- SECTION 6: Supplier Payments & Concurrency-Safe Payable Allocations
-- =============================================================================

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS fiscal_period_id UUID NULL,
  ADD COLUMN IF NOT EXISTS cash_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS bank_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'cash'
    CHECK (payment_method IN ('cash', 'bank_transfer', 'cheque', 'card', 'other')),
  ADD COLUMN IF NOT EXISTS external_reference TEXT NULL,
  ADD COLUMN IF NOT EXISTS provider_confirmation_status TEXT NOT NULL DEFAULT 'not_applicable'
    CHECK (provider_confirmation_status IN ('not_applicable', 'pending_confirmation', 'confirmed', 'failed')),
  ADD COLUMN IF NOT EXISTS workflow_status TEXT NOT NULL DEFAULT 'draft'
    CHECK (workflow_status IN ('draft', 'submitted', 'approved', 'posted', 'voided')),
  ADD COLUMN IF NOT EXISTS notes TEXT NULL,
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN IF NOT EXISTS entity_name_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS legal_entity_id UUID NULL,
  ADD COLUMN IF NOT EXISTS legal_entity_name_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS site_code_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS site_name_snapshot TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_payments_fiscal_period') THEN
    ALTER TABLE public.payments
      ADD CONSTRAINT fk_payments_fiscal_period
      FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_payments_cash_account') THEN
    ALTER TABLE public.payments
      ADD CONSTRAINT fk_payments_cash_account
      FOREIGN KEY (accounting_entity_id, cash_account_id) REFERENCES public.cash_accounts (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_payments_bank_account') THEN
    ALTER TABLE public.payments
      ADD CONSTRAINT fk_payments_bank_account
      FOREIGN KEY (accounting_entity_id, bank_account_id) REFERENCES public.bank_accounts (accounting_entity_id, id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.supplier_payable_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  supplier_invoice_id UUID NOT NULL,
  payment_id UUID NOT NULL,
  allocated_minor BIGINT NOT NULL CHECK (allocated_minor > 0),
  base_allocated_minor BIGINT NOT NULL CHECK (base_allocated_minor > 0),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, supplier_invoice_id) REFERENCES public.supplier_invoices (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, payment_id) REFERENCES public.payments (accounting_entity_id, id)
);

DROP TRIGGER IF EXISTS trg_supplier_payable_allocations_append_only ON public.supplier_payable_allocations;
CREATE TRIGGER trg_supplier_payable_allocations_append_only
BEFORE UPDATE OR DELETE ON public.supplier_payable_allocations
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_append_only();

DROP TRIGGER IF EXISTS trg_supplier_payable_allocations_no_truncate ON public.supplier_payable_allocations;
CREATE TRIGGER trg_supplier_payable_allocations_no_truncate
BEFORE TRUNCATE ON public.supplier_payable_allocations
FOR EACH STATEMENT EXECUTE FUNCTION public.fn_enforce_append_only();

-- Atomic, concurrency-safe payable allocation (serializes concurrent connections via FOR UPDATE)
CREATE OR REPLACE FUNCTION public.fn_apply_supplier_payable_allocation(
  p_ae_id UUID,
  p_supplier_invoice_id UUID,
  p_payment_id UUID,
  p_allocated_minor BIGINT,
  p_actor_user_id UUID
)
RETURNS TABLE (
  allocation_id UUID,
  base_allocated_minor BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_ae UUID;
  v_inv RECORD;
  v_pay RECORD;
  v_base_scale SMALLINT;
  v_txn_scale SMALLINT;
  v_pay_allocated BIGINT;
  v_inv_returned BIGINT;
  v_inv_debit_notes BIGINT;
  v_inv_allocated BIGINT;
  v_inv_outstanding BIGINT;
  v_base_alloc BIGINT;
  v_alloc_id UUID;
BEGIN
  v_ctx_ae := public.fn_current_ae_id();
  IF v_ctx_ae IS NULL OR v_ctx_ae <> p_ae_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: payable allocation requires matching app.accounting_entity_id'
      USING ERRCODE = '42501';
  END IF;

  IF p_allocated_minor IS NULL OR p_allocated_minor <= 0 THEN
    RAISE EXCEPTION 'INVALID_ALLOCATION_AMOUNT: allocated_minor must be > 0'
      USING ERRCODE = '23514';
  END IF;

  -- Canonical lock order: supplier_invoices -> payments (deadlock-free serialization)
  SELECT id, status, party_link_id, currency_code, grand_total_minor, reversal_of_id
  INTO v_inv
  FROM public.supplier_invoices
  WHERE accounting_entity_id = p_ae_id AND id = p_supplier_invoice_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: supplier_invoice % not found in entity', p_supplier_invoice_id
      USING ERRCODE = '23503';
  END IF;

  IF v_inv.status <> 'posted' OR v_inv.reversal_of_id IS NOT NULL THEN
    RAISE EXCEPTION 'ALLOCATION_REQUIRES_POSTED_SUPPLIER_INVOICE: supplier_invoice % is not an allocatable posted invoice', p_supplier_invoice_id
      USING ERRCODE = '23514';
  END IF;

  SELECT id, status, party_link_id, currency_code, exchange_rate, amount_minor, reversal_of_id
  INTO v_pay
  FROM public.payments
  WHERE accounting_entity_id = p_ae_id AND id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: payment % not found in entity', p_payment_id
      USING ERRCODE = '23503';
  END IF;

  IF v_pay.status <> 'posted' OR v_pay.reversal_of_id IS NOT NULL THEN
    RAISE EXCEPTION 'ALLOCATION_REQUIRES_POSTED_PAYMENT: payment % is not an allocatable posted payment', p_payment_id
      USING ERRCODE = '23514';
  END IF;

  IF v_inv.currency_code <> v_pay.currency_code THEN
    RAISE EXCEPTION 'PAYABLE_ALLOCATION_CURRENCY_MISMATCH: invoice currency % does not match payment currency %',
      v_inv.currency_code, v_pay.currency_code
      USING ERRCODE = '23514';
  END IF;

  IF v_pay.party_link_id IS NULL OR v_inv.party_link_id <> v_pay.party_link_id THEN
    RAISE EXCEPTION 'PAYABLE_ALLOCATION_PARTY_MISMATCH: supplier invoice party does not match payment supplier'
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(SUM(spa.allocated_minor), 0)::BIGINT
  INTO v_pay_allocated
  FROM public.supplier_payable_allocations spa
  WHERE spa.accounting_entity_id = p_ae_id
    AND spa.payment_id = p_payment_id;

  IF (v_pay_allocated + p_allocated_minor) > v_pay.amount_minor THEN
    RAISE EXCEPTION 'PAYMENT_OVER_ALLOCATION: payment % remaining=% requested=%',
      p_payment_id, (v_pay.amount_minor - v_pay_allocated), p_allocated_minor
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(SUM(
    CASE WHEN pr.reversal_of_id IS NULL THEN pr.total_minor ELSE -pr.total_minor END
  ), 0)::BIGINT
  INTO v_inv_returned
  FROM public.purchase_returns pr
  WHERE pr.accounting_entity_id = p_ae_id
    AND pr.supplier_invoice_id = p_supplier_invoice_id
    AND pr.status = 'posted';

  SELECT COALESCE(SUM(
    CASE WHEN dn.reversal_of_id IS NULL THEN dn.amount_minor ELSE -dn.amount_minor END
  ), 0)::BIGINT
  INTO v_inv_debit_notes
  FROM public.debit_notes dn
  WHERE dn.accounting_entity_id = p_ae_id
    AND dn.supplier_invoice_id = p_supplier_invoice_id
    AND dn.status = 'posted';

  SELECT COALESCE(SUM(spa.allocated_minor), 0)::BIGINT
  INTO v_inv_allocated
  FROM public.supplier_payable_allocations spa
  WHERE spa.accounting_entity_id = p_ae_id
    AND spa.supplier_invoice_id = p_supplier_invoice_id;

  v_inv_outstanding := v_inv.grand_total_minor - v_inv_returned - v_inv_debit_notes - v_inv_allocated;
  IF p_allocated_minor > v_inv_outstanding THEN
    RAISE EXCEPTION 'SUPPLIER_INVOICE_OVER_ALLOCATION: supplier_invoice % outstanding=% requested=%',
      p_supplier_invoice_id, v_inv_outstanding, p_allocated_minor
      USING ERRCODE = '23514';
  END IF;

  SELECT minor_unit_scale INTO v_base_scale
  FROM public.currencies
  WHERE accounting_entity_id = p_ae_id AND is_base = true
  LIMIT 1;

  SELECT minor_unit_scale INTO v_txn_scale
  FROM public.currencies
  WHERE accounting_entity_id = p_ae_id AND code = v_pay.currency_code
  LIMIT 1;

  IF v_base_scale IS NULL OR v_txn_scale IS NULL THEN
    RAISE EXCEPTION 'CURRENCY_SCALE_UNCONFIGURED: base or transaction currency scale missing for entity %', p_ae_id
      USING ERRCODE = '23514';
  END IF;

  v_base_alloc := public.fn_convert_minor_to_base_numeric(
    p_allocated_minor,
    v_pay.exchange_rate,
    v_txn_scale,
    v_base_scale
  );

  INSERT INTO public.supplier_payable_allocations (
    accounting_entity_id,
    supplier_invoice_id,
    payment_id,
    allocated_minor,
    base_allocated_minor,
    created_by_user_id
  )
  VALUES (
    p_ae_id,
    p_supplier_invoice_id,
    p_payment_id,
    p_allocated_minor,
    v_base_alloc,
    p_actor_user_id
  )
  RETURNING id, public.supplier_payable_allocations.base_allocated_minor
  INTO v_alloc_id, v_base_alloc;

  RETURN QUERY SELECT v_alloc_id, v_base_alloc;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_apply_supplier_payable_allocation(UUID, UUID, UUID, BIGINT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_apply_supplier_payable_allocation(UUID, UUID, UUID, BIGINT, UUID) TO mizan_app, mizan_internal;

-- =============================================================================
-- SECTION 7: Stock Transfers & Transfer Lines (Value-Conserving Multi-Warehouse)
-- =============================================================================

ALTER TABLE public.stock_transfers
  ADD COLUMN IF NOT EXISTS workflow_status TEXT NOT NULL DEFAULT 'draft'
    CHECK (workflow_status IN ('draft', 'approved', 'reserved', 'in_transit', 'partially_received', 'received', 'closed', 'cancelled')),
  ADD COLUMN IF NOT EXISTS in_transit_location_code TEXT NULL,
  ADD COLUMN IF NOT EXISTS notes TEXT NULL,
  ADD COLUMN IF NOT EXISTS discrepancy_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS approved_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS approved_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS approved_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS dispatched_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS dispatched_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS dispatched_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS received_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS received_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS received_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS discrepancy_approved_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS discrepancy_approved_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS request_hash TEXT NULL,
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0);

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_transfers_ae_idem
  ON public.stock_transfers (accounting_entity_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.stock_transfer_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  stock_transfer_id UUID NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  item_id UUID NOT NULL,
  uom_id UUID NOT NULL,
  unit_scale SMALLINT NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  requested_qty_scaled BIGINT NOT NULL CHECK (requested_qty_scaled > 0),
  dispatched_qty_scaled BIGINT NOT NULL DEFAULT 0 CHECK (dispatched_qty_scaled >= 0),
  received_qty_scaled BIGINT NOT NULL DEFAULT 0 CHECK (received_qty_scaled >= 0),
  discrepancy_qty_scaled BIGINT NOT NULL DEFAULT 0 CHECK (discrepancy_qty_scaled >= 0),
  total_dispatched_cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (total_dispatched_cost_minor >= 0),
  total_received_cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (total_received_cost_minor >= 0),
  dispatched_cost_layers_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  discrepancy_reason TEXT NULL,
  CHECK (dispatched_qty_scaled <= requested_qty_scaled),
  CHECK (received_qty_scaled + discrepancy_qty_scaled <= dispatched_qty_scaled),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, stock_transfer_id, line_no),
  FOREIGN KEY (accounting_entity_id, stock_transfer_id) REFERENCES public.stock_transfers (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, item_id) REFERENCES public.items (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, uom_id) REFERENCES public.units_of_measure (accounting_entity_id, id)
);

-- =============================================================================
-- SECTION 8: Stock Counts (Snapshot, Stale Recount, Maker-Checker) & Stock Adjustments
-- =============================================================================

ALTER TABLE public.stock_counts
  ADD COLUMN IF NOT EXISTS fiscal_period_id UUID NULL,
  ADD COLUMN IF NOT EXISTS cutoff_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS snapshot_taken_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS snapshot_last_movement_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS workflow_status TEXT NOT NULL DEFAULT 'planned'
    CHECK (workflow_status IN ('planned', 'counting', 'recount_required', 'reviewed', 'approved', 'posted', 'cancelled')),
  ADD COLUMN IF NOT EXISTS notes TEXT NULL,
  ADD COLUMN IF NOT EXISTS counted_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS counted_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS counted_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS reviewed_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS reviewed_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS approved_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS approved_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS approved_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS request_hash TEXT NULL,
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_stock_counts_fiscal_period') THEN
    ALTER TABLE public.stock_counts
      ADD CONSTRAINT fk_stock_counts_fiscal_period
      FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_stock_counts_maker_checker') THEN
    ALTER TABLE public.stock_counts
      ADD CONSTRAINT chk_stock_counts_maker_checker
      CHECK (
        approved_by_user_id IS NULL
        OR (
          approved_by_user_id <> created_by_user_id
          AND (counted_by_user_id IS NULL OR approved_by_user_id <> counted_by_user_id)
        )
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_counts_ae_idem
  ON public.stock_counts (accounting_entity_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE public.stock_count_lines
  ADD COLUMN IF NOT EXISTS first_counted_qty_scaled BIGINT NULL
    CHECK (first_counted_qty_scaled IS NULL OR first_counted_qty_scaled >= 0),
  ADD COLUMN IF NOT EXISTS second_counted_qty_scaled BIGINT NULL
    CHECK (second_counted_qty_scaled IS NULL OR second_counted_qty_scaled >= 0),
  ADD COLUMN IF NOT EXISTS recount_count INTEGER NOT NULL DEFAULT 0 CHECK (recount_count >= 0),
  ADD COLUMN IF NOT EXISTS unit_cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  ADD COLUMN IF NOT EXISTS variance_value_minor BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reason TEXT NULL;

CREATE TABLE IF NOT EXISTS public.stock_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  document_number TEXT NOT NULL,
  stock_count_id UUID NULL,
  warehouse_id UUID NOT NULL,
  fiscal_period_id UUID NOT NULL,
  adjustment_date DATE NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'reversed')),
  total_variance_minor BIGINT NOT NULL DEFAULT 0,
  journal_entry_id UUID NULL,
  reversal_of_id UUID NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  created_xid8 XID8,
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
  CHECK (reversal_of_id IS NULL OR reversal_of_id <> id),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  UNIQUE (accounting_entity_id, reversal_of_id),
  FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, stock_count_id) REFERENCES public.stock_counts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, warehouse_id) REFERENCES public.warehouses (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, reversal_of_id) REFERENCES public.stock_adjustments (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.stock_adjustment_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  stock_adjustment_id UUID NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  item_id UUID NOT NULL,
  quantity_delta_scaled BIGINT NOT NULL CHECK (quantity_delta_scaled <> 0),
  unit_scale SMALLINT NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  unit_cost_minor BIGINT NOT NULL CHECK (unit_cost_minor >= 0),
  total_cost_minor BIGINT NOT NULL,
  stock_movement_id UUID NULL,
  reason TEXT NULL,
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, stock_adjustment_id, line_no),
  FOREIGN KEY (accounting_entity_id, stock_adjustment_id) REFERENCES public.stock_adjustments (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, item_id) REFERENCES public.items (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, stock_movement_id) REFERENCES public.stock_movements (accounting_entity_id, id)
);

DROP TRIGGER IF EXISTS trg_a_stock_adjustments_posted_immutable ON public.stock_adjustments;
CREATE TRIGGER trg_a_stock_adjustments_posted_immutable
BEFORE UPDATE OR DELETE ON public.stock_adjustments
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_posted_document_immutability();

DROP TRIGGER IF EXISTS trg_a_stock_adjustments_validate_reversal ON public.stock_adjustments;
CREATE TRIGGER trg_a_stock_adjustments_validate_reversal
BEFORE INSERT ON public.stock_adjustments
FOR EACH ROW EXECUTE FUNCTION public.fn_validate_reversal_document_insert();

DROP TRIGGER IF EXISTS trg_b_stock_adjustments_stamp_created_xid8 ON public.stock_adjustments;
CREATE TRIGGER trg_b_stock_adjustments_stamp_created_xid8
BEFORE INSERT OR UPDATE ON public.stock_adjustments
FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_created_xid8();

-- =============================================================================
-- SECTION 9: Concurrency-Safe Child-Line Integrity Guards for New Batch 2 Lines
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_guard_batch2_child_lines_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_cur_xid8 XID8 := pg_catalog.pg_current_xact_id();
  v_status TEXT;
  v_reversal_of_id UUID;
  v_created_xid8 XID8;
BEGIN
  IF TG_TABLE_NAME = 'goods_receipt_lines' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT status, reversal_of_id, created_xid8 INTO v_status, v_reversal_of_id, v_created_xid8
      FROM public.goods_receipts
      WHERE accounting_entity_id = NEW.accounting_entity_id AND id = NEW.goods_receipt_id
      FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: goods_receipt % not found', NEW.goods_receipt_id USING ERRCODE = '23503';
      END IF;
      IF v_status = 'draft' THEN RETURN NEW; END IF;
      IF v_status = 'posted' AND v_reversal_of_id IS NOT NULL AND v_created_xid8 = v_cur_xid8 THEN RETURN NEW; END IF;
      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: goods_receipt_lines immutable for non-draft goods_receipt %', NEW.goods_receipt_id USING ERRCODE = '23514';
    ELSIF TG_OP = 'DELETE' THEN
      SELECT status INTO v_status FROM public.goods_receipts
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = OLD.goods_receipt_id FOR SHARE;
      IF NOT FOUND OR v_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE forbidden on goods_receipt_lines for non-draft goods_receipt %', OLD.goods_receipt_id USING ERRCODE = '23514';
      END IF;
      RETURN OLD;
    ELSE
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id OR NEW.goods_receipt_id IS DISTINCT FROM OLD.goods_receipt_id THEN
        RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot mutate identity or parent on goods_receipt_lines' USING ERRCODE = '23514';
      END IF;
      SELECT status INTO v_status FROM public.goods_receipts
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = OLD.goods_receipt_id FOR SHARE;
      IF NOT FOUND OR v_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE forbidden on goods_receipt_lines for non-draft goods_receipt %', OLD.goods_receipt_id USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;

  ELSIF TG_TABLE_NAME = 'purchase_return_lines' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT status, reversal_of_id, created_xid8 INTO v_status, v_reversal_of_id, v_created_xid8
      FROM public.purchase_returns
      WHERE accounting_entity_id = NEW.accounting_entity_id AND id = NEW.purchase_return_id
      FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: purchase_return % not found', NEW.purchase_return_id USING ERRCODE = '23503';
      END IF;
      IF v_status = 'draft' THEN RETURN NEW; END IF;
      IF v_status = 'posted' AND v_created_xid8 = v_cur_xid8 THEN RETURN NEW; END IF;
      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: purchase_return_lines immutable for non-draft purchase_return %', NEW.purchase_return_id USING ERRCODE = '23514';
    ELSIF TG_OP = 'DELETE' THEN
      SELECT status INTO v_status FROM public.purchase_returns
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = OLD.purchase_return_id FOR SHARE;
      IF NOT FOUND OR v_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE forbidden on purchase_return_lines for non-draft purchase_return %', OLD.purchase_return_id USING ERRCODE = '23514';
      END IF;
      RETURN OLD;
    ELSE
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id OR NEW.purchase_return_id IS DISTINCT FROM OLD.purchase_return_id THEN
        RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot mutate identity or parent on purchase_return_lines' USING ERRCODE = '23514';
      END IF;
      SELECT status INTO v_status FROM public.purchase_returns
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = OLD.purchase_return_id FOR SHARE;
      IF NOT FOUND OR v_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE forbidden on purchase_return_lines for non-draft purchase_return %', OLD.purchase_return_id USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;

  ELSIF TG_TABLE_NAME = 'stock_transfer_lines' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT status INTO v_status FROM public.stock_transfers
      WHERE accounting_entity_id = NEW.accounting_entity_id AND id = NEW.stock_transfer_id FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: stock_transfer % not found', NEW.stock_transfer_id USING ERRCODE = '23503';
      END IF;
      IF v_status NOT IN ('draft', 'dispatched') THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: INSERT forbidden on stock_transfer_lines for finalized stock_transfer %', NEW.stock_transfer_id USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
      SELECT status INTO v_status FROM public.stock_transfers
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = OLD.stock_transfer_id FOR SHARE;
      IF NOT FOUND OR v_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE forbidden on stock_transfer_lines for non-draft stock_transfer %', OLD.stock_transfer_id USING ERRCODE = '23514';
      END IF;
      RETURN OLD;
    ELSE
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id OR NEW.stock_transfer_id IS DISTINCT FROM OLD.stock_transfer_id THEN
        RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot mutate identity or parent on stock_transfer_lines' USING ERRCODE = '23514';
      END IF;
      SELECT status INTO v_status FROM public.stock_transfers
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = OLD.stock_transfer_id FOR SHARE;
      IF NOT FOUND OR v_status NOT IN ('draft', 'dispatched') THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE forbidden on stock_transfer_lines for finalized stock_transfer %', OLD.stock_transfer_id USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;

  ELSIF TG_TABLE_NAME = 'stock_adjustment_lines' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT status, created_xid8 INTO v_status, v_created_xid8 FROM public.stock_adjustments
      WHERE accounting_entity_id = NEW.accounting_entity_id AND id = NEW.stock_adjustment_id FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: stock_adjustment % not found', NEW.stock_adjustment_id USING ERRCODE = '23503';
      END IF;
      IF v_status = 'draft' THEN RETURN NEW; END IF;
      IF v_status = 'posted' AND v_created_xid8 = v_cur_xid8 THEN RETURN NEW; END IF;
      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: INSERT forbidden on stock_adjustment_lines for posted stock_adjustment %', NEW.stock_adjustment_id USING ERRCODE = '23514';
    ELSIF TG_OP = 'DELETE' THEN
      SELECT status INTO v_status FROM public.stock_adjustments
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = OLD.stock_adjustment_id FOR SHARE;
      IF NOT FOUND OR v_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE forbidden on stock_adjustment_lines for posted stock_adjustment %', OLD.stock_adjustment_id USING ERRCODE = '23514';
      END IF;
      RETURN OLD;
    ELSE
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id OR NEW.stock_adjustment_id IS DISTINCT FROM OLD.stock_adjustment_id THEN
        RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot mutate identity or parent on stock_adjustment_lines' USING ERRCODE = '23514';
      END IF;
      SELECT status INTO v_status FROM public.stock_adjustments
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = OLD.stock_adjustment_id FOR SHARE;
      IF NOT FOUND OR v_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE forbidden on stock_adjustment_lines for posted stock_adjustment %', OLD.stock_adjustment_id USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_batch2_child_lines_immutable() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_goods_receipt_lines_posted_immutable ON public.goods_receipt_lines;
CREATE TRIGGER trg_goods_receipt_lines_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.goods_receipt_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_batch2_child_lines_immutable();

DROP TRIGGER IF EXISTS trg_purchase_return_lines_posted_immutable ON public.purchase_return_lines;
CREATE TRIGGER trg_purchase_return_lines_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.purchase_return_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_batch2_child_lines_immutable();

DROP TRIGGER IF EXISTS trg_stock_transfer_lines_posted_immutable ON public.stock_transfer_lines;
CREATE TRIGGER trg_stock_transfer_lines_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.stock_transfer_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_batch2_child_lines_immutable();

DROP TRIGGER IF EXISTS trg_stock_adjustment_lines_posted_immutable ON public.stock_adjustment_lines;
CREATE TRIGGER trg_stock_adjustment_lines_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.stock_adjustment_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_batch2_child_lines_immutable();

DROP TRIGGER IF EXISTS trg_supplier_invoice_disputes_append_only ON public.supplier_invoice_disputes;
CREATE TRIGGER trg_supplier_invoice_disputes_append_only
BEFORE UPDATE OR DELETE ON public.supplier_invoice_disputes
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_append_only();

-- =============================================================================
-- SECTION 10: ENABLE + FORCE RLS, Privileges & Statement-Level BEFORE TRUNCATE
-- =============================================================================

DO $$
DECLARE
  v_tbl TEXT;
  v_new_tables TEXT[] := ARRAY[
    'supplier_remittance_change_requests',
    'p2p_matching_tolerances',
    'goods_receipt_lines',
    'supplier_invoice_disputes',
    'purchase_return_lines',
    'supplier_payable_allocations',
    'stock_transfer_lines',
    'stock_adjustments',
    'stock_adjustment_lines'
  ];
  v_append_only_tables TEXT[] := ARRAY[
    'supplier_invoice_disputes',
    'supplier_payable_allocations'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_new_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'p_rls_' || v_tbl, v_tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I USING (accounting_entity_id = public.fn_current_ae_id()) WITH CHECK (accounting_entity_id = public.fn_current_ae_id())',
      'p_rls_' || v_tbl,
      v_tbl
    );

    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', v_tbl);
    IF v_tbl = ANY (v_append_only_tables) THEN
      EXECUTE format('GRANT SELECT, INSERT ON TABLE public.%I TO mizan_app, mizan_internal', v_tbl);
      EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.%I FROM PUBLIC, mizan_app, mizan_internal', v_tbl);
    ELSE
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO mizan_app, mizan_internal', v_tbl);
      EXECUTE format('REVOKE DELETE, TRUNCATE ON TABLE public.%I FROM PUBLIC, mizan_app, mizan_internal', v_tbl);
    END IF;

    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'trg_' || v_tbl || '_no_truncate', v_tbl);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.fn_enforce_append_only()',
      'trg_' || v_tbl || '_no_truncate',
      v_tbl
    );
  END LOOP;
END $$;

REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM PUBLIC, mizan_app, mizan_internal;

-- =============================================================================
-- SECTION 11: Forward-Only Cash & Bank Treasury Reconciliation Refinement
-- Includes mapped `bank_control` alongside `cash_control` so supplier payments
-- disbursed from bank accounts reconcile to variance_minor = 0 while preserving
-- fail-closed `cash_control` mapping requirement.
-- =============================================================================

CREATE OR REPLACE VIEW public.v_reconciliation_cash
WITH (security_invoker = true) AS
WITH scope AS (
  SELECT public.fn_current_ae_id() AS accounting_entity_id
  WHERE public.fn_current_ae_id() IS NOT NULL
),
base_cfg AS (
  SELECT COUNT(*)::INTEGER AS base_currency_count
  FROM public.currencies c
  JOIN scope s ON s.accounting_entity_id = c.accounting_entity_id
  WHERE c.is_base = true
),
cash_ctrl AS (
  SELECT pm.accounting_entity_id, pm.account_id
  FROM public.posting_maps pm
  JOIN scope s ON s.accounting_entity_id = pm.accounting_entity_id
  WHERE pm.mapping_key = 'cash_control' AND pm.is_active = true
),
treasury_ctrl AS (
  SELECT DISTINCT pm.accounting_entity_id, pm.account_id
  FROM public.posting_maps pm
  JOIN scope s ON s.accounting_entity_id = pm.accounting_entity_id
  WHERE pm.mapping_key IN ('cash_control', 'bank_control') AND pm.is_active = true
),
rec_agg AS (
  SELECT
    COALESCE(SUM(
      CASE
        WHEN cr.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL THEN 0::NUMERIC
        WHEN cr.reversal_of_id IS NOT NULL THEN -(cr.base_amount_minor::NUMERIC)
        ELSE cr.base_amount_minor::NUMERIC
      END
    ), 0::NUMERIC) AS total_num,
    COUNT(*) FILTER (WHERE cr.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL) AS missing_cnt
  FROM public.cash_receipts cr
  JOIN scope s ON s.accounting_entity_id = cr.accounting_entity_id
  LEFT JOIN public.currencies tc
    ON tc.accounting_entity_id = cr.accounting_entity_id
   AND tc.code = cr.currency_code
),
pay_agg AS (
  SELECT
    COALESCE(SUM(
      CASE
        WHEN py.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL THEN 0::NUMERIC
        WHEN py.reversal_of_id IS NOT NULL THEN -(py.base_amount_minor::NUMERIC)
        ELSE py.base_amount_minor::NUMERIC
      END
    ), 0::NUMERIC) AS total_num,
    COUNT(*) FILTER (WHERE py.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL) AS missing_cnt
  FROM public.payments py
  JOIN scope s ON s.accounting_entity_id = py.accounting_entity_id
  LEFT JOIN public.currencies tc
    ON tc.accounting_entity_id = py.accounting_entity_id
   AND tc.code = py.currency_code
  WHERE py.status = 'posted'
),
gl_agg AS (
  SELECT COALESCE(SUM(p.base_amount_minor::NUMERIC), 0::NUMERIC) AS gl_num
  FROM public.postings p
  JOIN treasury_ctrl c
    ON c.accounting_entity_id = p.accounting_entity_id
   AND c.account_id = p.account_id
),
calc AS (
  SELECT
    s.accounting_entity_id,
    (cc.account_id IS NOT NULL) AS control_account_mapped,
    bc.base_currency_count,
    (ra.missing_cnt + pa.missing_cnt) AS missing_fx_count,
    (ra.total_num - pa.total_num) AS subledger_num,
    g.gl_num AS gl_num
  FROM scope s
  CROSS JOIN base_cfg bc
  CROSS JOIN rec_agg ra
  CROSS JOIN pay_agg pa
  CROSS JOIN gl_agg g
  LEFT JOIN cash_ctrl cc ON cc.accounting_entity_id = s.accounting_entity_id
)
SELECT
  accounting_entity_id,
  'CASH'::TEXT AS subledger_code,
  control_account_mapped,
  public.fn_checked_numeric_to_bigint(subledger_num, 'CASH_SUBLEDGER') AS subledger_minor,
  public.fn_checked_numeric_to_bigint(gl_num, 'CASH_GL') AS gl_minor,
  public.fn_checked_numeric_to_bigint(subledger_num - gl_num, 'CASH_VARIANCE') AS variance_minor,
  (
    control_account_mapped
    AND base_currency_count = 1
    AND missing_fx_count = 0
    AND subledger_num = gl_num
  ) AS reconciled,
  CASE
    WHEN NOT control_account_mapped THEN 'CONTROL_ACCOUNT_UNMAPPED'::TEXT
    WHEN base_currency_count <> 1 THEN 'BASE_CURRENCY_MISSING_OR_AMBIGUOUS'::TEXT
    WHEN missing_fx_count > 0 THEN 'MISSING_HISTORICAL_FX_OR_CURRENCY_SCALE'::TEXT
    WHEN subledger_num <> gl_num THEN 'SUBLEDGER_GL_VARIANCE_MISMATCH'::TEXT
    ELSE NULL::TEXT
  END AS fail_closed_reason
FROM calc;

GRANT SELECT ON public.v_reconciliation_cash TO mizan_app, mizan_internal;

