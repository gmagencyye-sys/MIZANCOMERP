-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0007: Private Media Assets, User Avatars & Entity Logos
-- Aligned with ADR-023, CON-01, CON-06, CON-09 & Owner Decision OD-2026-12-13-04
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.media_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_type TEXT NOT NULL CHECK (scope_type IN ('user_avatar', 'entity_logo', 'legal_entity_logo', 'site_logo')),
  accounting_entity_id UUID NULL REFERENCES public.accounting_entities(id),
  owner_principal_id UUID NOT NULL REFERENCES public.principals(id),
  storage_key TEXT NOT NULL UNIQUE CHECK (
    char_length(storage_key) BETWEEN 8 AND 512
    AND storage_key NOT LIKE '%..%'
    AND storage_key LIKE 'private/%'
  ),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  sha256_hex TEXT NOT NULL CHECK (char_length(sha256_hex) = 64),
  width_px INTEGER NULL CHECK (width_px IS NULL OR (width_px > 0 AND width_px <= 8192)),
  height_px INTEGER NULL CHECK (height_px IS NULL OR (height_px > 0 AND height_px <= 8192)),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  created_by_name TEXT NOT NULL,
  created_by_role TEXT NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by_user_id UUID NOT NULL REFERENCES public.principals(id),
  updated_by_name TEXT NOT NULL,
  updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (scope_type = 'user_avatar' AND accounting_entity_id IS NULL)
    OR (scope_type <> 'user_avatar' AND accounting_entity_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_media_assets_entity_scope
  ON public.media_assets (accounting_entity_id, scope_type, is_active);

CREATE INDEX IF NOT EXISTS idx_media_assets_owner_scope
  ON public.media_assets (owner_principal_id, scope_type, is_active);

-- Link columns on principals, accounting_entities, legal_entities, and sites
ALTER TABLE public.principals
  ADD COLUMN IF NOT EXISTS avatar_asset_id UUID NULL REFERENCES public.media_assets(id);

ALTER TABLE public.accounting_entities
  ADD COLUMN IF NOT EXISTS logo_asset_id UUID NULL REFERENCES public.media_assets(id);

ALTER TABLE public.legal_entities
  ADD COLUMN IF NOT EXISTS logo_asset_id UUID NULL REFERENCES public.media_assets(id);

ALTER TABLE public.sites
  ADD COLUMN IF NOT EXISTS logo_asset_id UUID NULL REFERENCES public.media_assets(id);

-- Strict Tenant & Self-Profile Isolation via ENABLE + FORCE ROW LEVEL SECURITY (CON-09)
ALTER TABLE public.media_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_assets FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_rls_media_assets ON public.media_assets;
CREATE POLICY p_rls_media_assets ON public.media_assets
  USING (
    (
      scope_type = 'user_avatar'
      AND owner_principal_id = NULLIF(current_setting('app.principal_id', true), '')::UUID
    )
    OR (
      scope_type <> 'user_avatar'
      AND accounting_entity_id = public.fn_current_ae_id()
    )
  )
  WITH CHECK (
    (
      scope_type = 'user_avatar'
      AND owner_principal_id = NULLIF(current_setting('app.principal_id', true), '')::UUID
    )
    OR (
      scope_type <> 'user_avatar'
      AND accounting_entity_id = public.fn_current_ae_id()
    )
  );

-- Least-privilege grants to mizan_app (NO TRUNCATE, NO DELETE on media_assets)
REVOKE ALL ON TABLE public.media_assets FROM PUBLIC;
REVOKE TRUNCATE ON TABLE public.media_assets FROM PUBLIC, mizan_app, mizan_internal;
GRANT SELECT, INSERT, UPDATE ON TABLE public.media_assets TO mizan_app;

GRANT UPDATE (avatar_asset_id, updated_at_utc) ON TABLE public.principals TO mizan_app;
GRANT UPDATE (logo_asset_id, updated_at_utc) ON TABLE public.accounting_entities TO mizan_app;
GRANT UPDATE (logo_asset_id, updated_at_utc) ON TABLE public.legal_entities TO mizan_app;
GRANT UPDATE (logo_asset_id, updated_at_utc) ON TABLE public.sites TO mizan_app;
