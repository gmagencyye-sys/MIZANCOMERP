-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0017:
--   Wave 2A: Self-Registration, 3-Mode Onboarding & Team Invitations (Backend)
--
-- Strictly Additive & Idempotent over 0001..0016 (0001..0016 remain 100% immutable).
-- ZERO floating-point SQL types (BIGINT / NUMERIC / JSONB / TEXT / TIMESTAMPTZ only).
-- ENABLE + FORCE ROW LEVEL SECURITY on ALL tenant/identity-scoped tables.
-- Pin `SET search_path = pg_catalog, pg_temp` on EVERY privileged function.
-- =============================================================================

-- 1. Verified-email GUC helper (set ONLY server-side when JWT email_verified === true)
CREATE OR REPLACE FUNCTION public.fn_current_verified_email()
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NULLIF(lower(trim(current_setting('app.verified_email', true))), '');
$$;

REVOKE ALL ON FUNCTION public.fn_current_verified_email() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_current_verified_email() TO mizan_app, mizan_internal;

-- 2. Extend public.accounting_entities with 3-mode onboarding profile & feature flags
ALTER TABLE public.accounting_entities
  ADD COLUMN IF NOT EXISTS entity_profile_mode TEXT NOT NULL DEFAULT 'ENTERPRISE';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.accounting_entities'::regclass
      AND conname = 'chk_accounting_entities_profile_mode'
  ) THEN
    ALTER TABLE public.accounting_entities
      ADD CONSTRAINT chk_accounting_entities_profile_mode
      CHECK (entity_profile_mode IN ('PERSONAL', 'SMALL_BUSINESS', 'ENTERPRISE'));
  END IF;
END $$;

ALTER TABLE public.accounting_entities
  ADD COLUMN IF NOT EXISTS feature_flags JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 3. Schema-align public.workspace_invitations (originally introduced in Migration 0008)
ALTER TABLE public.workspace_invitations
  ADD COLUMN IF NOT EXISTS workspace_id UUID NULL;

UPDATE public.workspace_invitations wi
SET workspace_id = ae.workspace_id
FROM public.accounting_entities ae
WHERE ae.id = wi.accounting_entity_id
  AND wi.workspace_id IS NULL;

ALTER TABLE public.workspace_invitations
  ALTER COLUMN workspace_id SET NOT NULL;

DO $$
DECLARE
  v_conname TEXT;
BEGIN
  -- Replace single-column accounting_entity_id FK with composite (workspace_id, accounting_entity_id) ON DELETE CASCADE
  FOR v_conname IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.workspace_invitations'::regclass
      AND c.contype = 'f'
      AND c.confrelid = 'public.accounting_entities'::regclass
      AND array_length(c.conkey, 1) = 1
  LOOP
    EXECUTE format('ALTER TABLE public.workspace_invitations DROP CONSTRAINT %I', v_conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.workspace_invitations'::regclass
      AND conname = 'fk_workspace_invitations_ws_ae'
  ) THEN
    ALTER TABLE public.workspace_invitations
      ADD CONSTRAINT fk_workspace_invitations_ws_ae
      FOREIGN KEY (workspace_id, accounting_entity_id)
      REFERENCES public.accounting_entities (workspace_id, id)
      ON DELETE CASCADE;
  END IF;
END $$;

-- Rename legacy 0008 columns cleanly if present (idempotent)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'workspace_invitations' AND column_name = 'invited_by_user_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'workspace_invitations' AND column_name = 'invited_by_principal_id'
  ) THEN
    ALTER TABLE public.workspace_invitations
      RENAME COLUMN invited_by_user_id TO invited_by_principal_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'workspace_invitations' AND column_name = 'expires_at_utc'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'workspace_invitations' AND column_name = 'expires_at'
  ) THEN
    ALTER TABLE public.workspace_invitations
      RENAME COLUMN expires_at_utc TO expires_at;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'workspace_invitations' AND column_name = 'created_at_utc'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'workspace_invitations' AND column_name = 'created_at'
  ) THEN
    ALTER TABLE public.workspace_invitations
      RENAME COLUMN created_at_utc TO created_at;
  END IF;
END $$;

ALTER TABLE public.workspace_invitations
  ADD COLUMN IF NOT EXISTS token_hash TEXT NULL,
  ADD COLUMN IF NOT EXISTS accepted_by_principal_id UUID NULL REFERENCES public.principals(id),
  ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ NULL;

UPDATE public.workspace_invitations
SET token_hash = md5(id::text || ':legacy:' || created_at::text) || md5(accounting_entity_id::text || ':' || id::text)
WHERE token_hash IS NULL;

ALTER TABLE public.workspace_invitations
  ALTER COLUMN token_hash SET NOT NULL;

UPDATE public.workspace_invitations
SET invited_email = lower(trim(invited_email))
WHERE invited_email <> lower(trim(invited_email));

DO $$
DECLARE
  v_conname TEXT;
BEGIN
  FOR v_conname IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.workspace_invitations'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) ILIKE '%status%'
        OR conname = 'chk_workspace_invitations_status'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.workspace_invitations DROP CONSTRAINT %I', v_conname);
  END LOOP;

  UPDATE public.workspace_invitations
  SET status = upper(status)
  WHERE status IN ('pending', 'accepted', 'revoked', 'expired');

  ALTER TABLE public.workspace_invitations
    ALTER COLUMN status SET DEFAULT 'PENDING';

  ALTER TABLE public.workspace_invitations
    ADD CONSTRAINT chk_workspace_invitations_status
    CHECK (status IN ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED'));

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.workspace_invitations'::regclass
      AND conname = 'chk_workspace_invitations_email_norm'
  ) THEN
    ALTER TABLE public.workspace_invitations
      ADD CONSTRAINT chk_workspace_invitations_email_norm
      CHECK (
        invited_email = lower(trim(invited_email))
        AND char_length(invited_email) BETWEEN 3 AND 320
        AND position('@' IN invited_email) > 1
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.workspace_invitations'::regclass
      AND conname = 'chk_workspace_invitations_token_hash'
  ) THEN
    ALTER TABLE public.workspace_invitations
      ADD CONSTRAINT chk_workspace_invitations_token_hash
      CHECK (char_length(token_hash) = 64 AND token_hash ~ '^[a-f0-9]{64}$');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.workspace_invitations'::regclass
      AND conname = 'uq_workspace_invitations_token_hash'
  ) THEN
    ALTER TABLE public.workspace_invitations
      ADD CONSTRAINT uq_workspace_invitations_token_hash UNIQUE (token_hash);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_workspace_invitations_pending_email
  ON public.workspace_invitations (workspace_id, accounting_entity_id, invited_email)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_workspace_invitations_email_status
  ON public.workspace_invitations (invited_email, status, expires_at);

REVOKE ALL ON TABLE public.workspace_invitations FROM PUBLIC;
REVOKE TRUNCATE ON TABLE public.workspace_invitations FROM PUBLIC, mizan_app, mizan_internal;
GRANT SELECT, INSERT, UPDATE ON TABLE public.workspace_invitations TO mizan_app, mizan_internal;

-- 4. User-scoped onboarding idempotency table (before any accounting_entity exists)
CREATE TABLE IF NOT EXISTS public.onboarding_idempotency_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  firebase_uid TEXT NOT NULL,
  idempotency_key TEXT NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  request_hash TEXT NOT NULL CHECK (char_length(request_hash) = 64),
  request_hash_version SMALLINT NOT NULL DEFAULT 1,
  response_status SMALLINT NOT NULL CHECK (response_status IN (200, 201)),
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (firebase_uid, idempotency_key)
);

ALTER TABLE public.onboarding_idempotency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.onboarding_idempotency_records FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_rls_onboarding_idempotency ON public.onboarding_idempotency_records;
CREATE POLICY p_rls_onboarding_idempotency ON public.onboarding_idempotency_records
  USING (
    public.fn_current_firebase_uid() IS NOT NULL
    AND firebase_uid = public.fn_current_firebase_uid()
  )
  WITH CHECK (
    public.fn_current_firebase_uid() IS NOT NULL
    AND firebase_uid = public.fn_current_firebase_uid()
  );

REVOKE ALL ON TABLE public.onboarding_idempotency_records FROM PUBLIC;
REVOKE TRUNCATE ON TABLE public.onboarding_idempotency_records FROM PUBLIC, mizan_app, mizan_internal;
GRANT SELECT, INSERT ON TABLE public.onboarding_idempotency_records TO mizan_app, mizan_internal;

-- 5. Hardened onboarding & invitation RPC helpers (fail-closed app.firebase_uid & app.verified_email)

-- 5a. Self-registration / principal upsert strictly for the authenticated caller
CREATE OR REPLACE FUNCTION public.fn_wave2a_upsert_principal(
  p_firebase_uid TEXT,
  p_email TEXT,
  p_display_name TEXT,
  p_preferred_timezone TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_uid TEXT;
  v_existing RECORD;
  v_clean_email TEXT;
  v_clean_name TEXT;
  v_clean_tz TEXT;
  v_username TEXT;
  v_principal_id UUID;
BEGIN
  v_ctx_uid := public.fn_current_firebase_uid();
  IF v_ctx_uid IS NULL OR v_ctx_uid <> p_firebase_uid THEN
    RAISE EXCEPTION 'UNAUTHORIZED_FIREBASE_CONTEXT' USING ERRCODE = '42501';
  END IF;

  v_clean_email := lower(trim(COALESCE(p_email, '')));
  v_clean_name := COALESCE(NULLIF(trim(p_display_name), ''), NULLIF(split_part(v_clean_email, '@', 1), ''), 'Mizan User');
  v_clean_tz := COALESCE(NULLIF(trim(p_preferred_timezone), ''), 'UTC');

  SELECT id, status, email, display_name
  INTO v_existing
  FROM public.principals
  WHERE firebase_uid = p_firebase_uid
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.status <> 'active' THEN
      RAISE EXCEPTION 'PRINCIPAL_SUSPENDED_OR_REVOKED' USING ERRCODE = '42501';
    END IF;

    UPDATE public.principals
    SET
      email = CASE WHEN v_clean_email <> '' THEN v_clean_email ELSE email END,
      display_name = CASE WHEN NULLIF(trim(p_display_name), '') IS NOT NULL THEN v_clean_name ELSE display_name END,
      updated_at_utc = now()
    WHERE id = v_existing.id;

    RETURN v_existing.id;
  END IF;

  v_username := COALESCE(
    NULLIF(regexp_replace(split_part(v_clean_email, '@', 1), '[^a-zA-Z0-9._-]', '_', 'g'), ''),
    'user_' || left(regexp_replace(p_firebase_uid, '[^a-zA-Z0-9_-]', '', 'g'), 16)
  );

  INSERT INTO public.principals (
    firebase_uid,
    username,
    display_name,
    email,
    status,
    preferred_timezone
  ) VALUES (
    p_firebase_uid,
    v_username,
    v_clean_name,
    CASE WHEN v_clean_email <> '' THEN v_clean_email ELSE p_firebase_uid || '@firebase.local' END,
    'active',
    v_clean_tz
  )
  RETURNING id INTO v_principal_id;

  RETURN v_principal_id;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_wave2a_upsert_principal(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_wave2a_upsert_principal(TEXT, TEXT, TEXT, TEXT) TO mizan_app, mizan_internal;

-- 5b. List caller's workspaces, entities, and verified-email pending invitations
CREATE OR REPLACE FUNCTION public.fn_wave2a_list_user_workspaces_and_invites(
  p_firebase_uid TEXT,
  p_verified_email TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_uid TEXT;
  v_ctx_email TEXT;
  v_norm_email TEXT;
  v_principal RECORD;
  v_workspaces JSONB := '[]'::jsonb;
  v_invites JSONB := '[]'::jsonb;
BEGIN
  v_ctx_uid := public.fn_current_firebase_uid();
  IF v_ctx_uid IS NULL OR v_ctx_uid <> p_firebase_uid THEN
    RAISE EXCEPTION 'UNAUTHORIZED_FIREBASE_CONTEXT' USING ERRCODE = '42501';
  END IF;

  v_norm_email := NULLIF(lower(trim(COALESCE(p_verified_email, ''))), '');
  IF v_norm_email IS NOT NULL THEN
    v_ctx_email := public.fn_current_verified_email();
    IF v_ctx_email IS NULL OR v_ctx_email <> v_norm_email THEN
      RAISE EXCEPTION 'UNVERIFIED_EMAIL_CONTEXT' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT id, firebase_uid, username, display_name, email, status, preferred_timezone
  INTO v_principal
  FROM public.principals
  WHERE firebase_uid = p_firebase_uid
  LIMIT 1;

  IF FOUND THEN
    IF v_principal.status <> 'active' THEN
      RAISE EXCEPTION 'PRINCIPAL_SUSPENDED_OR_REVOKED' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(jsonb_agg(ws_obj ORDER BY ws_obj->>'created_at_utc' ASC, ws_obj->>'id' ASC), '[]'::jsonb)
    INTO v_workspaces
    FROM (
      SELECT jsonb_build_object(
        'id', w.id,
        'display_name', w.display_name,
        'workspace_type', w.workspace_type,
        'status', w.status,
        'role_code', wm.role_code,
        'membership_status', wm.membership_status,
        'created_at_utc', w.created_at_utc,
        'accounting_entities', COALESCE((
          SELECT jsonb_agg(
            jsonb_build_object(
              'id', ae.id,
              'workspace_id', ae.workspace_id,
              'display_name', ae.display_name,
              'entity_type', ae.entity_type,
              'entity_profile_mode', ae.entity_profile_mode,
              'feature_flags', ae.feature_flags,
              'status', ae.status,
              'setup_state', ae.setup_state,
              'base_currency_code', ae.base_currency_code,
              'entity_timezone', ae.entity_timezone,
              'role_code', aem.role_code,
              'membership_status', aem.status,
              'legal_entity_id', le.id,
              'legal_name', le.legal_name,
              'country_code', le.country_code,
              'created_at_utc', ae.created_at_utc
            )
            ORDER BY ae.created_at_utc ASC, ae.id ASC
          )
          FROM public.accounting_entities ae
          JOIN public.accounting_entity_memberships aem
            ON aem.accounting_entity_id = ae.id
           AND aem.principal_id = v_principal.id
           AND aem.status = 'active'
          LEFT JOIN public.accounting_entity_legal_entity_links ael
            ON ael.accounting_entity_id = ae.id
          LEFT JOIN public.legal_entities le
            ON le.id = ael.legal_entity_id
          WHERE ae.workspace_id = w.id
            AND ae.status = 'active'
        ), '[]'::jsonb)
      ) AS ws_obj
      FROM public.workspace_memberships wm
      JOIN public.workspaces w ON w.id = wm.workspace_id
      WHERE wm.principal_id = v_principal.id
        AND wm.membership_status = 'active'
        AND w.status = 'active'
    ) sub;
  END IF;

  IF v_norm_email IS NOT NULL THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', wi.id,
          'workspace_id', wi.workspace_id,
          'workspace_name', w.display_name,
          'accounting_entity_id', wi.accounting_entity_id,
          'entity_name', ae.display_name,
          'entity_profile_mode', ae.entity_profile_mode,
          'invited_email', wi.invited_email,
          'role_code', wi.role_code,
          'status', wi.status,
          'expires_at', wi.expires_at,
          'created_at', wi.created_at
        )
        ORDER BY wi.created_at DESC
      ),
      '[]'::jsonb
    )
    INTO v_invites
    FROM public.workspace_invitations wi
    JOIN public.workspaces w ON w.id = wi.workspace_id
    JOIN public.accounting_entities ae ON ae.id = wi.accounting_entity_id
    WHERE wi.invited_email = v_norm_email
      AND wi.status = 'PENDING'
      AND wi.expires_at > now()
      AND w.status = 'active'
      AND ae.status = 'active';
  END IF;

  RETURN jsonb_build_object(
    'principal', CASE
      WHEN v_principal.id IS NULL THEN NULL
      ELSE jsonb_build_object(
        'id', v_principal.id,
        'firebase_uid', v_principal.firebase_uid,
        'username', v_principal.username,
        'display_name', v_principal.display_name,
        'email', v_principal.email,
        'preferred_timezone', v_principal.preferred_timezone
      )
    END,
    'workspaces', v_workspaces,
    'pending_invitations', v_invites
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_wave2a_list_user_workspaces_and_invites(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_wave2a_list_user_workspaces_and_invites(TEXT, TEXT) TO mizan_app, mizan_internal;

-- 5c. Atomic token-hash invitation acceptance (strict verified email + replay/expiry guards)
CREATE OR REPLACE FUNCTION public.fn_wave2a_accept_invitation(
  p_firebase_uid TEXT,
  p_verified_email TEXT,
  p_display_name TEXT,
  p_token_hash TEXT,
  p_request_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_uid TEXT;
  v_ctx_email TEXT;
  v_norm_email TEXT;
  v_inv RECORD;
  v_principal_id UUID;
  v_existing_ws_role TEXT;
  v_ws_role TEXT;
  v_ae_membership_id UUID;
  v_ae_row RECORD;
  v_rank_map JSONB := '{"owner":5,"admin":4,"accountant":3,"operator":2,"viewer":1}'::jsonb;
BEGIN
  v_ctx_uid := public.fn_current_firebase_uid();
  IF v_ctx_uid IS NULL OR v_ctx_uid <> p_firebase_uid THEN
    RAISE EXCEPTION 'UNAUTHORIZED_FIREBASE_CONTEXT' USING ERRCODE = '42501';
  END IF;

  v_norm_email := NULLIF(lower(trim(COALESCE(p_verified_email, ''))), '');
  v_ctx_email := public.fn_current_verified_email();
  IF v_norm_email IS NULL OR v_ctx_email IS NULL OR v_ctx_email <> v_norm_email THEN
    RAISE EXCEPTION 'UNVERIFIED_EMAIL_CONTEXT' USING ERRCODE = '42501';
  END IF;

  SELECT wi.*
  INTO v_inv
  FROM public.workspace_invitations wi
  WHERE wi.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'NOT_FOUND');
  END IF;

  IF v_inv.invited_email <> v_norm_email THEN
    RETURN jsonb_build_object('outcome', 'EMAIL_MISMATCH');
  END IF;

  IF v_inv.status = 'REVOKED' THEN
    RETURN jsonb_build_object('outcome', 'REVOKED', 'invitation_id', v_inv.id);
  END IF;

  IF v_inv.status = 'ACCEPTED' THEN
    RETURN jsonb_build_object('outcome', 'ALREADY_ACCEPTED', 'invitation_id', v_inv.id);
  END IF;

  IF v_inv.status = 'EXPIRED' OR v_inv.expires_at <= now() THEN
    IF v_inv.status = 'PENDING' THEN
      UPDATE public.workspace_invitations
      SET status = 'EXPIRED'
      WHERE id = v_inv.id;
    END IF;
    RETURN jsonb_build_object('outcome', 'EXPIRED', 'invitation_id', v_inv.id);
  END IF;

  v_principal_id := public.fn_wave2a_upsert_principal(
    p_firebase_uid,
    v_norm_email,
    p_display_name,
    'UTC'
  );

  SELECT role_code
  INTO v_existing_ws_role
  FROM public.workspace_memberships
  WHERE workspace_id = v_inv.workspace_id
    AND principal_id = v_principal_id
    AND membership_status = 'active'
  FOR UPDATE;

  IF v_existing_ws_role IS NOT NULL
     AND COALESCE((v_rank_map->>v_existing_ws_role)::int, 0) > COALESCE((v_rank_map->>v_inv.role_code)::int, 0) THEN
    v_ws_role := v_existing_ws_role;
  ELSE
    v_ws_role := v_inv.role_code;
  END IF;

  INSERT INTO public.workspace_memberships (
    workspace_id,
    principal_id,
    role_code,
    membership_status
  ) VALUES (
    v_inv.workspace_id,
    v_principal_id,
    v_ws_role,
    'active'
  )
  ON CONFLICT (workspace_id, principal_id)
  DO UPDATE SET
    role_code = EXCLUDED.role_code,
    membership_status = 'active',
    updated_at_utc = now();

  INSERT INTO public.accounting_entity_memberships (
    accounting_entity_id,
    principal_id,
    role_code,
    status
  ) VALUES (
    v_inv.accounting_entity_id,
    v_principal_id,
    v_inv.role_code,
    'active'
  )
  ON CONFLICT (accounting_entity_id, principal_id)
  DO UPDATE SET
    role_code = EXCLUDED.role_code,
    status = 'active',
    updated_at_utc = now()
  RETURNING id INTO v_ae_membership_id;

  UPDATE public.workspace_invitations
  SET
    status = 'ACCEPTED',
    accepted_by_principal_id = v_principal_id,
    accepted_at = now()
  WHERE id = v_inv.id;

  SELECT id, display_name, entity_profile_mode, base_currency_code
  INTO v_ae_row
  FROM public.accounting_entities
  WHERE id = v_inv.accounting_entity_id;

  INSERT INTO public.audit_logs (
    accounting_entity_id,
    site_id,
    actor_user_id,
    actor_name,
    actor_role,
    action,
    entity_table,
    entity_id,
    document_number,
    summary,
    request_id
  ) VALUES (
    v_inv.accounting_entity_id,
    NULL,
    v_principal_id,
    COALESCE(NULLIF(trim(p_display_name), ''), v_norm_email),
    v_inv.role_code,
    'invitation.accepted',
    'workspace_invitations',
    v_inv.id,
    NULL,
    format('Invitation accepted for %s with role %s', v_norm_email, v_inv.role_code),
    COALESCE(NULLIF(p_request_id, ''), 'req_invite_accept')
  );

  RETURN jsonb_build_object(
    'outcome', 'ACCEPTED',
    'invitation_id', v_inv.id,
    'workspace_id', v_inv.workspace_id,
    'accounting_entity_id', v_inv.accounting_entity_id,
    'accounting_entity_name', v_ae_row.display_name,
    'entity_profile_mode', v_ae_row.entity_profile_mode,
    'base_currency_code', v_ae_row.base_currency_code,
    'role_code', v_inv.role_code,
    'membership_id', v_ae_membership_id,
    'principal_id', v_principal_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_wave2a_accept_invitation(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_wave2a_accept_invitation(TEXT, TEXT, TEXT, TEXT, TEXT) TO mizan_app, mizan_internal;

-- 5d. Sync workspace_memberships after accounting_entity_memberships role/status change
CREATE OR REPLACE FUNCTION public.fn_wave2a_sync_workspace_membership(
  p_ae_id UUID,
  p_principal_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_ae UUID;
  v_ws_id UUID;
  v_best_active_role TEXT;
  v_has_suspended BOOLEAN := false;
  v_target_role TEXT;
  v_target_status TEXT;
BEGIN
  v_ctx_ae := public.fn_current_ae_id();
  IF v_ctx_ae IS NULL OR v_ctx_ae <> p_ae_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH' USING ERRCODE = '42501';
  END IF;

  SELECT workspace_id INTO v_ws_id
  FROM public.accounting_entities
  WHERE id = p_ae_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ENTITY_NOT_FOUND' USING ERRCODE = '23503';
  END IF;

  SELECT aem.role_code
  INTO v_best_active_role
  FROM public.accounting_entity_memberships aem
  JOIN public.accounting_entities ae ON ae.id = aem.accounting_entity_id
  WHERE ae.workspace_id = v_ws_id
    AND ae.status = 'active'
    AND aem.principal_id = p_principal_id
    AND aem.status = 'active'
  ORDER BY CASE aem.role_code
    WHEN 'owner' THEN 5
    WHEN 'admin' THEN 4
    WHEN 'accountant' THEN 3
    WHEN 'operator' THEN 2
    ELSE 1
  END DESC
  LIMIT 1;

  IF v_best_active_role IS NOT NULL THEN
    v_target_role := v_best_active_role;
    v_target_status := 'active';
  ELSE
    SELECT role_code
    INTO v_target_role
    FROM public.accounting_entity_memberships aem
    JOIN public.accounting_entities ae ON ae.id = aem.accounting_entity_id
    WHERE ae.workspace_id = v_ws_id
      AND aem.principal_id = p_principal_id
    ORDER BY CASE aem.role_code
      WHEN 'owner' THEN 5
      WHEN 'admin' THEN 4
      WHEN 'accountant' THEN 3
      WHEN 'operator' THEN 2
      ELSE 1
    END DESC
    LIMIT 1;

    SELECT EXISTS (
      SELECT 1
      FROM public.accounting_entity_memberships aem
      JOIN public.accounting_entities ae ON ae.id = aem.accounting_entity_id
      WHERE ae.workspace_id = v_ws_id
        AND aem.principal_id = p_principal_id
        AND aem.status = 'suspended'
    ) INTO v_has_suspended;

    v_target_role := COALESCE(v_target_role, 'viewer');
    v_target_status := CASE WHEN v_has_suspended THEN 'suspended' ELSE 'revoked' END;
  END IF;

  INSERT INTO public.workspace_memberships (
    workspace_id,
    principal_id,
    role_code,
    membership_status
  ) VALUES (
    v_ws_id,
    p_principal_id,
    v_target_role,
    v_target_status
  )
  ON CONFLICT (workspace_id, principal_id)
  DO UPDATE SET
    role_code = EXCLUDED.role_code,
    membership_status = EXCLUDED.membership_status,
    updated_at_utc = now();

  RETURN jsonb_build_object(
    'workspace_id', v_ws_id,
    'principal_id', p_principal_id,
    'role_code', v_target_role,
    'membership_status', v_target_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_wave2a_sync_workspace_membership(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_wave2a_sync_workspace_membership(UUID, UUID) TO mizan_app, mizan_internal;

