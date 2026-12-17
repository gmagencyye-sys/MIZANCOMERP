import type { ActorSnapshot, EntityIdentitySnapshot } from "../contracts/attribution.js";
import { MizanApiError } from "../contracts/error-catalog.js";
import type { RoleCode } from "./permissions.js";

/**
 * MIZAN ERP — Trusted Server Identity & Live Membership Resolution Seam
 *
 * - Extracts authenticated user identity strictly from verified server bearer tokens
 *   (Firebase Admin SDK `verifyIdToken(token, checkRevoked=true)` in production).
 * - Rejects anonymous Firebase sessions (`sign_in_provider === 'anonymous'`) fail-closed.
 * - Resolves live active membership & entity metadata strictly from DB (never trusts client headers/body).
 */

export interface VerifiedTokenClaims {
  readonly firebaseUid: string;
  readonly email: string;
  readonly emailVerified?: boolean;
  readonly signInProvider: string;
  readonly revoked?: boolean;
}

export interface TokenVerifier {
  verifyBearerToken(token: string): Promise<VerifiedTokenClaims>;
}

export interface LiveMembershipRecord {
  readonly principalId: string;
  readonly username: string;
  readonly displayName: string;
  readonly accountingEntityId: string;
  readonly workspaceId: string;
  readonly roleCode: RoleCode;
  readonly isActive: boolean;
  readonly entitySnapshot: EntityIdentitySnapshot;
}

export interface ActivePrincipalRecord {
  readonly principalId: string;
  readonly username: string;
  readonly displayName: string;
  readonly isActive: boolean;
}

export interface MembershipStore {
  resolveLiveMembership(
    firebaseUid: string,
    accountingEntityId: string,
    siteId?: string
  ): Promise<LiveMembershipRecord | null>;
  resolveActivePrincipal?(firebaseUid: string): Promise<ActivePrincipalRecord | null>;
}

export interface TrustedRequestContext {
  readonly actor: ActorSnapshot;
  readonly workspaceId: string;
  readonly entity: EntityIdentitySnapshot;
  readonly firebaseUid: string;
}

export interface AuthenticatedPrincipalContext {
  readonly principalId: string;
  readonly username: string;
  readonly displayName: string;
  readonly firebaseUid: string;
}

export interface VerifiedFirebaseUser {
  readonly firebaseUid: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly signInProvider: string;
}

async function verifyNonAnonymousBearerToken(
  authorizationHeader: string | undefined,
  tokenVerifier: TokenVerifier
): Promise<VerifiedTokenClaims> {
  const header = authorizationHeader?.trim() ?? "";
  if (!header.startsWith("Bearer ")) {
    throw new MizanApiError("UNAUTHENTICATED", "Missing or malformed Authorization Bearer token.", {
      reason: "MISSING_BEARER_TOKEN",
    });
  }
  const token = header.slice("Bearer ".length).trim();
  if (token.length < 10) {
    throw new MizanApiError("UNAUTHENTICATED", "Empty or invalid bearer token.", {
      reason: "INVALID_TOKEN",
    });
  }

  let claims: VerifiedTokenClaims;
  try {
    claims = await tokenVerifier.verifyBearerToken(token);
  } catch (err) {
    if (err instanceof MizanApiError) throw err;
    throw new MizanApiError("UNAUTHENTICATED", "Token verification failed.", {
      reason: "TOKEN_VERIFICATION_FAILED",
    });
  }

  if (claims.revoked) {
    throw new MizanApiError("UNAUTHENTICATED", "User session token has been revoked.", {
      reason: "TOKEN_REVOKED",
    });
  }

  if (claims.signInProvider.toLowerCase() === "anonymous") {
    throw new MizanApiError(
      "UNAUTHENTICATED",
      "Anonymous authentication is strictly prohibited in MIZAN ERP.",
      { reason: "ANONYMOUS_AUTH_FORBIDDEN" }
    );
  }

  return claims;
}

export async function authenticateVerifiedFirebaseUser(params: {
  readonly authorizationHeader: string | undefined;
  readonly tokenVerifier: TokenVerifier;
}): Promise<VerifiedFirebaseUser> {
  const claims = await verifyNonAnonymousBearerToken(params.authorizationHeader, params.tokenVerifier);
  return {
    firebaseUid: claims.firebaseUid,
    email: claims.email,
    emailVerified: claims.emailVerified === true,
    signInProvider: claims.signInProvider,
  };
}

export async function authenticateActivePrincipal(params: {
  readonly authorizationHeader: string | undefined;
  readonly tokenVerifier: TokenVerifier;
  readonly membershipStore: MembershipStore;
}): Promise<AuthenticatedPrincipalContext> {
  const claims = await verifyNonAnonymousBearerToken(params.authorizationHeader, params.tokenVerifier);
  if (!params.membershipStore.resolveActivePrincipal) {
    throw new MizanApiError("FORBIDDEN", "Principal resolution is not enabled on this membership store.");
  }
  const principal = await params.membershipStore.resolveActivePrincipal(claims.firebaseUid);
  if (!principal) {
    throw new MizanApiError("UNAUTHENTICATED", "Authenticated principal not found.", {
      reason: "PRINCIPAL_NOT_FOUND",
    });
  }
  if (!principal.isActive) {
    throw new MizanApiError("FORBIDDEN", "User principal is suspended or revoked.", {
      required_action: "profile.avatar.write",
    });
  }
  return {
    principalId: principal.principalId,
    username: principal.username,
    displayName: principal.displayName,
    firebaseUid: claims.firebaseUid,
  };
}

export async function authenticateAndResolveContext(params: {
  readonly authorizationHeader: string | undefined;
  readonly accountingEntityId: string;
  readonly siteId?: string;
  readonly tokenVerifier: TokenVerifier;
  readonly membershipStore: MembershipStore;
}): Promise<TrustedRequestContext> {
  const claims = await verifyNonAnonymousBearerToken(params.authorizationHeader, params.tokenVerifier);

  const membership = await params.membershipStore.resolveLiveMembership(
    claims.firebaseUid,
    params.accountingEntityId,
    params.siteId
  );

  if (!membership) {
    throw new MizanApiError(
      "NOT_FOUND_OR_FORBIDDEN",
      "Accounting entity not found or actor does not hold active membership.",
      { resource_type: "accounting_entity" }
    );
  }

  if (!membership.isActive) {
    throw new MizanApiError("FORBIDDEN", "Actor membership is suspended or inactive.", {
      required_action: "active_membership",
    });
  }

  return {
    firebaseUid: claims.firebaseUid,
    workspaceId: membership.workspaceId,
    entity: membership.entitySnapshot,
    actor: {
      user_id: membership.principalId,
      username: membership.username,
      display_name: membership.displayName,
      role_code: membership.roleCode,
    },
  };
}
