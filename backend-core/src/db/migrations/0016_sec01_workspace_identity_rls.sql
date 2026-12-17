-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0016:
--   SEC-01 (HIGH): ENABLE + FORCE ROW LEVEL SECURITY on 6 Identity & Workspace Tables
--   SEC-04 (MEDIUM): Actor-bound idempotency_records ownership column
-- Aligned with ADR-023, CON-01, CON-09 & PostgreSQL 16/17/18
-- =============================================================================

-- 1. Transaction-local identity/workspace context helpers (NULL-safe fail-closed)
CREATE OR REPLACE FUNCTION public.fn_current_principal_id()
RETURNS UUID
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NULLIF(current_setting('app.principal_id', true), '')::UUID;
$$;

CREATE OR REPLACE FUNCTION public.fn_current_firebase_uid()
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NULLIF(current_setting('app.firebase_uid', true), '');
$$;

CREATE OR REPLACE FUNCTION public.fn_current_workspace_id()
RETURNS UUID
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NULLIF(current_setting('app.workspace_id', true), '')::UUID;
$$;

REVOKE ALL ON FUNCTION public.fn_current_principal_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_current_firebase_uid() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_current_workspace_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_current_principal_id() TO mizan_app, mizan_internal;
GRANT EXECUTE ON FUNCTION public.fn_current_firebase_uid() TO mizan_app, mizan_internal;
GRANT EXECUTE ON FUNCTION public.fn_current_workspace_id() TO mizan_app, mizan_internal;

-- 2. SEC-01: ENABLE + FORCE ROW LEVEL SECURITY & revoke TRUNCATE on all 6 identity/workspace tables
DO $$
DECLARE
  tbl TEXT;
  identity_workspace_tables TEXT[] := ARRAY[
    'principals',
    'workspaces',
    'workspace_memberships',
    'accounting_entities',
    'legal_entities',
    'workspace_party_identities'
  ];
BEGIN
  FOREACH tbl IN ARRAY identity_workspace_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', tbl);
    EXECUTE format('REVOKE TRUNCATE ON TABLE public.%I FROM PUBLIC, mizan_app, mizan_internal', tbl);
  END LOOP;
END $$;

-- 3. Acyclic Fail-Closed RLS Policies (zero recursive policy references)

-- 3a. accounting_entities (leaf — no subquery dependencies)
DROP POLICY IF EXISTS p_rls_accounting_entities ON public.accounting_entities;
CREATE POLICY p_rls_accounting_entities ON public.accounting_entities
  USING (
    id = public.fn_current_ae_id()
    OR (
      public.fn_current_workspace_id() IS NOT NULL
      AND workspace_id = public.fn_current_workspace_id()
    )
  )
  WITH CHECK (
    id = public.fn_current_ae_id()
    OR (
      public.fn_current_workspace_id() IS NOT NULL
      AND workspace_id = public.fn_current_workspace_id()
    )
  );

-- 3b. legal_entities (scoped via active accounting_entity_legal_entity_links or app.workspace_id)
DROP POLICY IF EXISTS p_rls_legal_entities ON public.legal_entities;
CREATE POLICY p_rls_legal_entities ON public.legal_entities
  USING (
    EXISTS (
      SELECT 1
      FROM public.accounting_entity_legal_entity_links ael
      WHERE ael.legal_entity_id = legal_entities.id
        AND ael.accounting_entity_id = public.fn_current_ae_id()
    )
    OR (
      public.fn_current_workspace_id() IS NOT NULL
      AND workspace_id = public.fn_current_workspace_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.accounting_entity_legal_entity_links ael
      WHERE ael.legal_entity_id = legal_entities.id
        AND ael.accounting_entity_id = public.fn_current_ae_id()
    )
    OR (
      public.fn_current_workspace_id() IS NOT NULL
      AND workspace_id = public.fn_current_workspace_id()
    )
  );

-- 3c. workspace_party_identities (scoped to active entity's workspace or app.workspace_id)
DROP POLICY IF EXISTS p_rls_workspace_party_identities ON public.workspace_party_identities;
CREATE POLICY p_rls_workspace_party_identities ON public.workspace_party_identities
  USING (
    EXISTS (
      SELECT 1
      FROM public.accounting_entities ae
      WHERE ae.id = public.fn_current_ae_id()
        AND ae.workspace_id = workspace_party_identities.workspace_id
    )
    OR (
      public.fn_current_workspace_id() IS NOT NULL
      AND workspace_id = public.fn_current_workspace_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.accounting_entities ae
      WHERE ae.id = public.fn_current_ae_id()
        AND ae.workspace_id = workspace_party_identities.workspace_id
    )
    OR (
      public.fn_current_workspace_id() IS NOT NULL
      AND workspace_id = public.fn_current_workspace_id()
    )
  );

-- 3d. workspace_memberships (SELECT allows self/workspace/AE; INSERT/UPDATE forbid cross-workspace self-escalation)
DROP POLICY IF EXISTS p_rls_workspace_memberships_select ON public.workspace_memberships;
CREATE POLICY p_rls_workspace_memberships_select ON public.workspace_memberships
  FOR SELECT
  USING (
    (
      public.fn_current_principal_id() IS NOT NULL
      AND principal_id = public.fn_current_principal_id()
    )
    OR (
      public.fn_current_workspace_id() IS NOT NULL
      AND workspace_id = public.fn_current_workspace_id()
    )
    OR EXISTS (
      SELECT 1
      FROM public.accounting_entities ae
      WHERE ae.id = public.fn_current_ae_id()
        AND ae.workspace_id = workspace_memberships.workspace_id
    )
  );

DROP POLICY IF EXISTS p_rls_workspace_memberships_insert ON public.workspace_memberships;
CREATE POLICY p_rls_workspace_memberships_insert ON public.workspace_memberships
  FOR INSERT
  WITH CHECK (
    (
      public.fn_current_workspace_id() IS NOT NULL
      AND workspace_id = public.fn_current_workspace_id()
    )
    OR EXISTS (
      SELECT 1
      FROM public.accounting_entities ae
      WHERE ae.id = public.fn_current_ae_id()
        AND ae.workspace_id = workspace_memberships.workspace_id
    )
  );

DROP POLICY IF EXISTS p_rls_workspace_memberships_update ON public.workspace_memberships;
CREATE POLICY p_rls_workspace_memberships_update ON public.workspace_memberships
  FOR UPDATE
  USING (
    (
      public.fn_current_workspace_id() IS NOT NULL
      AND workspace_id = public.fn_current_workspace_id()
    )
    OR EXISTS (
      SELECT 1
      FROM public.accounting_entities ae
      WHERE ae.id = public.fn_current_ae_id()
        AND ae.workspace_id = workspace_memberships.workspace_id
    )
  )
  WITH CHECK (
    (
      public.fn_current_workspace_id() IS NOT NULL
      AND workspace_id = public.fn_current_workspace_id()
    )
    OR EXISTS (
      SELECT 1
      FROM public.accounting_entities ae
      WHERE ae.id = public.fn_current_ae_id()
        AND ae.workspace_id = workspace_memberships.workspace_id
    )
  );

-- 3e. workspaces (SELECT via workspace GUC, active AE, or active workspace membership; writes strictly workspace/AE-bound)
DROP POLICY IF EXISTS p_rls_workspaces_select ON public.workspaces;
CREATE POLICY p_rls_workspaces_select ON public.workspaces
  FOR SELECT
  USING (
    (
      public.fn_current_workspace_id() IS NOT NULL
      AND id = public.fn_current_workspace_id()
    )
    OR EXISTS (
      SELECT 1
      FROM public.accounting_entities ae
      WHERE ae.id = public.fn_current_ae_id()
        AND ae.workspace_id = workspaces.id
    )
    OR (
      public.fn_current_principal_id() IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.workspace_memberships wm
        WHERE wm.workspace_id = workspaces.id
          AND wm.principal_id = public.fn_current_principal_id()
          AND wm.membership_status = 'active'
      )
    )
  );

DROP POLICY IF EXISTS p_rls_workspaces_insert ON public.workspaces;
CREATE POLICY p_rls_workspaces_insert ON public.workspaces
  FOR INSERT
  WITH CHECK (
    (
      public.fn_current_workspace_id() IS NOT NULL
      AND id = public.fn_current_workspace_id()
    )
    OR EXISTS (
      SELECT 1
      FROM public.accounting_entities ae
      WHERE ae.id = public.fn_current_ae_id()
        AND ae.workspace_id = workspaces.id
    )
  );

DROP POLICY IF EXISTS p_rls_workspaces_update ON public.workspaces;
CREATE POLICY p_rls_workspaces_update ON public.workspaces
  FOR UPDATE
  USING (
    (
      public.fn_current_workspace_id() IS NOT NULL
      AND id = public.fn_current_workspace_id()
    )
    OR EXISTS (
      SELECT 1
      FROM public.accounting_entities ae
      WHERE ae.id = public.fn_current_ae_id()
        AND ae.workspace_id = workspaces.id
    )
  )
  WITH CHECK (
    (
      public.fn_current_workspace_id() IS NOT NULL
      AND id = public.fn_current_workspace_id()
    )
    OR EXISTS (
      SELECT 1
      FROM public.accounting_entities ae
      WHERE ae.id = public.fn_current_ae_id()
        AND ae.workspace_id = workspaces.id
    )
  );

-- 3f. principals (SELECT own principal, matching app.firebase_uid, or co-member of active AE; UPDATE strictly self)
DROP POLICY IF EXISTS p_rls_principals_select ON public.principals;
CREATE POLICY p_rls_principals_select ON public.principals
  FOR SELECT
  USING (
    (
      public.fn_current_principal_id() IS NOT NULL
      AND id = public.fn_current_principal_id()
    )
    OR (
      public.fn_current_firebase_uid() IS NOT NULL
      AND firebase_uid = public.fn_current_firebase_uid()
    )
    OR EXISTS (
      SELECT 1
      FROM public.accounting_entity_memberships aem
      WHERE aem.principal_id = principals.id
        AND aem.accounting_entity_id = public.fn_current_ae_id()
    )
  );

DROP POLICY IF EXISTS p_rls_principals_update ON public.principals;
CREATE POLICY p_rls_principals_update ON public.principals
  FOR UPDATE
  USING (
    public.fn_current_principal_id() IS NOT NULL
    AND id = public.fn_current_principal_id()
  )
  WITH CHECK (
    public.fn_current_principal_id() IS NOT NULL
    AND id = public.fn_current_principal_id()
  );

-- 4. SEC-04: Track original actor_principal_id on idempotency_records
ALTER TABLE public.idempotency_records
  ADD COLUMN IF NOT EXISTS actor_principal_id UUID NULL REFERENCES public.principals(id);

CREATE INDEX IF NOT EXISTS idx_idempotency_records_ae_actor
  ON public.idempotency_records (accounting_entity_id, actor_principal_id);
