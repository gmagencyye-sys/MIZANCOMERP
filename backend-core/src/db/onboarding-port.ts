import type { ResponseMeta } from "../contracts/error-catalog.js";
import { MizanApiError } from "../contracts/error-catalog.js";
import type {
  AcceptInvitationPayload,
  CreateInvitationPayload,
  OnboardingBootstrapPayload,
  UpdateMemberPayload,
  UpdateProfileModePayload,
} from "../contracts/onboarding-schemas.js";
import { getRolePermissions, type RoleCode } from "../security/permissions.js";
import type { TrustedRequestContext } from "../security/trusted-context.js";
import type { CommandExecutionResult } from "./persistence-port.js";

/**
 * MIZAN ERP — Wave 2A Onboarding, Profile Modes & Team Invitations Persistence Port
 */

export interface MeWorkspacesResult {
  readonly requires_onboarding: boolean;
  readonly principal: Record<string, unknown> | null;
  readonly workspaces: readonly Record<string, unknown>[];
  readonly pending_invitations: readonly Record<string, unknown>[];
}

export interface MizanOnboardingPersistencePort {
  getMeWorkspaces(params: {
    readonly firebaseUid: string;
    readonly verifiedEmail: string | null;
  }): Promise<MeWorkspacesResult>;

  bootstrapWorkspaceOrEntity(params: {
    readonly firebaseUid: string;
    readonly email: string;
    readonly displayName: string;
    readonly idempotencyKey: string;
    readonly requestHash: string;
    readonly payload: OnboardingBootstrapPayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;

  updateEntityProfileMode(params: {
    readonly ctx: TrustedRequestContext;
    readonly payload: UpdateProfileModePayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;

  createInvitation(params: {
    readonly ctx: TrustedRequestContext;
    readonly idempotencyKey: string;
    readonly requestHash: string;
    readonly payload: CreateInvitationPayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;

  listInvitations(params: {
    readonly ctx: TrustedRequestContext;
  }): Promise<readonly Record<string, unknown>[]>;

  revokeInvitation(params: {
    readonly ctx: TrustedRequestContext;
    readonly invitationId: string;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;

  acceptInvitation(params: {
    readonly firebaseUid: string;
    readonly verifiedEmail: string;
    readonly displayName: string;
    readonly payload: AcceptInvitationPayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;

  listMembers(params: {
    readonly ctx: TrustedRequestContext;
  }): Promise<readonly Record<string, unknown>[]>;

  updateMember(params: {
    readonly ctx: TrustedRequestContext;
    readonly membershipId: string;
    readonly payload: UpdateMemberPayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;
}

/**
 * Privilege escalation guard:
 * An actor may NEVER assign or modify a target role containing ANY permission
 * that the actor's own role does not possess (evaluated strictly against
 * the authoritative 187-permission catalog).
 */
export function assertCanAssignOrManageRole(actorRole: RoleCode, targetRole: RoleCode): void {
  const actorPerms = new Set(getRolePermissions(actorRole));
  const targetPerms = getRolePermissions(targetRole);
  const escalated = targetPerms.filter((perm) => !actorPerms.has(perm));
  if (escalated.length > 0) {
    throw new MizanApiError(
      "FORBIDDEN",
      `Role '${actorRole}' cannot assign or manage higher-privilege role '${targetRole}'.`,
      {
        required_action: "role.assign",
        actor_role: actorRole,
        target_role: targetRole,
      }
    );
  }
}
