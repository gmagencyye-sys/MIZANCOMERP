-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0020:
--   Wave 2B-1.1: Contract Alignment for item_batches, notification_preferences,
--                and notifications
--
-- Strictly Additive & Idempotent over 0001..0019 (0001..0019 remain 100% immutable).
-- ZERO new tables (FORCE RLS table count remains 121).
-- ZERO floating-point SQL types (BIGINT / INTEGER / SMALLINT / NUMERIC / DATE / JSONB / TEXT / TIMESTAMPTZ).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Align public.item_batches with owner contract
--    - Add production_date, supplier_party_id, source_document_type, source_document_id
--    - Normalize batch status to uppercase ('ACTIVE', 'EXPIRED', 'DEPLETED', 'QUARANTINED')
--    - Enforce CHECK (production_date IS NULL OR expiry_date IS NULL OR expiry_date >= production_date)
-- ---------------------------------------------------------------------------

ALTER TABLE public.item_batches
  ADD COLUMN IF NOT EXISTS production_date DATE NULL,
  ADD COLUMN IF NOT EXISTS supplier_party_id UUID NULL,
  ADD COLUMN IF NOT EXISTS source_document_type TEXT NULL,
  ADD COLUMN IF NOT EXISTS source_document_id UUID NULL;

-- Drop any legacy status CHECK constraints (named or unnamed inline) before normalizing values
DO $$
DECLARE
  v_con RECORD;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.item_batches'::regclass
      AND contype = 'c'
      AND (
        conname = 'chk_item_batches_status'
        OR conname LIKE '%status%'
        OR pg_get_constraintdef(oid) ILIKE '%quarantined%'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.item_batches DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END $$;

UPDATE public.item_batches
SET status = CASE upper(trim(status))
  WHEN 'ACTIVE' THEN 'ACTIVE'
  WHEN 'EXPIRED' THEN 'EXPIRED'
  WHEN 'EXHAUSTED' THEN 'DEPLETED'
  WHEN 'DEPLETED' THEN 'DEPLETED'
  WHEN 'QUARANTINED' THEN 'QUARANTINED'
  ELSE 'ACTIVE'
END
WHERE status IS DISTINCT FROM CASE upper(trim(status))
  WHEN 'ACTIVE' THEN 'ACTIVE'
  WHEN 'EXPIRED' THEN 'EXPIRED'
  WHEN 'EXHAUSTED' THEN 'DEPLETED'
  WHEN 'DEPLETED' THEN 'DEPLETED'
  WHEN 'QUARANTINED' THEN 'QUARANTINED'
  ELSE 'ACTIVE'
END;

ALTER TABLE public.item_batches
  ALTER COLUMN status SET DEFAULT 'ACTIVE';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.item_batches'::regclass
      AND conname = 'chk_item_batches_status'
  ) THEN
    ALTER TABLE public.item_batches
      ADD CONSTRAINT chk_item_batches_status
      CHECK (status IN ('ACTIVE', 'EXPIRED', 'DEPLETED', 'QUARANTINED'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.item_batches'::regclass
      AND conname = 'chk_item_batches_dates_order'
  ) THEN
    ALTER TABLE public.item_batches
      ADD CONSTRAINT chk_item_batches_dates_order
      CHECK (production_date IS NULL OR expiry_date IS NULL OR expiry_date >= production_date);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.item_batches'::regclass
      AND conname = 'chk_item_batches_source_document_type'
  ) THEN
    ALTER TABLE public.item_batches
      ADD CONSTRAINT chk_item_batches_source_document_type
      CHECK (source_document_type IS NULL OR char_length(trim(source_document_type)) BETWEEN 1 AND 64);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.item_batches'::regclass
      AND conname = 'fk_item_batches_ae_supplier_party'
  ) THEN
    ALTER TABLE public.item_batches
      ADD CONSTRAINT fk_item_batches_ae_supplier_party
      FOREIGN KEY (accounting_entity_id, supplier_party_id)
      REFERENCES public.accounting_entity_party_links (accounting_entity_id, id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_item_batches_ae_supplier
  ON public.item_batches (accounting_entity_id, supplier_party_id)
  WHERE supplier_party_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Align public.notification_preferences
--    - Support per-user global (accounting_entity_id IS NULL) AND per-user/per-entity preferences
--    - Add expiry_lead_days INTEGER DEFAULT 30
--    - Enforce 12 canonical categories + 4 channels (in_app, email, sms, browser_push)
--    - Lock SECURITY_ALERT + in_app at DB level so neither API nor direct SQL can disable it
-- ---------------------------------------------------------------------------

ALTER TABLE public.notification_preferences
  ADD COLUMN IF NOT EXISTS accounting_entity_id UUID NULL REFERENCES public.accounting_entities(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS expiry_lead_days INTEGER NOT NULL DEFAULT 30;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.notification_preferences'::regclass
      AND conname = 'chk_notif_prefs_expiry_lead_days'
  ) THEN
    ALTER TABLE public.notification_preferences
      ADD CONSTRAINT chk_notif_prefs_expiry_lead_days
      CHECK (expiry_lead_days BETWEEN 1 AND 3650);
  END IF;
END $$;

-- Dynamically drop legacy single-column UNIQUE(principal_id) constraints & indexes
DO $$
DECLARE
  v_con RECORD;
  v_idx RECORD;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.notification_preferences'::regclass
      AND c.contype = 'u'
      AND array_length(c.conkey, 1) = 1
      AND EXISTS (
        SELECT 1
        FROM pg_attribute a
        WHERE a.attrelid = c.conrelid
          AND a.attnum = c.conkey[1]
          AND a.attname = 'principal_id'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.notification_preferences DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;

  FOR v_idx IN
    SELECT i.relname AS index_name
    FROM pg_index ix
    JOIN pg_class i ON i.oid = ix.indexrelid
    JOIN pg_namespace n ON n.oid = i.relnamespace
    WHERE ix.indrelid = 'public.notification_preferences'::regclass
      AND ix.indisunique = true
      AND ix.indpred IS NULL
      AND ix.indnatts = 1
      AND EXISTS (
        SELECT 1
        FROM pg_attribute a
        WHERE a.attrelid = ix.indrelid
          AND a.attnum = ix.indkey[0]
          AND a.attname = 'principal_id'
      )
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', v_idx.index_name);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notif_prefs_principal_global
  ON public.notification_preferences (principal_id)
  WHERE accounting_entity_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notif_prefs_principal_entity
  ON public.notification_preferences (principal_id, accounting_entity_id)
  WHERE accounting_entity_id IS NOT NULL;

ALTER TABLE public.notification_preferences
  ALTER COLUMN categories_json SET DEFAULT '{"BATCH_EXPIRING":true,"BATCH_EXPIRED":true,"STOCK_LOW":true,"INSTALLMENT_DUE":true,"AR_INVOICE_OVERDUE":true,"AP_BILL_DUE":true,"APPROVAL_PENDING":true,"TEAM_INVITATION":true,"TEAM_ROLE_CHANGED":true,"FISCAL_PERIOD_CLOSING":true,"SECURITY_ALERT":true,"SYSTEM_BACKUP":true}'::jsonb,
  ALTER COLUMN channels_json SET DEFAULT '{"in_app":true,"email":false,"sms":false,"browser_push":false}'::jsonb;

-- Backfill existing notification_preferences rows cleanly with canonical 12 categories & 4 channels
UPDATE public.notification_preferences
SET
  categories_json = jsonb_build_object(
    'BATCH_EXPIRING', COALESCE((categories_json->>'BATCH_EXPIRING')::boolean, (categories_json->>'EXPIRY_SOON')::boolean, true),
    'BATCH_EXPIRED', COALESCE((categories_json->>'BATCH_EXPIRED')::boolean, (categories_json->>'EXPIRED_STOCK')::boolean, true),
    'STOCK_LOW', COALESCE((categories_json->>'STOCK_LOW')::boolean, (categories_json->>'LOW_STOCK')::boolean, true),
    'INSTALLMENT_DUE', COALESCE((categories_json->>'INSTALLMENT_DUE')::boolean, true),
    'AR_INVOICE_OVERDUE', COALESCE((categories_json->>'AR_INVOICE_OVERDUE')::boolean, true),
    'AP_BILL_DUE', COALESCE((categories_json->>'AP_BILL_DUE')::boolean, true),
    'APPROVAL_PENDING', COALESCE((categories_json->>'APPROVAL_PENDING')::boolean, true),
    'TEAM_INVITATION', COALESCE((categories_json->>'TEAM_INVITATION')::boolean, (categories_json->>'INVITATION')::boolean, true),
    'TEAM_ROLE_CHANGED', COALESCE((categories_json->>'TEAM_ROLE_CHANGED')::boolean, true),
    'FISCAL_PERIOD_CLOSING', COALESCE((categories_json->>'FISCAL_PERIOD_CLOSING')::boolean, (categories_json->>'PERIOD_CLOSE')::boolean, true),
    'SECURITY_ALERT', true,
    'SYSTEM_BACKUP', COALESCE((categories_json->>'SYSTEM_BACKUP')::boolean, (categories_json->>'SYSTEM')::boolean, (categories_json->>'RECONCILIATION_ALERT')::boolean, true)
  ),
  channels_json = jsonb_build_object(
    'in_app', true,
    'email', COALESCE((channels_json->>'email')::boolean, false),
    'sms', COALESCE((channels_json->>'sms')::boolean, false),
    'browser_push', COALESCE((channels_json->>'browser_push')::boolean, (channels_json->>'push')::boolean, false)
  );

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.notification_preferences'::regclass
      AND conname = 'chk_notif_prefs_security_alert_locked'
  ) THEN
    ALTER TABLE public.notification_preferences
      ADD CONSTRAINT chk_notif_prefs_security_alert_locked
      CHECK (
        jsonb_typeof(channels_json->'in_app') = 'boolean'
        AND (channels_json->>'in_app')::boolean = true
        AND jsonb_typeof(categories_json->'SECURITY_ALERT') = 'boolean'
        AND (categories_json->>'SECURITY_ALERT')::boolean = true
      );
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Align public.notifications categories with the 12 canonical values
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_con RECORD;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.notifications'::regclass
      AND contype = 'c'
      AND (
        conname = 'chk_notifications_category'
        OR pg_get_constraintdef(oid) ILIKE '%EXPIRY_SOON%'
        OR pg_get_constraintdef(oid) ILIKE '%category%'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END $$;

UPDATE public.notifications
SET category = CASE category
  WHEN 'EXPIRY_SOON' THEN 'BATCH_EXPIRING'
  WHEN 'EXPIRED_STOCK' THEN 'BATCH_EXPIRED'
  WHEN 'LOW_STOCK' THEN 'STOCK_LOW'
  WHEN 'INVITATION' THEN 'TEAM_INVITATION'
  WHEN 'PERIOD_CLOSE' THEN 'FISCAL_PERIOD_CLOSING'
  WHEN 'SYSTEM' THEN 'SYSTEM_BACKUP'
  WHEN 'RECONCILIATION_ALERT' THEN 'SYSTEM_BACKUP'
  ELSE category
END
WHERE category IN ('EXPIRY_SOON', 'EXPIRED_STOCK', 'LOW_STOCK', 'INVITATION', 'PERIOD_CLOSE', 'SYSTEM', 'RECONCILIATION_ALERT');

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.notifications'::regclass
      AND conname = 'chk_notifications_category'
  ) THEN
    ALTER TABLE public.notifications
      ADD CONSTRAINT chk_notifications_category
      CHECK (category IN (
        'BATCH_EXPIRING',
        'BATCH_EXPIRED',
        'STOCK_LOW',
        'INSTALLMENT_DUE',
        'AR_INVOICE_OVERDUE',
        'AP_BILL_DUE',
        'APPROVAL_PENDING',
        'TEAM_INVITATION',
        'TEAM_ROLE_CHANGED',
        'FISCAL_PERIOD_CLOSING',
        'SECURITY_ALERT',
        'SYSTEM_BACKUP'
      ));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_notifications_principal_ae_created
  ON public.notifications (principal_id, accounting_entity_id, created_at_utc DESC);

-- ---------------------------------------------------------------------------
-- 4. Re-assert ENABLE + FORCE ROW LEVEL SECURITY, REVOKE TRUNCATE & least-privilege grants
-- ---------------------------------------------------------------------------

ALTER TABLE public.item_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_batches FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.item_batches FROM PUBLIC;
REVOKE TRUNCATE ON TABLE public.item_batches FROM PUBLIC, mizan_app, mizan_internal;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.item_batches TO mizan_app, mizan_internal;

ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_rls_notification_preferences ON public.notification_preferences;
CREATE POLICY p_rls_notification_preferences ON public.notification_preferences
  USING (
    public.fn_current_principal_id() IS NOT NULL
    AND principal_id = public.fn_current_principal_id()
  )
  WITH CHECK (
    public.fn_current_principal_id() IS NOT NULL
    AND principal_id = public.fn_current_principal_id()
  );
REVOKE ALL ON TABLE public.notification_preferences FROM PUBLIC;
REVOKE TRUNCATE ON TABLE public.notification_preferences FROM PUBLIC, mizan_app, mizan_internal;
GRANT SELECT, INSERT, UPDATE ON TABLE public.notification_preferences TO mizan_app, mizan_internal;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_rls_notifications ON public.notifications;
CREATE POLICY p_rls_notifications ON public.notifications
  USING (
    public.fn_current_principal_id() IS NOT NULL
    AND principal_id = public.fn_current_principal_id()
  )
  WITH CHECK (
    public.fn_current_principal_id() IS NOT NULL
    AND principal_id = public.fn_current_principal_id()
  );
REVOKE ALL ON TABLE public.notifications FROM PUBLIC;
REVOKE TRUNCATE ON TABLE public.notifications FROM PUBLIC, mizan_app, mizan_internal;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notifications TO mizan_app, mizan_internal;
