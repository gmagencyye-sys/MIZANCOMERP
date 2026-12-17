-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0013: P1 V1.0 O2C Operational Cycle
--
-- Strictly Additive (0001..0012 remain 100% immutable).
-- Enforces:
--  - ZERO FLOAT / REAL / DOUBLE PRECISION columns (BIGINT minor units & NUMERIC(18,6) only)
--  - ENABLE + FORCE ROW LEVEL SECURITY on EVERY new tenant-scoped table
--  - REVOKE DELETE, TRUNCATE on financial & child-line tables from PUBLIC, mizan_app, mizan_internal
--  - Pinned `SET search_path = pg_catalog, pg_temp` on EVERY function
--  - Concurrency-safe FOR UPDATE / FOR SHARE locking on sales returns & allocations
-- =============================================================================

-- =============================================================================
-- SECTION 1: Additive O2C Master-Data Columns (Customers, Items, Warehouses)
-- =============================================================================

ALTER TABLE public.accounting_entity_party_links
  ADD COLUMN IF NOT EXISTS code TEXT NULL,
  ADD COLUMN IF NOT EXISTS ar_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS ap_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS payment_terms_days INTEGER NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0),
  ADD COLUMN IF NOT EXISTS notes TEXT NULL,
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN IF NOT EXISTS created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS uq_ae_party_links_ae_code
  ON public.accounting_entity_party_links (accounting_entity_id, code)
  WHERE code IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_ae_party_links_ar_account'
  ) THEN
    ALTER TABLE public.accounting_entity_party_links
      ADD CONSTRAINT fk_ae_party_links_ar_account
      FOREIGN KEY (accounting_entity_id, ar_account_id)
      REFERENCES public.ledger_accounts (accounting_entity_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_ae_party_links_ap_account'
  ) THEN
    ALTER TABLE public.accounting_entity_party_links
      ADD CONSTRAINT fk_ae_party_links_ap_account
      FOREIGN KEY (accounting_entity_id, ap_account_id)
      REFERENCES public.ledger_accounts (accounting_entity_id, id);
  END IF;
END $$;

ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS item_type TEXT NOT NULL DEFAULT 'stock' CHECK (item_type IN ('stock', 'service')),
  ADD COLUMN IF NOT EXISTS default_unit_price_minor BIGINT NOT NULL DEFAULT 0 CHECK (default_unit_price_minor >= 0),
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN IF NOT EXISTS created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.warehouses
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0);

-- Guard: prevent mutating valuation_method, uom_id, item_type, or GL accounts on items with stock movements
CREATE OR REPLACE FUNCTION public.fn_guard_item_post_movement_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.valuation_method IS DISTINCT FROM OLD.valuation_method
     OR NEW.uom_id IS DISTINCT FROM OLD.uom_id
     OR NEW.item_type IS DISTINCT FROM OLD.item_type
     OR NEW.inventory_account_id IS DISTINCT FROM OLD.inventory_account_id
     OR NEW.cogs_account_id IS DISTINCT FROM OLD.cogs_account_id
     OR NEW.revenue_account_id IS DISTINCT FROM OLD.revenue_account_id THEN
    IF EXISTS (
      SELECT 1
      FROM public.stock_movements sm
      WHERE sm.accounting_entity_id = OLD.accounting_entity_id
        AND sm.item_id = OLD.id
    ) THEN
      RAISE EXCEPTION 'ITEM_IMMUTABLE_AFTER_STOCK_MOVEMENT: cannot change valuation_method, uom_id, item_type, or GL accounts on item % after stock movements exist',
        OLD.id
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_item_post_movement_immutability() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_items_post_movement_immutability ON public.items;
CREATE TRIGGER trg_items_post_movement_immutability
BEFORE UPDATE ON public.items
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_item_post_movement_immutability();

-- Tenant-verified workspace party identity upsert (mizan_app only has SELECT on workspace_party_identities)
CREATE OR REPLACE FUNCTION public.fn_upsert_workspace_party_identity(
  p_ae_id UUID,
  p_party_identity_id UUID,
  p_display_name TEXT,
  p_tax_number TEXT,
  p_phone TEXT,
  p_email TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_ae UUID;
  v_workspace_id UUID;
  v_existing_ws UUID;
  v_result_id UUID;
BEGIN
  v_ctx_ae := public.fn_current_ae_id();
  IF v_ctx_ae IS NULL OR v_ctx_ae <> p_ae_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: workspace party upsert requires active app.accounting_entity_id context'
      USING ERRCODE = '42501';
  END IF;

  SELECT workspace_id INTO v_workspace_id
  FROM public.accounting_entities
  WHERE id = p_ae_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ENTITY_NOT_FOUND: accounting_entity % not found', p_ae_id
      USING ERRCODE = '23503';
  END IF;

  IF p_party_identity_id IS NOT NULL THEN
    SELECT workspace_id INTO v_existing_ws
    FROM public.workspace_party_identities
    WHERE id = p_party_identity_id;

    IF NOT FOUND OR v_existing_ws <> v_workspace_id THEN
      RAISE EXCEPTION 'PARTY_IDENTITY_NOT_FOUND: party identity % not found in workspace', p_party_identity_id
        USING ERRCODE = '23503';
    END IF;

    UPDATE public.workspace_party_identities
    SET
      display_name = COALESCE(NULLIF(btrim(p_display_name), ''), display_name),
      tax_identifier = p_tax_number,
      phone = p_phone,
      email = p_email
    WHERE id = p_party_identity_id AND workspace_id = v_workspace_id;

    RETURN p_party_identity_id;
  END IF;

  INSERT INTO public.workspace_party_identities (
    workspace_id, display_name, tax_identifier, phone, email
  )
  VALUES (
    v_workspace_id,
    btrim(p_display_name),
    p_tax_number,
    p_phone,
    p_email
  )
  RETURNING id INTO v_result_id;

  RETURN v_result_id;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_upsert_workspace_party_identity(UUID, UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_upsert_workspace_party_identity(UUID, UUID, TEXT, TEXT, TEXT, TEXT) TO mizan_app, mizan_internal;

-- =============================================================================
-- SECTION 2: Sales Invoices & Lines Additive O2C Columns + Draft Line Helper
-- =============================================================================

ALTER TABLE public.sales_invoices
  ADD COLUMN IF NOT EXISTS validated_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS validated_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS notes TEXT NULL;

ALTER TABLE public.sales_invoice_lines
  ADD COLUMN IF NOT EXISTS unit_cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  ADD COLUMN IF NOT EXISTS line_cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (line_cost_minor >= 0);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_sales_invoice_lines_ae_id'
  ) THEN
    ALTER TABLE public.sales_invoice_lines
      ADD CONSTRAINT uq_sales_invoice_lines_ae_id UNIQUE (accounting_entity_id, id);
  END IF;
END $$;

-- Draft-only line clearing helper (preserves REVOKE DELETE on sales_invoice_lines for mizan_app)
CREATE OR REPLACE FUNCTION public.fn_clear_draft_sales_invoice_lines(
  p_ae_id UUID,
  p_sales_invoice_id UUID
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
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: draft line update requires matching app.accounting_entity_id'
      USING ERRCODE = '42501';
  END IF;

  SELECT status INTO v_status
  FROM public.sales_invoices
  WHERE accounting_entity_id = p_ae_id AND id = p_sales_invoice_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: sales_invoice % not found in entity', p_sales_invoice_id
      USING ERRCODE = '23503';
  END IF;

  IF v_status <> 'draft' THEN
    RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: cannot replace lines on sales_invoice % in status %',
      p_sales_invoice_id, v_status
      USING ERRCODE = '23514';
  END IF;

  DELETE FROM public.sales_invoice_lines
  WHERE accounting_entity_id = p_ae_id AND sales_invoice_id = p_sales_invoice_id;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_clear_draft_sales_invoice_lines(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_clear_draft_sales_invoice_lines(UUID, UUID) TO mizan_app, mizan_internal;

-- =============================================================================
-- SECTION 3: Sales Returns Additive Columns & sales_return_lines Child Table
-- =============================================================================

ALTER TABLE public.sales_returns
  ADD COLUMN IF NOT EXISTS subtotal_minor BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  ADD COLUMN IF NOT EXISTS tax_total_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_total_minor >= 0),
  ADD COLUMN IF NOT EXISTS total_cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (total_cost_minor >= 0),
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN IF NOT EXISTS entity_name_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS legal_entity_id UUID NULL,
  ADD COLUMN IF NOT EXISTS legal_entity_name_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS site_code_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS site_name_snapshot TEXT NULL;

CREATE TABLE IF NOT EXISTS public.sales_return_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  sales_return_id UUID NOT NULL,
  sales_invoice_line_id UUID NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  item_id UUID NULL,
  warehouse_id UUID NULL,
  description TEXT NOT NULL,
  quantity_scaled BIGINT NOT NULL CHECK (quantity_scaled > 0),
  unit_scale SMALLINT NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0),
  unit_cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  line_cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (line_cost_minor >= 0),
  line_gross_minor BIGINT NOT NULL CHECK (line_gross_minor >= 0),
  tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 100000),
  tax_amount_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_amount_minor >= 0),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, sales_return_id, line_no),
  FOREIGN KEY (accounting_entity_id, sales_return_id) REFERENCES public.sales_returns (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, sales_invoice_line_id) REFERENCES public.sales_invoice_lines (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, item_id) REFERENCES public.items (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, warehouse_id) REFERENCES public.warehouses (accounting_entity_id, id)
);

ALTER TABLE public.sales_return_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_return_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_tenant_isolation ON public.sales_return_lines;
CREATE POLICY p_tenant_isolation ON public.sales_return_lines
  USING (accounting_entity_id = public.fn_current_ae_id())
  WITH CHECK (accounting_entity_id = public.fn_current_ae_id());

REVOKE ALL ON TABLE public.sales_return_lines FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE public.sales_return_lines TO mizan_app, mizan_internal;
REVOKE DELETE, TRUNCATE ON TABLE public.sales_return_lines FROM PUBLIC, mizan_app, mizan_internal;

-- Concurrency-safe child-line integrity trigger on sales_return_lines (matches 0011/0012 standard)
CREATE OR REPLACE FUNCTION public.fn_guard_sales_return_lines_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_status TEXT;
  v_first_id UUID;
  v_second_id UUID;
  v_old_found BOOLEAN := false;
  v_new_found BOOLEAN := false;
  v_old_status TEXT;
  v_new_status TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT status INTO v_status
    FROM public.sales_returns
    WHERE accounting_entity_id = NEW.accounting_entity_id
      AND id = NEW.sales_return_id
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: sales_return % not found in accounting_entity %',
        NEW.sales_return_id, NEW.accounting_entity_id
        USING ERRCODE = '23503';
    END IF;
    IF v_status <> 'draft' THEN
      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: INSERT on sales_return_lines forbidden for non-draft sales_return % (status=%)',
        NEW.sales_return_id, COALESCE(v_status, 'unknown')
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;

  ELSIF TG_OP = 'DELETE' THEN
    SELECT status INTO v_status
    FROM public.sales_returns
    WHERE accounting_entity_id = OLD.accounting_entity_id
      AND id = OLD.sales_return_id
    FOR SHARE;

    IF NOT FOUND OR v_status <> 'draft' THEN
      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE on sales_return_lines forbidden for non-draft sales_return % (status=%)',
        OLD.sales_return_id, COALESCE(v_status, 'missing')
        USING ERRCODE = '23514';
    END IF;
    RETURN OLD;

  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id THEN
      RAISE EXCEPTION 'DOCUMENT_IDENTITY_IMMUTABLE: cannot mutate id or accounting_entity_id on public.sales_return_lines'
        USING ERRCODE = '23514';
    END IF;

    IF OLD.sales_return_id = NEW.sales_return_id THEN
      SELECT status INTO v_status
      FROM public.sales_returns
      WHERE accounting_entity_id = OLD.accounting_entity_id
        AND id = OLD.sales_return_id
      FOR SHARE;

      IF NOT FOUND OR v_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on sales_return_lines forbidden for non-draft sales_return % (status=%)',
          OLD.sales_return_id, COALESCE(v_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;

    v_first_id := LEAST(OLD.sales_return_id, NEW.sales_return_id);
    v_second_id := GREATEST(OLD.sales_return_id, NEW.sales_return_id);

    SELECT status INTO v_status
    FROM public.sales_returns
    WHERE accounting_entity_id = OLD.accounting_entity_id AND id = v_first_id
    FOR SHARE;
    IF v_first_id = OLD.sales_return_id THEN
      v_old_found := FOUND; v_old_status := v_status;
    ELSE
      v_new_found := FOUND; v_new_status := v_status;
    END IF;

    SELECT status INTO v_status
    FROM public.sales_returns
    WHERE accounting_entity_id = OLD.accounting_entity_id AND id = v_second_id
    FOR SHARE;
    IF v_second_id = OLD.sales_return_id THEN
      v_old_found := FOUND; v_old_status := v_status;
    ELSE
      v_new_found := FOUND; v_new_status := v_status;
    END IF;

    IF NOT v_old_found OR v_old_status <> 'draft' THEN
      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on sales_return_lines forbidden because source sales_return % is non-draft (status=%)',
        OLD.sales_return_id, COALESCE(v_old_status, 'missing')
        USING ERRCODE = '23514';
    END IF;
    IF NOT v_new_found OR v_new_status <> 'draft' THEN
      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on sales_return_lines forbidden because target sales_return % is non-draft (status=%)',
        NEW.sales_return_id, COALESCE(v_new_status, 'missing')
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot reassign sales_return_id on sales_return_lines from % to %',
      OLD.sales_return_id, NEW.sales_return_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_sales_return_lines_immutable() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_sales_return_lines_posted_immutable ON public.sales_return_lines;
CREATE TRIGGER trg_sales_return_lines_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.sales_return_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_sales_return_lines_immutable();

DROP TRIGGER IF EXISTS trg_sales_return_lines_no_truncate ON public.sales_return_lines;
CREATE TRIGGER trg_sales_return_lines_no_truncate
BEFORE TRUNCATE ON public.sales_return_lines
FOR EACH STATEMENT EXECUTE FUNCTION public.fn_enforce_append_only();

CREATE OR REPLACE FUNCTION public.fn_clear_draft_sales_return_lines(
  p_ae_id UUID,
  p_sales_return_id UUID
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
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: draft line update requires matching app.accounting_entity_id'
      USING ERRCODE = '42501';
  END IF;

  SELECT status INTO v_status
  FROM public.sales_returns
  WHERE accounting_entity_id = p_ae_id AND id = p_sales_return_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: sales_return % not found in entity', p_sales_return_id
      USING ERRCODE = '23503';
  END IF;

  IF v_status <> 'draft' THEN
    RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: cannot replace lines on sales_return % in status %',
      p_sales_return_id, v_status
      USING ERRCODE = '23514';
  END IF;

  DELETE FROM public.sales_return_lines
  WHERE accounting_entity_id = p_ae_id AND sales_return_id = p_sales_return_id;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_clear_draft_sales_return_lines(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_clear_draft_sales_return_lines(UUID, UUID) TO mizan_app, mizan_internal;

-- =============================================================================
-- SECTION 4: Cash Receipt Drafts & Additive Columns on cash_receipts
-- (Preserves 100% of 0010/0011 Append-Only immutability on posted cash_receipts)
-- =============================================================================

ALTER TABLE public.cash_receipts
  ADD COLUMN IF NOT EXISTS party_link_id UUID NULL,
  ADD COLUMN IF NOT EXISTS fiscal_period_id UUID NULL,
  ADD COLUMN IF NOT EXISTS cash_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS bank_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS reference TEXT NULL,
  ADD COLUMN IF NOT EXISTS notes TEXT NULL,
  ADD COLUMN IF NOT EXISTS draft_id UUID NULL,
  ADD COLUMN IF NOT EXISTS entity_name_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS legal_entity_id UUID NULL,
  ADD COLUMN IF NOT EXISTS legal_entity_name_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS site_code_snapshot TEXT NULL,
  ADD COLUMN IF NOT EXISTS site_name_snapshot TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_cash_receipts_party_link') THEN
    ALTER TABLE public.cash_receipts
      ADD CONSTRAINT fk_cash_receipts_party_link
      FOREIGN KEY (accounting_entity_id, party_link_id)
      REFERENCES public.accounting_entity_party_links (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_cash_receipts_fiscal_period') THEN
    ALTER TABLE public.cash_receipts
      ADD CONSTRAINT fk_cash_receipts_fiscal_period
      FOREIGN KEY (accounting_entity_id, fiscal_period_id)
      REFERENCES public.fiscal_periods (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_cash_receipts_cash_account') THEN
    ALTER TABLE public.cash_receipts
      ADD CONSTRAINT fk_cash_receipts_cash_account
      FOREIGN KEY (accounting_entity_id, cash_account_id)
      REFERENCES public.cash_accounts (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_cash_receipts_bank_account') THEN
    ALTER TABLE public.cash_receipts
      ADD CONSTRAINT fk_cash_receipts_bank_account
      FOREIGN KEY (accounting_entity_id, bank_account_id)
      REFERENCES public.bank_accounts (accounting_entity_id, id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.cash_receipt_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  document_number TEXT NOT NULL,
  party_link_id UUID NOT NULL,
  fiscal_period_id UUID NOT NULL,
  receipt_date DATE NOT NULL,
  currency_code TEXT NOT NULL,
  exchange_rate NUMERIC(18,6) NOT NULL CHECK (exchange_rate > 0),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  cash_account_id UUID NULL,
  bank_account_id UUID NULL,
  reference TEXT NULL,
  notes TEXT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'cancelled')),
  posted_cash_receipt_id UUID NULL,
  version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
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
  CHECK (
    (cash_account_id IS NOT NULL AND bank_account_id IS NULL)
    OR (cash_account_id IS NULL AND bank_account_id IS NOT NULL)
  ),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, party_link_id) REFERENCES public.accounting_entity_party_links (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, cash_account_id) REFERENCES public.cash_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, bank_account_id) REFERENCES public.bank_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, posted_cash_receipt_id) REFERENCES public.cash_receipts (accounting_entity_id, id)
);

ALTER TABLE public.cash_receipt_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_receipt_drafts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_tenant_isolation ON public.cash_receipt_drafts;
CREATE POLICY p_tenant_isolation ON public.cash_receipt_drafts
  USING (accounting_entity_id = public.fn_current_ae_id())
  WITH CHECK (accounting_entity_id = public.fn_current_ae_id());

REVOKE ALL ON TABLE public.cash_receipt_drafts FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE public.cash_receipt_drafts TO mizan_app, mizan_internal;
REVOKE DELETE, TRUNCATE ON TABLE public.cash_receipt_drafts FROM PUBLIC, mizan_app, mizan_internal;

CREATE OR REPLACE FUNCTION public.fn_guard_cash_receipt_draft_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE forbidden on public.cash_receipt_drafts'
      USING ERRCODE = '23514';
  END IF;

  IF OLD.status IN ('posted', 'cancelled') THEN
    RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: cannot mutate cash_receipt_draft % in status %',
      OLD.id, OLD.status
      USING ERRCODE = '23514';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id THEN
    RAISE EXCEPTION 'DOCUMENT_IDENTITY_IMMUTABLE: cannot mutate id or accounting_entity_id on public.cash_receipt_drafts'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_cash_receipt_draft_immutability() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_cash_receipt_drafts_immutable ON public.cash_receipt_drafts;
CREATE TRIGGER trg_cash_receipt_drafts_immutable
BEFORE UPDATE OR DELETE ON public.cash_receipt_drafts
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_cash_receipt_draft_immutability();

DROP TRIGGER IF EXISTS trg_cash_receipt_drafts_no_truncate ON public.cash_receipt_drafts;
CREATE TRIGGER trg_cash_receipt_drafts_no_truncate
BEFORE TRUNCATE ON public.cash_receipt_drafts
FOR EACH STATEMENT EXECUTE FUNCTION public.fn_enforce_append_only();

-- =============================================================================
-- SECTION 5: Atomic, Concurrency-Safe Invoice Payment Allocation Function
-- Preserves REVOKE INSERT on invoice_payment_allocations for mizan_app while
-- guaranteeing zero over-allocation under concurrent connections.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_apply_invoice_payment_allocation(
  p_ae_id UUID,
  p_sales_invoice_id UUID,
  p_cash_receipt_id UUID,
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
  v_cr RECORD;
  v_receipt_allocated BIGINT;
  v_inv_returned BIGINT;
  v_inv_allocated BIGINT;
  v_inv_outstanding BIGINT;
  v_alloc_id UUID;
  v_base_alloc BIGINT;
BEGIN
  v_ctx_ae := public.fn_current_ae_id();
  IF v_ctx_ae IS NULL OR v_ctx_ae <> p_ae_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: allocation requires matching app.accounting_entity_id'
      USING ERRCODE = '42501';
  END IF;

  IF p_allocated_minor IS NULL OR p_allocated_minor <= 0 THEN
    RAISE EXCEPTION 'INVALID_ALLOCATION_AMOUNT: allocated_minor must be > 0'
      USING ERRCODE = '23514';
  END IF;

  -- Canonical lock order matching 0012: sales_invoices -> cash_receipts (FOR UPDATE serializes concurrent allocations)
  SELECT id, status, party_link_id, currency_code, grand_total_minor
  INTO v_inv
  FROM public.sales_invoices
  WHERE accounting_entity_id = p_ae_id AND id = p_sales_invoice_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: sales_invoice % not found in entity', p_sales_invoice_id
      USING ERRCODE = '23503';
  END IF;

  IF v_inv.status <> 'posted' THEN
    RAISE EXCEPTION 'ALLOCATION_REQUIRES_POSTED_INVOICE: sales_invoice % is in status %', p_sales_invoice_id, v_inv.status
      USING ERRCODE = '23514';
  END IF;

  SELECT id, party_link_id, currency_code, amount_minor, reversal_of_id
  INTO v_cr
  FROM public.cash_receipts
  WHERE accounting_entity_id = p_ae_id AND id = p_cash_receipt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: cash_receipt % not found in entity', p_cash_receipt_id
      USING ERRCODE = '23503';
  END IF;

  IF v_cr.reversal_of_id IS NOT NULL THEN
    RAISE EXCEPTION 'ALLOCATION_REQUIRES_NON_REVERSAL_RECEIPT: cash_receipt % is a reversal', p_cash_receipt_id
      USING ERRCODE = '23514';
  END IF;

  IF v_inv.currency_code <> v_cr.currency_code THEN
    RAISE EXCEPTION 'ALLOCATION_CURRENCY_MISMATCH: invoice currency % does not match receipt currency %',
      v_inv.currency_code, v_cr.currency_code
      USING ERRCODE = '23514';
  END IF;

  IF v_cr.party_link_id IS NOT NULL AND v_inv.party_link_id <> v_cr.party_link_id THEN
    RAISE EXCEPTION 'ALLOCATION_PARTY_MISMATCH: invoice customer does not match cash receipt customer'
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(SUM(ipa.allocated_minor), 0)::BIGINT
  INTO v_receipt_allocated
  FROM public.invoice_payment_allocations ipa
  WHERE ipa.accounting_entity_id = p_ae_id
    AND ipa.cash_receipt_id = p_cash_receipt_id;

  IF (v_receipt_allocated + p_allocated_minor) > v_cr.amount_minor THEN
    RAISE EXCEPTION 'RECEIPT_OVER_ALLOCATION: receipt % remaining=% requested=%',
      p_cash_receipt_id, (v_cr.amount_minor - v_receipt_allocated), p_allocated_minor
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(SUM(sr.total_minor), 0)::BIGINT
  INTO v_inv_returned
  FROM public.sales_returns sr
  WHERE sr.accounting_entity_id = p_ae_id
    AND sr.sales_invoice_id = p_sales_invoice_id
    AND sr.status = 'posted';

  SELECT COALESCE(SUM(ipa.allocated_minor), 0)::BIGINT
  INTO v_inv_allocated
  FROM public.invoice_payment_allocations ipa
  WHERE ipa.accounting_entity_id = p_ae_id
    AND ipa.sales_invoice_id = p_sales_invoice_id;

  v_inv_outstanding := v_inv.grand_total_minor - v_inv_returned - v_inv_allocated;
  IF p_allocated_minor > v_inv_outstanding THEN
    RAISE EXCEPTION 'INVOICE_OVER_ALLOCATION: invoice % outstanding=% requested=%',
      p_sales_invoice_id, v_inv_outstanding, p_allocated_minor
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.invoice_payment_allocations (
    accounting_entity_id,
    sales_invoice_id,
    cash_receipt_id,
    allocated_minor,
    created_by_user_id
  )
  VALUES (
    p_ae_id,
    p_sales_invoice_id,
    p_cash_receipt_id,
    p_allocated_minor,
    p_actor_user_id
  )
  RETURNING id, public.invoice_payment_allocations.base_allocated_minor
  INTO v_alloc_id, v_base_alloc;

  RETURN QUERY SELECT v_alloc_id, v_base_alloc;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_apply_invoice_payment_allocation(UUID, UUID, UUID, BIGINT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_apply_invoice_payment_allocation(UUID, UUID, UUID, BIGINT, UUID) TO mizan_app, mizan_internal;
