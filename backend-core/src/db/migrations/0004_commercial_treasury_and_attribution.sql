-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0004: Commercial, Treasury & Attribution
-- Aligned with CON-08 Canonical Names & Owner Decision 3 (OD-2026-12-13-03)
-- =============================================================================

-- Sales Invoices (/sales-invoices) with complete server-derived DocumentAttribution
CREATE TABLE IF NOT EXISTS public.sales_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  document_number TEXT NOT NULL,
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
  total_cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (total_cost_minor >= 0),
  journal_entry_id UUID NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  -- Owner Decision 3 mandatory server attribution snapshot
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

CREATE TABLE IF NOT EXISTS public.sales_invoice_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  sales_invoice_id UUID NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  item_id UUID NULL,
  warehouse_id UUID NULL,
  description TEXT NOT NULL,
  quantity_scaled BIGINT NOT NULL CHECK (quantity_scaled > 0),
  unit_scale SMALLINT NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0),
  line_gross_minor BIGINT NOT NULL CHECK (line_gross_minor >= 0),
  tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 100000),
  tax_amount_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_amount_minor >= 0),
  UNIQUE (accounting_entity_id, sales_invoice_id, line_no),
  FOREIGN KEY (accounting_entity_id, sales_invoice_id) REFERENCES public.sales_invoices (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, item_id) REFERENCES public.items (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, warehouse_id) REFERENCES public.warehouses (accounting_entity_id, id)
);

-- Cash Receipts (/cash-receipts)
CREATE TABLE IF NOT EXISTS public.cash_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  document_number TEXT NOT NULL,
  receipt_date DATE NOT NULL,
  currency_code TEXT NOT NULL,
  exchange_rate NUMERIC(18,6) NOT NULL CHECK (exchange_rate > 0),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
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
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

-- Invoice Payment Allocations (direct INSERT revoked from mizan_app; managed via mizan_internal)
CREATE TABLE IF NOT EXISTS public.invoice_payment_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  sales_invoice_id UUID NOT NULL,
  cash_receipt_id UUID NOT NULL,
  allocated_minor BIGINT NOT NULL CHECK (allocated_minor > 0),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (accounting_entity_id, sales_invoice_id) REFERENCES public.sales_invoices (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, cash_receipt_id) REFERENCES public.cash_receipts (accounting_entity_id, id)
);

-- Document State Events (APPEND-ONLY)
CREATE TABLE IF NOT EXISTS public.document_state_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  entity_table TEXT NOT NULL,
  entity_id UUID NOT NULL,
  document_number TEXT NOT NULL,
  from_state TEXT NULL,
  to_state TEXT NOT NULL,
  actor_user_id UUID NOT NULL REFERENCES public.principals(id),
  actor_name TEXT NOT NULL,
  occurred_at_utc TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_document_state_events_append_only ON public.document_state_events;
CREATE TRIGGER trg_document_state_events_append_only
BEFORE UPDATE OR DELETE ON public.document_state_events
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_append_only();

-- Maker-Checker Approvals (enforces approver <> maker)
CREATE TABLE IF NOT EXISTS public.approval_instances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  entity_table TEXT NOT NULL,
  entity_id UUID NOT NULL,
  maker_user_id UUID NOT NULL REFERENCES public.principals(id),
  checker_user_id UUID NULL REFERENCES public.principals(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  decision_note TEXT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at_utc TIMESTAMPTZ NULL,
  CHECK (checker_user_id IS NULL OR checker_user_id <> maker_user_id)
);
