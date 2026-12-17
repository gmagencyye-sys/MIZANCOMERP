-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0001: Roles, Tenant Hierarchy & RBAC
-- Aligned with ADR-023, CON-01, CON-04, CON-09 & Owner Decision 3 (2026-12-13)
-- Compatible with PostgreSQL 16 / 17 / 18 (verified via Batch 3 matrix)
-- =============================================================================

-- gen_random_uuid() is built into PostgreSQL 13+ core (no pgcrypto extension required)
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Three strict NOBYPASSRLS roles (CON-09)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mizan_owner') THEN
    CREATE ROLE mizan_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mizan_internal') THEN
    CREATE ROLE mizan_internal NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mizan_app') THEN
    CREATE ROLE mizan_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

-- Principals (Firebase Auth UID -> internal UUID; anonymous sign-in prohibited)
CREATE TABLE IF NOT EXISTS public.principals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  firebase_uid TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  preferred_timezone TEXT NOT NULL DEFAULT 'UTC',
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Workspaces (CON-01: Principal -> Workspace -> Accounting Entity)
CREATE TABLE IF NOT EXISTS public.workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_type TEXT NOT NULL CHECK (workspace_type IN ('personal', 'organization', 'holding')),
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  updated_by_name TEXT NOT NULL,
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.workspace_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id),
  principal_id UUID NOT NULL REFERENCES public.principals(id),
  role_code TEXT NOT NULL CHECK (role_code IN ('owner', 'admin', 'accountant', 'operator', 'viewer')),
  membership_status TEXT NOT NULL DEFAULT 'active' CHECK (membership_status IN ('active', 'suspended', 'revoked')),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, principal_id)
);

-- Accounting Entities (separate from legal_entities; supports personal ledger with 0 legal entities)
CREATE TABLE IF NOT EXISTS public.accounting_entities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('personal', 'business', 'non_profit', 'branch_ledger')),
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  setup_state TEXT NOT NULL DEFAULT 'pending' CHECK (setup_state IN ('pending', 'configured', 'locked')),
  base_currency_code TEXT NULL,
  entity_timezone TEXT NOT NULL DEFAULT 'UTC',
  first_posted_at_utc TIMESTAMPTZ NULL,
  version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  updated_by_name TEXT NOT NULL,
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);

CREATE TABLE IF NOT EXISTS public.accounting_entity_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  principal_id UUID NOT NULL REFERENCES public.principals(id),
  role_code TEXT NOT NULL CHECK (role_code IN ('owner', 'admin', 'accountant', 'operator', 'viewer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, principal_id)
);

-- 0..1 Legal Entity per Accounting Entity (CON-01)
CREATE TABLE IF NOT EXISTS public.legal_entities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id),
  legal_name TEXT NOT NULL,
  registration_number TEXT NULL,
  tax_registration_number TEXT NULL,
  country_code TEXT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);

CREATE TABLE IF NOT EXISTS public.accounting_entity_legal_entity_links (
  accounting_entity_id UUID PRIMARY KEY REFERENCES public.accounting_entities(id),
  legal_entity_id UUID NOT NULL REFERENCES public.legal_entities(id),
  linked_at_utc TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Operational Sites / Branches scoped strictly to an Accounting Entity
CREATE TABLE IF NOT EXISTS public.sites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  code TEXT NOT NULL,
  display_name TEXT NOT NULL,
  parent_site_id UUID NULL,
  is_main BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, parent_site_id) REFERENCES public.sites (accounting_entity_id, id)
);

-- 173-Key RBAC Catalog Tables (CON-04)
CREATE TABLE IF NOT EXISTS public.role_definitions (
  role_code TEXT PRIMARY KEY CHECK (role_code IN ('owner', 'admin', 'accountant', 'operator', 'viewer')),
  display_name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.role_permissions (
  role_code TEXT NOT NULL REFERENCES public.role_definitions(role_code),
  permission_key TEXT NOT NULL,
  PRIMARY KEY (role_code, permission_key)
);

-- Guard: prevent removing/demoting the last active owner of an accounting entity under row lock
CREATE OR REPLACE FUNCTION public.fn_guard_last_active_ae_owner()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  remaining_owners BIGINT;
BEGIN
  IF OLD.role_code = 'owner' AND OLD.status = 'active'
     AND (TG_OP = 'DELETE' OR NEW.role_code <> 'owner' OR NEW.status <> 'active') THEN
    -- Lock parent entity row to serialize concurrent owner demotions (PG forbids FOR UPDATE with aggregate COUNT)
    PERFORM 1
    FROM public.accounting_entities
    WHERE id = OLD.accounting_entity_id
    FOR UPDATE;

    SELECT COUNT(*) INTO remaining_owners
    FROM public.accounting_entity_memberships
    WHERE accounting_entity_id = OLD.accounting_entity_id
      AND role_code = 'owner'
      AND status = 'active'
      AND id <> OLD.id;

    IF remaining_owners = 0 THEN
      RAISE EXCEPTION 'LAST_ACTIVE_OWNER_REQUIRED: cannot remove or demote last active owner of accounting entity %',
        OLD.accounting_entity_id USING ERRCODE = '23514';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_last_active_ae_owner ON public.accounting_entity_memberships;
CREATE TRIGGER trg_guard_last_active_ae_owner
BEFORE UPDATE OR DELETE ON public.accounting_entity_memberships
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_last_active_ae_owner();

REVOKE ALL ON FUNCTION public.fn_guard_last_active_ae_owner() FROM PUBLIC;
