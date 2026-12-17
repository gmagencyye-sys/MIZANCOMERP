-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0006: Batch 4 DB Runtime Hardening
-- Enforces DB-level fiscal period lock, double-reversal guard, concurrent
-- negative-stock lock, collision-free sequence allocation, and secure audit writer.
-- Compatible with PostgreSQL 16 / 17 / 18.
-- =============================================================================

-- Store exact idempotency replay payload cleanly in JSONB
ALTER TABLE public.idempotency_records
  ADD COLUMN IF NOT EXISTS response_body JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 1. Journal Entry DB-Level Period & Reversal Rules Trigger
CREATE OR REPLACE FUNCTION public.fn_guard_journal_entry_rules()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_period RECORD;
  v_orig RECORD;
BEGIN
  SELECT id, status, start_date, end_date
  INTO v_period
  FROM public.fiscal_periods
  WHERE accounting_entity_id = NEW.accounting_entity_id
    AND id = NEW.fiscal_period_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'FISCAL_PERIOD_NOT_FOUND: period % does not belong to entity %',
      NEW.fiscal_period_id, NEW.accounting_entity_id USING ERRCODE = '23503';
  END IF;

  IF v_period.status <> 'open' THEN
    RAISE EXCEPTION 'PERIOD_CLOSED: cannot post journal entry into fiscal period in status %',
      v_period.status USING ERRCODE = '23514';
  END IF;

  IF NEW.entry_date < v_period.start_date OR NEW.entry_date > v_period.end_date THEN
    RAISE EXCEPTION 'PERIOD_CLOSED: entry_date % falls outside fiscal period %..%',
      NEW.entry_date, v_period.start_date, v_period.end_date USING ERRCODE = '23514';
  END IF;

  IF NEW.reversal_of_id IS NOT NULL THEN
    SELECT id, entry_date, reversal_of_id
    INTO v_orig
    FROM public.journal_entries
    WHERE accounting_entity_id = NEW.accounting_entity_id
      AND id = NEW.reversal_of_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'ORIGINAL_ENTRY_NOT_FOUND: journal entry % not found in entity',
        NEW.reversal_of_id USING ERRCODE = '23503';
    END IF;

    IF v_orig.reversal_of_id IS NOT NULL THEN
      RAISE EXCEPTION 'DOUBLE_REVERSAL_FORBIDDEN: cannot reverse journal entry % because it is already a reversal',
        NEW.reversal_of_id USING ERRCODE = '23514';
    END IF;

    IF NEW.entry_date < v_orig.entry_date THEN
      RAISE EXCEPTION 'REVERSAL_DATE_BEFORE_ORIGINAL: reversal date % precedes original date %',
        NEW.entry_date, v_orig.entry_date USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_journal_entry_rules() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_journal_entry_rules ON public.journal_entries;
CREATE TRIGGER trg_journal_entry_rules
BEFORE INSERT ON public.journal_entries
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_journal_entry_rules();

-- 2. Concurrent Negative-Stock & Warehouse Status Guard on stock_movements
CREATE OR REPLACE FUNCTION public.fn_guard_stock_negative_balance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_wh RECORD;
  v_current_qty BIGINT;
  v_lock_key BIGINT;
BEGIN
  -- Serialize concurrent balance checks per (accounting_entity, warehouse, item)
  v_lock_key := hashtextextended(
    NEW.accounting_entity_id::text || ':' || NEW.warehouse_id::text || ':' || NEW.item_id::text,
    0
  );
  PERFORM pg_advisory_xact_lock(v_lock_key);

  SELECT id, status, allow_negative_stock
  INTO v_wh
  FROM public.warehouses
  WHERE accounting_entity_id = NEW.accounting_entity_id
    AND id = NEW.warehouse_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'WAREHOUSE_NOT_FOUND: warehouse % not found in entity', NEW.warehouse_id
      USING ERRCODE = '23503';
  END IF;

  IF v_wh.status <> 'active' THEN
    RAISE EXCEPTION 'WAREHOUSE_NOT_ACTIVE: warehouse % is in status %', NEW.warehouse_id, v_wh.status
      USING ERRCODE = '23514';
  END IF;

  IF NEW.quantity_scaled < 0 AND v_wh.allow_negative_stock = false THEN
    SELECT COALESCE(SUM(quantity_scaled), 0)::BIGINT
    INTO v_current_qty
    FROM public.stock_movements
    WHERE accounting_entity_id = NEW.accounting_entity_id
      AND warehouse_id = NEW.warehouse_id
      AND item_id = NEW.item_id;

    IF (v_current_qty + NEW.quantity_scaled) < 0 THEN
      RAISE EXCEPTION 'NEGATIVE_STOCK_FORBIDDEN: available=% requested=% for item % in warehouse %',
        v_current_qty, NEW.quantity_scaled, NEW.item_id, NEW.warehouse_id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_stock_negative_balance() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_stock_negative_balance ON public.stock_movements;
CREATE TRIGGER trg_stock_negative_balance
BEFORE INSERT ON public.stock_movements
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_stock_negative_balance();

-- 3. Collision-Free Atomic Sequence Allocator (tenant-verified via app.accounting_entity_id)
CREATE OR REPLACE FUNCTION public.fn_allocate_document_sequence(
  p_ae_id UUID,
  p_site_scope TEXT,
  p_series_code TEXT
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_ae UUID;
  v_next BIGINT;
BEGIN
  v_ctx_ae := public.fn_current_ae_id();
  IF v_ctx_ae IS NULL OR v_ctx_ae <> p_ae_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: sequence allocation requires active app.accounting_entity_id context'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.document_sequence_counters (
    accounting_entity_id,
    site_scope,
    series_code,
    last_number,
    updated_at_utc
  )
  VALUES (p_ae_id, COALESCE(NULLIF(p_site_scope, ''), 'GLOBAL'), p_series_code, 1, now())
  ON CONFLICT (accounting_entity_id, site_scope, series_code)
  DO UPDATE SET
    last_number = public.document_sequence_counters.last_number + 1,
    updated_at_utc = now()
  RETURNING last_number INTO v_next;

  RETURN v_next;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_allocate_document_sequence(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_allocate_document_sequence(UUID, TEXT, TEXT) TO mizan_app, mizan_internal;

-- 4. Controlled Append-Only Audit Writer (mizan_app cannot INSERT/UPDATE/DELETE audit_logs directly)
CREATE OR REPLACE FUNCTION public.fn_append_audit_log(
  p_ae_id UUID,
  p_site_id UUID,
  p_actor_user_id UUID,
  p_actor_name TEXT,
  p_actor_role TEXT,
  p_action TEXT,
  p_entity_table TEXT,
  p_entity_id UUID,
  p_document_number TEXT,
  p_summary TEXT,
  p_request_id TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_ae UUID;
  v_id UUID;
BEGIN
  v_ctx_ae := public.fn_current_ae_id();
  IF v_ctx_ae IS NULL OR v_ctx_ae <> p_ae_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: audit log write requires matching app.accounting_entity_id'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.audit_logs (
    accounting_entity_id,
    site_id,
    actor_user_id,
    actor_name,
    actor_role,
    action,
    entity_table,
    entity_id,
    document_number,
    summary,
    request_id
  )
  VALUES (
    p_ae_id,
    p_site_id,
    p_actor_user_id,
    p_actor_name,
    p_actor_role,
    p_action,
    p_entity_table,
    p_entity_id,
    p_document_number,
    p_summary,
    p_request_id
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_append_audit_log(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_append_audit_log(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT, TEXT) TO mizan_app, mizan_internal;
