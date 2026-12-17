-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0019:
--   Wave 2B-1: Multi-Barcode Packaging, Batch/Lot Tracking with Expiry &
--              M51 Notifications Center & Per-User Preferences
--
-- Strictly Additive & Idempotent over 0001..0018 (0001..0018 remain 100% immutable).
-- ZERO floating-point SQL types (BIGINT / SMALLINT / NUMERIC / JSONB / TEXT / TIMESTAMPTZ only).
-- ENABLE + FORCE ROW LEVEL SECURITY on ALL tenant/identity-scoped tables (118 -> 121 tables).
-- =============================================================================

-- 1. Extend public.items with batch and expiry tracking settings
ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS track_batches BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS track_expiry BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS expiry_policy TEXT NOT NULL DEFAULT 'WARN',
  ADD COLUMN IF NOT EXISTS min_stock_scaled BIGINT NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.items'::regclass
      AND conname = 'chk_items_expiry_policy'
  ) THEN
    ALTER TABLE public.items
      ADD CONSTRAINT chk_items_expiry_policy
      CHECK (expiry_policy IN ('ALLOW', 'WARN', 'BLOCK'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.items'::regclass
      AND conname = 'chk_items_min_stock_scaled'
  ) THEN
    ALTER TABLE public.items
      ADD CONSTRAINT chk_items_min_stock_scaled
      CHECK (min_stock_scaled >= 0);
  END IF;
END $$;

-- 2. Extend existing public.item_barcodes (originally created in Migration 0009)
ALTER TABLE public.item_barcodes
  ADD COLUMN IF NOT EXISTS package_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS uom_id UUID NULL,
  ADD COLUMN IF NOT EXISTS conversion_numerator BIGINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS conversion_denominator BIGINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS unit_price_minor BIGINT NULL,
  ADD COLUMN IF NOT EXISTS unit_cost_minor BIGINT NULL,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.item_barcodes'::regclass
      AND conname = 'chk_item_barcodes_conversion_numerator'
  ) THEN
    ALTER TABLE public.item_barcodes
      ADD CONSTRAINT chk_item_barcodes_conversion_numerator
      CHECK (conversion_numerator > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.item_barcodes'::regclass
      AND conname = 'chk_item_barcodes_conversion_denominator'
  ) THEN
    ALTER TABLE public.item_barcodes
      ADD CONSTRAINT chk_item_barcodes_conversion_denominator
      CHECK (conversion_denominator > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.item_barcodes'::regclass
      AND conname = 'chk_item_barcodes_unit_price_minor'
  ) THEN
    ALTER TABLE public.item_barcodes
      ADD CONSTRAINT chk_item_barcodes_unit_price_minor
      CHECK (unit_price_minor IS NULL OR unit_price_minor >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.item_barcodes'::regclass
      AND conname = 'chk_item_barcodes_unit_cost_minor'
  ) THEN
    ALTER TABLE public.item_barcodes
      ADD CONSTRAINT chk_item_barcodes_unit_cost_minor
      CHECK (unit_cost_minor IS NULL OR unit_cost_minor >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.item_barcodes'::regclass
      AND conname = 'fk_item_barcodes_ae_item'
  ) THEN
    ALTER TABLE public.item_barcodes
      ADD CONSTRAINT fk_item_barcodes_ae_item
      FOREIGN KEY (accounting_entity_id, item_id)
      REFERENCES public.items (accounting_entity_id, id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.item_barcodes'::regclass
      AND conname = 'fk_item_barcodes_ae_uom'
  ) THEN
    ALTER TABLE public.item_barcodes
      ADD CONSTRAINT fk_item_barcodes_ae_uom
      FOREIGN KEY (accounting_entity_id, uom_id)
      REFERENCES public.units_of_measure (accounting_entity_id, id)
      ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_item_barcodes_ae_item
  ON public.item_barcodes(accounting_entity_id, item_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.item_barcodes TO mizan_app, mizan_internal;

-- 3. Batches / Lots Tracking with Expiry & Status (Table 119)
CREATE TABLE IF NOT EXISTS public.item_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_entity_id UUID NOT NULL REFERENCES public.accounting_entities(id),
  item_id UUID NOT NULL,
  warehouse_id UUID NOT NULL,
  lot_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'quarantined', 'expired', 'exhausted')),
  quantity_on_hand_scaled BIGINT NOT NULL DEFAULT 0 CHECK (quantity_on_hand_scaled >= 0),
  reserved_quantity_scaled BIGINT NOT NULL DEFAULT 0 CHECK (reserved_quantity_scaled >= 0),
  unit_scale SMALLINT NOT NULL DEFAULT 2 CHECK (unit_scale BETWEEN 0 AND 6),
  received_date DATE NOT NULL,
  expiry_date DATE NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (accounting_entity_id, id),
  UNIQUE (accounting_entity_id, item_id, warehouse_id, lot_number),
  FOREIGN KEY (accounting_entity_id, item_id) REFERENCES public.items(accounting_entity_id, id),
  FOREIGN KEY (accounting_entity_id, warehouse_id) REFERENCES public.warehouses(accounting_entity_id, id),
  CHECK (char_length(trim(lot_number)) BETWEEN 1 AND 128)
);

ALTER TABLE public.item_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_batches FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_rls_item_batches ON public.item_batches;
CREATE POLICY p_rls_item_batches ON public.item_batches
  USING (accounting_entity_id = public.fn_current_ae_id())
  WITH CHECK (accounting_entity_id = public.fn_current_ae_id());

REVOKE ALL ON TABLE public.item_batches FROM PUBLIC;
REVOKE TRUNCATE ON TABLE public.item_batches FROM PUBLIC, mizan_app, mizan_internal;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.item_batches TO mizan_app, mizan_internal;

CREATE INDEX IF NOT EXISTS idx_item_batches_ae_item_expiry
  ON public.item_batches(accounting_entity_id, item_id, expiry_date, status);

-- 4. Notification Preferences per Principal (Table 120)
CREATE TABLE IF NOT EXISTS public.notification_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  principal_id UUID NOT NULL REFERENCES public.principals(id) ON DELETE CASCADE,
  global_enabled BOOLEAN NOT NULL DEFAULT true,
  expiry_alerts_enabled BOOLEAN NOT NULL DEFAULT true,
  lead_days_json JSONB NOT NULL DEFAULT '[30, 15, 7, 1]'::jsonb,
  reminder_time_local TEXT NOT NULL DEFAULT '09:00',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  quiet_hours_start TEXT NULL,
  quiet_hours_end TEXT NULL,
  categories_json JSONB NOT NULL DEFAULT '{"EXPIRY_SOON":true,"EXPIRED_STOCK":true,"LOW_STOCK":true,"APPROVAL_PENDING":true,"INVITATION":true,"SECURITY_ALERT":true,"PERIOD_CLOSE":true,"RECONCILIATION_ALERT":true,"SYSTEM":true}'::jsonb,
  channels_json JSONB NOT NULL DEFAULT '{"in_app":true,"email":false,"push":false}'::jsonb,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (principal_id)
);

ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_rls_notification_preferences ON public.notification_preferences;
CREATE POLICY p_rls_notification_preferences ON public.notification_preferences
  USING (principal_id = public.fn_current_principal_id())
  WITH CHECK (principal_id = public.fn_current_principal_id());

REVOKE ALL ON TABLE public.notification_preferences FROM PUBLIC;
REVOKE TRUNCATE ON TABLE public.notification_preferences FROM PUBLIC, mizan_app, mizan_internal;
GRANT SELECT, INSERT, UPDATE ON TABLE public.notification_preferences TO mizan_app, mizan_internal;

-- 5. Notifications Feed (Table 121)
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  principal_id UUID NOT NULL REFERENCES public.principals(id) ON DELETE CASCADE,
  accounting_entity_id UUID NULL REFERENCES public.accounting_entities(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('EXPIRY_SOON','EXPIRED_STOCK','LOW_STOCK','APPROVAL_PENDING','INVITATION','SECURITY_ALERT','PERIOD_CLOSE','RECONCILIATION_ALERT','SYSTEM')),
  severity TEXT NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO','WARNING','CRITICAL')),
  title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 240),
  body TEXT NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 2000),
  dedupe_key TEXT NOT NULL CHECK (char_length(trim(dedupe_key)) BETWEEN 1 AND 160),
  status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread','read','dismissed')),
  read_at_utc TIMESTAMPTZ NULL,
  dismissed_at_utc TIMESTAMPTZ NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (principal_id, dedupe_key)
);

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_rls_notifications ON public.notifications;
CREATE POLICY p_rls_notifications ON public.notifications
  USING (principal_id = public.fn_current_principal_id())
  WITH CHECK (principal_id = public.fn_current_principal_id());

REVOKE ALL ON TABLE public.notifications FROM PUBLIC;
REVOKE TRUNCATE ON TABLE public.notifications FROM PUBLIC, mizan_app, mizan_internal;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notifications TO mizan_app, mizan_internal;

CREATE INDEX IF NOT EXISTS idx_notifications_principal_status_created
  ON public.notifications (principal_id, status, created_at_utc DESC);
