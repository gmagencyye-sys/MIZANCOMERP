-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0002: Accounting Core, Append-Only & Triggers
-- Aligned with 05-ACCOUNTING-ENGINE.md, AUD-04 (Owner Decision 1) & OD-2026-12-13-03
-- STRICT: ZERO FLOAT / REAL / DOUBLE columns; BIGINT minor units & NUMERIC(18,6) FX
-- =============================================================================

-- Generic Append-Only immutability trigger function
CREATE OR REPLACE FUNCTION public.fn_enforce_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: table %.% does not allow %',
    TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.fn_enforce_append_only() FROM PUBLIC;

-- Currencies (globally neutral; locked after first posting)
CREATE TABLE IF NOT EXISTS public.currencies (
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  code TEXT NOT NULL CHECK (code ~ '^[A-Z]{3,10}$'),
  name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  minor_unit_scale SMALLINT NOT NULL CHECK (minor_unit_scale BETWEEN 0 AND 6),
  display_scale SMALLINT NOT NULL CHECK (display_scale >= 0 AND display_scale <= minor_unit_scale),
  is_base BOOLEAN NOT NULL DEFAULT false,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (accounting_entity_id, code)
);

-- Exchange Rates (Owner Decision 1 / AUD-04: STRICT APPEND-ONLY + supersedes_id chain)
CREATE TABLE IF NOT EXISTS public.exchange_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  document_number TEXT NOT NULL,
  from_currency TEXT NOT NULL,
  to_currency TEXT NOT NULL,
  effective_date DATE NOT NULL,
  rate NUMERIC(18,6) NOT NULL CHECK (rate > 0),
  source TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  supersedes_id UUID NULL,
  -- Owner Decision 3 mandatory server attribution
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_by_role TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_currency <> to_currency),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, from_currency, to_currency, effective_date, revision),
  FOREIGN KEY (accounting_entity_id, from_currency) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, to_currency) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, supersedes_id) REFERENCES public.exchange_rates (accounting_entity_id, id)
);

DROP TRIGGER IF EXISTS trg_exchange_rates_append_only ON public.exchange_rates;
CREATE TRIGGER trg_exchange_rates_append_only
BEFORE UPDATE OR DELETE ON public.exchange_rates
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_append_only();

DROP TRIGGER IF EXISTS trg_exchange_rates_no_truncate ON public.exchange_rates;
CREATE TRIGGER trg_exchange_rates_no_truncate
BEFORE TRUNCATE ON public.exchange_rates
FOR EACH STATEMENT EXECUTE FUNCTION public.fn_enforce_append_only();

-- Ledger Accounts (Composite tenant isolation)
CREATE TABLE IF NOT EXISTS public.ledger_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  account_class TEXT NOT NULL CHECK (account_class IN ('asset', 'liability', 'equity', 'revenue', 'expense', 'fx_position')),
  normal_side TEXT NOT NULL CHECK (normal_side IN ('debit', 'credit')),
  currency_code TEXT NOT NULL,
  parent_id UUID NULL,
  is_postable BOOLEAN NOT NULL DEFAULT true,
  is_fx_position BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, parent_id) REFERENCES public.ledger_accounts (accounting_entity_id, id)
);

-- Fiscal Periods with btree_gist non-overlapping date range enforcement
CREATE TABLE IF NOT EXISTS public.fiscal_periods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closing', 'closed', 'locked')),
  closed_at_utc TIMESTAMPTZ NULL,
  version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK (start_date <= end_date),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, code),
  EXCLUDE USING gist (
    accounting_entity_id WITH =,
    daterange(start_date, end_date, '[]') WITH &&
  )
);

-- Atomic Document Sequence Counters (concurrency-safe SELECT ... FOR UPDATE)
CREATE TABLE IF NOT EXISTS public.document_sequence_counters (
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_scope TEXT NOT NULL DEFAULT 'GLOBAL',
  series_code TEXT NOT NULL,
  last_number BIGINT NOT NULL DEFAULT 0 CHECK (last_number >= 0),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (accounting_entity_id, site_scope, series_code)
);

-- Journal Entries (APPEND-ONLY + XID8 posted_txid + Owner Decision 3 Server Attribution)
CREATE TABLE IF NOT EXISTS public.journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  document_number TEXT NOT NULL,
  entry_number BIGINT NOT NULL CHECK (entry_number > 0),
  fiscal_period_id UUID NOT NULL,
  entry_date DATE NOT NULL,
  description TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  request_hash_version SMALLINT NOT NULL DEFAULT 1,
  posted_txid XID8 NOT NULL DEFAULT pg_current_xact_id(),
  reversal_of_id UUID NULL,
  -- Owner Decision 3 mandatory server attribution columns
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
  UNIQUE (accounting_entity_id, entry_number),
  UNIQUE (accounting_entity_id, idempotency_key),
  UNIQUE (accounting_entity_id, reversal_of_id),
  FOREIGN KEY (accounting_entity_id, fiscal_period_id) REFERENCES public.fiscal_periods (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, reversal_of_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

-- Postings (APPEND-ONLY, strictly non-zero signed BIGINT)
CREATE TABLE IF NOT EXISTS public.postings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  journal_entry_id UUID NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  account_id UUID NOT NULL,
  currency_code TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor <> 0),
  exchange_rate NUMERIC(18,6) NOT NULL CHECK (exchange_rate > 0),
  exchange_rate_revision_id UUID NULL,
  base_amount_minor BIGINT NOT NULL CHECK (base_amount_minor <> 0),
  memo TEXT NOT NULL DEFAULT '',
  CHECK ((amount_minor > 0 AND base_amount_minor > 0) OR (amount_minor < 0 AND base_amount_minor < 0)),
  UNIQUE (accounting_entity_id, journal_entry_id, line_no),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, exchange_rate_revision_id) REFERENCES public.exchange_rates (accounting_entity_id, id)
);

-- Append-Only triggers on journal_entries & postings
DROP TRIGGER IF EXISTS trg_journal_entries_append_only ON public.journal_entries;
CREATE TRIGGER trg_journal_entries_append_only
BEFORE UPDATE OR DELETE ON public.journal_entries
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_append_only();

DROP TRIGGER IF EXISTS trg_journal_entries_no_truncate ON public.journal_entries;
CREATE TRIGGER trg_journal_entries_no_truncate
BEFORE TRUNCATE ON public.journal_entries
FOR EACH STATEMENT EXECUTE FUNCTION public.fn_enforce_append_only();

DROP TRIGGER IF EXISTS trg_postings_append_only ON public.postings;
CREATE TRIGGER trg_postings_append_only
BEFORE UPDATE OR DELETE ON public.postings
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_append_only();

DROP TRIGGER IF EXISTS trg_postings_no_truncate ON public.postings;
CREATE TRIGGER trg_postings_no_truncate
BEFORE TRUNCATE ON public.postings
FOR EACH STATEMENT EXECUTE FUNCTION public.fn_enforce_append_only();

-- DEFERRABLE INITIALLY DEFERRED double-entry balance enforcement at COMMIT
CREATE OR REPLACE FUNCTION public.fn_verify_journal_entry_balanced()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  line_count INTEGER;
  unbalanced_currency TEXT;
  base_net BIGINT;
BEGIN
  SELECT COUNT(*), COALESCE(SUM(base_amount_minor), 0)
  INTO line_count, base_net
  FROM public.postings
  WHERE accounting_entity_id = NEW.accounting_entity_id
    AND journal_entry_id = NEW.journal_entry_id;

  IF line_count < 2 THEN
    RAISE EXCEPTION 'DOUBLE_ENTRY_VIOLATION: journal_entry % requires at least 2 postings', NEW.journal_entry_id
      USING ERRCODE = '23514';
  END IF;

  SELECT currency_code INTO unbalanced_currency
  FROM public.postings
  WHERE accounting_entity_id = NEW.accounting_entity_id
    AND journal_entry_id = NEW.journal_entry_id
  GROUP BY currency_code
  HAVING SUM(amount_minor) <> 0
  LIMIT 1;

  IF unbalanced_currency IS NOT NULL THEN
    RAISE EXCEPTION 'DOUBLE_ENTRY_VIOLATION: unbalanced postings in currency % for journal_entry %',
      unbalanced_currency, NEW.journal_entry_id USING ERRCODE = '23514';
  END IF;

  IF base_net <> 0 THEN
    RAISE EXCEPTION 'DOUBLE_ENTRY_VIOLATION: unbalanced base currency sum (%) for journal_entry %',
      base_net, NEW.journal_entry_id USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_verify_journal_entry_balanced() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_journal_postings_balanced ON public.postings;
CREATE CONSTRAINT TRIGGER trg_journal_postings_balanced
AFTER INSERT ON public.postings
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.fn_verify_journal_entry_balanced();

-- Idempotency Records (fail-closed request_hash NOT NULL, 64-char SHA-256)
CREATE TABLE IF NOT EXISTS public.idempotency_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  request_hash_version SMALLINT NOT NULL DEFAULT 1,
  state TEXT NOT NULL CHECK (state IN ('committed', 'rejected')),
  resource_id UUID NOT NULL,
  response_digest TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, idempotency_key)
);

-- Audit Logs (APPEND-ONLY; physical backing table for canonical /audit-events per CON-08)
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  actor_user_id UUID NOT NULL REFERENCES public.principals(id),
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_table TEXT NOT NULL,
  entity_id UUID NOT NULL,
  document_number TEXT NULL,
  summary TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_append_only
BEFORE UPDATE OR DELETE ON public.audit_logs
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_append_only();

DROP TRIGGER IF EXISTS trg_audit_logs_no_truncate ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_no_truncate
BEFORE TRUNCATE ON public.audit_logs
FOR EACH STATEMENT EXECUTE FUNCTION public.fn_enforce_append_only();
