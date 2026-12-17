-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0010: Phase 2-D P0 Accounting Integrity Remediation
--
-- Scope (ADR-023 / Phase 2-D P0 Remediation — PostgreSQL 16 & 17 Compatible):
--   P0-A: Enforce true Append-Only immutability on posted financial documents across
--         mizan_app, mizan_internal, and direct role/owner access; revoke UPDATE/DELETE/TRUNCATE
--         on posted-only tables (fx_revaluation_runs, cash_receipts, invoice_payment_allocations);
--         revoke DELETE/TRUNCATE on all financial document & child line tables from PUBLIC,
--         mizan_app, and mizan_internal; attach BEFORE TRUNCATE triggers; add independent
--         reversal linkage (reversal_of_id) so posted originals are never mutated to 'reversed'.
--   P0-B: Fix multi-currency Subledger-to-GL reconciliation (v_reconciliation_ar,
--         v_reconciliation_ap, v_reconciliation_cash) using exact NUMERIC->BIGINT historical
--         Direct-Quote FX conversion with neutral currency scales (0..6) and symmetric
--         HALF_AWAY_FROM_ZERO rounding; store historical base_amount_minor / base_allocated_minor
--         and fail closed when base currency, historical rate, currency scale, or control
--         account mapping is missing or ambiguous.
--   P0-C: Fix BIGINT intermediate overflow in v_reconciliation_inventory by casting
--         remaining_qty_scaled and unit_cost_minor to NUMERIC before multiplication, dividing by
--         exact 10^unit_scale with symmetric HALF_AWAY_FROM_ZERO rounding, and explicitly failing
--         if final inventory valuation is negative or exceeds signed 64-bit BIGINT bounds.
--   P0-F: Historical Documentation Correction (without modifying immutable Migration 0008):
--         Migration 0008_v1_0_modules_debit_note_and_reconciliation.sql created 26 tenant tables
--         with ENABLE + FORCE ROW LEVEL SECURITY (its internal line-571 comment historically read
--         "ALL 22 New Tables"; the actual table count created in 0008 is 26).
--
-- STRICT INVARIANTS:
--   - ZERO floating-point SQL types anywhere (BIGINT for minor units, NUMERIC for exact math).
--   - All views remain WITH (security_invoker = true) under ENABLE + FORCE RLS.
--   - Forward-only safe: preserves existing data from migrations 0001..0009.
-- =============================================================================

-- =============================================================================
-- SECTION 1 (P0-B & P0-C): Exact Pure-Decimal Arithmetic & Conversion Helpers
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_pow10_numeric(p_exp INTEGER)
RETURNS NUMERIC
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  CASE p_exp
    WHEN 0 THEN RETURN 1::NUMERIC;
    WHEN 1 THEN RETURN 10::NUMERIC;
    WHEN 2 THEN RETURN 100::NUMERIC;
    WHEN 3 THEN RETURN 1000::NUMERIC;
    WHEN 4 THEN RETURN 10000::NUMERIC;
    WHEN 5 THEN RETURN 100000::NUMERIC;
    WHEN 6 THEN RETURN 1000000::NUMERIC;
    ELSE
      RAISE EXCEPTION 'INVALID_DECIMAL_SCALE: exponent % must be between 0 and 6', p_exp
        USING ERRCODE = '22023';
  END CASE;
END;
$$;

-- Exact symmetric HALF_AWAY_FROM_ZERO integer division on exact NUMERIC integers.
-- Matches backend-core/src/accounting/money-engine.ts divideRoundHalfAwayFromZero bit-for-bit.
CREATE OR REPLACE FUNCTION public.fn_divide_round_half_away_numeric(
  p_numerator NUMERIC,
  p_denominator NUMERIC
)
RETURNS NUMERIC
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_abs_num NUMERIC;
  v_quot NUMERIC;
  v_rem NUMERIC;
BEGIN
  IF p_denominator <= 0::NUMERIC THEN
    RAISE EXCEPTION 'INVALID_DIVISOR: denominator % must be strictly positive', p_denominator
      USING ERRCODE = '22012';
  END IF;

  v_abs_num := ABS(p_numerator);
  v_quot := DIV(v_abs_num, p_denominator);
  v_rem := MOD(v_abs_num, p_denominator);

  IF (v_rem * 2::NUMERIC) >= p_denominator THEN
    v_quot := v_quot + 1::NUMERIC;
  END IF;

  IF p_numerator < 0::NUMERIC THEN
    RETURN -v_quot;
  END IF;
  RETURN v_quot;
END;
$$;

-- Checked conversion from exact integer NUMERIC to signed 64-bit BIGINT.
-- Explicitly raises 22003 on overflow; never truncates or wraps silently.
CREATE OR REPLACE FUNCTION public.fn_checked_numeric_to_bigint(
  p_value NUMERIC,
  p_context TEXT
)
RETURNS BIGINT
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_value < -9223372036854775808::NUMERIC OR p_value > 9223372036854775807::NUMERIC THEN
    RAISE EXCEPTION 'ACCOUNTING_BIGINT_OVERFLOW: % value % exceeds signed 64-bit BIGINT bounds', p_context, p_value
      USING ERRCODE = '22003';
  END IF;
  RETURN p_value::BIGINT;
END;
$$;

-- Checked inventory valuation conversion: rejects negative valuation and INT64 overflow.
CREATE OR REPLACE FUNCTION public.fn_checked_inventory_valuation_bigint(
  p_value NUMERIC
)
RETURNS BIGINT
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_value < 0::NUMERIC THEN
    RAISE EXCEPTION 'INVALID_NEGATIVE_INVENTORY_VALUE: inventory valuation % cannot be negative', p_value
      USING ERRCODE = '23514';
  END IF;
  IF p_value > 9223372036854775807::NUMERIC THEN
    RAISE EXCEPTION 'INVENTORY_VALUATION_OVERFLOW: inventory valuation % exceeds signed 64-bit BIGINT maximum (9223372036854775807)', p_value
      USING ERRCODE = '22003';
  END IF;
  RETURN p_value::BIGINT;
END;
$$;

-- Exact Direct-Quote FX conversion from transaction minor units to base minor units.
-- Formula: ROUND_HALF_AWAY_FROM_ZERO(amount_minor * (exchange_rate * 10^6) * 10^(base_scale - txn_scale) / 10^6)
-- Matches money-engine.ts convertMinorToBase bit-for-bit across all neutral scales 0..6.
CREATE OR REPLACE FUNCTION public.fn_convert_minor_to_base_numeric(
  p_amount_minor BIGINT,
  p_exchange_rate NUMERIC,
  p_txn_scale SMALLINT,
  p_base_scale SMALLINT
)
RETURNS BIGINT
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_rate_scaled NUMERIC;
  v_scale_diff INTEGER;
  v_numerator NUMERIC;
  v_denominator NUMERIC;
  v_rounded NUMERIC;
BEGIN
  IF p_exchange_rate <= 0::NUMERIC THEN
    RAISE EXCEPTION 'INVALID_EXCHANGE_RATE: exchange_rate % must be strictly positive', p_exchange_rate
      USING ERRCODE = '23514';
  END IF;
  IF p_txn_scale < 0 OR p_txn_scale > 6 OR p_base_scale < 0 OR p_base_scale > 6 THEN
    RAISE EXCEPTION 'INVALID_CURRENCY_SCALE: txn_scale=%, base_scale=% must be within 0..6', p_txn_scale, p_base_scale
      USING ERRCODE = '22023';
  END IF;

  v_rate_scaled := ROUND(p_exchange_rate * 1000000::NUMERIC, 0);
  IF v_rate_scaled <= 0::NUMERIC THEN
    RAISE EXCEPTION 'INVALID_EXCHANGE_RATE: scaled exchange_rate must be positive'
      USING ERRCODE = '23514';
  END IF;

  IF p_txn_scale = p_base_scale AND v_rate_scaled = 1000000::NUMERIC THEN
    RETURN p_amount_minor;
  END IF;

  v_scale_diff := p_base_scale::INTEGER - p_txn_scale::INTEGER;
  IF v_scale_diff >= 0 THEN
    v_numerator := p_amount_minor::NUMERIC * v_rate_scaled * public.fn_pow10_numeric(v_scale_diff);
    v_denominator := 1000000::NUMERIC;
  ELSE
    v_numerator := p_amount_minor::NUMERIC * v_rate_scaled;
    v_denominator := 1000000::NUMERIC * public.fn_pow10_numeric(-v_scale_diff);
  END IF;

  v_rounded := public.fn_divide_round_half_away_numeric(v_numerator, v_denominator);
  RETURN public.fn_checked_numeric_to_bigint(v_rounded, 'FX_BASE_CONVERSION');
END;
$$;

GRANT EXECUTE ON FUNCTION public.fn_pow10_numeric(INTEGER) TO mizan_app, mizan_internal;
GRANT EXECUTE ON FUNCTION public.fn_divide_round_half_away_numeric(NUMERIC, NUMERIC) TO mizan_app, mizan_internal;
GRANT EXECUTE ON FUNCTION public.fn_checked_numeric_to_bigint(NUMERIC, TEXT) TO mizan_app, mizan_internal;
GRANT EXECUTE ON FUNCTION public.fn_checked_inventory_valuation_bigint(NUMERIC) TO mizan_app, mizan_internal;
GRANT EXECUTE ON FUNCTION public.fn_convert_minor_to_base_numeric(BIGINT, NUMERIC, SMALLINT, SMALLINT) TO mizan_app, mizan_internal;

-- =============================================================================
-- SECTION 2 (P0-A & P0-B): Additive Forward-Only Columns (Reversal Linkage + Base Amounts)
-- Note: Columns and backfill execute BEFORE attaching posted-immutability triggers so
--       pre-existing 0001..0009 rows are safely upgraded without losing any data.
-- =============================================================================

-- 2.1 Independent reversal linkage (reversal_of_id) on reversal-capable financial documents
ALTER TABLE public.debit_notes
  ADD COLUMN IF NOT EXISTS reversal_of_id UUID NULL;
ALTER TABLE public.sales_returns
  ADD COLUMN IF NOT EXISTS reversal_of_id UUID NULL;
ALTER TABLE public.purchase_returns
  ADD COLUMN IF NOT EXISTS reversal_of_id UUID NULL;
ALTER TABLE public.sales_invoices
  ADD COLUMN IF NOT EXISTS reversal_of_id UUID NULL;
ALTER TABLE public.supplier_invoices
  ADD COLUMN IF NOT EXISTS reversal_of_id UUID NULL;
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS reversal_of_id UUID NULL;
ALTER TABLE public.cash_receipts
  ADD COLUMN IF NOT EXISTS reversal_of_id UUID NULL;
ALTER TABLE public.depreciation_runs
  ADD COLUMN IF NOT EXISTS reversal_of_id UUID NULL;

DO $$
DECLARE
  v_tbl TEXT;
  v_tables TEXT[] := ARRAY[
    'debit_notes',
    'sales_returns',
    'purchase_returns',
    'sales_invoices',
    'supplier_invoices',
    'payments',
    'cash_receipts',
    'depreciation_runs'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_tables LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'uq_' || v_tbl || '_reversal_of'
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I UNIQUE (accounting_entity_id, reversal_of_id)',
        v_tbl,
        'uq_' || v_tbl || '_reversal_of'
      );
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'fk_' || v_tbl || '_reversal_of'
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (accounting_entity_id, reversal_of_id) REFERENCES public.%I (accounting_entity_id, id)',
        v_tbl,
        'fk_' || v_tbl || '_reversal_of',
        v_tbl
      );
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'chk_' || v_tbl || '_no_self_reversal'
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (reversal_of_id IS NULL OR reversal_of_id <> id)',
        v_tbl,
        'chk_' || v_tbl || '_no_self_reversal'
      );
    END IF;
  END LOOP;
END $$;

-- 2.2 Historical base-currency minor amounts on multi-currency subledger documents
ALTER TABLE public.sales_invoices
  ADD COLUMN IF NOT EXISTS base_amount_minor BIGINT NULL CHECK (base_amount_minor IS NULL OR base_amount_minor >= 0);

ALTER TABLE public.sales_returns
  ADD COLUMN IF NOT EXISTS base_amount_minor BIGINT NULL CHECK (base_amount_minor IS NULL OR base_amount_minor >= 0);

ALTER TABLE public.supplier_invoices
  ADD COLUMN IF NOT EXISTS base_amount_minor BIGINT NULL CHECK (base_amount_minor IS NULL OR base_amount_minor >= 0);

ALTER TABLE public.purchase_returns
  ADD COLUMN IF NOT EXISTS base_amount_minor BIGINT NULL CHECK (base_amount_minor IS NULL OR base_amount_minor >= 0);

ALTER TABLE public.cash_receipts
  ADD COLUMN IF NOT EXISTS base_amount_minor BIGINT NULL CHECK (base_amount_minor IS NULL OR base_amount_minor > 0);

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS base_amount_minor BIGINT NULL CHECK (base_amount_minor IS NULL OR base_amount_minor > 0);

ALTER TABLE public.invoice_payment_allocations
  ADD COLUMN IF NOT EXISTS base_allocated_minor BIGINT NULL CHECK (base_allocated_minor IS NULL OR base_allocated_minor > 0);

-- 2.3 Safe historical backfill for existing 0001..0009 rows
-- Only backfills rows where the entity has EXACTLY ONE base currency (is_base = true) and
-- both transaction and base currency scales exist. Leaves NULL otherwise (fail-closed!).
WITH single_base AS (
  SELECT accounting_entity_id, MIN(minor_unit_scale)::SMALLINT AS base_scale
  FROM public.currencies
  WHERE is_base = true
  GROUP BY accounting_entity_id
  HAVING COUNT(*) = 1
)
UPDATE public.sales_invoices si
SET base_amount_minor = public.fn_convert_minor_to_base_numeric(
  si.grand_total_minor,
  si.exchange_rate,
  tc.minor_unit_scale,
  sb.base_scale
)
FROM single_base sb
JOIN public.currencies tc
  ON tc.accounting_entity_id = sb.accounting_entity_id
WHERE si.accounting_entity_id = sb.accounting_entity_id
  AND tc.code = si.currency_code
  AND si.base_amount_minor IS NULL
  AND si.exchange_rate > 0;

WITH single_base AS (
  SELECT accounting_entity_id, MIN(minor_unit_scale)::SMALLINT AS base_scale
  FROM public.currencies
  WHERE is_base = true
  GROUP BY accounting_entity_id
  HAVING COUNT(*) = 1
)
UPDATE public.sales_returns sr
SET base_amount_minor = public.fn_convert_minor_to_base_numeric(
  sr.total_minor,
  sr.exchange_rate,
  tc.minor_unit_scale,
  sb.base_scale
)
FROM single_base sb
JOIN public.currencies tc
  ON tc.accounting_entity_id = sb.accounting_entity_id
WHERE sr.accounting_entity_id = sb.accounting_entity_id
  AND tc.code = sr.currency_code
  AND sr.base_amount_minor IS NULL
  AND sr.exchange_rate > 0;

WITH single_base AS (
  SELECT accounting_entity_id, MIN(minor_unit_scale)::SMALLINT AS base_scale
  FROM public.currencies
  WHERE is_base = true
  GROUP BY accounting_entity_id
  HAVING COUNT(*) = 1
)
UPDATE public.supplier_invoices si
SET base_amount_minor = public.fn_convert_minor_to_base_numeric(
  si.grand_total_minor,
  si.exchange_rate,
  tc.minor_unit_scale,
  sb.base_scale
)
FROM single_base sb
JOIN public.currencies tc
  ON tc.accounting_entity_id = sb.accounting_entity_id
WHERE si.accounting_entity_id = sb.accounting_entity_id
  AND tc.code = si.currency_code
  AND si.base_amount_minor IS NULL
  AND si.exchange_rate > 0;

WITH single_base AS (
  SELECT accounting_entity_id, MIN(minor_unit_scale)::SMALLINT AS base_scale
  FROM public.currencies
  WHERE is_base = true
  GROUP BY accounting_entity_id
  HAVING COUNT(*) = 1
)
UPDATE public.purchase_returns pr
SET base_amount_minor = public.fn_convert_minor_to_base_numeric(
  pr.total_minor,
  pr.exchange_rate,
  tc.minor_unit_scale,
  sb.base_scale
)
FROM single_base sb
JOIN public.currencies tc
  ON tc.accounting_entity_id = sb.accounting_entity_id
WHERE pr.accounting_entity_id = sb.accounting_entity_id
  AND tc.code = pr.currency_code
  AND pr.base_amount_minor IS NULL
  AND pr.exchange_rate > 0;

WITH single_base AS (
  SELECT accounting_entity_id, MIN(minor_unit_scale)::SMALLINT AS base_scale
  FROM public.currencies
  WHERE is_base = true
  GROUP BY accounting_entity_id
  HAVING COUNT(*) = 1
)
UPDATE public.cash_receipts cr
SET base_amount_minor = public.fn_convert_minor_to_base_numeric(
  cr.amount_minor,
  cr.exchange_rate,
  tc.minor_unit_scale,
  sb.base_scale
)
FROM single_base sb
JOIN public.currencies tc
  ON tc.accounting_entity_id = sb.accounting_entity_id
WHERE cr.accounting_entity_id = sb.accounting_entity_id
  AND tc.code = cr.currency_code
  AND cr.base_amount_minor IS NULL
  AND cr.exchange_rate > 0;

WITH single_base AS (
  SELECT accounting_entity_id, MIN(minor_unit_scale)::SMALLINT AS base_scale
  FROM public.currencies
  WHERE is_base = true
  GROUP BY accounting_entity_id
  HAVING COUNT(*) = 1
)
UPDATE public.payments py
SET base_amount_minor = public.fn_convert_minor_to_base_numeric(
  py.amount_minor,
  py.exchange_rate,
  tc.minor_unit_scale,
  sb.base_scale
)
FROM single_base sb
JOIN public.currencies tc
  ON tc.accounting_entity_id = sb.accounting_entity_id
WHERE py.accounting_entity_id = sb.accounting_entity_id
  AND tc.code = py.currency_code
  AND py.base_amount_minor IS NULL
  AND py.exchange_rate > 0;

-- Allocation base clearing uses the linked sales_invoice historical carrying rate
WITH single_base AS (
  SELECT accounting_entity_id, MIN(minor_unit_scale)::SMALLINT AS base_scale
  FROM public.currencies
  WHERE is_base = true
  GROUP BY accounting_entity_id
  HAVING COUNT(*) = 1
)
UPDATE public.invoice_payment_allocations ipa
SET base_allocated_minor = public.fn_convert_minor_to_base_numeric(
  ipa.allocated_minor,
  si.exchange_rate,
  tc.minor_unit_scale,
  sb.base_scale
)
FROM public.sales_invoices si
JOIN single_base sb
  ON sb.accounting_entity_id = si.accounting_entity_id
JOIN public.currencies tc
  ON tc.accounting_entity_id = si.accounting_entity_id
 AND tc.code = si.currency_code
WHERE ipa.accounting_entity_id = si.accounting_entity_id
  AND ipa.sales_invoice_id = si.id
  AND ipa.base_allocated_minor IS NULL
  AND si.exchange_rate > 0;

-- =============================================================================
-- SECTION 3 (P0-B): Automatic Historical base_amount_minor Population Triggers
-- Computes exact historical base_amount_minor on INSERT (and draft UPDATE) using
-- the document's own historical exchange_rate + entity currency scales (never latest FX).
-- Leaves NULL (fail-closed) if base currency is missing/ambiguous or scale missing.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_populate_document_base_amount_minor()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_amount_col TEXT := TG_ARGV[0];
  v_amount_minor BIGINT;
  v_base_count INTEGER;
  v_base_scale SMALLINT;
  v_txn_scale SMALLINT;
  v_should_compute BOOLEAN := false;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_should_compute := (NEW.base_amount_minor IS NULL);
  ELSIF TG_OP = 'UPDATE' THEN
    -- Recompute on draft updates if amount/rate/currency changed and caller did not set a new base_amount_minor
    IF NEW.base_amount_minor IS NULL THEN
      v_should_compute := true;
    ELSIF NEW.base_amount_minor IS NOT DISTINCT FROM OLD.base_amount_minor
      AND (
        NEW.exchange_rate IS DISTINCT FROM OLD.exchange_rate
        OR NEW.currency_code IS DISTINCT FROM OLD.currency_code
        OR (to_jsonb(NEW)->>v_amount_col) IS DISTINCT FROM (to_jsonb(OLD)->>v_amount_col)
      ) THEN
      v_should_compute := true;
    END IF;
  END IF;

  IF NOT v_should_compute THEN
    RETURN NEW;
  END IF;

  v_amount_minor := (to_jsonb(NEW)->>v_amount_col)::BIGINT;

  SELECT COUNT(*)::INTEGER, MIN(minor_unit_scale)::SMALLINT
    INTO v_base_count, v_base_scale
  FROM public.currencies
  WHERE accounting_entity_id = NEW.accounting_entity_id
    AND is_base = true;

  IF v_base_count <> 1 OR v_base_scale IS NULL THEN
    NEW.base_amount_minor := NULL;
    RETURN NEW;
  END IF;

  SELECT minor_unit_scale
    INTO v_txn_scale
  FROM public.currencies
  WHERE accounting_entity_id = NEW.accounting_entity_id
    AND code = NEW.currency_code;

  IF v_txn_scale IS NULL OR NEW.exchange_rate IS NULL OR NEW.exchange_rate <= 0 THEN
    NEW.base_amount_minor := NULL;
    RETURN NEW;
  END IF;

  NEW.base_amount_minor := public.fn_convert_minor_to_base_numeric(
    v_amount_minor,
    NEW.exchange_rate,
    v_txn_scale,
    v_base_scale
  );
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_populate_document_base_amount_minor() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_sales_invoices_populate_base ON public.sales_invoices;
CREATE TRIGGER trg_sales_invoices_populate_base
BEFORE INSERT OR UPDATE ON public.sales_invoices
FOR EACH ROW EXECUTE FUNCTION public.fn_populate_document_base_amount_minor('grand_total_minor');

DROP TRIGGER IF EXISTS trg_sales_returns_populate_base ON public.sales_returns;
CREATE TRIGGER trg_sales_returns_populate_base
BEFORE INSERT OR UPDATE ON public.sales_returns
FOR EACH ROW EXECUTE FUNCTION public.fn_populate_document_base_amount_minor('total_minor');

DROP TRIGGER IF EXISTS trg_supplier_invoices_populate_base ON public.supplier_invoices;
CREATE TRIGGER trg_supplier_invoices_populate_base
BEFORE INSERT OR UPDATE ON public.supplier_invoices
FOR EACH ROW EXECUTE FUNCTION public.fn_populate_document_base_amount_minor('grand_total_minor');

DROP TRIGGER IF EXISTS trg_purchase_returns_populate_base ON public.purchase_returns;
CREATE TRIGGER trg_purchase_returns_populate_base
BEFORE INSERT OR UPDATE ON public.purchase_returns
FOR EACH ROW EXECUTE FUNCTION public.fn_populate_document_base_amount_minor('total_minor');

DROP TRIGGER IF EXISTS trg_cash_receipts_populate_base ON public.cash_receipts;
CREATE TRIGGER trg_cash_receipts_populate_base
BEFORE INSERT OR UPDATE ON public.cash_receipts
FOR EACH ROW EXECUTE FUNCTION public.fn_populate_document_base_amount_minor('amount_minor');

DROP TRIGGER IF EXISTS trg_payments_populate_base ON public.payments;
CREATE TRIGGER trg_payments_populate_base
BEFORE INSERT OR UPDATE ON public.payments
FOR EACH ROW EXECUTE FUNCTION public.fn_populate_document_base_amount_minor('amount_minor');

-- Allocation base clearing trigger (uses linked invoice historical carrying FX rate)
CREATE OR REPLACE FUNCTION public.fn_populate_allocation_base_minor()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_inv_rate NUMERIC(18,6);
  v_inv_currency TEXT;
  v_base_count INTEGER;
  v_base_scale SMALLINT;
  v_txn_scale SMALLINT;
BEGIN
  IF NEW.base_allocated_minor IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT si.exchange_rate, si.currency_code
    INTO v_inv_rate, v_inv_currency
  FROM public.sales_invoices si
  WHERE si.accounting_entity_id = NEW.accounting_entity_id
    AND si.id = NEW.sales_invoice_id;

  SELECT COUNT(*)::INTEGER, MIN(minor_unit_scale)::SMALLINT
    INTO v_base_count, v_base_scale
  FROM public.currencies
  WHERE accounting_entity_id = NEW.accounting_entity_id
    AND is_base = true;

  IF v_base_count <> 1 OR v_base_scale IS NULL OR v_inv_rate IS NULL OR v_inv_rate <= 0 THEN
    NEW.base_allocated_minor := NULL;
    RETURN NEW;
  END IF;

  SELECT minor_unit_scale
    INTO v_txn_scale
  FROM public.currencies
  WHERE accounting_entity_id = NEW.accounting_entity_id
    AND code = v_inv_currency;

  IF v_txn_scale IS NULL THEN
    NEW.base_allocated_minor := NULL;
    RETURN NEW;
  END IF;

  NEW.base_allocated_minor := public.fn_convert_minor_to_base_numeric(
    NEW.allocated_minor,
    v_inv_rate,
    v_txn_scale,
    v_base_scale
  );
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_populate_allocation_base_minor() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_invoice_payment_allocations_populate_base ON public.invoice_payment_allocations;
CREATE TRIGGER trg_invoice_payment_allocations_populate_base
BEFORE INSERT ON public.invoice_payment_allocations
FOR EACH ROW EXECUTE FUNCTION public.fn_populate_allocation_base_minor();

-- =============================================================================
-- SECTION 4 (P0-A): True Append-Only Enforcement, Reversal Validation & Privilege Hardening
-- =============================================================================

-- 4.1 Strict privilege revocations across PUBLIC, mizan_app, AND mizan_internal
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.fx_revaluation_runs FROM PUBLIC, mizan_app, mizan_internal;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.cash_receipts FROM PUBLIC, mizan_app, mizan_internal;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.invoice_payment_allocations FROM PUBLIC, mizan_app, mizan_internal;

DO $$
DECLARE
  v_tbl TEXT;
  v_fin_tables TEXT[] := ARRAY[
    'journal_entries',
    'postings',
    'audit_logs',
    'exchange_rates',
    'stock_movements',
    'document_state_events',
    'sales_invoices',
    'sales_invoice_lines',
    'supplier_invoices',
    'supplier_invoice_lines',
    'sales_returns',
    'purchase_returns',
    'debit_notes',
    'payments',
    'voucher_lines',
    'depreciation_runs',
    'expenses',
    'goods_receipts',
    'bank_reconciliations',
    'stock_counts',
    'stock_count_lines'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_fin_tables LOOP
    EXECUTE format('REVOKE DELETE, TRUNCATE ON TABLE public.%I FROM PUBLIC, mizan_app, mizan_internal', v_tbl);
  END LOOP;
END $$;

-- 4.2 Strict row-level Append-Only triggers on posted-only tables
DROP TRIGGER IF EXISTS trg_fx_revaluation_runs_append_only ON public.fx_revaluation_runs;
CREATE TRIGGER trg_fx_revaluation_runs_append_only
BEFORE UPDATE OR DELETE ON public.fx_revaluation_runs
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_append_only();

DROP TRIGGER IF EXISTS trg_cash_receipts_append_only ON public.cash_receipts;
CREATE TRIGGER trg_cash_receipts_append_only
BEFORE UPDATE OR DELETE ON public.cash_receipts
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_append_only();

DROP TRIGGER IF EXISTS trg_invoice_payment_allocations_append_only ON public.invoice_payment_allocations;
CREATE TRIGGER trg_invoice_payment_allocations_append_only
BEFORE UPDATE OR DELETE ON public.invoice_payment_allocations
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_append_only();

-- 4.3 Statement-level BEFORE TRUNCATE triggers across ALL financial ledger & document tables
DO $$
DECLARE
  v_tbl TEXT;
  v_trunc_tables TEXT[] := ARRAY[
    'journal_entries',
    'postings',
    'audit_logs',
    'exchange_rates',
    'stock_movements',
    'document_state_events',
    'fx_revaluation_runs',
    'cash_receipts',
    'invoice_payment_allocations',
    'sales_invoices',
    'sales_invoice_lines',
    'supplier_invoices',
    'supplier_invoice_lines',
    'sales_returns',
    'purchase_returns',
    'debit_notes',
    'payments',
    'voucher_lines',
    'depreciation_runs',
    'expenses',
    'goods_receipts',
    'bank_reconciliations',
    'stock_counts',
    'stock_count_lines'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_trunc_tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'trg_' || v_tbl || '_no_truncate', v_tbl);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.fn_enforce_append_only()',
      'trg_' || v_tbl || '_no_truncate',
      v_tbl
    );
  END LOOP;
END $$;

-- 4.4 Posted-Document Immutability Trigger (allows pre-post draft edits + single transition to
--     posted/finalized; strictly forbids ANY UPDATE or DELETE once posted — including edits,
--     reopening to draft, or mutating status to 'reversed' — for ALL roles including superuser!)
CREATE OR REPLACE FUNCTION public.fn_enforce_posted_document_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_old_status TEXT;
  v_new_status TEXT;
  v_mutable_states CONSTANT TEXT[] := ARRAY['draft', 'preview', 'submitted', 'approved', 'in_progress'];
BEGIN
  v_old_status := to_jsonb(OLD)->>'status';

  IF TG_OP = 'DELETE' THEN
    IF v_old_status IS NULL OR NOT (v_old_status = ANY (v_mutable_states)) THEN
      RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: DELETE on posted/finalized %.% (id=%, status=%) is forbidden; create an independent reversal document instead',
        TG_TABLE_SCHEMA, TG_TABLE_NAME, OLD.id, COALESCE(v_old_status, 'unknown')
        USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  v_new_status := to_jsonb(NEW)->>'status';

  -- Once a financial document is posted/finalized, ZERO in-place mutations are allowed.
  IF v_old_status IS NULL OR NOT (v_old_status = ANY (v_mutable_states)) THEN
    RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on posted/finalized %.% (id=%, old_status=%, new_status=%) is forbidden; create an independent reversal document linked via reversal_of_id instead',
      TG_TABLE_SCHEMA, TG_TABLE_NAME, OLD.id, COALESCE(v_old_status, 'unknown'), COALESCE(v_new_status, 'unknown')
      USING ERRCODE = '23514';
  END IF;

  -- Never allow mutating primary key or tenant boundary even on drafts
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id THEN
    RAISE EXCEPTION 'DOCUMENT_IDENTITY_IMMUTABLE: cannot mutate id or accounting_entity_id on %.%',
      TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = '23514';
  END IF;

  -- Forbid in-place transition into 'reversed'
  IF v_new_status = 'reversed' THEN
    RAISE EXCEPTION 'INVALID_REVERSAL_MUTATION: cannot set status=''reversed'' in-place on %.%; create an independent reversal document linked via reversal_of_id instead',
      TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_enforce_posted_document_immutability() FROM PUBLIC;

-- Attach posted-document immutability trigger across all lifecycle-bearing financial tables
-- (Trigger name prefixed with 'trg_a_' so it runs alphabetically BEFORE populate triggers on UPDATE)
DO $$
DECLARE
  v_tbl TEXT;
  v_posted_tables TEXT[] := ARRAY[
    'debit_notes',
    'sales_returns',
    'purchase_returns',
    'supplier_invoices',
    'sales_invoices',
    'payments',
    'depreciation_runs',
    'expenses',
    'goods_receipts',
    'bank_reconciliations',
    'stock_counts'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_posted_tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'trg_a_' || v_tbl || '_posted_immutable', v_tbl);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_posted_document_immutability()',
      'trg_a_' || v_tbl || '_posted_immutable',
      v_tbl
    );
  END LOOP;
END $$;

-- 4.5 Independent reversal document insert validator
-- Ensures reversal documents reference a posted original (never a draft or another reversal)
-- and cannot be inserted directly with status='reversed' without proper linkage.
CREATE OR REPLACE FUNCTION public.fn_validate_reversal_document_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_new_json JSONB := to_jsonb(NEW);
  v_status TEXT := v_new_json->>'status';
  v_reversal_of_id UUID := NULLIF(v_new_json->>'reversal_of_id', '')::UUID;
  v_orig_status TEXT;
  v_orig_reversal_of UUID;
  v_found_count INTEGER := 0;
BEGIN
  IF v_status = 'reversed' THEN
    RAISE EXCEPTION 'INVALID_REVERSAL_MUTATION: insert with status=''reversed'' on %.% is forbidden; post an independent reversal document with status=''posted'' and reversal_of_id=<original_id>',
      TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = '23514';
  END IF;

  IF v_reversal_of_id IS NOT NULL THEN
    IF v_status IS NOT NULL AND v_status <> 'posted' THEN
      RAISE EXCEPTION 'INVALID_REVERSAL_DOCUMENT: reversal document on %.% must be posted (got status=%)',
        TG_TABLE_SCHEMA, TG_TABLE_NAME, v_status
        USING ERRCODE = '23514';
    END IF;

    IF TG_TABLE_NAME = 'cash_receipts' THEN
      EXECUTE format(
        'SELECT NULL::TEXT, reversal_of_id FROM public.%I WHERE accounting_entity_id = $1 AND id = $2',
        TG_TABLE_NAME
      ) INTO v_orig_status, v_orig_reversal_of USING NEW.accounting_entity_id, v_reversal_of_id;
      GET DIAGNOSTICS v_found_count = ROW_COUNT;
      IF v_found_count = 0 THEN
        RAISE EXCEPTION 'REVERSAL_ORIGINAL_NOT_FOUND: original %.% id=% not found in entity', TG_TABLE_SCHEMA, TG_TABLE_NAME, v_reversal_of_id
          USING ERRCODE = '23503';
      END IF;
      IF v_orig_reversal_of IS NOT NULL THEN
        RAISE EXCEPTION 'DOUBLE_REVERSAL_FORBIDDEN: cannot reverse a reversal document on %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
          USING ERRCODE = '23514';
      END IF;
    ELSE
      EXECUTE format(
        'SELECT status, reversal_of_id FROM public.%I WHERE accounting_entity_id = $1 AND id = $2',
        TG_TABLE_NAME
      ) INTO v_orig_status, v_orig_reversal_of USING NEW.accounting_entity_id, v_reversal_of_id;
      GET DIAGNOSTICS v_found_count = ROW_COUNT;
      IF v_found_count = 0 THEN
        RAISE EXCEPTION 'REVERSAL_ORIGINAL_NOT_FOUND: original %.% id=% not found in entity', TG_TABLE_SCHEMA, TG_TABLE_NAME, v_reversal_of_id
          USING ERRCODE = '23503';
      END IF;
      IF v_orig_status <> 'posted' THEN
        RAISE EXCEPTION 'REVERSAL_REQUIRES_POSTED_ORIGINAL: cannot reverse %.% id=% in status=%',
          TG_TABLE_SCHEMA, TG_TABLE_NAME, v_reversal_of_id, COALESCE(v_orig_status, 'unknown')
          USING ERRCODE = '23514';
      END IF;
      IF v_orig_reversal_of IS NOT NULL THEN
        RAISE EXCEPTION 'DOUBLE_REVERSAL_FORBIDDEN: cannot reverse a reversal document on %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_validate_reversal_document_insert() FROM PUBLIC;

DO $$
DECLARE
  v_tbl TEXT;
  v_rev_tables TEXT[] := ARRAY[
    'debit_notes',
    'sales_returns',
    'purchase_returns',
    'sales_invoices',
    'supplier_invoices',
    'payments',
    'cash_receipts',
    'depreciation_runs'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_rev_tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'trg_a_' || v_tbl || '_validate_reversal', v_tbl);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.fn_validate_reversal_document_insert()',
      'trg_a_' || v_tbl || '_validate_reversal',
      v_tbl
    );
  END LOOP;
END $$;

-- 4.6 Guard child line tables against UPDATE/DELETE once parent financial document is posted
CREATE OR REPLACE FUNCTION public.fn_guard_posted_child_lines_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_parent_status TEXT;
BEGIN
  IF TG_TABLE_NAME = 'sales_invoice_lines' THEN
    SELECT status INTO v_parent_status
    FROM public.sales_invoices
    WHERE accounting_entity_id = OLD.accounting_entity_id
      AND id = OLD.sales_invoice_id;
    IF v_parent_status IS NULL OR v_parent_status <> 'draft' THEN
      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: % on sales_invoice_lines forbidden for non-draft sales_invoice %',
        TG_OP, OLD.sales_invoice_id
        USING ERRCODE = '23514';
    END IF;
  ELSIF TG_TABLE_NAME = 'supplier_invoice_lines' THEN
    SELECT status INTO v_parent_status
    FROM public.supplier_invoices
    WHERE accounting_entity_id = OLD.accounting_entity_id
      AND id = OLD.supplier_invoice_id;
    IF v_parent_status IS NULL OR v_parent_status <> 'draft' THEN
      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: % on supplier_invoice_lines forbidden for non-draft supplier_invoice %',
        TG_OP, OLD.supplier_invoice_id
        USING ERRCODE = '23514';
    END IF;
  ELSIF TG_TABLE_NAME = 'voucher_lines' THEN
    IF OLD.voucher_type = 'cash_receipt' THEN
      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: % on cash_receipt voucher_lines is forbidden', TG_OP
        USING ERRCODE = '23514';
    ELSIF OLD.voucher_type = 'payment' THEN
      SELECT status INTO v_parent_status
      FROM public.payments
      WHERE accounting_entity_id = OLD.accounting_entity_id
        AND id = OLD.voucher_id;
      IF v_parent_status IS NULL OR v_parent_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: % on voucher_lines forbidden for non-draft payment %',
          TG_OP, OLD.voucher_id
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_posted_child_lines_immutable() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_sales_invoice_lines_posted_immutable ON public.sales_invoice_lines;
CREATE TRIGGER trg_sales_invoice_lines_posted_immutable
BEFORE UPDATE OR DELETE ON public.sales_invoice_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_posted_child_lines_immutable();

DROP TRIGGER IF EXISTS trg_supplier_invoice_lines_posted_immutable ON public.supplier_invoice_lines;
CREATE TRIGGER trg_supplier_invoice_lines_posted_immutable
BEFORE UPDATE OR DELETE ON public.supplier_invoice_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_posted_child_lines_immutable();

DROP TRIGGER IF EXISTS trg_voucher_lines_posted_immutable ON public.voucher_lines;
CREATE TRIGGER trg_voucher_lines_posted_immutable
BEFORE UPDATE OR DELETE ON public.voucher_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_posted_child_lines_immutable();

-- =============================================================================
-- SECTION 5 (P0-B & P0-C): Rebuilt Multi-Currency & Overflow-Safe Reconciliation Views
-- All 4 views enforce:
--   - WITH (security_invoker = true) under ENABLE + FORCE RLS
--   - Exact base-currency minor unit reconciliation (NEVER summing raw foreign minor units)
--   - Historical per-document exchange_rate + neutral currency scales (0..6)
--   - Independent reversal documents (reversal_of_id IS NOT NULL) negate original amounts
--   - Explicit Fail-Closed behavior when control account unmapped, base currency missing/
--     ambiguous, or any posted document lacks valid historical base_amount_minor/scale
--   - Exact NUMERIC intermediate math with checked BIGINT bounds (zero FLOAT/REAL/DOUBLE)
-- =============================================================================

-- 5.1 AR Reconciliation (Multi-Currency Base-Unit Exact + Fail-Closed)
CREATE OR REPLACE VIEW public.v_reconciliation_ar
WITH (security_invoker = true) AS
WITH scope AS (
  SELECT public.fn_current_ae_id() AS accounting_entity_id
),
base_cfg AS (
  SELECT
    s.accounting_entity_id,
    (
      SELECT COUNT(*)::INTEGER
      FROM public.currencies c
      WHERE c.accounting_entity_id = s.accounting_entity_id
        AND c.is_base = true
    ) AS base_currency_count
  FROM scope s
),
ctrl AS (
  SELECT pm.accounting_entity_id, pm.account_id
  FROM public.posting_maps pm
  JOIN scope s ON s.accounting_entity_id = pm.accounting_entity_id
  WHERE pm.mapping_key = 'ar_control' AND pm.is_active = true
),
inv_agg AS (
  SELECT
    COALESCE(SUM(
      CASE
        WHEN si.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL THEN 0::NUMERIC
        WHEN si.reversal_of_id IS NOT NULL THEN -(si.base_amount_minor::NUMERIC)
        ELSE si.base_amount_minor::NUMERIC
      END
    ), 0::NUMERIC) AS total_num,
    COUNT(*) FILTER (WHERE si.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL) AS missing_cnt
  FROM public.sales_invoices si
  JOIN scope s ON s.accounting_entity_id = si.accounting_entity_id
  LEFT JOIN public.currencies tc
    ON tc.accounting_entity_id = si.accounting_entity_id
   AND tc.code = si.currency_code
  WHERE si.status = 'posted'
),
ret_agg AS (
  SELECT
    COALESCE(SUM(
      CASE
        WHEN sr.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL THEN 0::NUMERIC
        WHEN sr.reversal_of_id IS NOT NULL THEN -(sr.base_amount_minor::NUMERIC)
        ELSE sr.base_amount_minor::NUMERIC
      END
    ), 0::NUMERIC) AS total_num,
    COUNT(*) FILTER (WHERE sr.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL) AS missing_cnt
  FROM public.sales_returns sr
  JOIN scope s ON s.accounting_entity_id = sr.accounting_entity_id
  LEFT JOIN public.currencies tc
    ON tc.accounting_entity_id = sr.accounting_entity_id
   AND tc.code = sr.currency_code
  WHERE sr.status = 'posted'
),
alloc_agg AS (
  SELECT
    COALESCE(SUM(
      CASE
        WHEN ipa.base_allocated_minor IS NULL THEN 0::NUMERIC
        ELSE ipa.base_allocated_minor::NUMERIC
      END
    ), 0::NUMERIC) AS total_num,
    COUNT(*) FILTER (WHERE ipa.base_allocated_minor IS NULL) AS missing_cnt
  FROM public.invoice_payment_allocations ipa
  JOIN scope s ON s.accounting_entity_id = ipa.accounting_entity_id
),
gl_agg AS (
  SELECT COALESCE(SUM(p.base_amount_minor::NUMERIC), 0::NUMERIC) AS gl_num
  FROM public.postings p
  JOIN ctrl c
    ON c.accounting_entity_id = p.accounting_entity_id
   AND c.account_id = p.account_id
),
calc AS (
  SELECT
    s.accounting_entity_id,
    (c.account_id IS NOT NULL) AS control_account_mapped,
    bc.base_currency_count,
    (ia.missing_cnt + ra.missing_cnt + aa.missing_cnt) AS missing_fx_count,
    (ia.total_num - ra.total_num - aa.total_num) AS subledger_num,
    g.gl_num AS gl_num
  FROM scope s
  CROSS JOIN base_cfg bc
  CROSS JOIN inv_agg ia
  CROSS JOIN ret_agg ra
  CROSS JOIN alloc_agg aa
  CROSS JOIN gl_agg g
  LEFT JOIN ctrl c ON c.accounting_entity_id = s.accounting_entity_id
)
SELECT
  accounting_entity_id,
  'AR'::TEXT AS subledger_code,
  control_account_mapped,
  public.fn_checked_numeric_to_bigint(subledger_num, 'AR_SUBLEDGER') AS subledger_minor,
  public.fn_checked_numeric_to_bigint(gl_num, 'AR_GL') AS gl_minor,
  public.fn_checked_numeric_to_bigint(subledger_num - gl_num, 'AR_VARIANCE') AS variance_minor,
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

-- 5.2 AP Reconciliation (Multi-Currency Base-Unit Exact + Fail-Closed)
CREATE OR REPLACE VIEW public.v_reconciliation_ap
WITH (security_invoker = true) AS
WITH scope AS (
  SELECT public.fn_current_ae_id() AS accounting_entity_id
),
base_cfg AS (
  SELECT
    s.accounting_entity_id,
    (
      SELECT COUNT(*)::INTEGER
      FROM public.currencies c
      WHERE c.accounting_entity_id = s.accounting_entity_id
        AND c.is_base = true
    ) AS base_currency_count
  FROM scope s
),
ctrl AS (
  SELECT pm.accounting_entity_id, pm.account_id
  FROM public.posting_maps pm
  JOIN scope s ON s.accounting_entity_id = pm.accounting_entity_id
  WHERE pm.mapping_key = 'ap_control' AND pm.is_active = true
),
inv_agg AS (
  SELECT
    COALESCE(SUM(
      CASE
        WHEN si.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL THEN 0::NUMERIC
        WHEN si.reversal_of_id IS NOT NULL THEN -(si.base_amount_minor::NUMERIC)
        ELSE si.base_amount_minor::NUMERIC
      END
    ), 0::NUMERIC) AS total_num,
    COUNT(*) FILTER (WHERE si.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL) AS missing_cnt
  FROM public.supplier_invoices si
  JOIN scope s ON s.accounting_entity_id = si.accounting_entity_id
  LEFT JOIN public.currencies tc
    ON tc.accounting_entity_id = si.accounting_entity_id
   AND tc.code = si.currency_code
  WHERE si.status = 'posted'
),
ret_agg AS (
  SELECT
    COALESCE(SUM(
      CASE
        WHEN pr.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL THEN 0::NUMERIC
        WHEN pr.reversal_of_id IS NOT NULL THEN -(pr.base_amount_minor::NUMERIC)
        ELSE pr.base_amount_minor::NUMERIC
      END
    ), 0::NUMERIC) AS total_num,
    COUNT(*) FILTER (WHERE pr.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL) AS missing_cnt
  FROM public.purchase_returns pr
  JOIN scope s ON s.accounting_entity_id = pr.accounting_entity_id
  LEFT JOIN public.currencies tc
    ON tc.accounting_entity_id = pr.accounting_entity_id
   AND tc.code = pr.currency_code
  WHERE pr.status = 'posted'
),
dn_agg AS (
  SELECT
    COALESCE(SUM(
      CASE
        WHEN dn.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL THEN 0::NUMERIC
        WHEN dn.reversal_of_id IS NOT NULL THEN -(dn.base_amount_minor::NUMERIC)
        ELSE dn.base_amount_minor::NUMERIC
      END
    ), 0::NUMERIC) AS total_num,
    COUNT(*) FILTER (WHERE dn.base_amount_minor IS NULL OR tc.minor_unit_scale IS NULL) AS missing_cnt
  FROM public.debit_notes dn
  JOIN scope s ON s.accounting_entity_id = dn.accounting_entity_id
  LEFT JOIN public.currencies tc
    ON tc.accounting_entity_id = dn.accounting_entity_id
   AND tc.code = dn.currency_code
  WHERE dn.status = 'posted'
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
  WHERE py.status = 'posted' AND py.party_link_id IS NOT NULL
),
gl_agg AS (
  SELECT COALESCE(-SUM(p.base_amount_minor::NUMERIC), 0::NUMERIC) AS gl_num
  FROM public.postings p
  JOIN ctrl c
    ON c.accounting_entity_id = p.accounting_entity_id
   AND c.account_id = p.account_id
),
calc AS (
  SELECT
    s.accounting_entity_id,
    (c.account_id IS NOT NULL) AS control_account_mapped,
    bc.base_currency_count,
    (ia.missing_cnt + ra.missing_cnt + da.missing_cnt + pa.missing_cnt) AS missing_fx_count,
    (ia.total_num - ra.total_num - da.total_num - pa.total_num) AS subledger_num,
    g.gl_num AS gl_num
  FROM scope s
  CROSS JOIN base_cfg bc
  CROSS JOIN inv_agg ia
  CROSS JOIN ret_agg ra
  CROSS JOIN dn_agg da
  CROSS JOIN pay_agg pa
  CROSS JOIN gl_agg g
  LEFT JOIN ctrl c ON c.accounting_entity_id = s.accounting_entity_id
)
SELECT
  accounting_entity_id,
  'AP'::TEXT AS subledger_code,
  control_account_mapped,
  public.fn_checked_numeric_to_bigint(subledger_num, 'AP_SUBLEDGER') AS subledger_minor,
  public.fn_checked_numeric_to_bigint(gl_num, 'AP_GL') AS gl_minor,
  public.fn_checked_numeric_to_bigint(subledger_num - gl_num, 'AP_VARIANCE') AS variance_minor,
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

-- 5.3 Inventory FIFO Reconciliation (P0-C: NUMERIC Intermediate Math, Symmetric HALF_AWAY_FROM_ZERO, Checked BIGINT)
CREATE OR REPLACE VIEW public.v_reconciliation_inventory
WITH (security_invoker = true) AS
WITH scope AS (
  SELECT public.fn_current_ae_id() AS accounting_entity_id
),
base_cfg AS (
  SELECT
    s.accounting_entity_id,
    (
      SELECT COUNT(*)::INTEGER
      FROM public.currencies c
      WHERE c.accounting_entity_id = s.accounting_entity_id
        AND c.is_base = true
    ) AS base_currency_count
  FROM scope s
),
ctrl AS (
  SELECT pm.accounting_entity_id, pm.account_id
  FROM public.posting_maps pm
  JOIN scope s ON s.accounting_entity_id = pm.accounting_entity_id
  WHERE pm.mapping_key = 'inventory_control' AND pm.is_active = true
),
inv_val AS (
  SELECT COALESCE(
    SUM(
      public.fn_divide_round_half_away_numeric(
        l.remaining_qty_scaled::NUMERIC * l.unit_cost_minor::NUMERIC,
        public.fn_pow10_numeric(l.unit_scale::INTEGER)
      )
    ),
    0::NUMERIC
  ) AS subledger_num
  FROM public.inventory_fifo_layers l
  JOIN scope s ON s.accounting_entity_id = l.accounting_entity_id
  WHERE l.remaining_qty_scaled > 0
),
gl_agg AS (
  SELECT COALESCE(SUM(p.base_amount_minor::NUMERIC), 0::NUMERIC) AS gl_num
  FROM public.postings p
  JOIN ctrl c
    ON c.accounting_entity_id = p.accounting_entity_id
   AND c.account_id = p.account_id
),
calc AS (
  SELECT
    s.accounting_entity_id,
    (c.account_id IS NOT NULL) AS control_account_mapped,
    bc.base_currency_count,
    iv.subledger_num,
    g.gl_num
  FROM scope s
  CROSS JOIN base_cfg bc
  CROSS JOIN inv_val iv
  CROSS JOIN gl_agg g
  LEFT JOIN ctrl c ON c.accounting_entity_id = s.accounting_entity_id
)
SELECT
  accounting_entity_id,
  'INVENTORY'::TEXT AS subledger_code,
  control_account_mapped,
  public.fn_checked_inventory_valuation_bigint(subledger_num) AS subledger_minor,
  public.fn_checked_numeric_to_bigint(gl_num, 'INVENTORY_GL') AS gl_minor,
  public.fn_checked_numeric_to_bigint(subledger_num - gl_num, 'INVENTORY_VARIANCE') AS variance_minor,
  (
    control_account_mapped
    AND base_currency_count = 1
    AND subledger_num = gl_num
  ) AS reconciled,
  CASE
    WHEN NOT control_account_mapped THEN 'CONTROL_ACCOUNT_UNMAPPED'::TEXT
    WHEN base_currency_count <> 1 THEN 'BASE_CURRENCY_MISSING_OR_AMBIGUOUS'::TEXT
    WHEN subledger_num <> gl_num THEN 'SUBLEDGER_GL_VARIANCE_MISMATCH'::TEXT
    ELSE NULL::TEXT
  END AS fail_closed_reason
FROM calc;

-- 5.4 Cash & Treasury Reconciliation (Multi-Currency Base-Unit Exact + Fail-Closed)
CREATE OR REPLACE VIEW public.v_reconciliation_cash
WITH (security_invoker = true) AS
WITH scope AS (
  SELECT public.fn_current_ae_id() AS accounting_entity_id
),
base_cfg AS (
  SELECT
    s.accounting_entity_id,
    (
      SELECT COUNT(*)::INTEGER
      FROM public.currencies c
      WHERE c.accounting_entity_id = s.accounting_entity_id
        AND c.is_base = true
    ) AS base_currency_count
  FROM scope s
),
ctrl AS (
  SELECT pm.accounting_entity_id, pm.account_id
  FROM public.posting_maps pm
  JOIN scope s ON s.accounting_entity_id = pm.accounting_entity_id
  WHERE pm.mapping_key = 'cash_control' AND pm.is_active = true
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
  JOIN ctrl c
    ON c.accounting_entity_id = p.accounting_entity_id
   AND c.account_id = p.account_id
),
calc AS (
  SELECT
    s.accounting_entity_id,
    (c.account_id IS NOT NULL) AS control_account_mapped,
    bc.base_currency_count,
    (ra.missing_cnt + pa.missing_cnt) AS missing_fx_count,
    (ra.total_num - pa.total_num) AS subledger_num,
    g.gl_num AS gl_num
  FROM scope s
  CROSS JOIN base_cfg bc
  CROSS JOIN rec_agg ra
  CROSS JOIN pay_agg pa
  CROSS JOIN gl_agg g
  LEFT JOIN ctrl c ON c.accounting_entity_id = s.accounting_entity_id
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

GRANT SELECT ON
  public.v_reconciliation_ar,
  public.v_reconciliation_ap,
  public.v_reconciliation_inventory,
  public.v_reconciliation_cash
TO mizan_app, mizan_internal;
