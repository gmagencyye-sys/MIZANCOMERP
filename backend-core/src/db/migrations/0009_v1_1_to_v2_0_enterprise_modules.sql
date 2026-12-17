-- ============================================================================
-- MIZAN ERP — Forward-Only PostgreSQL Migration 0009
-- Phase 2-I & 2-J: V1.1 (8 Modules), V1.2 (9 Modules), and V2.0 (10 Modules)
--
-- Hard Accounting & Security Invariants:
--   1. ZERO FLOAT / REAL / DOUBLE / DOUBLE PRECISION columns (BIGINT / NUMERIC(18,6) ONLY).
--   2. EVERY tenant table enforces ENABLE + FORCE ROW LEVEL SECURITY + REVOKE TRUNCATE.
--   3. Neutral global design: zero forced currency, country, tax rate, or ZATCA assumptions.
--   4. CON-12 quota ledger (`entity_quotas`) & server-authoritative metering.
-- ============================================================================

-- ============================
-- V1.1 Commercial & Retail (8 Modules)
-- ============================

CREATE TABLE public.pos_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  site_id uuid REFERENCES public.sites(id),
  cash_account_id uuid NOT NULL REFERENCES public.cash_accounts(id),
  session_code text NOT NULL,
  currency_code text NOT NULL,
  opening_float_minor bigint NOT NULL DEFAULT 0 CHECK (opening_float_minor >= 0),
  closing_counted_minor bigint,
  variance_minor bigint,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'reconciled')),
  opened_by_user_id uuid NOT NULL REFERENCES public.principals(id),
  opened_at_utc timestamptz NOT NULL DEFAULT now(),
  closed_by_user_id uuid REFERENCES public.principals(id),
  closed_at_utc timestamptz,
  UNIQUE (accounting_entity_id, session_code)
);

CREATE TABLE public.pos_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  pos_session_id uuid NOT NULL REFERENCES public.pos_sessions(id),
  document_number text NOT NULL,
  party_link_id uuid REFERENCES public.accounting_entity_party_links(id),
  currency_code text NOT NULL,
  subtotal_minor bigint NOT NULL CHECK (subtotal_minor >= 0),
  tax_total_minor bigint NOT NULL DEFAULT 0 CHECK (tax_total_minor >= 0),
  grand_total_minor bigint NOT NULL CHECK (grand_total_minor >= 0),
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('open', 'completed', 'voided', 'refunded')),
  journal_entry_id uuid REFERENCES public.journal_entries(id),
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.principals(id),
  created_at_utc timestamptz NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, document_number),
  UNIQUE (accounting_entity_id, idempotency_key)
);

CREATE TABLE public.quotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  document_number text NOT NULL,
  party_link_id uuid NOT NULL REFERENCES public.accounting_entity_party_links(id),
  issue_date date NOT NULL,
  valid_until date NOT NULL,
  currency_code text NOT NULL,
  grand_total_minor bigint NOT NULL CHECK (grand_total_minor >= 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'accepted', 'expired', 'converted')),
  created_by_user_id uuid NOT NULL REFERENCES public.principals(id),
  created_at_utc timestamptz NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, document_number)
);

CREATE TABLE public.sales_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  quotation_id uuid REFERENCES public.quotations(id),
  document_number text NOT NULL,
  party_link_id uuid NOT NULL REFERENCES public.accounting_entity_party_links(id),
  order_date date NOT NULL,
  currency_code text NOT NULL,
  grand_total_minor bigint NOT NULL CHECK (grand_total_minor >= 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('draft', 'open', 'partially_delivered', 'fulfilled', 'cancelled')),
  created_by_user_id uuid NOT NULL REFERENCES public.principals(id),
  created_at_utc timestamptz NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, document_number)
);

CREATE TABLE public.purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  document_number text NOT NULL,
  party_link_id uuid NOT NULL REFERENCES public.accounting_entity_party_links(id),
  order_date date NOT NULL,
  currency_code text NOT NULL,
  grand_total_minor bigint NOT NULL CHECK (grand_total_minor >= 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('draft', 'approved', 'open', 'received', 'cancelled')),
  created_by_user_id uuid NOT NULL REFERENCES public.principals(id),
  created_at_utc timestamptz NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, document_number)
);

CREATE TABLE public.recurring_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  template_code text NOT NULL,
  document_kind text NOT NULL CHECK (document_kind IN ('sales_invoice', 'supplier_invoice', 'journal_entry')),
  cadence text NOT NULL CHECK (cadence IN ('weekly', 'monthly', 'quarterly', 'annual')),
  next_run_date date NOT NULL,
  currency_code text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  is_active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid NOT NULL REFERENCES public.principals(id),
  created_at_utc timestamptz NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, template_code)
);

CREATE TABLE public.installment_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  source_table text NOT NULL,
  source_id uuid NOT NULL,
  installment_no integer NOT NULL CHECK (installment_no >= 1),
  due_date date NOT NULL,
  currency_code text NOT NULL,
  amount_due_minor bigint NOT NULL CHECK (amount_due_minor > 0),
  amount_paid_minor bigint NOT NULL DEFAULT 0 CHECK (amount_paid_minor >= 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'partial', 'paid', 'overdue')),
  UNIQUE (accounting_entity_id, source_table, source_id, installment_no)
);

CREATE TABLE public.item_barcodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  item_id uuid NOT NULL REFERENCES public.items(id),
  barcode text NOT NULL,
  barcode_format text NOT NULL DEFAULT 'EAN13',
  is_primary boolean NOT NULL DEFAULT false,
  UNIQUE (accounting_entity_id, barcode)
);

CREATE TABLE public.price_tiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  item_id uuid NOT NULL REFERENCES public.items(id),
  tier_code text NOT NULL,
  currency_code text NOT NULL,
  min_qty_scaled bigint NOT NULL DEFAULT 100 CHECK (min_qty_scaled > 0),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  UNIQUE (accounting_entity_id, item_id, tier_code, currency_code, min_qty_scaled)
);

CREATE TABLE public.approval_workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  workflow_code text NOT NULL,
  document_kind text NOT NULL,
  min_amount_minor bigint NOT NULL DEFAULT 0 CHECK (min_amount_minor >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid NOT NULL REFERENCES public.principals(id),
  created_at_utc timestamptz NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, workflow_code)
);

CREATE TABLE public.approval_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  workflow_id uuid NOT NULL REFERENCES public.approval_workflows(id),
  step_order integer NOT NULL CHECK (step_order >= 1),
  required_role_code text NOT NULL,
  UNIQUE (accounting_entity_id, workflow_id, step_order)
);

CREATE TABLE public.document_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  target_table text NOT NULL,
  target_id uuid NOT NULL,
  storage_key text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256_hex text NOT NULL,
  uploaded_by_user_id uuid NOT NULL REFERENCES public.principals(id),
  uploaded_at_utc timestamptz NOT NULL DEFAULT now()
);

-- ============================
-- V1.2 HR/Payroll, Rentals, Budgets, Cost Centers & CON-12 Quotas (9 Modules)
-- ============================

CREATE TABLE public.cost_centers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  code text NOT NULL,
  name text NOT NULL,
  parent_id uuid REFERENCES public.cost_centers(id),
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (accounting_entity_id, code)
);

CREATE TABLE public.budget_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  fiscal_period_id uuid NOT NULL REFERENCES public.fiscal_periods(id),
  account_id uuid NOT NULL REFERENCES public.ledger_accounts(id),
  cost_center_id uuid REFERENCES public.cost_centers(id),
  currency_code text NOT NULL,
  budgeted_minor bigint NOT NULL CHECK (budgeted_minor >= 0),
  created_by_user_id uuid NOT NULL REFERENCES public.principals(id),
  created_at_utc timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  employee_code text NOT NULL,
  full_name text NOT NULL,
  cost_center_id uuid REFERENCES public.cost_centers(id),
  currency_code text NOT NULL,
  base_salary_minor bigint NOT NULL CHECK (base_salary_minor >= 0),
  hire_date date NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'on_leave', 'terminated')),
  UNIQUE (accounting_entity_id, employee_code)
);

CREATE TABLE public.payroll_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  fiscal_period_id uuid NOT NULL REFERENCES public.fiscal_periods(id),
  run_code text NOT NULL,
  currency_code text NOT NULL,
  gross_total_minor bigint NOT NULL CHECK (gross_total_minor >= 0),
  deductions_total_minor bigint NOT NULL DEFAULT 0 CHECK (deductions_total_minor >= 0),
  net_total_minor bigint NOT NULL CHECK (net_total_minor >= 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'posted', 'reversed')),
  journal_entry_id uuid REFERENCES public.journal_entries(id),
  created_by_user_id uuid NOT NULL REFERENCES public.principals(id),
  created_at_utc timestamptz NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, run_code)
);

CREATE TABLE public.payroll_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  payroll_run_id uuid NOT NULL REFERENCES public.payroll_runs(id),
  employee_id uuid NOT NULL REFERENCES public.employees(id),
  gross_minor bigint NOT NULL CHECK (gross_minor >= 0),
  deductions_minor bigint NOT NULL DEFAULT 0 CHECK (deductions_minor >= 0),
  net_minor bigint NOT NULL CHECK (net_minor >= 0),
  UNIQUE (accounting_entity_id, payroll_run_id, employee_id)
);

CREATE TABLE public.rental_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  asset_code text NOT NULL,
  name text NOT NULL,
  asset_category text NOT NULL,
  currency_code text NOT NULL,
  standard_rate_minor bigint NOT NULL CHECK (standard_rate_minor >= 0),
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'leased', 'maintenance', 'retired')),
  UNIQUE (accounting_entity_id, asset_code)
);

CREATE TABLE public.rental_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  rental_asset_id uuid NOT NULL REFERENCES public.rental_assets(id),
  party_link_id uuid NOT NULL REFERENCES public.accounting_entity_party_links(id),
  contract_number text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  currency_code text NOT NULL,
  periodic_rent_minor bigint NOT NULL CHECK (periodic_rent_minor > 0),
  security_deposit_minor bigint NOT NULL DEFAULT 0 CHECK (security_deposit_minor >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'closed', 'terminated')),
  created_by_user_id uuid NOT NULL REFERENCES public.principals(id),
  created_at_utc timestamptz NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, contract_number),
  CHECK (end_date >= start_date)
);

CREATE TABLE public.rental_installments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  rental_contract_id uuid NOT NULL REFERENCES public.rental_contracts(id),
  installment_no integer NOT NULL CHECK (installment_no >= 1),
  due_date date NOT NULL,
  amount_due_minor bigint NOT NULL CHECK (amount_due_minor > 0),
  amount_collected_minor bigint NOT NULL DEFAULT 0 CHECK (amount_collected_minor >= 0),
  status text NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'partial', 'paid', 'waived')),
  journal_entry_id uuid REFERENCES public.journal_entries(id),
  UNIQUE (accounting_entity_id, rental_contract_id, installment_no)
);

-- CON-12 Authoritative Monetization & Resource Quota Ledger
CREATE TABLE public.entity_quotas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  plan_code text NOT NULL,
  max_users integer NOT NULL CHECK (max_users >= 1),
  max_sites integer NOT NULL CHECK (max_sites >= 1),
  max_monthly_journal_entries integer NOT NULL CHECK (max_monthly_journal_entries >= 100),
  max_storage_bytes bigint NOT NULL CHECK (max_storage_bytes >= 1048576),
  used_storage_bytes bigint NOT NULL DEFAULT 0 CHECK (used_storage_bytes >= 0),
  billing_cycle_start date NOT NULL,
  billing_cycle_end date NOT NULL,
  updated_at_utc timestamptz NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id),
  CHECK (billing_cycle_end >= billing_cycle_start)
);

-- ============================
-- V2.0 Projects, Manufacturing, Bookings, CRM & Custom Reports (10 Modules)
-- ============================

CREATE TABLE public.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  project_code text NOT NULL,
  name text NOT NULL,
  party_link_id uuid REFERENCES public.accounting_entity_party_links(id),
  cost_center_id uuid REFERENCES public.cost_centers(id),
  currency_code text NOT NULL,
  budget_minor bigint NOT NULL DEFAULT 0 CHECK (budget_minor >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('planned', 'active', 'on_hold', 'completed', 'cancelled')),
  UNIQUE (accounting_entity_id, project_code)
);

CREATE TABLE public.time_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  project_id uuid NOT NULL REFERENCES public.projects(id),
  employee_id uuid NOT NULL REFERENCES public.employees(id),
  work_date date NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes > 0),
  billable boolean NOT NULL DEFAULT true,
  hourly_rate_minor bigint NOT NULL DEFAULT 0 CHECK (hourly_rate_minor >= 0),
  currency_code text NOT NULL
);

CREATE TABLE public.work_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  project_id uuid REFERENCES public.projects(id),
  work_order_number text NOT NULL,
  title text NOT NULL,
  scheduled_date date NOT NULL,
  estimated_cost_minor bigint NOT NULL DEFAULT 0 CHECK (estimated_cost_minor >= 0),
  currency_code text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'completed', 'cancelled')),
  UNIQUE (accounting_entity_id, work_order_number)
);

CREATE TABLE public.bom_headers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  bom_code text NOT NULL,
  finished_item_id uuid NOT NULL REFERENCES public.items(id),
  output_qty_scaled bigint NOT NULL CHECK (output_qty_scaled > 0),
  unit_scale smallint NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (accounting_entity_id, bom_code)
);

CREATE TABLE public.bom_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  bom_header_id uuid NOT NULL REFERENCES public.bom_headers(id),
  component_item_id uuid NOT NULL REFERENCES public.items(id),
  required_qty_scaled bigint NOT NULL CHECK (required_qty_scaled > 0),
  unit_scale smallint NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6)
);

CREATE TABLE public.production_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  order_number text NOT NULL,
  bom_header_id uuid NOT NULL REFERENCES public.bom_headers(id),
  warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
  planned_qty_scaled bigint NOT NULL CHECK (planned_qty_scaled > 0),
  completed_qty_scaled bigint NOT NULL DEFAULT 0 CHECK (completed_qty_scaled >= 0),
  unit_scale smallint NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'released', 'completed', 'cancelled')),
  created_by_user_id uuid NOT NULL REFERENCES public.principals(id),
  created_at_utc timestamptz NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, order_number)
);

CREATE TABLE public.booking_resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  resource_code text NOT NULL,
  name text NOT NULL,
  currency_code text NOT NULL,
  slot_rate_minor bigint NOT NULL DEFAULT 0 CHECK (slot_rate_minor >= 0),
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (accounting_entity_id, resource_code)
);

CREATE TABLE public.bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  booking_resource_id uuid NOT NULL REFERENCES public.booking_resources(id),
  party_link_id uuid REFERENCES public.accounting_entity_party_links(id),
  starts_at_utc timestamptz NOT NULL,
  ends_at_utc timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('tentative', 'confirmed', 'completed', 'cancelled')),
  CHECK (ends_at_utc > starts_at_utc)
);

CREATE TABLE public.crm_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  lead_code text NOT NULL,
  contact_name text NOT NULL,
  organization_name text,
  stage text NOT NULL DEFAULT 'new' CHECK (stage IN ('new', 'qualified', 'disqualified', 'converted')),
  owner_user_id uuid NOT NULL REFERENCES public.principals(id),
  created_at_utc timestamptz NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, lead_code)
);

CREATE TABLE public.crm_opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  lead_id uuid REFERENCES public.crm_leads(id),
  party_link_id uuid REFERENCES public.accounting_entity_party_links(id),
  title text NOT NULL,
  currency_code text NOT NULL,
  expected_value_minor bigint NOT NULL DEFAULT 0 CHECK (expected_value_minor >= 0),
  probability_bps integer NOT NULL DEFAULT 5000 CHECK (probability_bps BETWEEN 0 AND 10000),
  stage text NOT NULL DEFAULT 'proposal' CHECK (stage IN ('discovery', 'proposal', 'negotiation', 'won', 'lost')),
  owner_user_id uuid NOT NULL REFERENCES public.principals(id),
  created_at_utc timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.custom_report_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id uuid NOT NULL REFERENCES public.accounting_entities(id),
  report_code text NOT NULL,
  title text NOT NULL,
  source_view text NOT NULL,
  definition_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id uuid NOT NULL REFERENCES public.principals(id),
  created_at_utc timestamptz NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, report_code)
);

-- ============================================================================
-- Enforce ENABLE + FORCE ROW LEVEL SECURITY, REVOKE TRUNCATE, and mizan_app
-- tenant isolation across ALL 32 enterprise tables in Migration 0009.
-- ============================================================================
DO $$
DECLARE
  tbl text;
  enterprise_tables text[] := ARRAY[
    'pos_sessions',
    'pos_orders',
    'quotations',
    'sales_orders',
    'purchase_orders',
    'recurring_templates',
    'installment_schedules',
    'item_barcodes',
    'price_tiers',
    'approval_workflows',
    'approval_steps',
    'document_attachments',
    'cost_centers',
    'budget_lines',
    'employees',
    'payroll_runs',
    'payroll_lines',
    'rental_assets',
    'rental_contracts',
    'rental_installments',
    'entity_quotas',
    'projects',
    'time_entries',
    'work_orders',
    'bom_headers',
    'bom_lines',
    'production_orders',
    'booking_resources',
    'bookings',
    'crm_leads',
    'crm_opportunities',
    'custom_report_definitions'
  ];
BEGIN
  FOREACH tbl IN ARRAY enterprise_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'CREATE POLICY p_rls_%I ON public.%I USING (accounting_entity_id = public.fn_current_ae_id()) WITH CHECK (accounting_entity_id = public.fn_current_ae_id())',
      tbl, tbl
    );
    EXECUTE format('REVOKE TRUNCATE ON TABLE public.%I FROM PUBLIC, mizan_app, mizan_internal', tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO mizan_app', tbl);
  END LOOP;
END;
$$;
