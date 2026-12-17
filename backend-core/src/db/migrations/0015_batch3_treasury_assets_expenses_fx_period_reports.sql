-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0015: Batch 3 Final V1.0 Operational Core
--   1. Treasury Transfers & Bank Statement Imports / Reconciliation / Adjustments
--   2. Operating Expenses (Lines, Reimbursements, Maker-Checker, Reversal)
--   3. Fixed Assets Register, Categories, Capitalization, Depreciation & Disposal
--   4. FX Rate Proposals & Monetary-Only Unrealized FX Revaluation Batches
--   5. Fiscal Period Close Checklist Snapshot, Annual Closing & Audited Reopen
--   6. Cash/Bank & Fixed Assets Reconciliation Views (`security_invoker = true`)
--
-- Strictly Additive (0001..0014 remain 100% immutable).
-- ZERO floating-point SQL types (BIGINT minor units & NUMERIC(18,6) only).
-- ENABLE + FORCE ROW LEVEL SECURITY on EVERY new tenant table.
-- Pin `SET search_path = pg_catalog, pg_temp` on EVERY privileged function.
-- =============================================================================

-- =============================================================================
-- SECTION 1: Extend Posting Maps for Batch 3 Control & P&L Accounts (CON-13)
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
      'inventory_loss',
      'fixed_asset_control',
      'cip_control',
      'expense_payable',
      'bank_charges',
      'interest_income',
      'asset_disposal_gain_loss',
      'unrealized_fx_gain_loss',
      'realized_fx_gain_loss',
      'fx_clearing'
    ));
END $$;

-- =============================================================================
-- SECTION 2: Shared Batch 3 Immutability Helper & Journal Period Row-Lock Upgrade
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_enforce_batch3_immutability()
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
    WHEN 'treasury_transfers' THEN
      v_mutable_states := ARRAY['draft'];
    WHEN 'fx_revaluation_batches' THEN
      v_mutable_states := ARRAY['calculated', 'reviewed', 'approved'];
    WHEN 'expense_reimbursements' THEN
      v_mutable_states := ARRAY['draft'];
    WHEN 'fixed_asset_disposals' THEN
      v_mutable_states := ARRAY['draft'];
    WHEN 'bank_reconciliation_adjustments' THEN
      v_mutable_states := ARRAY['draft'];
    ELSE
      v_mutable_states := ARRAY['draft', 'calculated', 'reviewed', 'approved'];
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

REVOKE ALL ON FUNCTION public.fn_enforce_batch3_immutability() FROM PUBLIC;

-- Upgrade fn_guard_journal_entry_rules to take FOR SHARE row lock on fiscal_periods
-- so concurrent period close (FOR UPDATE) and JE posting serialize cleanly without race conditions.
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
    AND id = NEW.fiscal_period_id
  FOR SHARE;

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

-- =============================================================================
-- SECTION 3: Treasury (Cash/Bank Accounts, Treasury Transfers & Bank Reconciliation)
-- =============================================================================

ALTER TABLE public.cash_accounts
  ADD COLUMN IF NOT EXISTS site_id UUID NULL,
  ADD COLUMN IF NOT EXISTS opening_balance_minor BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN IF NOT EXISTS created_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.bank_accounts
  ADD COLUMN IF NOT EXISTS site_id UUID NULL,
  ADD COLUMN IF NOT EXISTS iban_masked TEXT NULL,
  ADD COLUMN IF NOT EXISTS opening_balance_minor BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN IF NOT EXISTS created_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_cash_accounts_site') THEN
    ALTER TABLE public.cash_accounts
      ADD CONSTRAINT fk_cash_accounts_site
      FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_bank_accounts_site') THEN
    ALTER TABLE public.bank_accounts
      ADD CONSTRAINT fk_bank_accounts_site
      FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.treasury_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  document_number TEXT NOT NULL,
  fiscal_period_id UUID NOT NULL,
  transfer_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'reversed')),
  from_account_type TEXT NOT NULL CHECK (from_account_type IN ('cash', 'bank')),
  from_cash_account_id UUID NULL,
  from_bank_account_id UUID NULL,
  from_currency_code TEXT NOT NULL,
  from_amount_minor BIGINT NOT NULL CHECK (from_amount_minor > 0),
  from_exchange_rate NUMERIC(18,6) NOT NULL CHECK (from_exchange_rate > 0),
  from_base_amount_minor BIGINT NOT NULL CHECK (from_base_amount_minor > 0),
  to_account_type TEXT NOT NULL CHECK (to_account_type IN ('cash', 'bank')),
  to_cash_account_id UUID NULL,
  to_bank_account_id UUID NULL,
  to_currency_code TEXT NOT NULL,
  to_amount_minor BIGINT NOT NULL CHECK (to_amount_minor > 0),
  to_exchange_rate NUMERIC(18,6) NOT NULL CHECK (to_exchange_rate > 0),
  to_base_amount_minor BIGINT NOT NULL CHECK (to_base_amount_minor > 0),
  fx_gain_loss_base_minor BIGINT NOT NULL DEFAULT 0,
  reference TEXT NULL,
  notes TEXT NULL,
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
  CHECK (
    (from_account_type = 'cash' AND from_cash_account_id IS NOT NULL AND from_bank_account_id IS NULL) OR
    (from_account_type = 'bank' AND from_bank_account_id IS NOT NULL AND from_cash_account_id IS NULL)
  ),
  CHECK (
    (to_account_type = 'cash' AND to_cash_account_id IS NOT NULL AND to_bank_account_id IS NULL) OR
    (to_account_type = 'bank' AND to_bank_account_id IS NOT NULL AND to_cash_account_id IS NULL)
  ),
  CHECK (
    from_account_type <> to_account_type
    OR COALESCE(from_cash_account_id, from_bank_account_id) <> COALESCE(to_cash_account_id, to_bank_account_id)
  ),
  CHECK (reversal_of_id IS NULL OR reversal_of_id <> id),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  UNIQUE (accounting_entity_id, reversal_of_id),
  FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, from_cash_account_id) REFERENCES public.cash_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, from_bank_account_id) REFERENCES public.bank_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, to_cash_account_id) REFERENCES public.cash_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, to_bank_account_id) REFERENCES public.bank_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, from_currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, to_currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, reversal_of_id) REFERENCES public.treasury_transfers (accounting_entity_id, id)
);

DROP TRIGGER IF EXISTS trg_a_treasury_transfers_posted_immutable ON public.treasury_transfers;
CREATE TRIGGER trg_a_treasury_transfers_posted_immutable
BEFORE UPDATE OR DELETE ON public.treasury_transfers
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_batch3_immutability();

DROP TRIGGER IF EXISTS trg_a_treasury_transfers_validate_reversal ON public.treasury_transfers;
CREATE TRIGGER trg_a_treasury_transfers_validate_reversal
BEFORE INSERT ON public.treasury_transfers
FOR EACH ROW EXECUTE FUNCTION public.fn_validate_reversal_document_insert();

DROP TRIGGER IF EXISTS trg_b_treasury_transfers_stamp_created_xid8 ON public.treasury_transfers;
CREATE TRIGGER trg_b_treasury_transfers_stamp_created_xid8
BEFORE INSERT OR UPDATE ON public.treasury_transfers
FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_created_xid8();

-- Bank Statement Imports (SHA-256 Deduplicated)
CREATE TABLE IF NOT EXISTS public.bank_statement_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  bank_account_id UUID NOT NULL,
  document_number TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_sha256 TEXT NOT NULL CHECK (char_length(file_sha256) = 64),
  line_count INTEGER NOT NULL CHECK (line_count > 0),
  statement_start_date DATE NOT NULL,
  statement_end_date DATE NOT NULL,
  imported_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  imported_by_name TEXT NOT NULL,
  imported_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (statement_start_date <= statement_end_date),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, bank_account_id, file_sha256),
  FOREIGN KEY (accounting_entity_id, bank_account_id) REFERENCES public.bank_accounts (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.bank_statement_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  statement_import_id UUID NOT NULL,
  bank_account_id UUID NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  txn_date DATE NOT NULL,
  value_date DATE NULL,
  reference TEXT NULL,
  description TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor <> 0),
  running_balance_minor BIGINT NULL,
  currency_code TEXT NOT NULL,
  line_hash TEXT NOT NULL CHECK (char_length(line_hash) = 64),
  matched_status TEXT NOT NULL DEFAULT 'unmatched'
    CHECK (matched_status IN ('unmatched', 'partial', 'matched', 'exception')),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, statement_import_id, line_no),
  FOREIGN KEY (accounting_entity_id, statement_import_id) REFERENCES public.bank_statement_imports (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, bank_account_id) REFERENCES public.bank_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code)
);

CREATE TABLE IF NOT EXISTS public.bank_reconciliation_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  document_number TEXT NOT NULL,
  bank_account_id UUID NOT NULL,
  fiscal_period_id UUID NOT NULL,
  statement_start_date DATE NOT NULL,
  statement_end_date DATE NOT NULL,
  opening_statement_balance_minor BIGINT NOT NULL,
  closing_statement_balance_minor BIGINT NOT NULL,
  ledger_balance_minor BIGINT NOT NULL DEFAULT 0,
  unmatched_statement_minor BIGINT NOT NULL DEFAULT 0,
  unmatched_ledger_minor BIGINT NOT NULL DEFAULT 0,
  variance_minor BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'closed', 'reopened')),
  notes TEXT NULL,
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
  reviewed_by_user_id UUID NULL REFERENCES public.principals(id),
  reviewed_by_name TEXT NULL,
  reviewed_at_utc TIMESTAMPTZ NULL,
  closed_by_user_id UUID NULL REFERENCES public.principals(id),
  closed_by_name TEXT NULL,
  closed_at_utc TIMESTAMPTZ NULL,
  reopened_by_user_id UUID NULL REFERENCES public.principals(id),
  reopened_by_name TEXT NULL,
  reopened_at_utc TIMESTAMPTZ NULL,
  reopen_reason TEXT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK (statement_start_date <= statement_end_date),
  CHECK (reviewed_by_user_id IS NULL OR reviewed_by_user_id <> created_by_user_id),
  CHECK (closed_by_user_id IS NULL OR closed_by_user_id <> created_by_user_id),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, bank_account_id) REFERENCES public.bank_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.bank_reconciliation_matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  session_id UUID NOT NULL,
  statement_line_id UUID NOT NULL,
  journal_entry_id UUID NOT NULL,
  posting_id UUID NOT NULL,
  matched_amount_minor BIGINT NOT NULL CHECK (matched_amount_minor > 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  matched_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  matched_by_name TEXT NOT NULL,
  matched_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  unmatched_by_user_id UUID NULL REFERENCES public.principals(id),
  unmatched_by_name TEXT NULL,
  unmatched_at_utc TIMESTAMPTZ NULL,
  unmatch_reason TEXT NULL,
  UNIQUE (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, session_id) REFERENCES public.bank_reconciliation_sessions (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, statement_line_id) REFERENCES public.bank_statement_lines (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.bank_reconciliation_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  session_id UUID NOT NULL,
  bank_account_id UUID NOT NULL,
  statement_line_id UUID NULL,
  fiscal_period_id UUID NOT NULL,
  document_number TEXT NOT NULL,
  adjustment_date DATE NOT NULL,
  adjustment_type TEXT NOT NULL CHECK (adjustment_type IN ('bank_fee', 'interest_income', 'other_bank_charge')),
  currency_code TEXT NOT NULL,
  exchange_rate NUMERIC(18,6) NOT NULL CHECK (exchange_rate > 0),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  base_amount_minor BIGINT NOT NULL CHECK (base_amount_minor > 0),
  offset_account_id UUID NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted')),
  journal_entry_id UUID NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  FOREIGN KEY (accounting_entity_id, session_id) REFERENCES public.bank_reconciliation_sessions (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, bank_account_id) REFERENCES public.bank_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, statement_line_id) REFERENCES public.bank_statement_lines (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, offset_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

-- =============================================================================
-- SECTION 4: Operating Expenses (Claims, Lines, Maker-Checker & Reimbursements)
-- =============================================================================

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS site_id UUID NULL,
  ADD COLUMN IF NOT EXISTS payee_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS payment_source_type TEXT NOT NULL DEFAULT 'payable'
    CHECK (payment_source_type IN ('cash', 'bank', 'payable')),
  ADD COLUMN IF NOT EXISTS cash_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS bank_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS exchange_rate NUMERIC(18,6) NOT NULL DEFAULT 1.000000 CHECK (exchange_rate > 0),
  ADD COLUMN IF NOT EXISTS base_amount_minor BIGINT NULL,
  ADD COLUMN IF NOT EXISTS recoverable_tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (recoverable_tax_minor >= 0),
  ADD COLUMN IF NOT EXISTS non_recoverable_tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (non_recoverable_tax_minor >= 0),
  ADD COLUMN IF NOT EXISTS total_base_minor BIGINT NOT NULL DEFAULT 0 CHECK (total_base_minor >= 0),
  ADD COLUMN IF NOT EXISTS duplicate_warning_flag BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS submitted_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS submitted_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS submitted_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS approved_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS approved_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS approved_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS rejected_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS rejected_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS rejected_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS posted_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS posted_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS posted_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS reversal_of_id UUID NULL,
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

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_expenses_site') THEN
    ALTER TABLE public.expenses
      ADD CONSTRAINT fk_expenses_site
      FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_expenses_cash_acc') THEN
    ALTER TABLE public.expenses
      ADD CONSTRAINT fk_expenses_cash_acc
      FOREIGN KEY (accounting_entity_id, cash_account_id) REFERENCES public.cash_accounts (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_expenses_bank_acc') THEN
    ALTER TABLE public.expenses
      ADD CONSTRAINT fk_expenses_bank_acc
      FOREIGN KEY (accounting_entity_id, bank_account_id) REFERENCES public.bank_accounts (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_expenses_reversal_of') THEN
    ALTER TABLE public.expenses
      ADD CONSTRAINT fk_expenses_reversal_of
      FOREIGN KEY (accounting_entity_id, reversal_of_id) REFERENCES public.expenses (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_expenses_reversal_of') THEN
    ALTER TABLE public.expenses
      ADD CONSTRAINT uq_expenses_reversal_of UNIQUE (accounting_entity_id, reversal_of_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_expenses_no_self_reversal') THEN
    ALTER TABLE public.expenses
      ADD CONSTRAINT chk_expenses_no_self_reversal CHECK (reversal_of_id IS NULL OR reversal_of_id <> id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_expenses_maker_checker_approval') THEN
    ALTER TABLE public.expenses
      ADD CONSTRAINT chk_expenses_maker_checker_approval
      CHECK (approved_by_user_id IS NULL OR approved_by_user_id <> created_by_user_id);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_expenses_ae_idem
  ON public.expenses (accounting_entity_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_expenses_duplicate_fingerprint
  ON public.expenses (accounting_entity_id, expense_date, amount_minor, COALESCE(payee_name, ''));

DROP TRIGGER IF EXISTS trg_a_expenses_validate_reversal ON public.expenses;
CREATE TRIGGER trg_a_expenses_validate_reversal
BEFORE INSERT ON public.expenses
FOR EACH ROW EXECUTE FUNCTION public.fn_validate_reversal_document_insert();

DROP TRIGGER IF EXISTS trg_b_expenses_stamp_created_xid8 ON public.expenses;
CREATE TRIGGER trg_b_expenses_stamp_created_xid8
BEFORE INSERT OR UPDATE ON public.expenses
FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_created_xid8();

CREATE TABLE IF NOT EXISTS public.expense_claim_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  expense_id UUID NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  expense_account_id UUID NOT NULL,
  description TEXT NOT NULL,
  receipt_reference TEXT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  tax_rate_id UUID NULL,
  tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  is_tax_recoverable BOOLEAN NOT NULL DEFAULT false,
  recoverable_tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (recoverable_tax_minor >= 0),
  non_recoverable_tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (non_recoverable_tax_minor >= 0),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, expense_id, line_no),
  FOREIGN KEY (accounting_entity_id, expense_id) REFERENCES public.expenses (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, expense_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, tax_rate_id) REFERENCES public.tax_rates (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.expense_reimbursements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  expense_id UUID NOT NULL,
  document_number TEXT NOT NULL,
  fiscal_period_id UUID NOT NULL,
  reimbursement_date DATE NOT NULL,
  payment_source_type TEXT NOT NULL CHECK (payment_source_type IN ('cash', 'bank')),
  cash_account_id UUID NULL,
  bank_account_id UUID NULL,
  currency_code TEXT NOT NULL,
  exchange_rate NUMERIC(18,6) NOT NULL CHECK (exchange_rate > 0),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  base_amount_minor BIGINT NOT NULL CHECK (base_amount_minor > 0),
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted')),
  journal_entry_id UUID NOT NULL,
  reversal_of_id UUID NULL,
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
  CHECK (
    (payment_source_type = 'cash' AND cash_account_id IS NOT NULL AND bank_account_id IS NULL) OR
    (payment_source_type = 'bank' AND bank_account_id IS NOT NULL AND cash_account_id IS NULL)
  ),
  CHECK (reversal_of_id IS NULL OR reversal_of_id <> id),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  UNIQUE (accounting_entity_id, reversal_of_id),
  FOREIGN KEY (accounting_entity_id, expense_id) REFERENCES public.expenses (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, cash_account_id) REFERENCES public.cash_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, bank_account_id) REFERENCES public.bank_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, reversal_of_id) REFERENCES public.expense_reimbursements (accounting_entity_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_expense_reimbursements_active_expense
  ON public.expense_reimbursements (accounting_entity_id, expense_id)
  WHERE reversal_of_id IS NULL;

DROP TRIGGER IF EXISTS trg_a_expense_reimbursements_posted_immutable ON public.expense_reimbursements;
CREATE TRIGGER trg_a_expense_reimbursements_posted_immutable
BEFORE UPDATE OR DELETE ON public.expense_reimbursements
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_batch3_immutability();

DROP TRIGGER IF EXISTS trg_a_expense_reimbursements_validate_reversal ON public.expense_reimbursements;
CREATE TRIGGER trg_a_expense_reimbursements_validate_reversal
BEFORE INSERT ON public.expense_reimbursements
FOR EACH ROW EXECUTE FUNCTION public.fn_validate_reversal_document_insert();

-- =============================================================================
-- SECTION 5: Fixed Assets, Categories, Depreciation Runs & Disposals
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.fixed_asset_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  default_useful_life_months INTEGER NOT NULL CHECK (default_useful_life_months > 0),
  depreciation_method TEXT NOT NULL DEFAULT 'straight_line' CHECK (depreciation_method IN ('straight_line')),
  asset_account_id UUID NOT NULL,
  accum_depr_account_id UUID NOT NULL,
  depr_expense_account_id UUID NOT NULL,
  disposal_gain_loss_account_id UUID NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, asset_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, accum_depr_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, depr_expense_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, disposal_gain_loss_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id)
);

DO $$
DECLARE
  v_conname TEXT;
BEGIN
  FOR v_conname IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.fixed_assets'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.fixed_assets DROP CONSTRAINT %I', v_conname);
  END LOOP;

  ALTER TABLE public.fixed_assets
    ADD CONSTRAINT chk_fixed_assets_status
    CHECK (status IN ('draft', 'proposed', 'capitalized', 'active', 'impaired', 'suspended', 'disposed'));
END $$;

ALTER TABLE public.fixed_assets
  ADD COLUMN IF NOT EXISTS site_id UUID NULL,
  ADD COLUMN IF NOT EXISTS category_id UUID NULL,
  ADD COLUMN IF NOT EXISTS capitalization_date DATE NULL,
  ADD COLUMN IF NOT EXISTS in_service_date DATE NULL,
  ADD COLUMN IF NOT EXISTS exchange_rate NUMERIC(18,6) NOT NULL DEFAULT 1.000000 CHECK (exchange_rate > 0),
  ADD COLUMN IF NOT EXISTS acquisition_cost_base_minor BIGINT NOT NULL DEFAULT 0 CHECK (acquisition_cost_base_minor >= 0),
  ADD COLUMN IF NOT EXISTS salvage_value_base_minor BIGINT NOT NULL DEFAULT 0 CHECK (salvage_value_base_minor >= 0),
  ADD COLUMN IF NOT EXISTS accumulated_depreciation_minor BIGINT NOT NULL DEFAULT 0 CHECK (accumulated_depreciation_minor >= 0),
  ADD COLUMN IF NOT EXISTS accumulated_depreciation_base_minor BIGINT NOT NULL DEFAULT 0 CHECK (accumulated_depreciation_base_minor >= 0),
  ADD COLUMN IF NOT EXISTS impairment_minor BIGINT NOT NULL DEFAULT 0 CHECK (impairment_minor >= 0),
  ADD COLUMN IF NOT EXISTS last_depreciated_period_id UUID NULL,
  ADD COLUMN IF NOT EXISTS source_type TEXT NULL
    CHECK (source_type IS NULL OR source_type IN ('manual_cash', 'manual_bank', 'supplier_invoice_line', 'cip', 'opening')),
  ADD COLUMN IF NOT EXISTS source_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS asset_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS accum_depr_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS depr_expense_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS disposal_gain_loss_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS capitalization_je_id UUID NULL,
  ADD COLUMN IF NOT EXISTS capitalization_fiscal_period_id UUID NULL,
  ADD COLUMN IF NOT EXISTS capitalization_payment_source TEXT NULL
    CHECK (capitalization_payment_source IS NULL OR capitalization_payment_source IN ('cash', 'bank', 'ap_or_cip', 'opening')),
  ADD COLUMN IF NOT EXISTS capitalization_cash_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS capitalization_bank_account_id UUID NULL,
  ADD COLUMN IF NOT EXISTS approved_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS approved_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS approved_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS disposed_at_date DATE NULL,
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS request_hash TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_fixed_assets_site') THEN
    ALTER TABLE public.fixed_assets
      ADD CONSTRAINT fk_fixed_assets_site
      FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_fixed_assets_category') THEN
    ALTER TABLE public.fixed_assets
      ADD CONSTRAINT fk_fixed_assets_category
      FOREIGN KEY (accounting_entity_id, category_id) REFERENCES public.fixed_asset_categories (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_fixed_assets_cap_je') THEN
    ALTER TABLE public.fixed_assets
      ADD CONSTRAINT fk_fixed_assets_cap_je
      FOREIGN KEY (accounting_entity_id, capitalization_je_id) REFERENCES public.journal_entries (accounting_entity_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_fixed_assets_salvage_le_cost') THEN
    ALTER TABLE public.fixed_assets
      ADD CONSTRAINT chk_fixed_assets_salvage_le_cost CHECK (salvage_value_minor <= acquisition_cost_minor);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_fixed_assets_accum_le_depreciable') THEN
    ALTER TABLE public.fixed_assets
      ADD CONSTRAINT chk_fixed_assets_accum_le_depreciable
      CHECK (accumulated_depreciation_minor <= acquisition_cost_minor - salvage_value_minor);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_fixed_assets_ae_source
  ON public.fixed_assets (accounting_entity_id, source_type, source_id)
  WHERE source_type IS NOT NULL AND source_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_fixed_assets_ae_idem
  ON public.fixed_assets (accounting_entity_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.fixed_asset_components (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  fixed_asset_id UUID NOT NULL,
  component_code TEXT NOT NULL,
  name TEXT NOT NULL,
  cost_minor BIGINT NOT NULL CHECK (cost_minor > 0),
  salvage_value_minor BIGINT NOT NULL DEFAULT 0 CHECK (salvage_value_minor >= 0 AND salvage_value_minor <= cost_minor),
  useful_life_months INTEGER NOT NULL CHECK (useful_life_months > 0),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, fixed_asset_id, component_code),
  FOREIGN KEY (accounting_entity_id, fixed_asset_id) REFERENCES public.fixed_assets (accounting_entity_id, id)
);

ALTER TABLE public.depreciation_runs
  ADD COLUMN IF NOT EXISTS document_number TEXT NULL,
  ADD COLUMN IF NOT EXISTS workflow_status TEXT NOT NULL DEFAULT 'calculated'
    CHECK (workflow_status IN ('calculated', 'reviewed', 'approved', 'posted', 'closed')),
  ADD COLUMN IF NOT EXISTS reviewed_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS reviewed_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS approved_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS approved_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS approved_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS posted_by_user_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS posted_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS posted_at_utc TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS request_hash TEXT NULL,
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN IF NOT EXISTS created_xid8 XID8,
  ADD COLUMN IF NOT EXISTS created_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS created_by_role TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_depreciation_runs_maker_checker') THEN
    ALTER TABLE public.depreciation_runs
      ADD CONSTRAINT chk_depreciation_runs_maker_checker
      CHECK (approved_by_user_id IS NULL OR approved_by_user_id <> created_by_user_id);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_depreciation_runs_ae_idem
  ON public.depreciation_runs (accounting_entity_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DROP TRIGGER IF EXISTS trg_b_depreciation_runs_stamp_created_xid8 ON public.depreciation_runs;
CREATE TRIGGER trg_b_depreciation_runs_stamp_created_xid8
BEFORE INSERT OR UPDATE ON public.depreciation_runs
FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_created_xid8();

CREATE TABLE IF NOT EXISTS public.depreciation_run_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  depreciation_run_id UUID NOT NULL,
  fixed_asset_id UUID NOT NULL,
  fiscal_period_id UUID NOT NULL,
  depreciation_amount_minor BIGINT NOT NULL CHECK (depreciation_amount_minor <> 0),
  depreciation_base_minor BIGINT NOT NULL CHECK (depreciation_base_minor <> 0),
  accum_before_minor BIGINT NOT NULL CHECK (accum_before_minor >= 0),
  accum_after_minor BIGINT NOT NULL CHECK (accum_after_minor >= 0),
  nbv_after_minor BIGINT NOT NULL CHECK (nbv_after_minor >= 0),
  is_reversal BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, depreciation_run_id, fixed_asset_id),
  FOREIGN KEY (accounting_entity_id, depreciation_run_id) REFERENCES public.depreciation_runs (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fixed_asset_id) REFERENCES public.fixed_assets (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_depr_run_lines_active_asset_period
  ON public.depreciation_run_lines (accounting_entity_id, fixed_asset_id, fiscal_period_id)
  WHERE is_reversal = false AND is_active = true;

CREATE OR REPLACE FUNCTION public.fn_deactivate_reversed_depreciation_lines(
  p_ae_id UUID,
  p_original_run_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_ae UUID;
BEGIN
  v_ctx_ae := public.fn_current_ae_id();
  IF v_ctx_ae IS NULL OR v_ctx_ae <> p_ae_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: depreciation line deactivation requires active app.accounting_entity_id'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.depreciation_run_lines
  SET is_active = false
  WHERE accounting_entity_id = p_ae_id
    AND depreciation_run_id = p_original_run_id
    AND is_reversal = false
    AND is_active = true;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_deactivate_reversed_depreciation_lines(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_deactivate_reversed_depreciation_lines(UUID, UUID) TO mizan_app, mizan_internal;

CREATE TABLE IF NOT EXISTS public.fixed_asset_disposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  fixed_asset_id UUID NOT NULL,
  document_number TEXT NOT NULL,
  fiscal_period_id UUID NOT NULL,
  disposal_date DATE NOT NULL,
  disposal_type TEXT NOT NULL CHECK (disposal_type IN ('sale', 'scrap', 'write_off')),
  currency_code TEXT NOT NULL,
  exchange_rate NUMERIC(18,6) NOT NULL CHECK (exchange_rate > 0),
  proceeds_minor BIGINT NOT NULL DEFAULT 0 CHECK (proceeds_minor >= 0),
  proceeds_base_minor BIGINT NOT NULL DEFAULT 0 CHECK (proceeds_base_minor >= 0),
  proceeds_account_type TEXT NULL CHECK (proceeds_account_type IS NULL OR proceeds_account_type IN ('cash', 'bank', 'receivable')),
  cash_account_id UUID NULL,
  bank_account_id UUID NULL,
  proceeds_ledger_account_id UUID NULL,
  cost_base_minor BIGINT NOT NULL CHECK (cost_base_minor > 0),
  accum_depr_base_minor BIGINT NOT NULL CHECK (accum_depr_base_minor >= 0),
  nbv_base_minor BIGINT NOT NULL CHECK (nbv_base_minor >= 0),
  gain_loss_base_minor BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted')),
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
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, fixed_asset_id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  FOREIGN KEY (accounting_entity_id, fixed_asset_id) REFERENCES public.fixed_assets (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, cash_account_id) REFERENCES public.cash_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, bank_account_id) REFERENCES public.bank_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, proceeds_ledger_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

DROP TRIGGER IF EXISTS trg_a_fixed_asset_disposals_posted_immutable ON public.fixed_asset_disposals;
CREATE TRIGGER trg_a_fixed_asset_disposals_posted_immutable
BEFORE UPDATE OR DELETE ON public.fixed_asset_disposals
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_batch3_immutability();

-- =============================================================================
-- SECTION 6: FX Proposals & Monetary-Only FX Revaluation Batches
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.exchange_rate_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  document_number TEXT NOT NULL,
  from_currency TEXT NOT NULL,
  to_currency TEXT NOT NULL,
  effective_date DATE NOT NULL,
  proposed_rate NUMERIC(18,6) NOT NULL CHECK (proposed_rate > 0),
  source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  approved_exchange_rate_id UUID NULL,
  proposed_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  proposed_by_name TEXT NOT NULL,
  proposed_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by_user_id UUID NULL REFERENCES public.principals(id),
  reviewed_by_name TEXT NULL,
  reviewed_at_utc TIMESTAMPTZ NULL,
  review_note TEXT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  CHECK (from_currency <> to_currency),
  CHECK (reviewed_by_user_id IS NULL OR reviewed_by_user_id <> proposed_by_user_id),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  FOREIGN KEY (accounting_entity_id, from_currency) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, to_currency) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, approved_exchange_rate_id) REFERENCES public.exchange_rates (accounting_entity_id, id)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.fx_revaluation_runs'::regclass
      AND conname = 'uq_fx_revaluation_runs_ae_id'
  ) THEN
    ALTER TABLE public.fx_revaluation_runs ADD CONSTRAINT uq_fx_revaluation_runs_ae_id UNIQUE (accounting_entity_id, id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.fx_revaluation_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  document_number TEXT NOT NULL,
  fiscal_period_id UUID NOT NULL,
  revaluation_date DATE NOT NULL,
  exchange_rate_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'calculated'
    CHECK (status IN ('calculated', 'reviewed', 'approved', 'posted')),
  reversal_policy TEXT NOT NULL DEFAULT 'manual_or_explicit'
    CHECK (reversal_policy IN ('manual_or_explicit', 'next_period_auto_reverse')),
  total_gain_loss_base_minor BIGINT NOT NULL DEFAULT 0,
  journal_entry_id UUID NULL,
  fx_revaluation_run_id UUID NULL,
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
  reviewed_by_user_id UUID NULL REFERENCES public.principals(id),
  reviewed_by_name TEXT NULL,
  reviewed_at_utc TIMESTAMPTZ NULL,
  approved_by_user_id UUID NULL REFERENCES public.principals(id),
  approved_by_name TEXT NULL,
  approved_at_utc TIMESTAMPTZ NULL,
  posted_by_user_id UUID NULL REFERENCES public.principals(id),
  posted_by_name TEXT NULL,
  posted_at_utc TIMESTAMPTZ NULL,
  CHECK (approved_by_user_id IS NULL OR approved_by_user_id <> created_by_user_id),
  CHECK (reversal_of_id IS NULL OR reversal_of_id <> id),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  UNIQUE (accounting_entity_id, reversal_of_id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fx_revaluation_run_id) REFERENCES public.fx_revaluation_runs (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, reversal_of_id) REFERENCES public.fx_revaluation_batches (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.fx_revaluation_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  batch_id UUID NOT NULL,
  account_id UUID NOT NULL,
  account_code TEXT NOT NULL,
  account_name TEXT NOT NULL,
  account_class TEXT NOT NULL CHECK (account_class IN ('asset', 'liability')),
  currency_code TEXT NOT NULL,
  foreign_balance_minor BIGINT NOT NULL,
  carrying_base_minor BIGINT NOT NULL,
  closing_rate NUMERIC(18,6) NOT NULL CHECK (closing_rate > 0),
  exchange_rate_revision_id UUID NULL,
  revalued_base_minor BIGINT NOT NULL,
  unrealized_delta_base_minor BIGINT NOT NULL,
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, batch_id, account_id, currency_code),
  FOREIGN KEY (accounting_entity_id, batch_id) REFERENCES public.fx_revaluation_batches (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, exchange_rate_revision_id) REFERENCES public.exchange_rates (accounting_entity_id, id)
);

DROP TRIGGER IF EXISTS trg_a_fx_revaluation_batches_posted_immutable ON public.fx_revaluation_batches;
CREATE TRIGGER trg_a_fx_revaluation_batches_posted_immutable
BEFORE UPDATE OR DELETE ON public.fx_revaluation_batches
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_batch3_immutability();

DROP TRIGGER IF EXISTS trg_a_fx_revaluation_batches_validate_reversal ON public.fx_revaluation_batches;
CREATE TRIGGER trg_a_fx_revaluation_batches_validate_reversal
BEFORE INSERT ON public.fx_revaluation_batches
FOR EACH ROW EXECUTE FUNCTION public.fn_validate_reversal_document_insert();

DROP TRIGGER IF EXISTS trg_b_fx_revaluation_batches_stamp_created_xid8 ON public.fx_revaluation_batches;
CREATE TRIGGER trg_b_fx_revaluation_batches_stamp_created_xid8
BEFORE INSERT OR UPDATE ON public.fx_revaluation_batches
FOR EACH ROW EXECUTE FUNCTION public.fn_stamp_created_xid8();

-- =============================================================================
-- SECTION 7: Fiscal Period Close Runs, Annual Closing & Audited Reopen Logs
-- =============================================================================

ALTER TABLE public.fiscal_periods
  ADD COLUMN IF NOT EXISTS close_type TEXT NULL CHECK (close_type IS NULL OR close_type IN ('operational', 'annual_closing')),
  ADD COLUMN IF NOT EXISTS close_version INTEGER NOT NULL DEFAULT 0 CHECK (close_version >= 0);

CREATE TABLE IF NOT EXISTS public.fiscal_period_close_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  fiscal_period_id UUID NOT NULL,
  document_number TEXT NOT NULL,
  close_type TEXT NOT NULL CHECK (close_type IN ('operational', 'annual_closing')),
  close_version INTEGER NOT NULL CHECK (close_version > 0),
  status TEXT NOT NULL CHECK (status IN ('completed', 'failed', 'superseded_by_reopen')),
  checklist_json JSONB NOT NULL,
  variances_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  exception_override_json JSONB NULL,
  annual_closing_je_id UUID NULL,
  closed_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  closed_by_name TEXT NOT NULL,
  closed_by_role TEXT NOT NULL,
  closed_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, annual_closing_je_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.fiscal_period_reopen_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  fiscal_period_id UUID NOT NULL,
  close_run_id UUID NOT NULL,
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) >= 5),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  requested_by_name TEXT NOT NULL,
  requested_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by_user_id UUID NULL REFERENCES public.principals(id),
  reviewed_by_name TEXT NULL,
  reviewed_at_utc TIMESTAMPTZ NULL,
  review_note TEXT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  CHECK (reviewed_by_user_id IS NULL OR reviewed_by_user_id <> requested_by_user_id),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, idempotency_key),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, close_run_id) REFERENCES public.fiscal_period_close_runs (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.fiscal_period_reopen_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  fiscal_period_id UUID NOT NULL,
  close_run_id UUID NOT NULL,
  reopen_request_id UUID NULL,
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) >= 5),
  prior_close_snapshot JSONB NOT NULL,
  requested_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  requested_by_name TEXT NOT NULL,
  approved_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  approved_by_name TEXT NOT NULL,
  reopened_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (approved_by_user_id <> requested_by_user_id),
  UNIQUE (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, close_run_id) REFERENCES public.fiscal_period_close_runs (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, reopen_request_id) REFERENCES public.fiscal_period_reopen_requests (accounting_entity_id, id)
);

DROP TRIGGER IF EXISTS trg_fiscal_period_reopen_logs_append_only ON public.fiscal_period_reopen_logs;
CREATE TRIGGER trg_fiscal_period_reopen_logs_append_only
BEFORE UPDATE OR DELETE ON public.fiscal_period_reopen_logs
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_append_only();

-- =============================================================================
-- SECTION 8: Concurrency-Safe Child-Line Guards for Batch 3 Tables
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_guard_batch3_child_lines_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_cur_xid8 XID8 := pg_catalog.pg_current_xact_id();
  v_status TEXT;
  v_created_xid8 XID8;
BEGIN
  IF TG_TABLE_NAME = 'expense_claim_lines' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT status, created_xid8 INTO v_status, v_created_xid8
      FROM public.expenses
      WHERE accounting_entity_id = NEW.accounting_entity_id AND id = NEW.expense_id
      FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: expense % not found', NEW.expense_id USING ERRCODE = '23503';
      END IF;
      IF v_status IN ('draft', 'submitted') THEN RETURN NEW; END IF;
      IF v_status = 'posted' AND v_created_xid8 = v_cur_xid8 THEN RETURN NEW; END IF;
      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: expense_claim_lines immutable for expense % in status %', NEW.expense_id, v_status USING ERRCODE = '23514';
    ELSIF TG_OP = 'DELETE' THEN
      SELECT status INTO v_status FROM public.expenses
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = OLD.expense_id FOR SHARE;
      IF NOT FOUND OR v_status NOT IN ('draft', 'submitted') THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE forbidden on expense_claim_lines for expense %', OLD.expense_id USING ERRCODE = '23514';
      END IF;
      RETURN OLD;
    ELSE
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id OR NEW.expense_id IS DISTINCT FROM OLD.expense_id THEN
        RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot mutate identity or parent on expense_claim_lines' USING ERRCODE = '23514';
      END IF;
      SELECT status INTO v_status FROM public.expenses
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = OLD.expense_id FOR SHARE;
      IF NOT FOUND OR v_status NOT IN ('draft', 'submitted') THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE forbidden on expense_claim_lines for expense %', OLD.expense_id USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;

  ELSIF TG_TABLE_NAME = 'fx_revaluation_lines' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT status, created_xid8 INTO v_status, v_created_xid8
      FROM public.fx_revaluation_batches
      WHERE accounting_entity_id = NEW.accounting_entity_id AND id = NEW.batch_id
      FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'PARENT_DOCUMENT_NOT_FOUND: fx_revaluation_batch % not found', NEW.batch_id USING ERRCODE = '23503';
      END IF;
      IF v_status IN ('calculated', 'reviewed', 'approved') THEN RETURN NEW; END IF;
      IF v_status = 'posted' AND v_created_xid8 = v_cur_xid8 THEN RETURN NEW; END IF;
      RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: fx_revaluation_lines immutable for posted batch %', NEW.batch_id USING ERRCODE = '23514';
    ELSIF TG_OP = 'DELETE' THEN
      SELECT status INTO v_status FROM public.fx_revaluation_batches
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = OLD.batch_id FOR SHARE;
      IF NOT FOUND OR v_status NOT IN ('calculated') THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: DELETE forbidden on fx_revaluation_lines for batch %', OLD.batch_id USING ERRCODE = '23514';
      END IF;
      RETURN OLD;
    ELSE
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.accounting_entity_id IS DISTINCT FROM OLD.accounting_entity_id OR NEW.batch_id IS DISTINCT FROM OLD.batch_id THEN
        RAISE EXCEPTION 'CHILD_LINE_REPARENT_FORBIDDEN: cannot mutate identity or parent on fx_revaluation_lines' USING ERRCODE = '23514';
      END IF;
      SELECT status INTO v_status FROM public.fx_revaluation_batches
      WHERE accounting_entity_id = OLD.accounting_entity_id AND id = OLD.batch_id FOR SHARE;
      IF NOT FOUND OR v_status NOT IN ('calculated') THEN
        RAISE EXCEPTION 'POSTED_DOCUMENT_IMMUTABLE: UPDATE forbidden on fx_revaluation_lines for batch %', OLD.batch_id USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_batch3_child_lines_immutable() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_expense_claim_lines_immutable ON public.expense_claim_lines;
CREATE TRIGGER trg_expense_claim_lines_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.expense_claim_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_batch3_child_lines_immutable();

DROP TRIGGER IF EXISTS trg_fx_revaluation_lines_immutable ON public.fx_revaluation_lines;
CREATE TRIGGER trg_fx_revaluation_lines_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.fx_revaluation_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_batch3_child_lines_immutable();

-- =============================================================================
-- SECTION 9: ENABLE + FORCE RLS, Privileges & BEFORE TRUNCATE Across All New Tables
-- =============================================================================

DO $$
DECLARE
  v_tbl TEXT;
  v_new_tables TEXT[] := ARRAY[
    'treasury_transfers',
    'bank_statement_imports',
    'bank_statement_lines',
    'bank_reconciliation_sessions',
    'bank_reconciliation_matches',
    'bank_reconciliation_adjustments',
    'expense_claim_lines',
    'expense_reimbursements',
    'fixed_asset_categories',
    'fixed_asset_components',
    'depreciation_run_lines',
    'fixed_asset_disposals',
    'exchange_rate_proposals',
    'fx_revaluation_batches',
    'fx_revaluation_lines',
    'fiscal_period_close_runs',
    'fiscal_period_reopen_requests',
    'fiscal_period_reopen_logs'
  ];
  v_append_only_tables TEXT[] := ARRAY[
    'bank_statement_imports',
    'bank_reconciliation_adjustments',
    'expense_reimbursements',
    'fixed_asset_disposals',
    'fiscal_period_reopen_logs'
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
-- SECTION 10: Forward-Only Cash/Bank Reconciliation & Fixed Assets Reconciliation Views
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
  UNION
  SELECT DISTINCT ca.accounting_entity_id, ca.ledger_account_id AS account_id
  FROM public.cash_accounts ca
  JOIN scope s ON s.accounting_entity_id = ca.accounting_entity_id
  UNION
  SELECT DISTINCT ba.accounting_entity_id, ba.ledger_account_id AS account_id
  FROM public.bank_accounts ba
  JOIN scope s ON s.accounting_entity_id = ba.accounting_entity_id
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
xfer_agg AS (
  SELECT COALESCE(SUM(
    CASE
      WHEN tt.reversal_of_id IS NOT NULL THEN (tt.from_base_amount_minor::NUMERIC - tt.to_base_amount_minor::NUMERIC)
      ELSE (tt.to_base_amount_minor::NUMERIC - tt.from_base_amount_minor::NUMERIC)
    END
  ), 0::NUMERIC) AS net_num
  FROM public.treasury_transfers tt
  JOIN scope s ON s.accounting_entity_id = tt.accounting_entity_id
  WHERE tt.status = 'posted'
),
bank_adj_agg AS (
  SELECT COALESCE(SUM(
    CASE
      WHEN ba.adjustment_type = 'interest_income' THEN ba.base_amount_minor::NUMERIC
      ELSE -(ba.base_amount_minor::NUMERIC)
    END
  ), 0::NUMERIC) AS net_num
  FROM public.bank_reconciliation_adjustments ba
  JOIN scope s ON s.accounting_entity_id = ba.accounting_entity_id
  WHERE ba.status = 'posted'
),
exp_direct_agg AS (
  SELECT COALESCE(SUM(
    CASE
      WHEN ex.reversal_of_id IS NOT NULL THEN ex.total_base_minor::NUMERIC
      ELSE -(ex.total_base_minor::NUMERIC)
    END
  ), 0::NUMERIC) AS net_num
  FROM public.expenses ex
  JOIN scope s ON s.accounting_entity_id = ex.accounting_entity_id
  WHERE ex.status = 'posted'
    AND ex.payment_source_type IN ('cash', 'bank')
),
exp_reimb_agg AS (
  SELECT COALESCE(SUM(
    CASE
      WHEN er.reversal_of_id IS NOT NULL THEN er.base_amount_minor::NUMERIC
      ELSE -(er.base_amount_minor::NUMERIC)
    END
  ), 0::NUMERIC) AS net_num
  FROM public.expense_reimbursements er
  JOIN scope s ON s.accounting_entity_id = er.accounting_entity_id
  WHERE er.status = 'posted'
),
asset_cash_agg AS (
  SELECT COALESCE(SUM(-(fa.acquisition_cost_base_minor::NUMERIC)), 0::NUMERIC) AS net_num
  FROM public.fixed_assets fa
  JOIN scope s ON s.accounting_entity_id = fa.accounting_entity_id
  WHERE fa.capitalization_je_id IS NOT NULL
    AND fa.capitalization_payment_source IN ('cash', 'bank')
),
disposal_cash_agg AS (
  SELECT COALESCE(SUM(fd.proceeds_base_minor::NUMERIC), 0::NUMERIC) AS net_num
  FROM public.fixed_asset_disposals fd
  JOIN scope s ON s.accounting_entity_id = fd.accounting_entity_id
  WHERE fd.status = 'posted'
    AND fd.proceeds_account_type IN ('cash', 'bank')
    AND fd.proceeds_base_minor > 0
),
fx_cash_agg AS (
  SELECT COALESCE(SUM(
    CASE
      WHEN fb.reversal_of_id IS NOT NULL THEN -(fl.unrealized_delta_base_minor::NUMERIC)
      ELSE fl.unrealized_delta_base_minor::NUMERIC
    END
  ), 0::NUMERIC) AS net_num
  FROM public.fx_revaluation_lines fl
  JOIN public.fx_revaluation_batches fb
    ON fb.accounting_entity_id = fl.accounting_entity_id
   AND fb.id = fl.batch_id
  JOIN treasury_ctrl tc
    ON tc.accounting_entity_id = fl.accounting_entity_id
   AND tc.account_id = fl.account_id
  WHERE fb.status = 'posted'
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
    (
      ra.total_num
      - pa.total_num
      + xa.net_num
      + baa.net_num
      + eda.net_num
      + era.net_num
      + aca.net_num
      + dca.net_num
      + fca.net_num
    ) AS subledger_num,
    g.gl_num AS gl_num
  FROM scope s
  CROSS JOIN base_cfg bc
  CROSS JOIN rec_agg ra
  CROSS JOIN pay_agg pa
  CROSS JOIN xfer_agg xa
  CROSS JOIN bank_adj_agg baa
  CROSS JOIN exp_direct_agg eda
  CROSS JOIN exp_reimb_agg era
  CROSS JOIN asset_cash_agg aca
  CROSS JOIN disposal_cash_agg dca
  CROSS JOIN fx_cash_agg fca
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

-- Fixed Assets Subledger-to-GL Reconciliation View (security_invoker = true)
CREATE OR REPLACE VIEW public.v_reconciliation_fixed_assets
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
asset_ctrl AS (
  SELECT pm.accounting_entity_id, pm.account_id
  FROM public.posting_maps pm
  JOIN scope s ON s.accounting_entity_id = pm.accounting_entity_id
  WHERE pm.mapping_key = 'fixed_asset_control' AND pm.is_active = true
),
accum_ctrl AS (
  SELECT pm.accounting_entity_id, pm.account_id
  FROM public.posting_maps pm
  JOIN scope s ON s.accounting_entity_id = pm.accounting_entity_id
  WHERE pm.mapping_key = 'accumulated_depreciation' AND pm.is_active = true
),
fa_accounts AS (
  SELECT DISTINCT accounting_entity_id, account_id FROM asset_ctrl
  UNION
  SELECT DISTINCT accounting_entity_id, account_id FROM accum_ctrl
),
subledger_agg AS (
  SELECT
    COALESCE(SUM(fa.acquisition_cost_base_minor::NUMERIC - fa.accumulated_depreciation_base_minor::NUMERIC), 0::NUMERIC) AS subledger_num,
    COALESCE(SUM(fa.acquisition_cost_base_minor::NUMERIC), 0::NUMERIC) AS gross_cost_num,
    COALESCE(SUM(fa.accumulated_depreciation_base_minor::NUMERIC), 0::NUMERIC) AS accum_depr_num
  FROM public.fixed_assets fa
  JOIN scope s ON s.accounting_entity_id = fa.accounting_entity_id
  WHERE fa.status IN ('capitalized', 'active', 'impaired', 'suspended')
    AND fa.capitalization_je_id IS NOT NULL
),
gl_agg AS (
  SELECT COALESCE(SUM(p.base_amount_minor::NUMERIC), 0::NUMERIC) AS gl_num
  FROM public.postings p
  JOIN fa_accounts a
    ON a.accounting_entity_id = p.accounting_entity_id
   AND a.account_id = p.account_id
),
calc AS (
  SELECT
    s.accounting_entity_id,
    (ac.account_id IS NOT NULL AND ad.account_id IS NOT NULL) AS control_account_mapped,
    bc.base_currency_count,
    sa.subledger_num,
    sa.gross_cost_num,
    sa.accum_depr_num,
    ga.gl_num
  FROM scope s
  CROSS JOIN base_cfg bc
  CROSS JOIN subledger_agg sa
  CROSS JOIN gl_agg ga
  LEFT JOIN asset_ctrl ac ON ac.accounting_entity_id = s.accounting_entity_id
  LEFT JOIN accum_ctrl ad ON ad.accounting_entity_id = s.accounting_entity_id
)
SELECT
  accounting_entity_id,
  'FIXED_ASSETS'::TEXT AS subledger_code,
  control_account_mapped,
  public.fn_checked_numeric_to_bigint(gross_cost_num, 'FA_GROSS_COST') AS gross_cost_minor,
  public.fn_checked_numeric_to_bigint(accum_depr_num, 'FA_ACCUM_DEPR') AS accum_depr_minor,
  public.fn_checked_numeric_to_bigint(subledger_num, 'FA_SUBLEDGER') AS subledger_minor,
  public.fn_checked_numeric_to_bigint(gl_num, 'FA_GL') AS gl_minor,
  public.fn_checked_numeric_to_bigint(subledger_num - gl_num, 'FA_VARIANCE') AS variance_minor,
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

GRANT SELECT ON public.v_reconciliation_fixed_assets TO mizan_app, mizan_internal;
