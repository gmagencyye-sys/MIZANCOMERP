-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0005: ENABLE/FORCE RLS, Grants & Views
-- Aligned with CON-01, CON-09 & PostgreSQL 16/17/18 security_invoker = true
-- =============================================================================

-- Helper reading transaction-local accounting_entity_id context (NULL-safe fail-closed)
CREATE OR REPLACE FUNCTION public.fn_current_ae_id()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('app.accounting_entity_id', true), '')::UUID;
$$;

-- Enforce ENABLE + FORCE ROW LEVEL SECURITY on EVERY tenant-scoped table
DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'accounting_entity_memberships',
    'accounting_entity_legal_entity_links',
    'sites',
    'currencies',
    'exchange_rates',
    'ledger_accounts',
    'fiscal_periods',
    'document_sequence_counters',
    'journal_entries',
    'postings',
    'idempotency_records',
    'audit_logs',
    'accounting_entity_party_links',
    'units_of_measure',
    'items',
    'warehouses',
    'stock_movements',
    'sales_invoices',
    'sales_invoice_lines',
    'cash_receipts',
    'invoice_payment_allocations',
    'document_state_events',
    'approval_instances'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS p_tenant_isolation ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY p_tenant_isolation ON public.%I
       USING (accounting_entity_id = public.fn_current_ae_id())
       WITH CHECK (accounting_entity_id = public.fn_current_ae_id())',
      tbl
    );
    -- Revoke TRUNCATE from PUBLIC and mizan_app unconditionally
    EXECUTE format('REVOKE TRUNCATE ON TABLE public.%I FROM PUBLIC, mizan_app', tbl);
  END LOOP;
END $$;

-- Least-privilege runtime grants for mizan_app and mizan_internal (CON-09)
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO mizan_app, mizan_internal;
GRANT EXECUTE ON FUNCTION public.fn_current_ae_id() TO mizan_app, mizan_internal;

-- Read-only catalog & identity lookups for mizan_app
GRANT SELECT ON
  public.principals,
  public.role_definitions,
  public.role_permissions,
  public.workspace_party_identities
TO mizan_app;

GRANT SELECT, INSERT, UPDATE ON
  public.workspaces,
  public.workspace_memberships,
  public.accounting_entities,
  public.accounting_entity_memberships,
  public.legal_entities,
  public.accounting_entity_legal_entity_links,
  public.sites,
  public.currencies,
  public.ledger_accounts,
  public.fiscal_periods,
  public.document_sequence_counters,
  public.accounting_entity_party_links,
  public.units_of_measure,
  public.items,
  public.warehouses,
  public.sales_invoices,
  public.sales_invoice_lines,
  public.cash_receipts,
  public.approval_instances
TO mizan_app;

-- Strictly SELECT + INSERT only (NO UPDATE/DELETE) on Append-Only tables for mizan_app
GRANT SELECT, INSERT ON
  public.exchange_rates,
  public.journal_entries,
  public.postings,
  public.idempotency_records,
  public.stock_movements,
  public.document_state_events
TO mizan_app;

-- Strictly SELECT-only for mizan_app on audit_logs & invoice_payment_allocations (writes via mizan_internal only)
GRANT SELECT ON public.audit_logs, public.invoice_payment_allocations TO mizan_app;
GRANT SELECT, INSERT ON public.audit_logs, public.invoice_payment_allocations TO mizan_internal;

-- PostgreSQL 15+/16/17/18 security_invoker = true views (RLS respected for invoking role mizan_app!)
CREATE OR REPLACE VIEW public.v_trial_balance
WITH (security_invoker = true) AS
SELECT
  p.accounting_entity_id,
  a.id AS account_id,
  a.code AS account_code,
  a.name AS account_name,
  a.account_class,
  p.currency_code,
  COALESCE(SUM(CASE WHEN p.amount_minor > 0 THEN p.amount_minor ELSE 0 END), 0)::BIGINT AS debit_minor,
  COALESCE(SUM(CASE WHEN p.amount_minor < 0 THEN -p.amount_minor ELSE 0 END), 0)::BIGINT AS credit_minor,
  COALESCE(SUM(p.base_amount_minor), 0)::BIGINT AS net_base_minor
FROM public.postings p
JOIN public.ledger_accounts a
  ON a.accounting_entity_id = p.accounting_entity_id
 AND a.id = p.account_id
GROUP BY p.accounting_entity_id, a.id, a.code, a.name, a.account_class, p.currency_code;

GRANT SELECT ON public.v_trial_balance TO mizan_app;
