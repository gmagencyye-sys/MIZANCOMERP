-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0003: Parties, Inventory & Warehouses (CON-05)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.workspace_party_identities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id),
  display_name TEXT NOT NULL,
  tax_identifier TEXT NULL,
  phone TEXT NULL,
  email TEXT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);

CREATE TABLE IF NOT EXISTS public.accounting_entity_party_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  workspace_party_id UUID NOT NULL REFERENCES public.workspace_party_identities(id),
  party_kind TEXT NOT NULL CHECK (party_kind IN ('customer', 'supplier', 'both')),
  code TEXT NOT NULL,
  credit_limit_minor BIGINT NOT NULL DEFAULT 0 CHECK (credit_limit_minor >= 0),
  currency_code TEXT NOT NULL,
  control_account_id UUID NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, workspace_party_id),
  UNIQUE (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, currency_code) REFERENCES public.currencies (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, control_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id)
);

CREATE TABLE IF NOT EXISTS public.units_of_measure (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  unit_scale SMALLINT NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, code)
);

CREATE TABLE IF NOT EXISTS public.items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  uom_id UUID NOT NULL,
  valuation_method TEXT NOT NULL CHECK (valuation_method IN ('fifo', 'wavg')),
  inventory_account_id UUID NOT NULL,
  cogs_account_id UUID NOT NULL,
  revenue_account_id UUID NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, sku),
  FOREIGN KEY (accounting_entity_id, uom_id) REFERENCES public.units_of_measure (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, inventory_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, cogs_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, revenue_account_id) REFERENCES public.ledger_accounts (accounting_entity_id, id)
);

-- Warehouses with 4 canonical lifecycle states + CON-05 hardening guards
CREATE TABLE IF NOT EXISTS public.warehouses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  site_id UUID NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'suspended', 'closed')),
  allow_negative_stock BOOLEAN NOT NULL DEFAULT false,
  version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  updated_by_name TEXT NOT NULL,
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, code),
  FOREIGN KEY (accounting_entity_id, site_id) REFERENCES public.sites (accounting_entity_id, id)
);

-- Stock Movements (APPEND-ONLY; balances derived strictly from movements)
CREATE TABLE IF NOT EXISTS public.stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  document_number TEXT NOT NULL,
  item_id UUID NOT NULL,
  warehouse_id UUID NOT NULL,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('receipt', 'issue', 'transfer_in', 'transfer_out', 'adjustment', 'return_in', 'return_out')),
  quantity_scaled BIGINT NOT NULL CHECK (quantity_scaled <> 0),
  unit_scale SMALLINT NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  unit_cost_minor BIGINT NOT NULL CHECK (unit_cost_minor >= 0),
  total_cost_minor BIGINT NOT NULL,
  journal_entry_id UUID NULL,
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, item_id) REFERENCES public.items (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, warehouse_id) REFERENCES public.warehouses (accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, journal_entry_id) REFERENCES public.journal_entries (accounting_entity_id, id)
);

DROP TRIGGER IF EXISTS trg_stock_movements_append_only ON public.stock_movements;
CREATE TRIGGER trg_stock_movements_append_only
BEFORE UPDATE OR DELETE ON public.stock_movements
FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_append_only();

-- CON-05 Warehouse Hardening Guard Trigger
CREATE OR REPLACE FUNCTION public.fn_guard_warehouse_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  has_negative BOOLEAN;
  net_qty BIGINT;
BEGIN
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'WAREHOUSE_ARCHIVED_EDIT_FORBIDDEN: closed warehouse % cannot be modified', OLD.id
      USING ERRCODE = '23514';
  END IF;

  IF OLD.allow_negative_stock = true AND NEW.allow_negative_stock = false THEN
    SELECT EXISTS (
      SELECT 1 FROM public.stock_movements
      WHERE accounting_entity_id = OLD.accounting_entity_id AND warehouse_id = OLD.id
      GROUP BY item_id
      HAVING SUM(quantity_scaled) < 0
    ) INTO has_negative;
    IF has_negative THEN
      RAISE EXCEPTION 'WAREHOUSE_HAS_NEGATIVE_STOCK: cannot disable negative stock while negative balance exists'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.status = 'closed' THEN
    SELECT COALESCE(SUM(ABS(sub.q)), 0) INTO net_qty FROM (
      SELECT SUM(quantity_scaled) AS q
      FROM public.stock_movements
      WHERE accounting_entity_id = OLD.accounting_entity_id AND warehouse_id = OLD.id
      GROUP BY item_id
    ) sub;
    IF net_qty <> 0 THEN
      RAISE EXCEPTION 'WAREHOUSE_HAS_PENDING_OPERATIONS: cannot close warehouse % with non-zero stock', OLD.id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_warehouse_lifecycle() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_warehouse_hardening_guards ON public.warehouses;
CREATE TRIGGER trg_warehouse_hardening_guards
BEFORE UPDATE ON public.warehouses
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_warehouse_lifecycle();
