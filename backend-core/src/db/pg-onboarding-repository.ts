import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getProfileModePreset, type EntityProfileMode } from "../accounting/coa-templates.js";
import { resolveIso4217Currency } from "../accounting/iso-currencies.js";
import { assertIdempotencyHashMatches, REQUEST_HASH_VERSION } from "../contracts/canonical-hash.js";
import { attachInternalErrorDiagnostic, MizanApiError } from "../contracts/error-catalog.js";
import type { RoleCode } from "../security/permissions.js";
import { assertPermission } from "../security/permissions.js";
import {
  assertCanAssignOrManageRole,
  type MizanOnboardingPersistencePort,
} from "./onboarding-port.js";
import {
  assertIdempotencyActorMatches,
  extractActorPrincipalIdFromBody,
} from "./persistence-port.js";
import { withTenantAppTransaction, type PgSessionRunner } from "./pg-repository.js";

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function digestJson(body: Record<string, unknown>): string {
  return sha256Hex(JSON.stringify(body));
}

function normalizeIsoDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const str = String(value ?? "");
  return str.length >= 10 ? str.slice(0, 10) : str;
}

function normalizeIsoTs(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const str = String(value ?? "");
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function mapOnboardingPgError(err: unknown): never {
  if (err instanceof MizanApiError) throw err;

  const throwSanitized = (apiErr: MizanApiError): never => {
    throw attachInternalErrorDiagnostic(apiErr, err);
  };

  const pgErr = err as { code?: string; message?: string; constraint?: string };
  const msg = pgErr?.message ?? "";
  const code = pgErr?.code ?? "";
  const constraint = pgErr?.constraint ?? "";

  if (msg.includes("LAST_ACTIVE_OWNER_REQUIRED")) {
    throwSanitized(
      new MizanApiError(
        "CONFLICT",
        "Cannot demote, suspend, or revoke the last active owner of this accounting entity.",
        { conflict_reason: "LAST_ACTIVE_OWNER_PROTECTED" }
      )
    );
  }
  if (constraint === "uq_workspace_invitations_pending_email" || msg.includes("uq_workspace_invitations_pending_email")) {
    throwSanitized(
      new MizanApiError(
        "CONFLICT",
        "A pending invitation already exists for this email in the accounting entity.",
        { conflict_reason: "DUPLICATE_PENDING_INVITATION" }
      )
    );
  }
  if (msg.includes("PRINCIPAL_SUSPENDED_OR_REVOKED")) {
    throwSanitized(
      new MizanApiError("FORBIDDEN", "Principal account is suspended or revoked.", {
        required_action: "active_principal",
      })
    );
  }
  if (
    msg.includes("UNAUTHORIZED_FIREBASE_CONTEXT") ||
    msg.includes("UNVERIFIED_EMAIL_CONTEXT") ||
    msg.includes("TENANT_CONTEXT_MISMATCH") ||
    code === "42501"
  ) {
    throwSanitized(new MizanApiError("FORBIDDEN", "Operation denied by server security policy."));
  }
  if (code === "23505") {
    throwSanitized(
      new MizanApiError("CONFLICT", "Conflicting duplicate record.", {
        conflict_reason: "UNIQUE_VIOLATION",
      })
    );
  }
  if (code === "23514" || code === "23503") {
    throwSanitized(new MizanApiError("VALIDATION_FAILED", "Request violates database integrity rules."));
  }
  throw err;
}

function buildInitialMonthlyPeriods(year: number): Array<{ code: string; name: string; startDate: string; endDate: string }> {
  const periods: Array<{ code: string; name: string; startDate: string; endDate: string }> = [];
  for (let month = 1; month <= 12; month++) {
    const mm = String(month).padStart(2, "0");
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const ddEnd = String(lastDay).padStart(2, "0");
    const code = `${year}-${mm}`;
    periods.push({
      code,
      name: `${year}-${mm}`,
      startDate: `${year}-${mm}-01`,
      endDate: `${year}-${mm}-${ddEnd}`,
    });
  }
  return periods;
}

export function createPgOnboardingPersistencePort(runner: PgSessionRunner): MizanOnboardingPersistencePort {
  return {
    async getMeWorkspaces({ firebaseUid, verifiedEmail }) {
      try {
        return await runner.withTransaction(async (tx) => {
          await tx.query("SET LOCAL ROLE mizan_app");
          await tx.query("SELECT set_config('app.firebase_uid', $1, true)", [firebaseUid]);
          if (verifiedEmail) {
            await tx.query("SELECT set_config('app.verified_email', $1, true)", [verifiedEmail]);
          }

          const res = await tx.query<{
            payload: {
              principal: Record<string, unknown> | null;
              workspaces: Record<string, unknown>[];
              pending_invitations: Record<string, unknown>[];
            };
          }>("SELECT public.fn_wave2a_list_user_workspaces_and_invites($1, $2) AS payload", [
            firebaseUid,
            verifiedEmail,
          ]);

          const row = res.rows[0]?.payload;
          const workspaces = Array.isArray(row?.workspaces) ? row.workspaces : [];
          const pendingInvitations = Array.isArray(row?.pending_invitations) ? row.pending_invitations : [];

          return {
            requires_onboarding: workspaces.length === 0,
            principal: row?.principal ?? null,
            workspaces,
            pending_invitations: pendingInvitations,
          };
        });
      } catch (err) {
        mapOnboardingPgError(err);
      }
    },

    async bootstrapWorkspaceOrEntity({
      firebaseUid,
      email,
      displayName,
      idempotencyKey,
      requestHash,
      payload,
      nowUtcIso,
      meta,
    }) {
      const currencySpec = resolveIso4217Currency(payload.base_currency_code);
      if (!currencySpec) {
        throw new MizanApiError(
          "VALIDATION_FAILED",
          `Unsupported or unrecognized base_currency_code '${payload.base_currency_code}' in MIZAN's supported ISO-4217 currency catalog.`,
          {
            field_errors: [
              {
                path: "base_currency_code",
                code: "UNSUPPORTED_ISO_CURRENCY",
                message: "Must be one of MIZAN's supported ISO-4217 currency codes with verified minor unit scale.",
              },
            ],
          }
        );
      }

      if (payload.country_code && !payload.legal_name) {
        throw new MizanApiError(
          "VALIDATION_FAILED",
          "country_code cannot be supplied without legal_name.",
          {
            field_errors: [
              {
                path: "legal_name",
                code: "LEGAL_NAME_REQUIRED_WITH_COUNTRY",
                message: "Provide legal_name when specifying country_code.",
              },
            ],
          }
        );
      }

      if (payload.tax_number && !payload.legal_name) {
        throw new MizanApiError(
          "VALIDATION_FAILED",
          "tax_number cannot be supplied without legal_name.",
          {
            field_errors: [
              {
                path: "legal_name",
                code: "LEGAL_NAME_REQUIRED_WITH_TAX_NUMBER",
                message: "Provide legal_name when specifying tax_number.",
              },
            ],
          }
        );
      }

      const hasCustomStart = payload.fiscal_period_start_date !== undefined;
      const hasCustomEnd = payload.fiscal_period_end_date !== undefined;
      if (hasCustomStart !== hasCustomEnd) {
        throw new MizanApiError(
          "VALIDATION_FAILED",
          "Both fiscal_period_start_date and fiscal_period_end_date must be provided together."
        );
      }
      if (
        payload.fiscal_period_start_date &&
        payload.fiscal_period_end_date &&
        payload.fiscal_period_start_date > payload.fiscal_period_end_date
      ) {
        throw new MizanApiError(
          "VALIDATION_FAILED",
          "fiscal_period_start_date cannot be after fiscal_period_end_date."
        );
      }

      try {
        return await runner.withTransaction(async (tx) => {
          await tx.query("SET LOCAL ROLE mizan_app");
          await tx.query("SELECT set_config('app.firebase_uid', $1, true)", [firebaseUid]);
          await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
            `onboarding:${firebaseUid}:${idempotencyKey}`,
          ]);

          const existingIdem = await tx.query<{
            request_hash: string;
            request_hash_version: number;
            response_body: Record<string, unknown>;
          }>(
            `SELECT request_hash, request_hash_version, response_body
             FROM public.onboarding_idempotency_records
             WHERE firebase_uid = $1 AND idempotency_key = $2
             LIMIT 1`,
            [firebaseUid, idempotencyKey]
          );

          if (existingIdem.rows[0]) {
            const rec = existingIdem.rows[0];
            assertIdempotencyHashMatches({
              storedHash: rec.request_hash,
              incomingHash: requestHash,
              requestHashVersion: rec.request_hash_version,
            });
            const storedData =
              rec.response_body["data"] && typeof rec.response_body["data"] === "object"
                ? (rec.response_body["data"] as Record<string, unknown>)
                : {};
            return {
              statusCode: 200,
              body: {
                ...rec.response_body,
                data: {
                  ...storedData,
                  replayed: true,
                },
                meta,
              },
            };
          }

          const resolvedDisplayName = payload.display_name ?? displayName;
          const principalRes = await tx.query<{ principal_id: string }>(
            "SELECT public.fn_wave2a_upsert_principal($1, $2, $3, $4) AS principal_id",
            [firebaseUid, email, resolvedDisplayName, payload.entity_timezone]
          );
          const principalId = principalRes.rows[0]!.principal_id;
          await tx.query("SELECT set_config('app.principal_id', $1, true)", [principalId]);

          const principalInfoRes = await tx.query<{ display_name: string }>(
            "SELECT display_name FROM public.principals WHERE id = $1 LIMIT 1",
            [principalId]
          );
          const actorName = principalInfoRes.rows[0]?.display_name ?? (resolvedDisplayName || email);

          const preset = getProfileModePreset(payload.entity_profile_mode);

          let workspaceId: string;
          let workspaceName: string;
          let workspaceType: string;
          let createdNewWorkspace = false;

          if (payload.workspace_id) {
            // Defense-in-depth: query BEFORE setting app.workspace_id so RLS verifies active principal membership
            const wsRes = await tx.query<{
              id: string;
              display_name: string;
              workspace_type: string;
              status: string;
              role_code: RoleCode;
              membership_status: string;
            }>(
              `SELECT w.id, w.display_name, w.workspace_type, w.status, wm.role_code, wm.membership_status
               FROM public.workspaces w
               JOIN public.workspace_memberships wm
                 ON wm.workspace_id = w.id
                AND wm.principal_id = $2
               WHERE w.id = $1
                 AND w.status = 'active'
                 AND wm.membership_status = 'active'
               LIMIT 1`,
              [payload.workspace_id, principalId]
            );

            const ws = wsRes.rows[0];
            if (!ws) {
              throw new MizanApiError(
                "NOT_FOUND_OR_FORBIDDEN",
                "Workspace not found or caller is not an active workspace member.",
                { resource_type: "workspace" }
              );
            }
            assertPermission(ws.role_code, "entity.create");

            workspaceId = ws.id;
            workspaceName = ws.display_name;
            workspaceType = ws.workspace_type;
            await tx.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]);
          } else {
            workspaceId = randomUUID();
            workspaceName = payload.workspace_name ?? payload.entity_name;
            workspaceType = preset.workspaceType;
            createdNewWorkspace = true;

            await tx.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]);

            await tx.query(
              `INSERT INTO public.workspaces (
                 id, workspace_type, display_name, status, version,
                 created_by_user_id, created_by_name,
                 updated_by_user_id, updated_by_name
               ) VALUES ($1, $2, $3, 'active', 1, $4, $5, $4, $5)`,
              [workspaceId, workspaceType, workspaceName, principalId, actorName]
            );

            await tx.query(
              `INSERT INTO public.workspace_memberships (
                 workspace_id, principal_id, role_code, membership_status
               ) VALUES ($1, $2, 'owner', 'active')`,
              [workspaceId, principalId]
            );
          }

          const aeId = randomUUID();
          await tx.query("SELECT set_config('app.accounting_entity_id', $1, true)", [aeId]);

          await tx.query(
            `INSERT INTO public.accounting_entities (
               id, workspace_id, entity_type, entity_profile_mode, feature_flags,
               display_name, status, setup_state, base_currency_code, entity_timezone,
               created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
             ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'active', 'configured', $7, $8, $9, $10, $9, $10)`,
            [
              aeId,
              workspaceId,
              preset.entityType,
              preset.mode,
              JSON.stringify(preset.featureFlags),
              payload.entity_name,
              currencySpec.code,
              payload.entity_timezone,
              principalId,
              actorName,
            ]
          );

          let legalEntityId: string | null = null;
          if (payload.legal_name) {
            legalEntityId = randomUUID();
            await tx.query(
              `INSERT INTO public.legal_entities (
                 id, workspace_id, legal_name, registration_number, tax_registration_number, country_code
               ) VALUES ($1, $2, $3, NULL, $4, $5)`,
              [legalEntityId, workspaceId, payload.legal_name, payload.tax_number ?? null, payload.country_code ?? null]
            );

            await tx.query(
              `INSERT INTO public.accounting_entity_legal_entity_links (
                 accounting_entity_id, legal_entity_id
               ) VALUES ($1, $2)`,
              [aeId, legalEntityId]
            );
          }

          const siteId = randomUUID();
          await tx.query(
            `INSERT INTO public.sites (
               id, accounting_entity_id, code, display_name, is_main, is_active
             ) VALUES ($1, $2, 'HQ', $3, true, true)`,
            [siteId, aeId, payload.entity_name]
          );

          await tx.query(
            `INSERT INTO public.accounting_entity_memberships (
               accounting_entity_id, principal_id, role_code, status
             ) VALUES ($1, $2, 'owner', 'active')`,
            [aeId, principalId]
          );

          await tx.query(
            `INSERT INTO public.currencies (
               accounting_entity_id, code, name, symbol, minor_unit_scale, display_scale, is_base
             ) VALUES ($1, $2, $3, $4, $5, $5, true)`,
            [aeId, currencySpec.code, currencySpec.name, currencySpec.symbol, currencySpec.minorUnitScale]
          );

          let coaInsertedCount = 0;
          let postingMapsCount = 0;
          for (const acct of preset.accounts) {
            const insRes = await tx.query<{ id: string }>(
              `INSERT INTO public.ledger_accounts (
                 accounting_entity_id, code, name, account_class, normal_side,
                 currency_code, is_postable, is_fx_position, is_active
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
               ON CONFLICT (accounting_entity_id, code) DO NOTHING
               RETURNING id`,
              [
                aeId,
                acct.code,
                acct.name,
                acct.accountClass,
                acct.normalSide,
                currencySpec.code,
                acct.isPostable,
                acct.isFxPosition === true,
              ]
            );

            let accountId = insRes.rows[0]?.id;
            if (accountId) {
              coaInsertedCount += 1;
            } else {
              const existingAcc = await tx.query<{ id: string }>(
                `SELECT id FROM public.ledger_accounts
                 WHERE accounting_entity_id = $1 AND code = $2
                 LIMIT 1`,
                [aeId, acct.code]
              );
              accountId = existingAcc.rows[0]?.id;
            }

            if (accountId && acct.postingMapKeys) {
              for (const mappingKey of acct.postingMapKeys) {
                const pmRes = await tx.query<{ id: string }>(
                  `INSERT INTO public.posting_maps (
                     accounting_entity_id, mapping_key, account_id, is_active, updated_by_user_id
                   ) VALUES ($1, $2, $3, true, $4)
                   ON CONFLICT (accounting_entity_id, mapping_key) DO NOTHING
                   RETURNING id`,
                  [aeId, mappingKey, accountId, principalId]
                );
                if (pmRes.rows[0]) {
                  postingMapsCount += 1;
                }
              }
            }
          }

          const year = Number(nowUtcIso.slice(0, 4)) || new Date().getUTCFullYear();
          const periodsToCreate =
            payload.fiscal_period_start_date && payload.fiscal_period_end_date
              ? [
                  {
                    code: payload.fiscal_year_code ?? payload.fiscal_period_start_date.slice(0, 7),
                    name: payload.fiscal_year_code ?? payload.fiscal_period_start_date.slice(0, 7),
                    startDate: payload.fiscal_period_start_date,
                    endDate: payload.fiscal_period_end_date,
                  },
                ]
              : buildInitialMonthlyPeriods(year);

          for (const p of periodsToCreate) {
            await tx.query(
              `INSERT INTO public.fiscal_periods (
                 accounting_entity_id, code, name, start_date, end_date, status
               ) VALUES ($1, $2, $3, $4::date, $5::date, 'open')`,
              [aeId, p.code, p.name, p.startDate, p.endDate]
            );
          }

          await tx.query(
            `SELECT public.fn_append_audit_log($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              aeId,
              siteId,
              principalId,
              actorName,
              "owner",
              "onboarding.bootstrap",
              "accounting_entities",
              aeId,
              null,
              `Bootstrapped ${preset.mode} accounting entity '${payload.entity_name}' (${currencySpec.code})`,
              meta.request_id,
            ]
          );

          const responseBody: Record<string, unknown> = {
            ok: true,
            data: {
              principal_id: principalId,
              workspace: {
                id: workspaceId,
                display_name: workspaceName,
                workspace_type: workspaceType,
                created_new: createdNewWorkspace,
              },
              accounting_entity: {
                id: aeId,
                workspace_id: workspaceId,
                entity_name: payload.entity_name,
                display_name: payload.entity_name,
                entity_type: preset.entityType,
                entity_profile_mode: preset.mode,
                feature_flags: preset.featureFlags,
                setup_state: "configured",
                base_currency_code: currencySpec.code,
                base_currency_minor_unit_scale: currencySpec.minorUnitScale,
                entity_timezone: payload.entity_timezone,
              },
              legal_entity_id: legalEntityId,
              tax_number: legalEntityId ? (payload.tax_number ?? null) : null,
              main_site_id: siteId,
              coa_accounts_created: coaInsertedCount,
              posting_maps_created: postingMapsCount,
              fiscal_periods_created: periodsToCreate.length,
              role_code: "owner",
              replayed: false,
            },
            meta,
          };

          await tx.query(
            `INSERT INTO public.onboarding_idempotency_records (
               firebase_uid, idempotency_key, request_hash, request_hash_version, response_status, response_body
             ) VALUES ($1, $2, $3, $4, 201, $5::jsonb)`,
            [firebaseUid, idempotencyKey, requestHash, REQUEST_HASH_VERSION, JSON.stringify(responseBody)]
          );

          return { statusCode: 201, body: responseBody };
        });
      } catch (err) {
        mapOnboardingPgError(err);
      }
    },

    async updateEntityProfileMode({ ctx, payload, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      const preset = getProfileModePreset(payload.entity_profile_mode as EntityProfileMode);

      try {
        return await withTenantAppTransaction(
          runner,
          aeId,
          async (tx) => {
            const aeRes = await tx.query<{
              id: string;
              base_currency_code: string | null;
              entity_profile_mode: EntityProfileMode;
              version: string | number;
            }>(
              `SELECT id, base_currency_code, entity_profile_mode, version
               FROM public.accounting_entities
               WHERE id = $1
               FOR UPDATE`,
              [aeId]
            );
            const ae = aeRes.rows[0];
            if (!ae) {
              throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Accounting entity not found.", {
                resource_type: "accounting_entity",
              });
            }
            if (!ae.base_currency_code) {
              throw new MizanApiError("CONFLICT", "Accounting entity base currency is unset.", {
                conflict_reason: "BASE_CURRENCY_UNSET",
              });
            }

            const updRes = await tx.query<{
              id: string;
              entity_type: string;
              entity_profile_mode: EntityProfileMode;
              feature_flags: Record<string, unknown>;
              version: string | number;
            }>(
              `UPDATE public.accounting_entities
               SET entity_profile_mode = $2,
                   entity_type = $3,
                   feature_flags = $4::jsonb,
                   version = version + 1,
                   updated_by_user_id = $5,
                   updated_by_name = $6,
                   updated_at_utc = now()
               WHERE id = $1
               RETURNING id, entity_type, entity_profile_mode, feature_flags, version`,
              [
                aeId,
                preset.mode,
                preset.entityType,
                JSON.stringify(preset.featureFlags),
                ctx.actor.user_id,
                ctx.actor.display_name,
              ]
            );

            let coaAddedCount = 0;
            let postingMapsAddedCount = 0;

            for (const acct of preset.accounts) {
              const insRes = await tx.query<{ id: string }>(
                `INSERT INTO public.ledger_accounts (
                   accounting_entity_id, code, name, account_class, normal_side,
                   currency_code, is_postable, is_fx_position, is_active
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
                 ON CONFLICT (accounting_entity_id, code) DO NOTHING
                 RETURNING id`,
                [
                  aeId,
                  acct.code,
                  acct.name,
                  acct.accountClass,
                  acct.normalSide,
                  ae.base_currency_code,
                  acct.isPostable,
                  acct.isFxPosition === true,
                ]
              );

              let accountId = insRes.rows[0]?.id;
              if (accountId) {
                coaAddedCount += 1;
              } else {
                const existingAcc = await tx.query<{ id: string }>(
                  `SELECT id FROM public.ledger_accounts
                   WHERE accounting_entity_id = $1 AND code = $2
                   LIMIT 1`,
                  [aeId, acct.code]
                );
                accountId = existingAcc.rows[0]?.id;
              }

              if (accountId && acct.postingMapKeys) {
                for (const mappingKey of acct.postingMapKeys) {
                  const pmRes = await tx.query<{ id: string }>(
                    `INSERT INTO public.posting_maps (
                       accounting_entity_id, mapping_key, account_id, is_active, updated_by_user_id
                     ) VALUES ($1, $2, $3, true, $4)
                     ON CONFLICT (accounting_entity_id, mapping_key) DO NOTHING
                     RETURNING id`,
                    [aeId, mappingKey, accountId, ctx.actor.user_id]
                  );
                  if (pmRes.rows[0]) {
                    postingMapsAddedCount += 1;
                  }
                }
              }
            }

            await tx.query(
              `SELECT public.fn_append_audit_log($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
              [
                aeId,
                ctx.entity.site_id,
                ctx.actor.user_id,
                ctx.actor.display_name,
                ctx.actor.role_code,
                "entity.profile_mode_updated",
                "accounting_entities",
                aeId,
                null,
                `Profile mode changed from ${ae.entity_profile_mode} to ${preset.mode}`,
                meta.request_id,
              ]
            );

            const updated = updRes.rows[0]!;
            return {
              statusCode: 200,
              body: {
                ok: true,
                data: {
                  accounting_entity_id: updated.id,
                  previous_profile_mode: ae.entity_profile_mode,
                  entity_profile_mode: updated.entity_profile_mode,
                  entity_type: updated.entity_type,
                  feature_flags: updated.feature_flags,
                  version: Number(updated.version),
                  coa_accounts_added: coaAddedCount,
                  posting_maps_added: postingMapsAddedCount,
                },
                meta,
              },
            };
          },
          ctx.actor.user_id
        );
      } catch (err) {
        mapOnboardingPgError(err);
      }
    },

    async createInvitation({ ctx, idempotencyKey, requestHash, payload, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      assertCanAssignOrManageRole(ctx.actor.role_code, payload.role_code);

      try {
        return await withTenantAppTransaction(
          runner,
          aeId,
          async (tx) => {
            await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
              `inv:${aeId}:${idempotencyKey}`,
            ]);

            const existingIdem = await tx.query<{
              request_hash: string;
              request_hash_version: number;
              actor_principal_id: string | null;
              response_body: Record<string, unknown>;
            }>(
              `SELECT request_hash, request_hash_version, actor_principal_id, response_body
               FROM public.idempotency_records
               WHERE accounting_entity_id = $1 AND idempotency_key = $2
               LIMIT 1`,
              [aeId, idempotencyKey]
            );

            if (existingIdem.rows[0]) {
              const rec = existingIdem.rows[0];
              assertIdempotencyActorMatches(
                rec.actor_principal_id ?? extractActorPrincipalIdFromBody(rec.response_body),
                ctx.actor.user_id
              );
              assertIdempotencyHashMatches({
                storedHash: rec.request_hash,
                incomingHash: requestHash,
                requestHashVersion: rec.request_hash_version,
              });
              const storedData =
                rec.response_body["data"] && typeof rec.response_body["data"] === "object"
                  ? (rec.response_body["data"] as Record<string, unknown>)
                  : {};
              return {
                statusCode: 200,
                body: {
                  ...rec.response_body,
                  data: {
                    ...storedData,
                    invite_token: null,
                    token_redacted_on_replay: true,
                    replayed: true,
                  },
                  meta,
                },
              };
            }

            // Expire any stale pending invitations for this email before creating a fresh one
            await tx.query(
              `UPDATE public.workspace_invitations
               SET status = 'EXPIRED'
               WHERE accounting_entity_id = $1
                 AND invited_email = $2
                 AND status = 'PENDING'
                 AND expires_at <= now()`,
              [aeId, payload.invited_email]
            );

            const rawToken = `mzn_inv_${randomBytes(32).toString("base64url")}`;
            const tokenHash = sha256Hex(rawToken);
            const invitationId = randomUUID();

            const insRes = await tx.query<{
              id: string;
              workspace_id: string;
              accounting_entity_id: string;
              invited_email: string;
              role_code: RoleCode;
              status: string;
              expires_at: unknown;
              created_at: unknown;
            }>(
              `INSERT INTO public.workspace_invitations (
                 id, workspace_id, accounting_entity_id, invited_email, role_code,
                 status, token_hash, invited_by_principal_id, expires_at
               ) VALUES ($1, $2, $3, $4, $5, 'PENDING', $6, $7, now() + make_interval(hours => $8::int))
               RETURNING id, workspace_id, accounting_entity_id, invited_email, role_code, status, expires_at, created_at`,
              [
                invitationId,
                ctx.workspaceId,
                aeId,
                payload.invited_email,
                payload.role_code,
                tokenHash,
                ctx.actor.user_id,
                payload.expires_in_hours,
              ]
            );

            const row = insRes.rows[0]!;
            await tx.query(
              `SELECT public.fn_append_audit_log($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
              [
                aeId,
                ctx.entity.site_id,
                ctx.actor.user_id,
                ctx.actor.display_name,
                ctx.actor.role_code,
                "invitation.created",
                "workspace_invitations",
                row.id,
                null,
                `Created team invitation for ${row.invited_email} (${row.role_code})`,
                meta.request_id,
              ]
            );

            const baseInvitationData = {
              id: row.id,
              workspace_id: row.workspace_id,
              accounting_entity_id: row.accounting_entity_id,
              invited_email: row.invited_email,
              role_code: row.role_code,
              status: row.status,
              expires_at: normalizeIsoTs(row.expires_at),
              created_at: normalizeIsoTs(row.created_at),
            };

            // NEVER persist plaintext invite_token or token_hash in idempotency_records
            const sanitizedBodyForStorage: Record<string, unknown> = {
              ok: true,
              resource_id: row.id,
              data: {
                ...baseInvitationData,
                invite_token: null,
                token_redacted_on_replay: true,
                replayed: false,
              },
              effects: [{ type: "invitation.created", resource_id: row.id }],
              meta,
            };

            await tx.query(
              `INSERT INTO public.idempotency_records (
                 accounting_entity_id, idempotency_key, request_hash, request_hash_version,
                 state, resource_id, response_digest, response_body, actor_principal_id
               ) VALUES ($1, $2, $3, $4, 'committed', $5, $6, $7::jsonb, $8)`,
              [
                aeId,
                idempotencyKey,
                requestHash,
                REQUEST_HASH_VERSION,
                row.id,
                digestJson(sanitizedBodyForStorage),
                JSON.stringify(sanitizedBodyForStorage),
                ctx.actor.user_id,
              ]
            );

            return {
              statusCode: 201,
              body: {
                ok: true,
                resource_id: row.id,
                data: {
                  ...baseInvitationData,
                  invite_token: rawToken,
                  token_redacted_on_replay: false,
                  replayed: false,
                },
                effects: [{ type: "invitation.created", resource_id: row.id }],
                meta,
              },
            };
          },
          ctx.actor.user_id
        );
      } catch (err) {
        mapOnboardingPgError(err);
      }
    },

    async listInvitations({ ctx }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(
          runner,
          aeId,
          async (tx) => {
            const res = await tx.query<{
              id: string;
              workspace_id: string;
              accounting_entity_id: string;
              invited_email: string;
              role_code: RoleCode;
              status: string;
              invited_by_principal_id: string;
              accepted_by_principal_id: string | null;
              accepted_at: unknown;
              revoked_at: unknown;
              expires_at: unknown;
              created_at: unknown;
            }>(
              `SELECT
                 id, workspace_id, accounting_entity_id, invited_email, role_code, status,
                 invited_by_principal_id, accepted_by_principal_id, accepted_at, revoked_at,
                 expires_at, created_at
               FROM public.workspace_invitations
               ORDER BY created_at DESC, id DESC`
            );

            return res.rows.map((r) => ({
              id: r.id,
              workspace_id: r.workspace_id,
              accounting_entity_id: r.accounting_entity_id,
              invited_email: r.invited_email,
              role_code: r.role_code,
              status: r.status,
              invited_by_principal_id: r.invited_by_principal_id,
              accepted_by_principal_id: r.accepted_by_principal_id,
              accepted_at: r.accepted_at ? normalizeIsoTs(r.accepted_at) : null,
              revoked_at: r.revoked_at ? normalizeIsoTs(r.revoked_at) : null,
              expires_at: normalizeIsoTs(r.expires_at),
              created_at: normalizeIsoTs(r.created_at),
            }));
          },
          ctx.actor.user_id
        );
      } catch (err) {
        mapOnboardingPgError(err);
      }
    },

    async revokeInvitation({ ctx, invitationId, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(
          runner,
          aeId,
          async (tx) => {
            const selRes = await tx.query<{
              id: string;
              invited_email: string;
              role_code: RoleCode;
              status: string;
            }>(
              `SELECT id, invited_email, role_code, status
               FROM public.workspace_invitations
               WHERE id = $1
               FOR UPDATE`,
              [invitationId]
            );
            const existing = selRes.rows[0];
            if (!existing) {
              throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Invitation not found.", {
                resource_type: "invitation",
              });
            }
            if (existing.status !== "PENDING") {
              throw new MizanApiError(
                "CONFLICT",
                `Cannot revoke invitation in status '${existing.status}'.`,
                { conflict_reason: "INVITATION_NOT_PENDING" }
              );
            }

            const updRes = await tx.query<{
              id: string;
              workspace_id: string;
              accounting_entity_id: string;
              invited_email: string;
              role_code: RoleCode;
              status: string;
              revoked_at: unknown;
              expires_at: unknown;
              created_at: unknown;
            }>(
              `UPDATE public.workspace_invitations
               SET status = 'REVOKED',
                   revoked_at = now()
               WHERE id = $1
               RETURNING id, workspace_id, accounting_entity_id, invited_email, role_code, status, revoked_at, expires_at, created_at`,
              [invitationId]
            );
            const updated = updRes.rows[0]!;

            await tx.query(
              `SELECT public.fn_append_audit_log($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
              [
                aeId,
                ctx.entity.site_id,
                ctx.actor.user_id,
                ctx.actor.display_name,
                ctx.actor.role_code,
                "invitation.revoked",
                "workspace_invitations",
                updated.id,
                null,
                `Revoked invitation for ${updated.invited_email}`,
                meta.request_id,
              ]
            );

            return {
              statusCode: 200,
              body: {
                ok: true,
                data: {
                  id: updated.id,
                  workspace_id: updated.workspace_id,
                  accounting_entity_id: updated.accounting_entity_id,
                  invited_email: updated.invited_email,
                  role_code: updated.role_code,
                  status: updated.status,
                  revoked_at: normalizeIsoTs(updated.revoked_at),
                  expires_at: normalizeIsoTs(updated.expires_at),
                  created_at: normalizeIsoTs(updated.created_at),
                },
                meta,
              },
            };
          },
          ctx.actor.user_id
        );
      } catch (err) {
        mapOnboardingPgError(err);
      }
    },

    async acceptInvitation({ firebaseUid, verifiedEmail, displayName, payload, meta }) {
      const tokenHash = sha256Hex(payload.invite_token.trim());
      const resolvedDisplayName = payload.display_name ?? displayName;

      let outcomeResult: Record<string, unknown>;
      try {
        outcomeResult = await runner.withTransaction(async (tx) => {
          await tx.query("SET LOCAL ROLE mizan_app");
          await tx.query("SELECT set_config('app.firebase_uid', $1, true)", [firebaseUid]);
          await tx.query("SELECT set_config('app.verified_email', $1, true)", [verifiedEmail]);

          const res = await tx.query<{ result: Record<string, unknown> }>(
            "SELECT public.fn_wave2a_accept_invitation($1, $2, $3, $4, $5) AS result",
            [firebaseUid, verifiedEmail, resolvedDisplayName, tokenHash, meta.request_id]
          );
          return res.rows[0]?.result ?? { outcome: "NOT_FOUND" };
        });
      } catch (err) {
        mapOnboardingPgError(err);
      }

      const outcome = String(outcomeResult["outcome"] ?? "NOT_FOUND");
      if (outcome === "ACCEPTED") {
        return {
          statusCode: 200,
          body: {
            ok: true,
            data: {
              invitation_id: outcomeResult["invitation_id"],
              workspace_id: outcomeResult["workspace_id"],
              accounting_entity_id: outcomeResult["accounting_entity_id"],
              accounting_entity_name: outcomeResult["accounting_entity_name"],
              entity_profile_mode: outcomeResult["entity_profile_mode"],
              base_currency_code: outcomeResult["base_currency_code"],
              role_code: outcomeResult["role_code"],
              membership_id: outcomeResult["membership_id"],
              principal_id: outcomeResult["principal_id"],
              status: "ACCEPTED",
            },
            meta,
          },
        };
      }

      if (outcome === "NOT_FOUND") {
        throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Invitation not found.", {
          resource_type: "invitation",
        });
      }
      if (outcome === "EMAIL_MISMATCH") {
        throw new MizanApiError(
          "FORBIDDEN",
          "Authenticated Firebase email does not match invitation email."
        );
      }
      if (outcome === "REVOKED") {
        throw new MizanApiError("CONFLICT", "Invitation has been revoked.", {
          conflict_reason: "INVITATION_REVOKED",
        });
      }
      if (outcome === "ALREADY_ACCEPTED") {
        throw new MizanApiError("CONFLICT", "Invitation has already been accepted.", {
          conflict_reason: "INVITATION_ALREADY_ACCEPTED",
        });
      }
      if (outcome === "EXPIRED") {
        throw new MizanApiError("CONFLICT", "Invitation has expired.", {
          conflict_reason: "INVITATION_EXPIRED",
        });
      }

      throw new MizanApiError("CONFLICT", "Invitation cannot be accepted in its current state.");
    },

    async listMembers({ ctx }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(
          runner,
          aeId,
          async (tx) => {
            const res = await tx.query<{
              membership_id: string;
              accounting_entity_id: string;
              principal_id: string;
              username: string;
              display_name: string;
              email: string;
              role_code: RoleCode;
              status: string;
              created_at_utc: unknown;
              updated_at_utc: unknown;
            }>(
              `SELECT
                 m.id AS membership_id,
                 m.accounting_entity_id,
                 m.principal_id,
                 p.username,
                 p.display_name,
                 p.email,
                 m.role_code,
                 m.status,
                 m.created_at_utc,
                 m.updated_at_utc
               FROM public.accounting_entity_memberships m
               JOIN public.principals p ON p.id = m.principal_id
               ORDER BY m.created_at_utc ASC, m.id ASC`
            );

            return res.rows.map((r) => ({
              membership_id: r.membership_id,
              accounting_entity_id: r.accounting_entity_id,
              principal_id: r.principal_id,
              username: r.username,
              display_name: r.display_name,
              email: r.email,
              role_code: r.role_code,
              status: r.status,
              created_at_utc: normalizeIsoTs(r.created_at_utc),
              updated_at_utc: normalizeIsoTs(r.updated_at_utc),
            }));
          },
          ctx.actor.user_id
        );
      } catch (err) {
        mapOnboardingPgError(err);
      }
    },

    async updateMember({ ctx, membershipId, payload, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(
          runner,
          aeId,
          async (tx) => {
            const selRes = await tx.query<{
              id: string;
              accounting_entity_id: string;
              principal_id: string;
              role_code: RoleCode;
              status: string;
            }>(
              `SELECT id, accounting_entity_id, principal_id, role_code, status
               FROM public.accounting_entity_memberships
               WHERE id = $1
               FOR UPDATE`,
              [membershipId]
            );
            const target = selRes.rows[0];
            if (!target) {
              throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Entity member not found.", {
                resource_type: "accounting_entity_membership",
              });
            }

            // Privilege escalation checks on BOTH existing role and requested target role
            assertCanAssignOrManageRole(ctx.actor.role_code, target.role_code);
            if (payload.role_code) {
              assertCanAssignOrManageRole(ctx.actor.role_code, payload.role_code);
            }

            const nextRole = payload.role_code ?? target.role_code;
            const nextStatus = payload.status ?? target.status;

            const updRes = await tx.query<{
              id: string;
              accounting_entity_id: string;
              principal_id: string;
              role_code: RoleCode;
              status: string;
              updated_at_utc: unknown;
            }>(
              `UPDATE public.accounting_entity_memberships
               SET role_code = $2,
                   status = $3,
                   updated_at_utc = now()
               WHERE id = $1
               RETURNING id, accounting_entity_id, principal_id, role_code, status, updated_at_utc`,
              [membershipId, nextRole, nextStatus]
            );
            const updated = updRes.rows[0]!;

            const syncRes = await tx.query<{ sync: Record<string, unknown> }>(
              "SELECT public.fn_wave2a_sync_workspace_membership($1, $2) AS sync",
              [aeId, updated.principal_id]
            );

            await tx.query(
              `SELECT public.fn_append_audit_log($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
              [
                aeId,
                ctx.entity.site_id,
                ctx.actor.user_id,
                ctx.actor.display_name,
                ctx.actor.role_code,
                "member.updated",
                "accounting_entity_memberships",
                updated.id,
                null,
                `Updated member ${updated.principal_id}: role=${updated.role_code}, status=${updated.status}`,
                meta.request_id,
              ]
            );

            return {
              statusCode: 200,
              body: {
                ok: true,
                data: {
                  membership_id: updated.id,
                  accounting_entity_id: updated.accounting_entity_id,
                  principal_id: updated.principal_id,
                  role_code: updated.role_code,
                  status: updated.status,
                  workspace_membership: syncRes.rows[0]?.sync ?? null,
                  updated_at_utc: normalizeIsoTs(updated.updated_at_utc),
                },
                meta,
              },
            };
          },
          ctx.actor.user_id
        );
      } catch (err) {
        mapOnboardingPgError(err);
      }
    },
  };
}
