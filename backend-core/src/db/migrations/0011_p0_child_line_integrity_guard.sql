-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0011: P0-A Child-Line Integrity Guard
--
-- Scope (Strictly Additive, Forward-Only — 0001..0010 remain 100% immutable):
--  1. Hardens child line tables across INSERT, UPDATE, and DELETE:
--       - public.sales_invoice_lines    (parent: public.sales_invoices)
--       - public.supplier_invoice_lines (parent: public.supplier_invoices)
--       - public.voucher_lines          (polymorphic parent: public.cash_receipts / public.payments)
--  2. Enforces row-level parent locking (`SELECT ... FOR SHARE`) inside BEFORE
--     INSERT/UPDATE/DELETE triggers to serialize child-line mutations against
--     concurrent parent posting (`UPDATE ... SET status = 'posted'`, which takes
--     `FOR NO KEY UPDATE` and conflicts with `FOR SHARE`).
--  3. Enforces deterministic canonical ascending parent lock ordering when an
--     UPDATE touches both OLD and NEW parents (deadlock prevention), inspects
--     both OLD and NEW parent states, and blocks reparenting bypass attempts.
--  4. Closes the `cash_receipts` + `voucher_lines` lifecycle gap without
--     inventing a fake `status` column and without spoofable session GUCs:
--       - Adds server-stamped `created_xid8 XID8` column to `cash_receipts`
--         (and to `sales_invoices`, `supplier_invoices`, `payments` solely so
--         atomic independent reversal documents with `reversal_of_id IS NOT NULL`
--         can attach their initial lines inside the creating transaction only).
--       - Historical rows from 0001..0010 retain `created_xid8 IS NULL`, which
--         immediately seals every previously committed `cash_receipt` against
--         late `voucher_lines` insertions with zero historical row mutations.
--       - BEFORE INSERT trigger unconditionally overwrites `NEW.created_xid8`
--         with `pg_catalog.pg_current_xact_id()` (64-bit top-level xid8, immune
--         to 32-bit wraparound, VACUUM FREEZE, and SAVEPOINT subtransactions).
--       - After COMMIT, `created_xid8 IS DISTINCT FROM pg_current_xact_id()`,
--         permanently blocking any late `voucher_lines` INSERT on committed
--         `cash_receipts` (and on committed reversal documents).
--  5. Enforces parent existence and tenant boundary for polymorphic
--     `voucher_lines` rows (`cash_receipt` and `payment`).
-- =============================================================================

-- =============================================================================
-- SECTION 1: Server-Controlled Transaction Identity Stamp (`created_xid8 XID8`)
-- =============================================================================

ALTER TABLE public.cash_receipts
  ADD COLUMN IF NOT EXISTS created_xid8 XID8;

ALTER TABLE public.sales_invoices
  ADD COLUMN IF NOT EXISTS created_xid8 XID8;

ALTER TABLE public.supplier_invoices
  ADD COLUMN IF NOT EXISTS created_xid8 XID8;

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS created_xid8 XID8;

CREATE OR REPLACE FUNCTION public.fn_stamp_created_xid8()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Always derive from PostgreSQL kernel transaction ID; ignore any caller-supplied value.
    NEW.created_xid8 := pg_catalog.pg_current_xact_id();
  ELSIF TG_OP = 'UPDATE' THEN
    -- Never allow mutating or refreshing the creation transaction stamp on UPDATE.
    NEW.created_xid8 := OLD.created_xid8;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_stamp_created_xid8() FROM PUBLIC;

-- On cash_receipts (strictly Append-Only: UPDATE/DELETE forbidden by 0010), stamp on INSERT.
DROP TRIGGER IF EXISTS trg_b_cash_receipts_stamp_created_xid8 ON public.cash_receipts;
CREATE TRIGGER trg_b_cash_receipts_stamp_created_xid8
BEFORE INSERT ON public.cash_receipts
FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_created_xid8();

-- On lifecycle-bearing parent tables, prefix 'trg_b_' ensures 0010's 'trg_a_*_posted_immutable'
-- and 'trg_a_*_validate_reversal' always run first.
DROP TRIGGER IF EXISTS trg_b_sales_invoices_stamp_created_xid8 ON public.sales_invoices;
CREATE TRIGGER trg_b_sales_invoices_stamp_created_xid8
BEFORE INSERT OR UPDATE ON public.sales_invoices
FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_created_xid8();

DROP TRIGGER IF EXISTS trg_b_supplier_invoices_stamp_created_xid8 ON public.supplier_invoices;
CREATE TRIGGER trg_b_supplier_invoices_stamp_created_xid8
BEFORE INSERT OR UPDATE ON public.supplier_invoices
FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_created_xid8();

DROP TRIGGER IF EXISTS trg_b_payments_stamp_created_xid8 ON public.payments;
CREATE TRIGGER trg_b_payments_stamp_created_xid8
BEFORE INSERT OR UPDATE ON public.payments
FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_created_xid8();

-- =============================================================================
-- SECTION 2: Concurrency-Safe Child-Line Integrity Guard (INSERT / UPDATE / DELETE)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_guard_posted_child_lines_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_cur_xid8 XID8 := pg_catalog.pg_current_xact_id();
  v_first_id UUID;
  v_second_id UUID;
  v_first_type TEXT;
  v_second_type TEXT;
  v_status TEXT;
  v_reversal_of_id UUID;
  v_created_xid8 XID8;
  v_old_found BOOLEAN := false;
  v_new_found BOOLEAN := false;
  v_old_status TEXT;
  v_new_status TEXT;
BEGIN
  -- ---------------------------------------------------------------------------
  -- 1. public.sales_invoice_lines
  -- ---------------------------------------------------------------------------
  IF TG_TABLE_NAME = 'sales_invoice_lines' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT status, reversal_of_id, created_xid8
      INTO v_status, v_reversal_of_id, v_created_xid8
      FROM public.sales_invoices
      WHERE accounting_entity_id = NEW.accounting_entity_id
        AND id = NEW.sales_invoice_id
      FOR SHARE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: sales_invoice % not found in accounting_entity %',
          NEW.sales_invoice_id, NEW.accounting_entity_id
          USING ERRCODE = '23503';
      END IF;

      IF v_status = 'draft' THEN
        RETURN NEW;
      END IF;

      -- Allow initial line attachment ONLY within the atomic creation transaction of an
      -- independent reversal document (which 0010 requires to be inserted with status='posted').
      IF v_status = 'posted'
         AND v_reversal_of_id IS NOT NULL
         AND v_created_xid8 IS NOT NULL
         AND v_created_xid8 = v_cur_xid8 THEN
        RETURN NEW;
      END IF;

      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: INSERT on sales_invoice_lines forbidden for non-draft sales_invoice % (status=%)',
        NEW.sales_invoice_id, COALESCE(v_status, 'unknown')
        USING ERRCODE = '23514';

    ELSIF TG_OP = 'DELETE' THEN
      SELECT status INTO v_status
      FROM public.sales_invoices
      WHERE accounting_entity_id = OLD.accounting_entity_id
        AND id = OLD.sales_invoice_id
      FOR SHARE;

      IF NOT FOUND OR v_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE on sales_invoice_lines forbidden for non-draft sales_invoice % (status=%)',
          OLD.sales_invoice_id, COALESCE(v_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      RETURN OLD;

    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id THEN
        RAISE EXCEPTION 'DOCUMENT_IDENTITY_IMMUTABLE: cannot mutate id or accounting_entity_id on public.sales_invoice_lines'
          USING ERRCODE = '23514';
      END IF;

      IF OLD.sales_invoice_id = NEW.sales_invoice_id THEN
        SELECT status INTO v_status
        FROM public.sales_invoices
        WHERE accounting_entity_id = OLD.accounting_entity_id
          AND id = OLD.sales_invoice_id
        FOR SHARE;

        IF NOT FOUND OR v_status <> 'draft' THEN
          RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on sales_invoice_lines forbidden for non-draft sales_invoice % (status=%)',
            OLD.sales_invoice_id, COALESCE(v_status, 'missing')
            USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      -- Cross-parent UPDATE: lock both parent rows in deterministic ascending UUID order
      -- (`FOR SHARE`) to prevent deadlocks while serializing against concurrent posting.
      v_first_id := LEAST(OLD.sales_invoice_id, NEW.sales_invoice_id);
      v_second_id := GREATEST(OLD.sales_invoice_id, NEW.sales_invoice_id);

      SELECT status INTO v_status
      FROM public.sales_invoices
      WHERE accounting_entity_id = OLD.accounting_entity_id
        AND id = v_first_id
      FOR SHARE;
      IF v_first_id = OLD.sales_invoice_id THEN
        v_old_found := FOUND;
        v_old_status := v_status;
      ELSE
        v_new_found := FOUND;
        v_new_status := v_status;
      END IF;

      SELECT status INTO v_status
      FROM public.sales_invoices
      WHERE accounting_entity_id = OLD.accounting_entity_id
        AND id = v_second_id
      FOR SHARE;
      IF v_second_id = OLD.sales_invoice_id THEN
        v_old_found := FOUND;
        v_old_status := v_status;
      ELSE
        v_new_found := FOUND;
        v_new_status := v_status;
      END IF;

      IF NOT v_old_found OR v_old_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on sales_invoice_lines forbidden because source sales_invoice % is non-draft (status=%)',
          OLD.sales_invoice_id, COALESCE(v_old_status, 'missing')
          USING ERRCODE = '23514';
      END IF;

      IF NOT v_new_found OR v_new_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on sales_invoice_lines forbidden because target sales_invoice % is non-draft (status=%)',
          NEW.sales_invoice_id, COALESCE(v_new_status, 'missing')
          USING ERRCODE = '23514';
      END IF;

      RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot reassign sales_invoice_id on sales_invoice_lines from % to %',
        OLD.sales_invoice_id, NEW.sales_invoice_id
        USING ERRCODE = '23514';
    END IF;

  -- ---------------------------------------------------------------------------
  -- 2. public.supplier_invoice_lines
  -- ---------------------------------------------------------------------------
  ELSIF TG_TABLE_NAME = 'supplier_invoice_lines' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT status, reversal_of_id, created_xid8
      INTO v_status, v_reversal_of_id, v_created_xid8
      FROM public.supplier_invoices
      WHERE accounting_entity_id = NEW.accounting_entity_id
        AND id = NEW.supplier_invoice_id
      FOR SHARE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: supplier_invoice % not found in accounting_entity %',
          NEW.supplier_invoice_id, NEW.accounting_entity_id
          USING ERRCODE = '23503';
      END IF;

      IF v_status = 'draft' THEN
        RETURN NEW;
      END IF;

      IF v_status = 'posted'
         AND v_reversal_of_id IS NOT NULL
         AND v_created_xid8 IS NOT NULL
         AND v_created_xid8 = v_cur_xid8 THEN
        RETURN NEW;
      END IF;

      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: INSERT on supplier_invoice_lines forbidden for non-draft supplier_invoice % (status=%)',
        NEW.supplier_invoice_id, COALESCE(v_status, 'unknown')
        USING ERRCODE = '23514';

    ELSIF TG_OP = 'DELETE' THEN
      SELECT status INTO v_status
      FROM public.supplier_invoices
      WHERE accounting_entity_id = OLD.accounting_entity_id
        AND id = OLD.supplier_invoice_id
      FOR SHARE;

      IF NOT FOUND OR v_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE on supplier_invoice_lines forbidden for non-draft supplier_invoice % (status=%)',
          OLD.supplier_invoice_id, COALESCE(v_status, 'missing')
          USING ERRCODE = '23514';
      END IF;
      RETURN OLD;

    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id THEN
        RAISE EXCEPTION 'DOCUMENT_IDENTITY_IMMUTABLE: cannot mutate id or accounting_entity_id on public.supplier_invoice_lines'
          USING ERRCODE = '23514';
      END IF;

      IF OLD.supplier_invoice_id = NEW.supplier_invoice_id THEN
        SELECT status INTO v_status
        FROM public.supplier_invoices
        WHERE accounting_entity_id = OLD.accounting_entity_id
          AND id = OLD.supplier_invoice_id
        FOR SHARE;

        IF NOT FOUND OR v_status <> 'draft' THEN
          RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on supplier_invoice_lines forbidden for non-draft supplier_invoice % (status=%)',
            OLD.supplier_invoice_id, COALESCE(v_status, 'missing')
            USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      v_first_id := LEAST(OLD.supplier_invoice_id, NEW.supplier_invoice_id);
      v_second_id := GREATEST(OLD.supplier_invoice_id, NEW.supplier_invoice_id);

      SELECT status INTO v_status
      FROM public.supplier_invoices
      WHERE accounting_entity_id = OLD.accounting_entity_id
        AND id = v_first_id
      FOR SHARE;
      IF v_first_id = OLD.supplier_invoice_id THEN
        v_old_found := FOUND;
        v_old_status := v_status;
      ELSE
        v_new_found := FOUND;
        v_new_status := v_status;
      END IF;

      SELECT status INTO v_status
      FROM public.supplier_invoices
      WHERE accounting_entity_id = OLD.accounting_entity_id
        AND id = v_second_id
      FOR SHARE;
      IF v_second_id = OLD.supplier_invoice_id THEN
        v_old_found := FOUND;
        v_old_status := v_status;
      ELSE
        v_new_found := FOUND;
        v_new_status := v_status;
      END IF;

      IF NOT v_old_found OR v_old_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on supplier_invoice_lines forbidden because source supplier_invoice % is non-draft (status=%)',
          OLD.supplier_invoice_id, COALESCE(v_old_status, 'missing')
          USING ERRCODE = '23514';
      END IF;

      IF NOT v_new_found OR v_new_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on supplier_invoice_lines forbidden because target supplier_invoice % is non-draft (status=%)',
          NEW.supplier_invoice_id, COALESCE(v_new_status, 'missing')
          USING ERRCODE = '23514';
      END IF;

      RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot reassign supplier_invoice_id on supplier_invoice_lines from % to %',
        OLD.supplier_invoice_id, NEW.supplier_invoice_id
        USING ERRCODE = '23514';
    END IF;

  -- ---------------------------------------------------------------------------
  -- 3. public.voucher_lines (polymorphic: cash_receipt | payment)
  -- ---------------------------------------------------------------------------
  ELSIF TG_TABLE_NAME = 'voucher_lines' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.voucher_type = 'cash_receipt' THEN
        SELECT created_xid8 INTO v_created_xid8
        FROM public.cash_receipts
        WHERE accounting_entity_id = NEW.accounting_entity_id
          AND id = NEW.voucher_id
        FOR SHARE;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: cash_receipt % not found in accounting_entity %',
            NEW.voucher_id, NEW.accounting_entity_id
            USING ERRCODE = '23503';
        END IF;

        -- Cash receipts have no draft status and are strictly Append-Only once committed.
        -- Initial voucher_lines are allowed ONLY inside the exact atomic creation transaction
        -- identified by server-stamped `created_xid8 = pg_current_xact_id()`.
        IF v_created_xid8 IS NULL OR v_created_xid8 IS DISTINCT FROM v_cur_xid8 THEN
          RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: INSERT on voucher_lines forbidden for committed cash_receipt % (initial lines must be created atomically in the receipt posting transaction)',
            NEW.voucher_id
            USING ERRCODE = '23514';
        END IF;

        RETURN NEW;

      ELSIF NEW.voucher_type = 'payment' THEN
        SELECT status, reversal_of_id, created_xid8
        INTO v_status, v_reversal_of_id, v_created_xid8
        FROM public.payments
        WHERE accounting_entity_id = NEW.accounting_entity_id
          AND id = NEW.voucher_id
        FOR SHARE;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: payment % not found in accounting_entity %',
            NEW.voucher_id, NEW.accounting_entity_id
            USING ERRCODE = '23503';
        END IF;

        IF v_status = 'draft' THEN
          RETURN NEW;
        END IF;

        IF v_status = 'posted'
           AND v_reversal_of_id IS NOT NULL
           AND v_created_xid8 IS NOT NULL
           AND v_created_xid8 = v_cur_xid8 THEN
          RETURN NEW;
        END IF;

        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: INSERT on voucher_lines forbidden for non-draft payment % (status=%)',
          NEW.voucher_id, COALESCE(v_status, 'unknown')
          USING ERRCODE = '23514';

      ELSE
        RAISE EXCEPTION 'INVALID_VOUCHER_TYPE: unsupported voucher_type % on public.voucher_lines', NEW.voucher_type
          USING ERRCODE = '23514';
      END IF;

    ELSIF TG_OP = 'DELETE' THEN
      IF OLD.voucher_type = 'cash_receipt' THEN
        PERFORM 1
        FROM public.cash_receipts
        WHERE accounting_entity_id = OLD.accounting_entity_id
          AND id = OLD.voucher_id
        FOR SHARE;

        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE on cash_receipt voucher_lines is forbidden (cash_receipt %)',
          OLD.voucher_id
          USING ERRCODE = '23514';

      ELSIF OLD.voucher_type = 'payment' THEN
        SELECT status INTO v_status
        FROM public.payments
        WHERE accounting_entity_id = OLD.accounting_entity_id
          AND id = OLD.voucher_id
        FOR SHARE;

        IF NOT FOUND OR v_status <> 'draft' THEN
          RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE on voucher_lines forbidden for non-draft payment % (status=%)',
            OLD.voucher_id, COALESCE(v_status, 'missing')
            USING ERRCODE = '23514';
        END IF;
        RETURN OLD;
      END IF;

    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id THEN
        RAISE EXCEPTION 'DOCUMENT_IDENTITY_IMMUTABLE: cannot mutate id or accounting_entity_id on public.voucher_lines'
          USING ERRCODE = '23514';
      END IF;

      -- Same parent voucher
      IF OLD.voucher_type = NEW.voucher_type AND OLD.voucher_id = NEW.voucher_id THEN
        IF OLD.voucher_type = 'cash_receipt' THEN
          PERFORM 1
          FROM public.cash_receipts
          WHERE accounting_entity_id = OLD.accounting_entity_id
            AND id = OLD.voucher_id
          FOR SHARE;

          RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on cash_receipt voucher_lines is forbidden (cash_receipt %)',
            OLD.voucher_id
            USING ERRCODE = '23514';
        ELSIF OLD.voucher_type = 'payment' THEN
          SELECT status INTO v_status
          FROM public.payments
          WHERE accounting_entity_id = OLD.accounting_entity_id
            AND id = OLD.voucher_id
          FOR SHARE;

          IF NOT FOUND OR v_status <> 'draft' THEN
            RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on voucher_lines forbidden for non-draft payment % (status=%)',
              OLD.voucher_id, COALESCE(v_status, 'missing')
              USING ERRCODE = '23514';
          END IF;
          RETURN NEW;
        END IF;
      END IF;

      -- Cross-parent UPDATE: lock both parents in canonical ascending (voucher_type, voucher_id) order
      -- ('cash_receipt' < 'payment', then UUID ascending) to guarantee deadlock-free serialization.
      IF (OLD.voucher_type < NEW.voucher_type)
         OR (OLD.voucher_type = NEW.voucher_type AND OLD.voucher_id < NEW.voucher_id) THEN
        v_first_type := OLD.voucher_type;
        v_first_id := OLD.voucher_id;
        v_second_type := NEW.voucher_type;
        v_second_id := NEW.voucher_id;
      ELSE
        v_first_type := NEW.voucher_type;
        v_first_id := NEW.voucher_id;
        v_second_type := OLD.voucher_type;
        v_second_id := OLD.voucher_id;
      END IF;

      -- Lock first parent
      IF v_first_type = 'cash_receipt' THEN
        PERFORM 1
        FROM public.cash_receipts
        WHERE accounting_entity_id = OLD.accounting_entity_id
          AND id = v_first_id
        FOR SHARE;
        v_status := 'posted';
      ELSE
        SELECT status INTO v_status
        FROM public.payments
        WHERE accounting_entity_id = OLD.accounting_entity_id
          AND id = v_first_id
        FOR SHARE;
      END IF;
      IF v_first_type = OLD.voucher_type AND v_first_id = OLD.voucher_id THEN
        v_old_found := FOUND;
        v_old_status := v_status;
      ELSE
        v_new_found := FOUND;
        v_new_status := v_status;
      END IF;

      -- Lock second parent
      IF v_second_type = 'cash_receipt' THEN
        PERFORM 1
        FROM public.cash_receipts
        WHERE accounting_entity_id = OLD.accounting_entity_id
          AND id = v_second_id
        FOR SHARE;
        v_status := 'posted';
      ELSE
        SELECT status INTO v_status
        FROM public.payments
        WHERE accounting_entity_id = OLD.accounting_entity_id
          AND id = v_second_id
        FOR SHARE;
      END IF;
      IF v_second_type = OLD.voucher_type AND v_second_id = OLD.voucher_id THEN
        v_old_found := FOUND;
        v_old_status := v_status;
      ELSE
        v_new_found := FOUND;
        v_new_status := v_status;
      END IF;

      -- Evaluate OLD parent immutability first, then NEW parent immutability, then forbid reparenting.
      IF OLD.voucher_type = 'cash_receipt' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on cash_receipt voucher_lines is forbidden (source cash_receipt %)',
          OLD.voucher_id
          USING ERRCODE = '23514';
      END IF;
      IF NOT v_old_found OR v_old_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on voucher_lines forbidden because source payment % is non-draft (status=%)',
          OLD.voucher_id, COALESCE(v_old_status, 'missing')
          USING ERRCODE = '23514';
      END IF;

      IF NEW.voucher_type = 'cash_receipt' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on voucher_lines forbidden because target cash_receipt % is immutable',
          NEW.voucher_id
          USING ERRCODE = '23514';
      END IF;
      IF NOT v_new_found OR v_new_status <> 'draft' THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE on voucher_lines forbidden because target payment % is non-draft (status=%)',
          NEW.voucher_id, COALESCE(v_new_status, 'missing')
          USING ERRCODE = '23514';
      END IF;

      RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot reassign voucher parent on voucher_lines from %:% to %:%',
        OLD.voucher_type, OLD.voucher_id, NEW.voucher_type, NEW.voucher_id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_posted_child_lines_immutable() FROM PUBLIC;

-- Upgrade triggers from BEFORE UPDATE OR DELETE (0010) to BEFORE INSERT OR UPDATE OR DELETE (0011)
DROP TRIGGER IF EXISTS trg_sales_invoice_lines_posted_immutable ON public.sales_invoice_lines;
CREATE TRIGGER trg_sales_invoice_lines_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.sales_invoice_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_posted_child_lines_immutable();

DROP TRIGGER IF EXISTS trg_supplier_invoice_lines_posted_immutable ON public.supplier_invoice_lines;
CREATE TRIGGER trg_supplier_invoice_lines_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.supplier_invoice_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_posted_child_lines_immutable();

DROP TRIGGER IF EXISTS trg_voucher_lines_posted_immutable ON public.voucher_lines;
CREATE TRIGGER trg_voucher_lines_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.voucher_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_posted_child_lines_immutable();
