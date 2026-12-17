-- =============================================================================
-- MIZAN ERP — Forward-Only Migration 0018:
--   Wave 2A.1: Legacy Placeholder Invitation Cleanup & Strict Elevated-RPC
--              Least-Privilege Execution Grants
--
-- Strictly Additive & Idempotent over 0001..0017 (0001..0017 remain 100% immutable).
-- ZERO floating-point SQL types.
-- Preserves all historical invitation rows while ensuring legacy 0008->0017
-- placeholder records can never remain PENDING or be accepted.
-- =============================================================================

-- 1. Expire any still-PENDING legacy workspace_invitations rows carrying 0017's
--    deterministic md5(...)||md5(...) placeholder token_hash (preserve full audit history).
UPDATE public.workspace_invitations
SET
  status = 'EXPIRED',
  expires_at = LEAST(expires_at, now() - interval '1 second')
WHERE status = 'PENDING'
  AND (
    token_hash = md5(id::text || ':legacy:' || created_at::text) || md5(accounting_entity_id::text || ':' || id::text)
    OR right(token_hash, 32) = md5(accounting_entity_id::text || ':' || id::text)
  );

-- 2. Restrict EXECUTE on all four Wave 2A definer-mode functions strictly to mizan_app.
--    `mizan_internal` has no runtime callers for Wave 2A onboarding/invitation RPCs.
REVOKE ALL ON FUNCTION public.fn_wave2a_upsert_principal(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.fn_wave2a_upsert_principal(TEXT, TEXT, TEXT, TEXT) FROM mizan_internal;
GRANT EXECUTE ON FUNCTION public.fn_wave2a_upsert_principal(TEXT, TEXT, TEXT, TEXT) TO mizan_app;

REVOKE ALL ON FUNCTION public.fn_wave2a_list_user_workspaces_and_invites(TEXT, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.fn_wave2a_list_user_workspaces_and_invites(TEXT, TEXT) FROM mizan_internal;
GRANT EXECUTE ON FUNCTION public.fn_wave2a_list_user_workspaces_and_invites(TEXT, TEXT) TO mizan_app;

REVOKE ALL ON FUNCTION public.fn_wave2a_accept_invitation(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.fn_wave2a_accept_invitation(TEXT, TEXT, TEXT, TEXT, TEXT) FROM mizan_internal;
GRANT EXECUTE ON FUNCTION public.fn_wave2a_accept_invitation(TEXT, TEXT, TEXT, TEXT, TEXT) TO mizan_app;

REVOKE ALL ON FUNCTION public.fn_wave2a_sync_workspace_membership(UUID, UUID) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.fn_wave2a_sync_workspace_membership(UUID, UUID) FROM mizan_internal;
GRANT EXECUTE ON FUNCTION public.fn_wave2a_sync_workspace_membership(UUID, UUID) TO mizan_app;
