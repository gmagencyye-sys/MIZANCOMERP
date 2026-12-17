import type { Context, Hono } from "hono";
import type { z } from "zod";
import { assertNoSpoofedAttributionFields, type ServerClock } from "../contracts/attribution.js";
import {
  computeCanonicalRequestHash,
  verifyOptionalClientRequestHash,
} from "../contracts/canonical-hash.js";
import { MizanApiError, type ResponseMeta } from "../contracts/error-catalog.js";
import {
  AcceptInvitationPayloadSchema,
  CreateInvitationPayloadSchema,
  OnboardingBootstrapPayloadSchema,
  UpdateMemberPayloadSchema,
  UpdateProfileModePayloadSchema,
} from "../contracts/onboarding-schemas.js";
import type { MizanOnboardingPersistencePort } from "../db/onboarding-port.js";
import type { MizanPersistencePort } from "../db/persistence-port.js";
import { assertPermission } from "../security/permissions.js";
import {
  authenticateAndResolveContext,
  authenticateVerifiedFirebaseUser,
  type MembershipStore,
  type TokenVerifier,
} from "../security/trusted-context.js";

/**
 * MIZAN ERP — Wave 2A REST Routes:
 *   Self-Registration, 3-Mode Onboarding, Profile Mode Upgrades,
 *   Team Invitations & Entity Member Role Management.
 */

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuidParam(value: string, paramName: string): string {
  if (!UUID_REGEX.test(value)) {
    throw new MizanApiError("VALIDATION_FAILED", `Invalid UUID path parameter '${paramName}'.`, {
      field_errors: [{ path: `param.${paramName}`, code: "INVALID_UUID", message: "Must be a valid UUID." }],
    });
  }
  return value;
}

function requireOnboardingPort(persistence: MizanPersistencePort): MizanOnboardingPersistencePort {
  if (!persistence.onboarding) {
    throw new MizanApiError(
      "DEPENDENCY_UNAVAILABLE",
      "Onboarding & Invitations PostgreSQL persistence port is not enabled on this runtime."
    );
  }
  return persistence.onboarding;
}

function parseStrictBody<T>(
  rawBody: unknown,
  schema: z.ZodType<T>,
  label: string
): T {
  assertNoSpoofedAttributionFields(rawBody);
  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    throw new MizanApiError("VALIDATION_FAILED", `Invalid ${label} request payload.`, {
      field_errors: parsed.error.issues.map((i) => ({
        path: i.path.map(String).join("."),
        code: i.code,
        message: i.message,
      })),
    });
  }
  return parsed.data;
}

export function registerOnboardingRoutes(deps: {
  readonly app: Hono;
  readonly tokenVerifier: TokenVerifier;
  readonly membershipStore: MembershipStore;
  readonly persistence: MizanPersistencePort;
  readonly clock: ServerClock;
  readonly buildMeta: (c: Context) => ResponseMeta;
  readonly requireIdempotencyKeyHeader: (c: Context) => string;
}): void {
  const { app, tokenVerifier, membershipStore, persistence, clock, buildMeta, requireIdempotencyKeyHeader } = deps;

  // 1. Discover caller's workspaces, entities & verified-email pending invitations
  app.get("/api/v1/me/workspaces", async (c) => {
    const meta = buildMeta(c);
    const user = await authenticateVerifiedFirebaseUser({
      authorizationHeader: c.req.header("Authorization"),
      tokenVerifier,
    });
    const port = requireOnboardingPort(persistence);
    const verifiedEmail = user.emailVerified && user.email.trim() ? user.email.trim().toLowerCase() : null;

    const data = await port.getMeWorkspaces({
      firebaseUid: user.firebaseUid,
      verifiedEmail,
    });
    return c.json({ ok: true, data, meta }, 200);
  });

  // 2. Atomic 3-mode Workspace / Accounting Entity onboarding bootstrap
  app.post("/api/v1/onboarding/bootstrap", async (c) => {
    const meta = buildMeta(c);
    const idempotencyKey = requireIdempotencyKeyHeader(c);
    const user = await authenticateVerifiedFirebaseUser({
      authorizationHeader: c.req.header("Authorization"),
      tokenVerifier,
    });

    const rawBody: unknown = await c.req.json();
    const payload = parseStrictBody(rawBody, OnboardingBootstrapPayloadSchema, "onboarding bootstrap");

    const { requestHash } = computeCanonicalRequestHash({
      method: "POST",
      path: "/api/v1/onboarding/bootstrap",
      accountingEntityId: "GLOBAL_ONBOARDING",
      payload: rawBody,
    });
    verifyOptionalClientRequestHash(c.req.header("X-Request-Hash"), requestHash);

    const port = requireOnboardingPort(persistence);
    const emailClean = user.email.trim().toLowerCase();
    const fallbackName = emailClean.includes("@") ? emailClean.split("@")[0]! : "Mizan User";
    const result = await port.bootstrapWorkspaceOrEntity({
      firebaseUid: user.firebaseUid,
      email: emailClean || `${user.firebaseUid}@firebase.local`,
      displayName: payload.display_name ?? fallbackName,
      idempotencyKey,
      requestHash,
      payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // 3. Upgrade or switch Accounting Entity profile mode + additive CoA & posting_maps seeding
  app.patch("/api/v1/entities/:aeId/profile-mode", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      accountingEntityId: aeId,
      tokenVerifier,
      membershipStore,
    });
    assertPermission(ctx.actor.role_code, "entity.settings.manage");

    const rawBody: unknown = await c.req.json();
    const payload = parseStrictBody(rawBody, UpdateProfileModePayloadSchema, "profile mode");

    const port = requireOnboardingPort(persistence);
    const result = await port.updateEntityProfileMode({
      ctx,
      payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // 4. Create Team Invitation (SHA-256 token hash stored; raw token returned once only)
  app.post("/api/v1/entities/:aeId/invitations", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const idempotencyKey = requireIdempotencyKeyHeader(c);

    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      accountingEntityId: aeId,
      tokenVerifier,
      membershipStore,
    });
    assertPermission(ctx.actor.role_code, "entity.members.manage");
    assertPermission(ctx.actor.role_code, "role.assign");

    const rawBody: unknown = await c.req.json();
    const payload = parseStrictBody(rawBody, CreateInvitationPayloadSchema, "create invitation");

    const { requestHash } = computeCanonicalRequestHash({
      method: "POST",
      path: `/api/v1/entities/${aeId}/invitations`,
      accountingEntityId: aeId,
      payload: rawBody,
    });
    verifyOptionalClientRequestHash(c.req.header("X-Request-Hash"), requestHash);

    const port = requireOnboardingPort(persistence);
    const result = await port.createInvitation({
      ctx,
      idempotencyKey,
      requestHash,
      payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // 5. List Entity Invitations (never exposes token_hash or invite_token)
  app.get("/api/v1/entities/:aeId/invitations", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);

    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      accountingEntityId: aeId,
      tokenVerifier,
      membershipStore,
    });
    assertPermission(ctx.actor.role_code, "entity.members.read");

    const port = requireOnboardingPort(persistence);
    const invitations = await port.listInvitations({ ctx });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, invitations }, meta }, 200);
  });

  // 6. Revoke Pending Invitation
  app.post("/api/v1/entities/:aeId/invitations/:invitationId/revoke", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const invitationId = assertUuidParam(c.req.param("invitationId"), "invitationId");
    const meta = buildMeta(c);

    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      accountingEntityId: aeId,
      tokenVerifier,
      membershipStore,
    });
    assertPermission(ctx.actor.role_code, "entity.members.manage");

    const port = requireOnboardingPort(persistence);
    const result = await port.revokeInvitation({
      ctx,
      invitationId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // 7. Accept Team Invitation (strictly requires verified Firebase email matching invited_email)
  app.post("/api/v1/invitations/accept", async (c) => {
    const meta = buildMeta(c);
    const user = await authenticateVerifiedFirebaseUser({
      authorizationHeader: c.req.header("Authorization"),
      tokenVerifier,
    });

    if (!user.emailVerified || !user.email.trim()) {
      throw new MizanApiError(
        "FORBIDDEN",
        "A verified Firebase email address is required to accept team invitations.",
        { required_action: "email_verified" }
      );
    }

    const rawBody: unknown = await c.req.json();
    const payload = parseStrictBody(rawBody, AcceptInvitationPayloadSchema, "accept invitation");

    const verifiedEmail = user.email.trim().toLowerCase();
    const fallbackName = verifiedEmail.includes("@") ? verifiedEmail.split("@")[0]! : "Mizan User";
    const port = requireOnboardingPort(persistence);
    const result = await port.acceptInvitation({
      firebaseUid: user.firebaseUid,
      verifiedEmail,
      displayName: payload.display_name ?? fallbackName,
      payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // 8. List Accounting Entity Members
  app.get("/api/v1/entities/:aeId/members", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);

    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      accountingEntityId: aeId,
      tokenVerifier,
      membershipStore,
    });
    assertPermission(ctx.actor.role_code, "entity.members.read");

    const port = requireOnboardingPort(persistence);
    const members = await port.listMembers({ ctx });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, members }, meta }, 200);
  });

  // 9. Update Entity Member Role / Status (Last-Active-Owner protected + Privilege Escalation Guard)
  app.patch("/api/v1/entities/:aeId/members/:membershipId", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const membershipId = assertUuidParam(c.req.param("membershipId"), "membershipId");
    const meta = buildMeta(c);

    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      accountingEntityId: aeId,
      tokenVerifier,
      membershipStore,
    });
    assertPermission(ctx.actor.role_code, "entity.members.manage");

    const rawBody: unknown = await c.req.json();
    const payload = parseStrictBody(rawBody, UpdateMemberPayloadSchema, "update member");
    if (payload.role_code !== undefined) {
      assertPermission(ctx.actor.role_code, "role.assign");
    }

    const port = requireOnboardingPort(persistence);
    const result = await port.updateMember({
      ctx,
      membershipId,
      payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });
}
