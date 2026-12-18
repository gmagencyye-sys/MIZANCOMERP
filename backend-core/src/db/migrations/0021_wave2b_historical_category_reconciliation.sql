-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0021:
--   Wave 2B-1.1 Audit Closure: Historical Category Preservation (RECONCILIATION_ALERT)
--                              and SECURITY_ALERT Lockdown
--
-- Strictly Additive & Idempotent over 0001..0020 (0001..0020 remain 100% immutable).
-- ZERO new tables (FORCE RLS table count remains 121).
-- ZERO floating-point SQL types (BIGINT / INTEGER / SMALLINT / NUMERIC / DATE / JSONB / TEXT / TIMESTAMPTZ).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Align public.notifications category check to preserve RECONCILIATION_ALERT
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
        OR pg_get_constraintdef(oid) ILIKE '%RECONCILIATION_ALERT%'
        OR pg_get_constraintdef(oid) ILIKE '%category%'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END $$;

-- Restore historical RECONCILIATION_ALERT notifications that were erroneously remapped to SYSTEM_BACKUP
UPDATE public.notifications
SET category = 'RECONCILIATION_ALERT'
WHERE category = 'SYSTEM_BACKUP'
  AND (
    dedupe_key ILIKE 'recon%'
    OR dedupe_key ILIKE '%reconcil%'
    OR dedupe_key ILIKE '%rec_alert%'
    OR title ILIKE '%reconcil%'
    OR title LIKE '%مطابق%'
    OR title LIKE '%تسوي%'
    OR body ILIKE '%reconcil%'
    OR body LIKE '%مطابق%'
    OR body LIKE '%تسوي%'
    OR (metadata_json->>'original_category') = 'RECONCILIATION_ALERT'
    OR (metadata_json->>'reconciliation') IS NOT NULL
  );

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
        'RECONCILIATION_ALERT',
        'SECURITY_ALERT',
        'SYSTEM_BACKUP'
      ));
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Align public.notification_preferences categories default & preserve RECONCILIATION_ALERT
-- ---------------------------------------------------------------------------

ALTER TABLE public.notification_preferences
  ALTER COLUMN categories_json SET DEFAULT '{"BATCH_EXPIRING":true,"BATCH_EXPIRED":true,"STOCK_LOW":true,"INSTALLMENT_DUE":true,"AR_INVOICE_OVERDUE":true,"AP_BILL_DUE":true,"APPROVAL_PENDING":true,"TEAM_INVITATION":true,"TEAM_ROLE_CHANGED":true,"FISCAL_PERIOD_CLOSING":true,"RECONCILIATION_ALERT":true,"SECURITY_ALERT":true,"SYSTEM_BACKUP":true}'::jsonb;

-- Ensure all existing preferences rows have RECONCILIATION_ALERT defined
UPDATE public.notification_preferences
SET categories_json = categories_json || jsonb_build_object(
  'RECONCILIATION_ALERT',
  COALESCE((categories_json->>'RECONCILIATION_ALERT')::boolean, true)
)
WHERE categories_json->'RECONCILIATION_ALERT' IS NULL;

-- ---------------------------------------------------------------------------
-- 3. Re-assert locked SECURITY_ALERT + in_app delivery constraint
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_con RECORD;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.notification_preferences'::regclass
      AND contype = 'c'
      AND conname = 'chk_notif_prefs_security_alert_locked'
  LOOP
    EXECUTE format('ALTER TABLE public.notification_preferences DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END $$;

ALTER TABLE public.notification_preferences
  ADD CONSTRAINT chk_notif_prefs_security_alert_locked
  CHECK (
    jsonb_typeof(channels_json->'in_app') = 'boolean'
    AND (channels_json->>'in_app')::boolean = true
    AND jsonb_typeof(categories_json->'SECURITY_ALERT') = 'boolean'
    AND (categories_json->>'SECURITY_ALERT')::boolean = true
  );

-- ---------------------------------------------------------------------------
-- 4. Re-assert ENABLE + FORCE ROW LEVEL SECURITY, REVOKE TRUNCATE & least-privilege grants
-- ---------------------------------------------------------------------------

ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.notification_preferences FROM PUBLIC;
REVOKE TRUNCATE ON TABLE public.notification_preferences FROM PUBLIC, mizan_app, mizan_internal;
GRANT SELECT, INSERT, UPDATE ON TABLE public.notification_preferences TO mizan_app, mizan_internal;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.notifications FROM PUBLIC;
REVOKE TRUNCATE ON TABLE public.notifications FROM PUBLIC, mizan_app, mizan_internal;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notifications TO mizan_app, mizan_internal;
