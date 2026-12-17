-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0012: Final P0 Accounting Lockdown
--
-- Scope (Strictly Additive, Forward-Only — 0001..0011 remain 100% immutable):
--  1. Seals `journal_entries` & `postings` against late posting injection:
--       - Server-stamps `journal_entries.posted_txid := pg_current_xact_id()`
--         via BEFORE INSERT trigger (overwriting any caller-supplied value).
--       - Guards `postings` BEFORE INSERT with `FOR SHARE` row lock on parent
--         `journal_entries` requiring `posted_txid = pg_current_xact_id()`,
--         closing historical-JE balanced-pair tampering & closed-period bypass.
--  2. Closes reversal-status bypass on `goods_receipts` and `payroll_runs`:
--       - Adds composite `reversal_of_id` + uniqueness/self-reversal checks.
--       - Adds server-stamped `created_xid8` on `payroll_runs`.
--       - Upgrades `fn_validate_reversal_document_insert()` with `FOR SHARE`
--         parent row locking and attaches it to `goods_receipts` & `payroll_runs`.
--  3. Extends posted/finalized document immutability (`BEFORE UPDATE OR DELETE`),
--     `BEFORE TRUNCATE`, and `REVOKE DELETE, TRUNCATE` to remaining financial
--     state tables from 0008/0009:
--       - `journal_drafts`, `payroll_runs`, `pos_sessions`, `pos_orders`,
--         `stock_transfers`, `rental_installments`.
--  4. Extends concurrency-safe child-line immutability (`BEFORE INSERT OR UPDATE
--     OR DELETE` + `FOR SHARE` parent lock + canonical ascending dual-parent
--     lock + reparent rejection + cross-tenant parent check) to:
--       - `stock_count_lines`   (parent: `stock_counts`)
--       - `journal_draft_lines` (parent: `journal_drafts`)
--       - `payroll_lines`       (parent: `payroll_runs`)
--       - `pos_orders`          (parent: `pos_sessions`)
--  5. Hardens `invoice_payment_allocations` BEFORE INSERT with `FOR SHARE` row
--     locks on parent `sales_invoices` (must be `status = 'posted'`) and
--     `cash_receipts` within the same `accounting_entity_id`.
--  6. Sweeps `REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public` from `PUBLIC`,
--     `mizan_app`, and `mizan_internal`, and pins `search_path` on
--     `public.fn_current_ae_id()`.
-- =============================================================================

-- =============================================================================
-- SECTION 1: Journal Entries & Postings Atomic-Transaction Seal
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_stamp_journal_entry_posted_txid()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Always derive from PostgreSQL kernel 64-bit top-level xid8; ignore spoofed values.
  NEW.posted_txid := pg_catalog.pg_current_xact_id();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_stamp_journal_entry_posted_txid() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_b_journal_entries_stamp_posted_txid ON public.journal_entries;
CREATE TRIGGER trg_b_journal_entries_stamp_posted_txid
BEFORE INSERT ON public.journal_entries
FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_journal_entry_posted_txid();

CREATE OR REPLACE FUNCTION public.fn_guard_postings_atomic_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_cur_xid8 XID8 := pg_catalog.pg_current_xact_id();
  v_parent_txid XID8;
BEGIN
  SELECT posted_txid
  INTO v_parent_txid
  FROM public.journal_entries
  WHERE accounting_entity_id = NEW.accounting_entity_id
    AND id = NEW.journal_entry_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: journal_entry % not found in accounting_entity %',
      NEW.journal_entry_id, NEW.accounting_entity_id
      USING ERRCODE = '23503';
  END IF;

  IF v_parent_txid IS NULL OR v_parent_txid IS DISTINCT FROM v_cur_xid8 THEN
    RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: late INSERT on postings forbidden for already-committed journal_entry %',
      NEW.journal_entry_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_postings_atomic_insert() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_postings_block_late_insert ON public.postings;
CREATE TRIGGER trg_postings_block_late_insert
BEFORE INSERT ON public.postings
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_postings_atomic_insert();

-- =============================================================================
-- SECTION 2: Reversal Linkage & FOR SHARE Reversal Validation
-- =============================================================================

ALTER TABLE public.goods_receipts
  ADD COLUMN IF NOT EXISTS reversal_of_id UUID NULL;

ALTER TABLE public.payroll_runs
  ADD COLUMN IF NOT EXISTS reversal_of_id UUID NULL;

ALTER TABLE public.payroll_runs
  ADD COLUMN IF NOT EXISTS created_xid8 XID8;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_payroll_runs_ae_id'
  ) THEN
    ALTER TABLE public.payroll_runs
      ADD CONSTRAINT uq_payroll_runs_ae_id UNIQUE (accounting_entity_id, id);
  END IF;
END $$;

DO $$
DECLARE
  v_tbl TEXT;
  v_tables TEXT[] := ARRAY['goods_receipts', 'payroll_runs'];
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

DROP TRIGGER IF EXISTS trg_b_payroll_runs_stamp_created_xid8 ON public.payroll_runs;
CREATE TRIGGER trg_b_payroll_runs_stamp_created_xid8
BEFORE INSERT OR UPDATE ON public.payroll_runs
FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_created_xid8();

-- Upgrade fn_validate_reversal_document_insert() with FOR SHARE row locking on original document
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
        'SELECT NULL::TEXT, reversal_of_id FROM public.%I WHERE accounting_entity_id = $1 AND id = $2 FOR SHARE',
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
        'SELECT status, reversal_of_id FROM public.%I WHERE accounting_entity_id = $1 AND id = $2 FOR SHARE',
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

DROP TRIGGER IF EXISTS trg_a_goods_receipts_validate_reversal ON public.goods_receipts;
CREATE TRIGGER trg_a_goods_receipts_validate_reversal
BEFORE INSERT ON public.goods_receipts
FOR EACH ROW EXECUTE FUNCTION public.fn_validate_reversal_document_insert();

DROP TRIGGER IF EXISTS trg_a_payroll_runs_validate_reversal ON public.payroll_runs;
CREATE TRIGGER trg_a_payroll_runs_validate_reversal
BEFORE INSERT ON public.payroll_runs
FOR EACH ROW EXECUTE FUNCTION public.fn_validate_reversal_document_insert();

-- =============================================================================
-- SECTION 3: Table-Aware Posted/Finalized Immutability for All Remaining
-- Financial Lifecycle Tables (0008 & 0009)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_enforce_posted_document_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_old_status TEXT;
  v_new_status TEXT;
  v_mutable_states TEXT[];
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'journal_drafts' THEN
      v_mutable_states := ARRAY['draft', 'validated'];
    WHEN 'payroll_runs' THEN
      v_mutable_states := ARRAY['draft', 'approved'];
    WHEN 'pos_sessions' THEN
      v_mutable_states := ARRAY['open'];
    WHEN 'pos_orders' THEN
      v_mutable_states := ARRAY['open'];
    WHEN 'stock_transfers' THEN
      v_mutable_states := ARRAY['draft', 'dispatched'];
    WHEN 'rental_installments' THEN
      v_mutable_states := ARRAY['due', 'partial'];
    ELSE
      v_mutable_states := ARRAY['draft', 'preview', 'submitted', 'approved', 'in_progress'];
  END CASE;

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

  IF v_old_status IS NULL OR NOT (v_old_status = ANY (v_mutable_states)) THEN
    RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on posted/finalized %.% (id=%, old_status=%, new_status=%) is forbidden; create an independent reversal document linked via reversal_of_id instead',
      TG_TABLE_SCHEMA, TG_TABLE_NAME, OLD.id, COALESCE(v_old_status, 'unknown'), COALESCE(v_new_status, 'unknown')
      USING ERRCODE = '23514';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id THEN
    RAISE EXCEPTION 'DOCUMENT_IDENTITY_IMMUTABLE: cannot mutate id or accounting_entity_id on %.%',
      TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = '23514';
  END IF;

  IF v_new_status = 'reversed' THEN
    RAISE EXCEPTION 'INVALID_REVERSAL_MUTATION: cannot set status=''reversed'' in-place on %.%; create an independent reversal document linked via reversal_of_id instead',
      TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_enforce_posted_document_immutability() FROM PUBLIC;

DO $$
DECLARE
  v_tbl TEXT;
  v_ext_posted_tables TEXT[] := ARRAY[
    'journal_drafts',
    'payroll_runs',
    'pos_sessions',
    'pos_orders',
    'stock_transfers',
    'rental_installments'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_ext_posted_tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'trg_a_' || v_tbl || '_posted_immutable', v_tbl);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_posted_document_immutability()',
      'trg_a_' || v_tbl || '_posted_immutable',
      v_tbl
    );
  END LOOP;
END $$;

-- =============================================================================
-- SECTION 4: Concurrency-Safe Child-Line Integrity Guards (0008 & 0009)
--   - stock_count_lines   -> parent: stock_counts   (mutable: draft)
--   - journal_draft_lines -> parent: journal_drafts (mutable: draft, validated)
--   - payroll_lines       -> parent: payroll_runs   (mutable: draft, approved; + atomic reversal)
--   - pos_orders          -> parent: pos_sessions   (mutable: open)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_guard_extended_child_lines_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_cur_xid8 XID8 := pg_catalog.pg_current_xact_id();
  v_first_id UUID;
  v_second_id UUID;
  v_status TEXT;
  v_reversal_of_id UUID;
  v_created_xid8 XID8;
  v_old_found BOOLEAN := false;
  v_new_found BOOLEAN := false;
  v_old_status TEXT;
  v_new_status TEXT;
BEGIN
  -- ---------------------------------------------------------------------------
  -- 1. public.stock_count_lines (parent: public.stock_counts)
  -- ---------------------------------------------------------------------------
  IF TG_TABLE_NAME = 'stock_count_lines' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT status INTO v_status
      FROM public.stock_counts
      WHERE accounting_entity_id = NEW.accounting_entity_id
        AND id = NEW.stock_count_id
      FOR SHARE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: stock_count % not found in accounting_entity %',
          NEW.stock_count_id, NEW.accounting_entity_id
          USING ERRCODE = '23503';
      END IF;
      IF v_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: INSERT on stock_count_lines forbidden for non-draft stock_count % (status=%)',
          NEW.stock_count_id, COALESCE(v_status, 'unknown')
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;

    ELSIF TG_OP = 'DELETE' THEN
      SELECT status INTO v_status
      FROM public.stock_counts
      WHERE accounting_entity_id = OLD.accounting_entity_id
        AND id = OLD.stock_count_id
      FOR SHARE;

      IF NOT FOUND OR v_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE on stock_count_lines forbidden for non-draft stock_count % (status=%)',
          OLD.stock_count_id, COALESCE(v_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      RETURN OLD;

    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id THEN
        RAISE EXCEPTION 'DOCUMENT_IDENTITY_IMMUTABLE: cannot mutate id or accounting_entity_id on public.stock_count_lines'
          USING ERRCODE = '23514';
      END IF;

      IF OLD.stock_count_id = NEW.stock_count_id THEN
        SELECT status INTO v_status
        FROM public.stock_counts
        WHERE accounting_entity_id = OLD.accounting_entity_id
          AND id = OLD.stock_count_id
        FOR SHARE;

        IF NOT FOUND OR v_status <> 'draft' THEN
          RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on stock_count_lines forbidden for non-draft stock_count % (status=%)',
            OLD.stock_count_id, COALESCE(v_status, 'missing')
            USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      v_first_id := LEAST(OLD.stock_count_id, NEW.stock_count_id);
      v_second_id := GREATEST(OLD.stock_count_id, NEW.stock_count_id);

      SELECT status INTO v_status
      FROM public.stock_counts
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = v_first_id
      FOR SHARE;
      IF v_first_id = OLD.stock_count_id THEN
        v_old_found := FOUND; v_old_status := v_status;
      ELSE
        v_new_found := FOUND; v_new_status := v_status;
      END IF;

      SELECT status INTO v_status
      FROM public.stock_counts
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = v_second_id
      FOR SHARE;
      IF v_second_id = OLD.stock_count_id THEN
        v_old_found := FOUND; v_old_status := v_status;
      ELSE
        v_new_found := FOUND; v_new_status := v_status;
      END IF;

      IF NOT v_old_found OR v_old_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on stock_count_lines forbidden because source stock_count % is non-draft (status=%)',
          OLD.stock_count_id, COALESCE(v_old_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      IF NOT v_new_found OR v_new_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on stock_count_lines forbidden because target stock_count % is non-draft (status=%)',
          NEW.stock_count_id, COALESCE(v_new_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot reassign stock_count_id on stock_count_lines from % to %',
        OLD.stock_count_id, NEW.stock_count_id
        USING ERRCODE = '23514';
    END IF;

  -- ---------------------------------------------------------------------------
  -- 2. public.journal_draft_lines (parent: public.journal_drafts)
  -- ---------------------------------------------------------------------------
  ELSIF TG_TABLE_NAME = 'journal_draft_lines' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT status INTO v_status
      FROM public.journal_drafts
      WHERE accounting_entity_id = NEW.accounting_entity_id
        AND id = NEW.journal_draft_id
      FOR SHARE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: journal_draft % not found in accounting_entity %',
          NEW.journal_draft_id, NEW.accounting_entity_id
          USING ERRCODE = '23503';
      END IF;
      IF v_status NOT IN ('draft', 'validated') THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: INSERT on journal_draft_lines forbidden for finalized journal_draft % (status=%)',
          NEW.journal_draft_id, COALESCE(v_status, 'unknown')
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;

    ELSIF TG_OP = 'DELETE' THEN
      SELECT status INTO v_status
      FROM public.journal_drafts
      WHERE accounting_entity_id = OLD.accounting_entity_id
        AND id = OLD.journal_draft_id
      FOR SHARE;

      IF NOT FOUND OR v_status NOT IN ('draft', 'validated') THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE on journal_draft_lines forbidden for finalized journal_draft % (status=%)',
          OLD.journal_draft_id, COALESCE(v_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      RETURN OLD;

    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id THEN
        RAISE EXCEPTION 'DOCUMENT_IDENTITY_IMMUTABLE: cannot mutate id or accounting_entity_id on public.journal_draft_lines'
          USING ERRCODE = '23514';
      END IF;

      IF OLD.journal_draft_id = NEW.journal_draft_id THEN
        SELECT status INTO v_status
        FROM public.journal_drafts
        WHERE accounting_entity_id = OLD.accounting_entity_id
          AND id = OLD.journal_draft_id
        FOR SHARE;

        IF NOT FOUND OR v_status NOT IN ('draft', 'validated') THEN
          RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on journal_draft_lines forbidden for finalized journal_draft % (status=%)',
            OLD.journal_draft_id, COALESCE(v_status, 'missing')
            USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      v_first_id := LEAST(OLD.journal_draft_id, NEW.journal_draft_id);
      v_second_id := GREATEST(OLD.journal_draft_id, NEW.journal_draft_id);

      SELECT status INTO v_status
      FROM public.journal_drafts
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = v_first_id
      FOR SHARE;
      IF v_first_id = OLD.journal_draft_id THEN
        v_old_found := FOUND; v_old_status := v_status;
      ELSE
        v_new_found := FOUND; v_new_status := v_status;
      END IF;

      SELECT status INTO v_status
      FROM public.journal_drafts
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = v_second_id
      FOR SHARE;
      IF v_second_id = OLD.journal_draft_id THEN
        v_old_found := FOUND; v_old_status := v_status;
      ELSE
        v_new_found := FOUND; v_new_status := v_status;
      END IF;

      IF NOT v_old_found OR v_old_status NOT IN ('draft', 'validated') THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on journal_draft_lines forbidden because source journal_draft % is finalized (status=%)',
          OLD.journal_draft_id, COALESCE(v_old_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      IF NOT v_new_found OR v_new_status NOT IN ('draft', 'validated') THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on journal_draft_lines forbidden because target journal_draft % is finalized (status=%)',
          NEW.journal_draft_id, COALESCE(v_new_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot reassign journal_draft_id on journal_draft_lines from % to %',
        OLD.journal_draft_id, NEW.journal_draft_id
        USING ERRCODE = '23514';
    END IF;

  -- ---------------------------------------------------------------------------
  -- 3. public.payroll_lines (parent: public.payroll_runs)
  -- ---------------------------------------------------------------------------
  ELSIF TG_TABLE_NAME = 'payroll_lines' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT status, reversal_of_id, created_xid8
      INTO v_status, v_reversal_of_id, v_created_xid8
      FROM public.payroll_runs
      WHERE accounting_entity_id = NEW.accounting_entity_id
        AND id = NEW.payroll_run_id
      FOR SHARE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: payroll_run % not found in accounting_entity %',
          NEW.payroll_run_id, NEW.accounting_entity_id
          USING ERRCODE = '23503';
      END IF;
      IF v_status IN ('draft', 'approved') THEN
        RETURN NEW;
      END IF;
      IF v_status = 'posted'
         AND v_reversal_of_id IS NOT NULL
         AND v_created_xid8 IS NOT NULL
         AND v_created_xid8 = v_cur_xid8 THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: INSERT on payroll_lines forbidden for non-mutable payroll_run % (status=%)',
        NEW.payroll_run_id, COALESCE(v_status, 'unknown')
        USING ERRCODE = '23514';

    ELSIF TG_OP = 'DELETE' THEN
      SELECT status INTO v_status
      FROM public.payroll_runs
      WHERE accounting_entity_id = OLD.accounting_entity_id
        AND id = OLD.payroll_run_id
      FOR SHARE;

      IF NOT FOUND OR v_status NOT IN ('draft', 'approved') THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE on payroll_lines forbidden for non-mutable payroll_run % (status=%)',
          OLD.payroll_run_id, COALESCE(v_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      RETURN OLD;

    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id THEN
        RAISE EXCEPTION 'DOCUMENT_IDENTITY_IMMUTABLE: cannot mutate id or accounting_entity_id on public.payroll_lines'
          USING ERRCODE = '23514';
      END IF;

      IF OLD.payroll_run_id = NEW.payroll_run_id THEN
        SELECT status INTO v_status
        FROM public.payroll_runs
        WHERE accounting_entity_id = OLD.accounting_entity_id
          AND id = OLD.payroll_run_id
        FOR SHARE;

        IF NOT FOUND OR v_status NOT IN ('draft', 'approved') THEN
          RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on payroll_lines forbidden for non-mutable payroll_run % (status=%)',
            OLD.payroll_run_id, COALESCE(v_status, 'missing')
            USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      v_first_id := LEAST(OLD.payroll_run_id, NEW.payroll_run_id);
      v_second_id := GREATEST(OLD.payroll_run_id, NEW.payroll_run_id);

      SELECT status INTO v_status
      FROM public.payroll_runs
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = v_first_id
      FOR SHARE;
      IF v_first_id = OLD.payroll_run_id THEN
        v_old_found := FOUND; v_old_status := v_status;
      ELSE
        v_new_found := FOUND; v_new_status := v_status;
      END IF;

      SELECT status INTO v_status
      FROM public.payroll_runs
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = v_second_id
      FOR SHARE;
      IF v_second_id = OLD.payroll_run_id THEN
        v_old_found := FOUND; v_old_status := v_status;
      ELSE
        v_new_found := FOUND; v_new_status := v_status;
      END IF;

      IF NOT v_old_found OR v_old_status NOT IN ('draft', 'approved') THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on payroll_lines forbidden because source payroll_run % is non-mutable (status=%)',
          OLD.payroll_run_id, COALESCE(v_old_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      IF NOT v_new_found OR v_new_status NOT IN ('draft', 'approved') THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on payroll_lines forbidden because target payroll_run % is non-mutable (status=%)',
          NEW.payroll_run_id, COALESCE(v_new_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot reassign payroll_run_id on payroll_lines from % to %',
        OLD.payroll_run_id, NEW.payroll_run_id
        USING ERRCODE = '23514';
    END IF;

  -- ---------------------------------------------------------------------------
  -- 4. public.pos_orders (child of public.pos_sessions)
  -- ---------------------------------------------------------------------------
  ELSIF TG_TABLE_NAME = 'pos_orders' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT status INTO v_status
      FROM public.pos_sessions
      WHERE accounting_entity_id = NEW.accounting_entity_id
        AND id = NEW.pos_session_id
      FOR SHARE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: pos_session % not found in accounting_entity %',
          NEW.pos_session_id, NEW.accounting_entity_id
          USING ERRCODE = '23503';
      END IF;
      IF v_status <> 'open' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: INSERT on pos_orders forbidden for non-open pos_session % (status=%)',
          NEW.pos_session_id, COALESCE(v_status, 'unknown')
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;

    ELSIF TG_OP = 'DELETE' THEN
      SELECT status INTO v_status
      FROM public.pos_sessions
      WHERE accounting_entity_id = OLD.accounting_entity_id
        AND id = OLD.pos_session_id
      FOR SHARE;

      IF NOT FOUND OR v_status <> 'open' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE on pos_orders forbidden for non-open pos_session % (status=%)',
          OLD.pos_session_id, COALESCE(v_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      RETURN OLD;

    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id THEN
        RAISE EXCEPTION 'DOCUMENT_IDENTITY_IMMUTABLE: cannot mutate id or accounting_entity_id on public.pos_orders'
          USING ERRCODE = '23514';
      END IF;

      IF OLD.pos_session_id = NEW.pos_session_id THEN
        SELECT status INTO v_status
        FROM public.pos_sessions
        WHERE accounting_entity_id = OLD.accounting_entity_id
          AND id = OLD.pos_session_id
        FOR SHARE;

        IF NOT FOUND OR v_status <> 'open' THEN
          RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on pos_orders forbidden for non-open pos_session % (status=%)',
            OLD.pos_session_id, COALESCE(v_status, 'missing')
            USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      v_first_id := LEAST(OLD.pos_session_id, NEW.pos_session_id);
      v_second_id := GREATEST(OLD.pos_session_id, NEW.pos_session_id);

      SELECT status INTO v_status
      FROM public.pos_sessions
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = v_first_id
      FOR SHARE;
      IF v_first_id = OLD.pos_session_id THEN
        v_old_found := FOUND; v_old_status := v_status;
      ELSE
        v_new_found := FOUND; v_new_status := v_status;
      END IF;

      SELECT status INTO v_status
      FROM public.pos_sessions
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = v_second_id
      FOR SHARE;
      IF v_second_id = OLD.pos_session_id THEN
        v_old_found := FOUND; v_old_status := v_status;
      ELSE
        v_new_found := FOUND; v_new_status := v_status;
      END IF;

      IF NOT v_old_found OR v_old_status <> 'open' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on pos_orders forbidden because source pos_session % is non-open (status=%)',
          OLD.pos_session_id, COALESCE(v_old_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      IF NOT v_new_found OR v_new_status <> 'open' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on pos_orders forbidden because target pos_session % is non-open (status=%)',
          NEW.pos_session_id, COALESCE(v_new_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot reassign pos_session_id on pos_orders from % to %',
        OLD.pos_session_id, NEW.pos_session_id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_extended_child_lines_immutable() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_stock_count_lines_posted_immutable ON public.stock_count_lines;
CREATE TRIGGER trg_stock_count_lines_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.stock_count_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_extended_child_lines_immutable();

DROP TRIGGER IF EXISTS trg_journal_draft_lines_posted_immutable ON public.journal_draft_lines;
CREATE TRIGGER trg_journal_draft_lines_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.journal_draft_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_extended_child_lines_immutable();

DROP TRIGGER IF EXISTS trg_payroll_lines_posted_immutable ON public.payroll_lines;
CREATE TRIGGER trg_payroll_lines_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.payroll_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_extended_child_lines_immutable();

-- Prefixed 'trg_b_' so 'trg_a_pos_orders_posted_immutable' evaluates order finality first.
DROP TRIGGER IF EXISTS trg_b_pos_orders_parent_session_guard ON public.pos_orders;
CREATE TRIGGER trg_b_pos_orders_parent_session_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.pos_orders
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_extended_child_lines_immutable();

-- =============================================================================
-- SECTION 5: invoice_payment_allocations Parent Lock & Posted-Invoice Guard
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_guard_allocation_parent_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_inv_status TEXT;
BEGIN
  -- Lock parent sales_invoice FOR SHARE (canonical table order: sales_invoices -> cash_receipts)
  SELECT status INTO v_inv_status
  FROM public.sales_invoices
  WHERE accounting_entity_id = NEW.accounting_entity_id
    AND id = NEW.sales_invoice_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: sales_invoice % not found in accounting_entity %',
      NEW.sales_invoice_id, NEW.accounting_entity_id
      USING ERRCODE = '23503';
  END IF;

  IF v_inv_status <> 'posted' THEN
    RAISE EXCEPTION 'ALLOCATION_REQUIRES_POSTED_INVOICE: cannot allocate payment to non-posted sales_invoice % (status=%)',
      NEW.sales_invoice_id, COALESCE(v_inv_status, 'unknown')
      USING ERRCODE = '23514';
  END IF;

  PERFORM 1
  FROM public.cash_receipts
  WHERE accounting_entity_id = NEW.accounting_entity_id
    AND id = NEW.cash_receipt_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: cash_receipt % not found in accounting_entity %',
      NEW.cash_receipt_id, NEW.accounting_entity_id
      USING ERRCODE = '23503';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_allocation_parent_integrity() FROM PUBLIC;

-- Prefixed 'trg_a_' so it validates & locks parents BEFORE base_allocated_minor population
DROP TRIGGER IF EXISTS trg_a_invoice_payment_allocations_parent_guard ON public.invoice_payment_allocations;
CREATE TRIGGER trg_a_invoice_payment_allocations_parent_guard
BEFORE INSERT ON public.invoice_payment_allocations
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_allocation_parent_integrity();

-- =============================================================================
-- SECTION 6: Privilege Lockdown, Statement-Level BEFORE TRUNCATE & Hygiene
-- =============================================================================

REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM PUBLIC, mizan_app, mizan_internal;

DO $$
DECLARE
  v_tbl TEXT;
  v_ext_fin_tables TEXT[] := ARRAY[
    'journal_drafts',
    'journal_draft_lines',
    'payroll_runs',
    'payroll_lines',
    'pos_sessions',
    'pos_orders',
    'stock_transfers',
    'rental_installments'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_ext_fin_tables LOOP
    EXECUTE format('REVOKE DELETE, TRUNCATE ON TABLE public.%I FROM PUBLIC, mizan_app, mizan_internal', v_tbl);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'trg_' || v_tbl || '_no_truncate', v_tbl);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.fn_enforce_append_only()',
      'trg_' || v_tbl || '_no_truncate',
      v_tbl
    );
  END LOOP;
END $$;

-- Pin search_path on fn_current_ae_id() so 100% of public.fn_* functions have explicit search_path
ALTER FUNCTION public.fn_current_ae_id() SET search_path = pg_catalog, pg_temp;
