import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  buildExactReversalLines,
  computeLineGrossMinor,
  computeTaxMinor,
  convertMinorToBase,
  normalizeExchangeRate,
  parseBigIntMinorString,
  safeAdd,
  safeSubtract,
  validateDoubleEntryPostings,
  type ValidatedPostingLine,
} from "../accounting/money-engine.js";
import { buildServerDocumentAttribution } from "../contracts/attribution.js";
import {
  assertIdempotencyHashMatches,
  REQUEST_HASH_VERSION,
} from "../contracts/canonical-hash.js";
import {
  ExchangeRateOutputSchema,
  JournalEntryOutputSchema,
  SalesInvoiceOutputSchema,
} from "../contracts/domain-schemas.js";
import {
  DebitNoteOutputSchema,
  SubledgerReconciliationReportSchema,
  type SubledgerReconciliationReport,
} from "../contracts/v1-module-schemas.js";
import { MizanApiError } from "../contracts/error-catalog.js";
import type { AllowedImageMimeType } from "../security/media-validator.js";
import { projectSensitiveFields, type RoleCode } from "../security/permissions.js";
import type { ActivePrincipalRecord, LiveMembershipRecord, MembershipStore } from "../security/trusted-context.js";
import type { SqlExecutor, SqlQueryResult } from "./pg-migrator.js";
import {
  assertIdempotencyActorMatches,
  extractActorPrincipalIdFromBody,
  formatDocumentNumber,
  type MizanPersistencePort,
  type StoredIdempotencyRecord,
  type StoredMediaAsset,
} from "./persistence-port.js";
import { createPgO2cPersistencePort } from "./pg-o2c-repository.js";
import { createPgOnboardingPersistencePort } from "./pg-onboarding-repository.js";
import { createPgP2pPersistencePort } from "./pg-p2p-procurement-repo.js";
import { createPgBatch3PersistencePort } from "./pg-batch3-repository.js";
import { createPgWave2bPersistencePort } from "./pg-wave2b-repository.js";

/**
 * MIZAN ERP — Real PostgreSQL 16/17/18 Transactional Repository & Membership Store
 *
 * Security & Integrity Guarantees:
 * - Every tenant-scoped operation runs inside an explicit SQL transaction:
 *     `BEGIN` -> `SET LOCAL ROLE mizan_app` -> `SELECT set_config('app.accounting_entity_id', $1, true)` -> `COMMIT`.
 * - Every SQL query uses strict `$1..$N` parameterization (zero string concatenation).
 * - Atomic sequence allocation via `fn_allocate_document_sequence` (zero collisions).
 * - Controlled Append-Only audit trail via `fn_append_audit_log` (direct INSERT/UPDATE/DELETE denied to `mizan_app`).
 * - PostgreSQL `DEFERRABLE INITIALLY DEFERRED` balance trigger, `PERIOD_CLOSED` trigger, `APPEND_ONLY` trigger,
 *   and `UNIQUE (accounting_entity_id, reversal_of_id)` enforce invariants at the database layer.
 */

export interface PgSessionRunner {
  withTransaction<T>(fn: (client: SqlExecutor) => Promise<T>): Promise<T>;
  query<Row = Record<string, unknown>>(
    text: string,
    params?: readonly unknown[]
  ): Promise<SqlQueryResult<Row>>;
}

export function createNodePgRunner(pool: Pool): PgSessionRunner {
  return {
    async query<Row = Record<string, unknown>>(text: string, params?: readonly unknown[]) {
      const res = await pool.query(text, params ? [...params] : undefined);
      return { rows: res.rows as readonly Row[], rowCount: res.rowCount };
    },
    async withTransaction<T>(fn: (client: SqlExecutor) => Promise<T>): Promise<T> {
      const client: PoolClient = await pool.connect();
      const adapter: SqlExecutor = {
        async query<Row = Record<string, unknown>>(text: string, params?: readonly unknown[]) {
          const res = await client.query(text, params ? [...params] : undefined);
          return { rows: res.rows as readonly Row[], rowCount: res.rowCount };
        },
      };
      try {
        await client.query("BEGIN");
        const result = await fn(adapter);
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

/**
 * Wraps a single-session SQL executor (such as embedded PostgreSQL WASM `PGlite`)
 * with serialized transaction execution so the exact same PostgreSQL repository code
 * runs identically against both `pg.Pool` and embedded PostgreSQL.
 */
export function createSingleExecutorPgRunner(executor: SqlExecutor): PgSessionRunner {
  let txChain: Promise<unknown> = Promise.resolve();
  return {
    query<Row = Record<string, unknown>>(text: string, params?: readonly unknown[]) {
      return executor.query<Row>(text, params);
    },
    withTransaction<T>(fn: (client: SqlExecutor) => Promise<T>): Promise<T> {
      const run = txChain.then(async () => {
        await executor.query("BEGIN");
        try {
          const result = await fn(executor);
          await executor.query("COMMIT");
          return result;
        } catch (err) {
          await executor.query("ROLLBACK").catch(() => undefined);
          throw err;
        }
      });
      txChain = run.catch(() => undefined);
      return run;
    },
  };
}

export async function withTenantAppTransaction<T>(
  runner: PgSessionRunner,
  accountingEntityId: string,
  fn: (tx: SqlExecutor) => Promise<T>,
  principalId?: string
): Promise<T> {
  return runner.withTransaction(async (tx) => {
    await tx.query("SET LOCAL ROLE mizan_app");
    await tx.query("SELECT set_config('app.accounting_entity_id', $1, true)", [accountingEntityId]);
    if (principalId) {
      await tx.query("SELECT set_config('app.principal_id', $1, true)", [principalId]);
    }
    return fn(tx);
  });
}

export async function withPrincipalAppTransaction<T>(
  runner: PgSessionRunner,
  principalId: string,
  fn: (tx: SqlExecutor) => Promise<T>
): Promise<T> {
  return runner.withTransaction(async (tx) => {
    await tx.query("SET LOCAL ROLE mizan_app");
    await tx.query("SELECT set_config('app.principal_id', $1, true)", [principalId]);
    return fn(tx);
  });
}

function mapPgErrorToMizanApiError(err: unknown): never {
  if (err instanceof MizanApiError) throw err;
  const pgErr = err as { code?: string; message?: string; constraint?: string };
  const msg = pgErr?.message ?? "PostgreSQL operation failed.";
  const code = pgErr?.code ?? "";

  if (msg.includes("PERIOD_CLOSED")) {
    throw new MizanApiError("PERIOD_CLOSED", msg, { sqlstate: code });
  }
  if (
    msg.includes("APPEND_ONLY_VIOLATION") ||
    msg.includes("POSTED_DOCUMENT_IMMUTABLE") ||
    msg.includes("INVALID_REVERSAL_MUTATION") ||
    msg.includes("DOCUMENT_IDENTITY_IMMUTABLE") ||
    msg.includes("CHILD_LINE_REPARENT_FORBIDDEN")
  ) {
    throw new MizanApiError("CONFLICT", msg, { conflict_reason: "APPEND_ONLY_VIOLATION", sqlstate: code });
  }
  if (msg.includes("DOUBLE_REVERSAL_FORBIDDEN") || msg.includes("ALREADY_REVERSED") || pgErr?.constraint?.includes("reversal_of_id")) {
    throw new MizanApiError("CONFLICT", msg, { conflict_reason: "ALREADY_REVERSED", sqlstate: code });
  }
  if (
    msg.includes("DOUBLE_ENTRY_VIOLATION") ||
    msg.includes("INVENTORY_VALUATION_OVERFLOW") ||
    msg.includes("ACCOUNTING_BIGINT_OVERFLOW") ||
    msg.includes("INVALID_NEGATIVE_INVENTORY_VALUE") ||
    msg.includes("PARENT_DOCUMENT_NOT_FOUND") ||
    code === "22003"
  ) {
    throw new MizanApiError("VALIDATION_FAILED", msg, { sqlstate: code });
  }
  if (msg.includes("NEGATIVE_STOCK_FORBIDDEN")) {
    throw new MizanApiError("STOCK_UNAVAILABLE", msg, { sqlstate: code });
  }
  if (code === "23505") {
    throw new MizanApiError("CONFLICT", msg, { conflict_reason: "UNIQUE_VIOLATION", sqlstate: code });
  }
  if (code === "42501") {
    throw new MizanApiError("FORBIDDEN", msg, { sqlstate: code });
  }
  throw err;
}

function digestJson(body: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify(body), "utf8").digest("hex");
}

function normalizeDateString(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, 10);
}

export function createPgMembershipStore(runner: PgSessionRunner): MembershipStore {
  return {
    async resolveLiveMembership(
      firebaseUid: string,
      accountingEntityId: string,
      siteId?: string
    ): Promise<LiveMembershipRecord | null> {
      return withTenantAppTransaction(runner, accountingEntityId, async (tx) => {
        await tx.query("SELECT set_config('app.firebase_uid', $1, true)", [firebaseUid]);
        const res = await tx.query<{
          principal_id: string;
          username: string;
          display_name: string;
          principal_status: string;
          role_code: RoleCode;
          membership_status: string;
          workspace_id: string;
          ae_display_name: string;
          ae_timezone: string;
          legal_entity_id: string | null;
          legal_entity_name: string | null;
          legal_registration_no: string | null;
          tax_registration_no: string | null;
        }>(
          `SELECT
             p.id AS principal_id,
             p.username,
             p.display_name,
             p.status AS principal_status,
             m.role_code,
             m.status AS membership_status,
             ae.workspace_id,
             ae.display_name AS ae_display_name,
             ae.entity_timezone AS ae_timezone,
             le.id AS legal_entity_id,
             le.legal_name AS legal_entity_name,
             le.registration_number AS legal_registration_no,
             le.tax_registration_number AS tax_registration_no
           FROM public.principals p
           JOIN public.accounting_entity_memberships m
             ON m.principal_id = p.id
            AND m.accounting_entity_id = $2
           JOIN public.accounting_entities ae
             ON ae.id = m.accounting_entity_id
           LEFT JOIN public.accounting_entity_legal_entity_links ael
             ON ael.accounting_entity_id = ae.id
           LEFT JOIN public.legal_entities le
             ON le.id = ael.legal_entity_id
           WHERE p.firebase_uid = $1
           LIMIT 1`,
          [firebaseUid, accountingEntityId]
        );

        const row = res.rows[0];
        if (!row) return null;

        let resolvedSiteId: string | null = null;
        let resolvedSiteCode: string | null = null;
        let resolvedSiteName: string | null = null;

        if (siteId) {
          const siteRes = await tx.query<{ id: string; code: string; display_name: string }>(
            `SELECT id, code, display_name
             FROM public.sites
             WHERE accounting_entity_id = $1 AND id = $2 AND is_active = true
             LIMIT 1`,
            [accountingEntityId, siteId]
          );
          const siteRow = siteRes.rows[0];
          if (!siteRow) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Branch/site not found in accounting entity.", {
              resource_type: "site",
            });
          }
          resolvedSiteId = siteRow.id;
          resolvedSiteCode = siteRow.code;
          resolvedSiteName = siteRow.display_name;
        }

        return {
          principalId: row.principal_id,
          username: row.username,
          displayName: row.display_name,
          accountingEntityId,
          workspaceId: row.workspace_id,
          roleCode: row.role_code,
          isActive: row.principal_status === "active" && row.membership_status === "active",
          entitySnapshot: {
            accounting_entity_id: accountingEntityId,
            accounting_entity_name: row.ae_display_name,
            legal_entity_id: row.legal_entity_id,
            legal_entity_name: row.legal_entity_name,
            legal_registration_no: row.legal_registration_no,
            tax_registration_no: row.tax_registration_no,
            site_id: resolvedSiteId,
            site_code: resolvedSiteCode,
            site_name: resolvedSiteName,
            entity_timezone: row.ae_timezone || "UTC",
          },
        };
      });
    },

    async resolveActivePrincipal(firebaseUid: string): Promise<ActivePrincipalRecord | null> {
      return runner.withTransaction(async (tx) => {
        await tx.query("SET LOCAL ROLE mizan_app");
        await tx.query("SELECT set_config('app.firebase_uid', $1, true)", [firebaseUid]);
        const res = await tx.query<{
          id: string;
          username: string;
          display_name: string;
          status: string;
        }>(
          `SELECT id, username, display_name, status
           FROM public.principals
           WHERE firebase_uid = $1
           LIMIT 1`,
          [firebaseUid]
        );
        const row = res.rows[0];
        if (!row) return null;
        return {
          principalId: row.id,
          username: row.username,
          displayName: row.display_name,
          isActive: row.status === "active",
        };
      });
    },
  };
}

export function createPgPersistencePort(runner: PgSessionRunner): MizanPersistencePort {
  async function lookupIdempotencyInTx(
    tx: SqlExecutor,
    aeId: string,
    idempotencyKey: string
  ): Promise<StoredIdempotencyRecord | null> {
    const res = await tx.query<{
      accounting_entity_id: string;
      idempotency_key: string;
      request_hash: string;
      request_hash_version: number;
      resource_id: string;
      actor_principal_id: string | null;
      response_body: Record<string, unknown>;
    }>(
      `SELECT accounting_entity_id, idempotency_key, request_hash, request_hash_version, resource_id, actor_principal_id, response_body
       FROM public.idempotency_records
       WHERE accounting_entity_id = $1 AND idempotency_key = $2
       LIMIT 1`,
      [aeId, idempotencyKey]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      accountingEntityId: row.accounting_entity_id,
      key: row.idempotency_key,
      requestHash: row.request_hash,
      requestHashVersion: Number(row.request_hash_version),
      resourceId: row.resource_id,
      actorPrincipalId: row.actor_principal_id,
      responseBody: row.response_body,
    };
  }

  async function allocateSequenceInTx(
    tx: SqlExecutor,
    aeId: string,
    siteCode: string | null,
    seriesCode: string
  ): Promise<bigint> {
    const res = await tx.query<{ seq: string }>(
      `SELECT public.fn_allocate_document_sequence($1, $2, $3)::text AS seq`,
      [aeId, siteCode ?? "GLOBAL", seriesCode]
    );
    return BigInt(res.rows[0]?.seq ?? "1");
  }

  async function appendAuditInTx(
    tx: SqlExecutor,
    params: {
      readonly aeId: string;
      readonly siteId: string | null;
      readonly actorUserId: string;
      readonly actorName: string;
      readonly actorRole: string;
      readonly action: string;
      readonly entityTable: string;
      readonly entityId: string;
      readonly documentNumber: string;
      readonly summary: string;
      readonly requestId: string;
    }
  ): Promise<void> {
    await tx.query(
      `SELECT public.fn_append_audit_log($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        params.aeId,
        params.siteId,
        params.actorUserId,
        params.actorName,
        params.actorRole,
        params.action,
        params.entityTable,
        params.entityId,
        params.documentNumber,
        params.summary,
        params.requestId,
      ]
    );
  }

  return {
    async getIdempotencyRecord(accountingEntityId, idempotencyKey) {
      return withTenantAppTransaction(runner, accountingEntityId, (tx) =>
        lookupIdempotencyInTx(tx, accountingEntityId, idempotencyKey)
      );
    },

    async appendExchangeRate({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey);
          if (existing) {
            assertIdempotencyActorMatches(
              existing.actorPrincipalId ?? extractActorPrincipalIdFromBody(existing.responseBody),
              ctx.actor.user_id
            );
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          const normalizedRate = normalizeExchangeRate(payload.rate);
          const priorRes = await tx.query<{ id: string; revision: number }>(
            `SELECT id, revision
             FROM public.exchange_rates
             WHERE accounting_entity_id = $1
               AND from_currency = $2
               AND to_currency = $3
             ORDER BY revision DESC
             LIMIT 1`,
            [aeId, payload.from_currency, payload.to_currency]
          );
          const prior = priorRes.rows[0] ?? null;
          const nextRevision = (prior ? Number(prior.revision) : 0) + 1;
          const rateId = randomUUID();
          const seq = await allocateSequenceInTx(tx, aeId, ctx.entity.site_code, "FXR");
          const docNum = formatDocumentNumber("FXR", ctx.entity.site_code, seq);

          const attribution = buildServerDocumentAttribution({
            documentNumber: docNum,
            entity: ctx.entity,
            actor: ctx.actor,
            nowUtcIso,
          });

          await tx.query(
            `INSERT INTO public.exchange_rates (
               id, accounting_entity_id, document_number, from_currency, to_currency,
               effective_date, rate, source, revision, supersedes_id,
               created_by_user_id, created_by_name, created_by_role, created_at_utc
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
            [
              rateId,
              aeId,
              docNum,
              payload.from_currency,
              payload.to_currency,
              payload.effective_date,
              normalizedRate,
              payload.source,
              nextRevision,
              prior?.id ?? null,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
            ]
          );

          await appendAuditInTx(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "exchange_rate.append",
            entityTable: "exchange_rates",
            entityId: rateId,
            documentNumber: docNum,
            summary: `Appended FX ${payload.from_currency}/${payload.to_currency} rev ${nextRevision} = ${normalizedRate}`,
            requestId: meta.request_id,
          });

          const data = ExchangeRateOutputSchema.parse({
            id: rateId,
            from_currency: payload.from_currency,
            to_currency: payload.to_currency,
            effective_date: payload.effective_date,
            rate: normalizedRate,
            source: payload.source,
            revision: nextRevision,
            supersedes_id: prior?.id ?? null,
            attribution,
          });

          const responseBody: Record<string, unknown> = {
            ok: true as const,
            command_id: commandId,
            resource_id: rateId,
            result_version: nextRevision,
            operation_state: "SERVER_ACCEPTED" as const,
            attribution,
            data,
            effects: [{ type: "exchange_rate.appended", resource_id: rateId }],
            meta,
          };

          await tx.query(
            `INSERT INTO public.idempotency_records (
               accounting_entity_id, idempotency_key, request_hash, request_hash_version,
               state, resource_id, actor_principal_id, response_digest, response_body
             ) VALUES ($1,$2,$3,$4,'committed',$5,$6,$7,$8::jsonb)`,
            [
              aeId,
              idempotencyKey,
              requestHash,
              REQUEST_HASH_VERSION,
              rateId,
              ctx.actor.user_id,
              digestJson(responseBody),
              JSON.stringify(responseBody),
            ]
          );

          return { statusCode: 201, body: responseBody };
        }, ctx.actor.user_id);
      } catch (err) {
        mapPgErrorToMizanApiError(err);
      }
    },

    async postJournalEntry({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey);
          if (existing) {
            assertIdempotencyActorMatches(
              existing.actorPrincipalId ?? extractActorPrincipalIdFromBody(existing.responseBody),
              ctx.actor.user_id
            );
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            const replayedData = {
              ...(existing.responseBody["data"] as Record<string, unknown>),
              replayed: true,
            };
            return { statusCode: 200, body: { ...existing.responseBody, data: replayedData } };
          }

          const baseRes = await tx.query<{ code: string; minor_unit_scale: number }>(
            `SELECT code, minor_unit_scale
             FROM public.currencies
             WHERE accounting_entity_id = $1 AND is_base = true
             LIMIT 1`,
            [aeId]
          );
          const baseCurrency = baseRes.rows[0];
          if (!baseCurrency) {
            throw new MizanApiError("CONFLICT", "Accounting entity base currency is not configured.", {
              conflict_reason: "BASE_CURRENCY_UNSET",
            });
          }

          const periodRes = await tx.query<{
            id: string;
            status: string;
            start_date: unknown;
            end_date: unknown;
          }>(
            `SELECT id, status, start_date, end_date
             FROM public.fiscal_periods
             WHERE accounting_entity_id = $1 AND id = $2
             LIMIT 1`,
            [aeId, payload.fiscal_period_id]
          );
          const period = periodRes.rows[0];
          if (!period) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fiscal period not found in entity.", {
              resource_type: "fiscal_period",
            });
          }
          const periodStart = normalizeDateString(period.start_date);
          const periodEnd = normalizeDateString(period.end_date);
          if (period.status !== "open" || payload.entry_date < periodStart || payload.entry_date > periodEnd) {
            throw new MizanApiError(
              "PERIOD_CLOSED",
              `Cannot post journal entry on ${payload.entry_date} into period (${period.status}, ${periodStart}..${periodEnd}).`,
              { period_id: period.id, period_status: period.status, accounting_date: payload.entry_date }
            );
          }

          const normalizedLines: (ValidatedPostingLine & { readonly lineNo: number; readonly memo: string })[] = [];
          for (let index = 0; index < payload.lines.length; index++) {
            const line = payload.lines[index]!;
            const accRes = await tx.query<{
              id: string;
              currency_code: string;
              is_postable: boolean;
              is_fx_position: boolean;
              minor_unit_scale: number;
            }>(
              `SELECT a.id, a.currency_code, a.is_postable, a.is_fx_position, c.minor_unit_scale
               FROM public.ledger_accounts a
               JOIN public.currencies c
                 ON c.accounting_entity_id = a.accounting_entity_id
                AND c.code = a.currency_code
               WHERE a.accounting_entity_id = $1 AND a.id = $2
               LIMIT 1`,
              [aeId, line.account_id]
            );
            const acc = accRes.rows[0];
            if (!acc) {
              throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", `Account ${line.account_id} not found in entity.`, {
                resource_type: "ledger_account",
              });
            }
            if (!acc.is_postable) {
              throw new MizanApiError("VALIDATION_FAILED", `Account ${line.account_id} is not postable.`);
            }
            if (acc.currency_code !== line.currency_code) {
              throw new MizanApiError(
                "VALIDATION_FAILED",
                `Line ${index + 1}: account currency (${acc.currency_code}) does not match line currency (${line.currency_code}).`
              );
            }
            const amountMinor = parseBigIntMinorString(line.amount_minor, `lines[${index}].amount_minor`);
            const rate = normalizeExchangeRate(line.exchange_rate);
            const baseAmountMinor = convertMinorToBase(
              amountMinor,
              rate,
              Number(acc.minor_unit_scale),
              Number(baseCurrency.minor_unit_scale)
            );
            normalizedLines.push({
              lineNo: index + 1,
              accountId: acc.id,
              currencyCode: line.currency_code,
              amountMinor,
              exchangeRate: rate,
              baseAmountMinor,
              isFxPosition: acc.is_fx_position,
              memo: line.memo?.trim() ?? "",
            });
          }

          validateDoubleEntryPostings(baseCurrency.code, normalizedLines);

          const entryId = randomUUID();
          const docSeq = await allocateSequenceInTx(tx, aeId, ctx.entity.site_code, "JE");
          const entrySeq = await allocateSequenceInTx(tx, aeId, "GLOBAL", "JE_ENTRY_NUM");
          const docNum = formatDocumentNumber("JE", ctx.entity.site_code, docSeq);
          const attribution = buildServerDocumentAttribution({
            documentNumber: docNum,
            entity: ctx.entity,
            actor: ctx.actor,
            nowUtcIso,
            markApproved: true,
          });

          await tx.query(
            `INSERT INTO public.journal_entries (
               id, accounting_entity_id, site_id, document_number, entry_number,
               fiscal_period_id, entry_date, description, idempotency_key,
               request_hash, request_hash_version, reversal_of_id,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc,
               approved_by_user_id, approved_by_name, approved_at_utc
             ) VALUES (
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NULL,
               $12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26
             )`,
            [
              entryId,
              aeId,
              ctx.entity.site_id,
              docNum,
              entrySeq.toString(),
              period.id,
              payload.entry_date,
              payload.description.trim(),
              idempotencyKey,
              requestHash,
              REQUEST_HASH_VERSION,
              ctx.entity.accounting_entity_name,
              ctx.entity.legal_entity_id,
              ctx.entity.legal_entity_name,
              ctx.entity.site_code,
              ctx.entity.site_name,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          for (const l of normalizedLines) {
            await tx.query(
              `INSERT INTO public.postings (
                 accounting_entity_id, journal_entry_id, line_no, account_id,
                 currency_code, amount_minor, exchange_rate, base_amount_minor, memo
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
              [
                aeId,
                entryId,
                l.lineNo,
                l.accountId,
                l.currencyCode,
                l.amountMinor.toString(),
                l.exchangeRate,
                l.baseAmountMinor.toString(),
                l.memo,
              ]
            );
          }

          await appendAuditInTx(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "journal_entry.post",
            entityTable: "journal_entries",
            entityId: entryId,
            documentNumber: docNum,
            summary: payload.description.trim(),
            requestId: meta.request_id,
          });

          const data = JournalEntryOutputSchema.parse({
            id: entryId,
            document_number: docNum,
            entry_number: Number(entrySeq),
            fiscal_period_id: period.id,
            entry_date: payload.entry_date,
            description: payload.description.trim(),
            reversal_of_id: null,
            replayed: false,
            lines: normalizedLines.map((l) => ({
              line_no: l.lineNo,
              account_id: l.accountId,
              currency_code: l.currencyCode,
              amount_minor: l.amountMinor.toString(),
              exchange_rate: l.exchangeRate,
              base_amount_minor: l.baseAmountMinor.toString(),
              memo: l.memo,
            })),
            attribution,
          });

          const responseBody: Record<string, unknown> = {
            ok: true as const,
            command_id: commandId,
            resource_id: entryId,
            result_version: 1,
            operation_state: "CLOUD_POSTED" as const,
            attribution,
            data,
            effects: [{ type: "journal_entry.posted", resource_id: entryId }],
            meta,
          };

          await tx.query(
            `INSERT INTO public.idempotency_records (
               accounting_entity_id, idempotency_key, request_hash, request_hash_version,
               state, resource_id, actor_principal_id, response_digest, response_body
             ) VALUES ($1,$2,$3,$4,'committed',$5,$6,$7,$8::jsonb)`,
            [
              aeId,
              idempotencyKey,
              requestHash,
              REQUEST_HASH_VERSION,
              entryId,
              ctx.actor.user_id,
              digestJson(responseBody),
              JSON.stringify(responseBody),
            ]
          );

          return { statusCode: 201, body: responseBody };
        }, ctx.actor.user_id);
      } catch (err) {
        mapPgErrorToMizanApiError(err);
      }
    },

    async reverseJournalEntry({ ctx, commandId, entryId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey);
          if (existing) {
            assertIdempotencyActorMatches(
              existing.actorPrincipalId ?? extractActorPrincipalIdFromBody(existing.responseBody),
              ctx.actor.user_id
            );
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            const replayedData = {
              ...(existing.responseBody["data"] as Record<string, unknown>),
              replayed: true,
            };
            return { statusCode: 200, body: { ...existing.responseBody, data: replayedData } };
          }

          const origRes = await tx.query<{
            id: string;
            document_number: string;
            entry_date: unknown;
            reversal_of_id: string | null;
          }>(
            `SELECT id, document_number, entry_date, reversal_of_id
             FROM public.journal_entries
             WHERE accounting_entity_id = $1 AND id = $2
             LIMIT 1`,
            [aeId, entryId]
          );
          const original = origRes.rows[0];
          if (!original) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Original journal entry not found.", {
              resource_type: "journal_entry",
            });
          }
          if (original.reversal_of_id !== null) {
            throw new MizanApiError("CONFLICT", "Cannot reverse an entry that is already a reversal.", {
              conflict_reason: "DOUBLE_REVERSAL_FORBIDDEN",
            });
          }
          const origDate = normalizeDateString(original.entry_date);
          if (payload.reversal_date < origDate) {
            throw new MizanApiError("VALIDATION_FAILED", "Reversal date cannot precede original entry date.");
          }

          const origLinesRes = await tx.query<{
            account_id: string;
            currency_code: string;
            amount_minor: string;
            exchange_rate: string;
            base_amount_minor: string;
            is_fx_position: boolean;
          }>(
            `SELECT p.account_id, p.currency_code, p.amount_minor::text, p.exchange_rate::text,
                    p.base_amount_minor::text, a.is_fx_position
             FROM public.postings p
             JOIN public.ledger_accounts a
               ON a.accounting_entity_id = p.accounting_entity_id AND a.id = p.account_id
             WHERE p.accounting_entity_id = $1 AND p.journal_entry_id = $2
             ORDER BY p.line_no ASC`,
            [aeId, original.id]
          );

          const mirrorLines = buildExactReversalLines(
            origLinesRes.rows.map((r) => ({
              accountId: r.account_id,
              currencyCode: r.currency_code,
              amountMinor: BigInt(r.amount_minor),
              exchangeRate: normalizeExchangeRate(r.exchange_rate),
              baseAmountMinor: BigInt(r.base_amount_minor),
              isFxPosition: r.is_fx_position,
            }))
          ).map((l, idx) => ({
            ...l,
            lineNo: idx + 1,
            memo: `Reversal of ${original.document_number}: ${payload.reason.trim()}`,
          }));

          const reversalId = randomUUID();
          const docSeq = await allocateSequenceInTx(tx, aeId, ctx.entity.site_code, "JE");
          const entrySeq = await allocateSequenceInTx(tx, aeId, "GLOBAL", "JE_ENTRY_NUM");
          const docNum = formatDocumentNumber("JE", ctx.entity.site_code, docSeq);
          const attribution = buildServerDocumentAttribution({
            documentNumber: docNum,
            entity: ctx.entity,
            actor: ctx.actor,
            nowUtcIso,
            markApproved: true,
          });

          await tx.query(
            `INSERT INTO public.journal_entries (
               id, accounting_entity_id, site_id, document_number, entry_number,
               fiscal_period_id, entry_date, description, idempotency_key,
               request_hash, request_hash_version, reversal_of_id,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc,
               approved_by_user_id, approved_by_name, approved_at_utc
             ) VALUES (
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
               $13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27
             )`,
            [
              reversalId,
              aeId,
              ctx.entity.site_id,
              docNum,
              entrySeq.toString(),
              payload.fiscal_period_id,
              payload.reversal_date,
              `Reversal (${original.document_number}): ${payload.reason.trim()}`,
              idempotencyKey,
              requestHash,
              REQUEST_HASH_VERSION,
              original.id,
              ctx.entity.accounting_entity_name,
              ctx.entity.legal_entity_id,
              ctx.entity.legal_entity_name,
              ctx.entity.site_code,
              ctx.entity.site_name,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          for (const l of mirrorLines) {
            await tx.query(
              `INSERT INTO public.postings (
                 accounting_entity_id, journal_entry_id, line_no, account_id,
                 currency_code, amount_minor, exchange_rate, base_amount_minor, memo
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
              [
                aeId,
                reversalId,
                l.lineNo,
                l.accountId,
                l.currencyCode,
                l.amountMinor.toString(),
                l.exchangeRate,
                l.baseAmountMinor.toString(),
                l.memo,
              ]
            );
          }

          await appendAuditInTx(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "journal_entry.reverse",
            entityTable: "journal_entries",
            entityId: reversalId,
            documentNumber: docNum,
            summary: `Reversed ${original.document_number}: ${payload.reason.trim()}`,
            requestId: meta.request_id,
          });

          const data = JournalEntryOutputSchema.parse({
            id: reversalId,
            document_number: docNum,
            entry_number: Number(entrySeq),
            fiscal_period_id: payload.fiscal_period_id,
            entry_date: payload.reversal_date,
            description: `Reversal (${original.document_number}): ${payload.reason.trim()}`,
            reversal_of_id: original.id,
            replayed: false,
            lines: mirrorLines.map((l) => ({
              line_no: l.lineNo,
              account_id: l.accountId,
              currency_code: l.currencyCode,
              amount_minor: l.amountMinor.toString(),
              exchange_rate: l.exchangeRate,
              base_amount_minor: l.baseAmountMinor.toString(),
              memo: l.memo,
            })),
            attribution,
          });

          const responseBody: Record<string, unknown> = {
            ok: true as const,
            command_id: commandId,
            resource_id: reversalId,
            result_version: 1,
            operation_state: "CLOUD_POSTED" as const,
            attribution,
            data,
            effects: [{ type: "journal_entry.reversed", resource_id: original.id }],
            meta,
          };

          await tx.query(
            `INSERT INTO public.idempotency_records (
               accounting_entity_id, idempotency_key, request_hash, request_hash_version,
               state, resource_id, actor_principal_id, response_digest, response_body
             ) VALUES ($1,$2,$3,$4,'committed',$5,$6,$7,$8::jsonb)`,
            [
              aeId,
              idempotencyKey,
              requestHash,
              REQUEST_HASH_VERSION,
              reversalId,
              ctx.actor.user_id,
              digestJson(responseBody),
              JSON.stringify(responseBody),
            ]
          );

          return { statusCode: 201, body: responseBody };
        }, ctx.actor.user_id);
      } catch (err) {
        mapPgErrorToMizanApiError(err);
      }
    },

    async createSalesInvoice({ ctx, commandId, executionMode, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey);
          if (existing) {
            assertIdempotencyActorMatches(
              existing.actorPrincipalId ?? extractActorPrincipalIdFromBody(existing.responseBody),
              ctx.actor.user_id
            );
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          if (payload.due_date < payload.issue_date) {
            throw new MizanApiError("VALIDATION_FAILED", "due_date cannot precede issue_date.", {
              field_errors: [{ path: "payload.due_date", code: "DATE_ORDER", message: "due_date must be >= issue_date." }],
            });
          }

          const periodRes = await tx.query<{ id: string; status: string; start_date: string; end_date: string }>(
            `SELECT id, status, start_date::text, end_date::text FROM public.fiscal_periods
             WHERE accounting_entity_id = $1 AND id = $2
             LIMIT 1`,
            [aeId, payload.fiscal_period_id]
          );
          const period = periodRes.rows[0];
          if (!period) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fiscal period not found within authorized entity scope.", {
              resource_type: "fiscal_period",
            });
          }
          if (period.status !== "open") {
            throw new MizanApiError("PERIOD_CLOSED", `Fiscal period ${period.id} is '${period.status}' and closed for invoicing.`, {
              fiscal_period_id: period.id,
              period_status: period.status,
            });
          }
          if (payload.issue_date < period.start_date || payload.issue_date > period.end_date) {
            throw new MizanApiError("PERIOD_CLOSED", `Issue date ${payload.issue_date} falls outside fiscal period bounds.`, {
              accounting_date: payload.issue_date,
            });
          }

          const partyRes = await tx.query<{ id: string; is_active: boolean; party_kind: string }>(
            `SELECT id, is_active, party_kind FROM public.accounting_entity_party_links
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, payload.party_id]
          );
          const party = partyRes.rows[0];
          if (!party) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Customer not found within authorized entity scope.", {
              resource_type: "customer",
            });
          }
          if (!party.is_active) {
            throw new MizanApiError("VALIDATION_FAILED", "Customer is archived/inactive and cannot be invoiced.");
          }
          if (party.party_kind !== "customer" && party.party_kind !== "both") {
            throw new MizanApiError("VALIDATION_FAILED", "Party link must have role 'customer' or 'both' for sales invoices.");
          }

          const currRes = await tx.query<{ code: string; minor_unit_scale: number; is_base: boolean }>(
            `SELECT code, minor_unit_scale, is_base FROM public.currencies WHERE accounting_entity_id = $1`,
            [aeId]
          );
          const baseCurrencies = currRes.rows.filter((c) => c.is_base);
          if (baseCurrencies.length !== 1) {
            throw new MizanApiError("CONFLICT", "Accounting entity must have exactly one configured base currency.", {
              conflict_reason: "BASE_CURRENCY_NOT_CONFIGURED",
            });
          }
          const txnCurrency = currRes.rows.find((c) => c.code === payload.currency_code);
          if (!txnCurrency) {
            throw new MizanApiError("CONFLICT", `Currency '${payload.currency_code}' is not configured for this accounting entity.`, {
              conflict_reason: "CURRENCY_NOT_CONFIGURED",
            });
          }
          const normalizedFx = normalizeExchangeRate(payload.exchange_rate);
          if (txnCurrency.is_base && normalizedFx !== "1.000000") {
            throw new MizanApiError("VALIDATION_FAILED", "Base currency invoices must have exchange_rate = 1.000000.");
          }

          let subtotal = 0n;
          let taxTotal = 0n;
          let totalCost = 0n;
          const computedLines: {
            readonly lineNo: number;
            readonly itemId: string | null;
            readonly warehouseId: string | null;
            readonly description: string;
            readonly quantityScaled: bigint;
            readonly unitScale: number;
            readonly unitPriceMinor: bigint;
            readonly lineGrossMinor: bigint;
            readonly taxRateBps: number;
            readonly taxAmountMinor: bigint;
            readonly unitCostMinor: bigint | null;
            readonly lineCostMinor: bigint;
          }[] = [];

          for (let i = 0; i < payload.lines.length; i++) {
            const line = payload.lines[i]!;
            let itemId: string | null = line.item_id ?? null;
            let warehouseId: string | null = line.warehouse_id ?? null;

            if (itemId) {
              const itemRes = await tx.query<{ id: string; is_active: boolean; item_type: string }>(
                `SELECT id, is_active, item_type FROM public.items
                 WHERE accounting_entity_id = $1 AND id = $2`,
                [aeId, itemId]
              );
              const item = itemRes.rows[0];
              if (!item) {
                throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", `Item ${itemId} not found in entity.`, {
                  resource_type: "item",
                });
              }
              if (!item.is_active) {
                throw new MizanApiError("VALIDATION_FAILED", `Item ${itemId} is deactivated and cannot be sold.`);
              }
              if (item.item_type === "stock" && !warehouseId) {
                throw new MizanApiError("VALIDATION_FAILED", `Stock item line ${i + 1} requires a warehouse_id.`);
              }
            }
            if (warehouseId) {
              const whRes = await tx.query<{ id: string; status: string }>(
                `SELECT id, status FROM public.warehouses
                 WHERE accounting_entity_id = $1 AND id = $2`,
                [aeId, warehouseId]
              );
              const wh = whRes.rows[0];
              if (!wh) {
                throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", `Warehouse ${warehouseId} not found in entity.`, {
                  resource_type: "warehouse",
                });
              }
              if (wh.status !== "active") {
                throw new MizanApiError("CONFLICT", `Warehouse ${warehouseId} is '${wh.status}' and cannot be used for sales.`, {
                  conflict_reason: "WAREHOUSE_NOT_ACTIVE",
                });
              }
            }

            const qtyScaled = parseBigIntMinorString(line.quantity_scaled, "quantity_scaled");
            const unitPrice = parseBigIntMinorString(line.unit_price_minor, "unit_price_minor");
            const lineGross = computeLineGrossMinor(qtyScaled, unitPrice, line.unit_scale);
            const lineTax = computeTaxMinor(lineGross, line.tax_rate_bps);
            subtotal = safeAdd(subtotal, lineGross);
            taxTotal = safeAdd(taxTotal, lineTax);
            let unitCostMinor: bigint | null = null;
            let lineCostMinor = 0n;
            if (line.unit_cost_minor !== undefined) {
              unitCostMinor = parseBigIntMinorString(line.unit_cost_minor, "unit_cost_minor");
              lineCostMinor = computeLineGrossMinor(qtyScaled, unitCostMinor, line.unit_scale);
              totalCost = safeAdd(totalCost, lineCostMinor);
            }
            computedLines.push({
              lineNo: i + 1,
              itemId,
              warehouseId,
              description: line.description.trim(),
              quantityScaled: qtyScaled,
              unitScale: line.unit_scale,
              unitPriceMinor: unitPrice,
              lineGrossMinor: lineGross,
              taxRateBps: line.tax_rate_bps,
              taxAmountMinor: lineTax,
              unitCostMinor,
              lineCostMinor,
            });
          }
          const grandTotal = safeAdd(subtotal, taxTotal);
          const grossMargin = safeSubtract(subtotal, totalCost);

          const invoiceId = randomUUID();
          const seq = await allocateSequenceInTx(tx, aeId, ctx.entity.site_code, "SINV");
          const docNum = formatDocumentNumber("SINV", ctx.entity.site_code, seq);
          const attribution = buildServerDocumentAttribution({
            documentNumber: docNum,
            entity: ctx.entity,
            actor: ctx.actor,
            nowUtcIso,
          });
          const isLocalDraft = executionMode === "CLOUD_LINKED_LOCAL_DRAFT";
          const baseAmountMinor = convertMinorToBase(
            grandTotal,
            normalizedFx,
            txnCurrency.minor_unit_scale,
            baseCurrencies[0]!.minor_unit_scale
          );

          await tx.query(
            `INSERT INTO public.sales_invoices (
               id, accounting_entity_id, site_id, document_number, status,
               party_link_id, fiscal_period_id, issue_date, due_date,
               currency_code, exchange_rate, subtotal_minor, tax_total_minor,
               grand_total_minor, base_amount_minor, total_cost_minor, notes, idempotency_key, request_hash,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1,$2,$3,$4,'draft',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
               $19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30
             )`,
            [
              invoiceId,
              aeId,
              ctx.entity.site_id,
              docNum,
              payload.party_id,
              period.id,
              payload.issue_date,
              payload.due_date,
              payload.currency_code,
              normalizedFx,
              subtotal.toString(),
              taxTotal.toString(),
              grandTotal.toString(),
              baseAmountMinor.toString(),
              totalCost.toString(),
              payload.notes ?? null,
              idempotencyKey,
              requestHash,
              ctx.entity.accounting_entity_name,
              ctx.entity.legal_entity_id,
              ctx.entity.legal_entity_name,
              ctx.entity.site_code,
              ctx.entity.site_name,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          for (const line of computedLines) {
            await tx.query(
              `INSERT INTO public.sales_invoice_lines (
                 accounting_entity_id, sales_invoice_id, line_no, item_id, warehouse_id, description,
                 quantity_scaled, unit_scale, unit_price_minor, line_gross_minor,
                 tax_rate_bps, tax_amount_minor, unit_cost_minor, line_cost_minor
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
              [
                aeId,
                invoiceId,
                line.lineNo,
                line.itemId,
                line.warehouseId,
                line.description,
                line.quantityScaled.toString(),
                line.unitScale,
                line.unitPriceMinor.toString(),
                line.lineGrossMinor.toString(),
                line.taxRateBps,
                line.taxAmountMinor.toString(),
                line.unitCostMinor !== null ? line.unitCostMinor.toString() : "0",
                line.lineCostMinor.toString(),
              ]
            );
          }

          await appendAuditInTx(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "sales_invoice.create",
            entityTable: "sales_invoices",
            entityId: invoiceId,
            documentNumber: docNum,
            summary: `Created draft sales invoice ${docNum} total=${grandTotal.toString()} ${payload.currency_code}`,
            requestId: meta.request_id,
          });

          const fullRecord: Record<string, unknown> = {
            id: invoiceId,
            document_number: docNum,
            status: "draft",
            party_id: payload.party_id,
            issue_date: payload.issue_date,
            due_date: payload.due_date,
            currency_code: payload.currency_code,
            subtotal_minor: subtotal.toString(),
            tax_total_minor: taxTotal.toString(),
            grand_total_minor: grandTotal.toString(),
            total_cost_minor: totalCost.toString(),
            gross_margin_minor: grossMargin.toString(),
            attribution,
            created_at_utc: nowUtcIso,
          };

          const projected = SalesInvoiceOutputSchema.parse(projectSensitiveFields(ctx.actor.role_code, fullRecord));
          const responseBody: Record<string, unknown> = {
            ok: true as const,
            command_id: commandId,
            resource_id: invoiceId,
            result_version: 1,
            operation_state: isLocalDraft ? ("LOCAL_DRAFT_STORED" as const) : ("SERVER_ACCEPTED" as const),
            attribution,
            data: projected,
            effects: [{ type: "sales_invoice.draft_saved", resource_id: invoiceId }],
            meta,
          };

          await tx.query(
            `INSERT INTO public.idempotency_records (
               accounting_entity_id, idempotency_key, request_hash, request_hash_version,
               state, resource_id, actor_principal_id, response_digest, response_body
             ) VALUES ($1,$2,$3,$4,'committed',$5,$6,$7,$8::jsonb)`,
            [
              aeId,
              idempotencyKey,
              requestHash,
              REQUEST_HASH_VERSION,
              invoiceId,
              ctx.actor.user_id,
              digestJson(responseBody),
              JSON.stringify(responseBody),
            ]
          );

          return { statusCode: 201, body: responseBody };
        }, ctx.actor.user_id);
      } catch (err) {
        mapPgErrorToMizanApiError(err);
      }
    },

    async upsertProfileAvatar(params): Promise<StoredMediaAsset> {
      try {
        return await withPrincipalAppTransaction(runner, params.principal.principalId, async (tx) => {
          await tx.query(
            `UPDATE public.media_assets
             SET is_active = false, updated_by_user_id = $2, updated_by_name = $3, updated_at_utc = $4
             WHERE scope_type = 'user_avatar' AND owner_principal_id = $1 AND is_active = true`,
            [params.principal.principalId, params.principal.principalId, params.principal.displayName, params.nowUtcIso]
          );

          await tx.query(
            `INSERT INTO public.media_assets (
               id, scope_type, accounting_entity_id, owner_principal_id, storage_key,
               mime_type, size_bytes, sha256_hex, width_px, height_px, is_active,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES ($1,'user_avatar',NULL,$2,$3,$4,$5,$6,$7,$8,true,$2,$9,'self',$10,$2,$9,$10)`,
            [
              params.assetId,
              params.principal.principalId,
              params.storageKey,
              params.mimeType,
              params.sizeBytes,
              params.sha256Hex,
              params.widthPx,
              params.heightPx,
              params.principal.displayName,
              params.nowUtcIso,
            ]
          );

          await tx.query(
            `UPDATE public.principals
             SET avatar_asset_id = $2, updated_at_utc = $3
             WHERE id = $1`,
            [params.principal.principalId, params.assetId, params.nowUtcIso]
          );

          return {
            id: params.assetId,
            scopeType: "user_avatar",
            accountingEntityId: null,
            ownerPrincipalId: params.principal.principalId,
            storageKey: params.storageKey,
            mimeType: params.mimeType,
            sizeBytes: params.sizeBytes,
            sha256Hex: params.sha256Hex,
            widthPx: params.widthPx,
            heightPx: params.heightPx,
            createdAtUtc: params.nowUtcIso,
          };
        });
      } catch (err) {
        mapPgErrorToMizanApiError(err);
      }
    },

    async upsertEntityLogo(params): Promise<StoredMediaAsset> {
      const aeId = params.ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(
          runner,
          aeId,
          async (tx) => {
            await tx.query(
              `UPDATE public.media_assets
               SET is_active = false, updated_by_user_id = $3, updated_by_name = $4, updated_at_utc = $5
               WHERE accounting_entity_id = $1 AND scope_type = $2 AND is_active = true`,
              [aeId, params.scopeType, params.ctx.actor.user_id, params.ctx.actor.display_name, params.nowUtcIso]
            );

            await tx.query(
              `INSERT INTO public.media_assets (
                 id, scope_type, accounting_entity_id, owner_principal_id, storage_key,
                 mime_type, size_bytes, sha256_hex, width_px, height_px, is_active,
                 created_by_user_id, created_by_name, created_by_role, created_at_utc,
                 updated_by_user_id, updated_by_name, updated_at_utc
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$4,$11,$12,$13,$4,$11,$13)`,
              [
                params.assetId,
                params.scopeType,
                aeId,
                params.ctx.actor.user_id,
                params.storageKey,
                params.mimeType,
                params.sizeBytes,
                params.sha256Hex,
                params.widthPx,
                params.heightPx,
                params.ctx.actor.display_name,
                params.ctx.actor.role_code,
                params.nowUtcIso,
              ]
            );

            if (params.scopeType === "entity_logo") {
              await tx.query(
                `UPDATE public.accounting_entities
                 SET logo_asset_id = $2, updated_at_utc = $3
                 WHERE id = $1`,
                [aeId, params.assetId, params.nowUtcIso]
              );
            } else if (params.scopeType === "legal_entity_logo" && params.ctx.entity.legal_entity_id) {
              await tx.query(
                `UPDATE public.legal_entities
                 SET logo_asset_id = $2, updated_at_utc = $3
                 WHERE id = $1`,
                [params.ctx.entity.legal_entity_id, params.assetId, params.nowUtcIso]
              );
            } else if (params.scopeType === "site_logo" && params.siteId) {
              await tx.query(
                `UPDATE public.sites
                 SET logo_asset_id = $3, updated_at_utc = $4
                 WHERE accounting_entity_id = $1 AND id = $2`,
                [aeId, params.siteId, params.assetId, params.nowUtcIso]
              );
            }

            await appendAuditInTx(tx, {
              aeId,
              siteId: params.siteId,
              actorUserId: params.ctx.actor.user_id,
              actorName: params.ctx.actor.display_name,
              actorRole: params.ctx.actor.role_code,
              action: "entity.logo.write",
              entityTable: "media_assets",
              entityId: params.assetId,
              documentNumber: `MEDIA-${params.assetId.slice(0, 8).toUpperCase()}`,
              summary: `Updated ${params.scopeType} (${params.mimeType}, ${params.sizeBytes} bytes)`,
              requestId: params.requestId,
            });

            return {
              id: params.assetId,
              scopeType: params.scopeType,
              accountingEntityId: aeId,
              ownerPrincipalId: params.ctx.actor.user_id,
              storageKey: params.storageKey,
              mimeType: params.mimeType,
              sizeBytes: params.sizeBytes,
              sha256Hex: params.sha256Hex,
              widthPx: params.widthPx,
              heightPx: params.heightPx,
              createdAtUtc: params.nowUtcIso,
            };
          },
          params.ctx.actor.user_id
        );
      } catch (err) {
        mapPgErrorToMizanApiError(err);
      }
    },

    async getPrivateMediaAsset({ accountingEntityId, principalId, assetId }): Promise<StoredMediaAsset | null> {
      return withTenantAppTransaction(
        runner,
        accountingEntityId,
        async (tx) => {
          const res = await tx.query<{
            id: string;
            scope_type: "user_avatar" | "entity_logo" | "legal_entity_logo" | "site_logo";
            accounting_entity_id: string | null;
            owner_principal_id: string;
            storage_key: string;
            mime_type: AllowedImageMimeType;
            size_bytes: string;
            sha256_hex: string;
            width_px: number | null;
            height_px: number | null;
            created_at_utc: unknown;
          }>(
            `SELECT id, scope_type, accounting_entity_id, owner_principal_id, storage_key,
                    mime_type, size_bytes::text, sha256_hex, width_px, height_px, created_at_utc
             FROM public.media_assets
             WHERE id = $1
             LIMIT 1`,
            [assetId]
          );
          const row = res.rows[0];
          if (!row) return null;
          return {
            id: row.id,
            scopeType: row.scope_type,
            accountingEntityId: row.accounting_entity_id,
            ownerPrincipalId: row.owner_principal_id,
            storageKey: row.storage_key,
            mimeType: row.mime_type,
            sizeBytes: Number(row.size_bytes),
            sha256Hex: row.sha256_hex,
            widthPx: row.width_px,
            heightPx: row.height_px,
            createdAtUtc:
              row.created_at_utc instanceof Date
                ? row.created_at_utc.toISOString()
                : String(row.created_at_utc),
          };
        },
        principalId
      );
    },

    async getProfileAvatar(principalId): Promise<StoredMediaAsset | null> {
      return withPrincipalAppTransaction(runner, principalId, async (tx) => {
        const res = await tx.query<{
          id: string;
          scope_type: "user_avatar";
          accounting_entity_id: string | null;
          owner_principal_id: string;
          storage_key: string;
          mime_type: AllowedImageMimeType;
          size_bytes: string;
          sha256_hex: string;
          width_px: number | null;
          height_px: number | null;
          created_at_utc: unknown;
        }>(
          `SELECT ma.id, ma.scope_type, ma.accounting_entity_id, ma.owner_principal_id, ma.storage_key,
                  ma.mime_type, ma.size_bytes::text, ma.sha256_hex, ma.width_px, ma.height_px, ma.created_at_utc
           FROM public.principals p
           JOIN public.media_assets ma
             ON ma.id = p.avatar_asset_id
           WHERE p.id = $1
             AND ma.scope_type = 'user_avatar'
             AND ma.owner_principal_id = $1
             AND ma.is_active = true
           LIMIT 1`,
          [principalId]
        );
        const row = res.rows[0];
        if (!row) return null;
        return {
          id: row.id,
          scopeType: row.scope_type,
          accountingEntityId: row.accounting_entity_id,
          ownerPrincipalId: row.owner_principal_id,
          storageKey: row.storage_key,
          mimeType: row.mime_type,
          sizeBytes: Number(row.size_bytes),
          sha256Hex: row.sha256_hex,
          widthPx: row.width_px,
          heightPx: row.height_px,
          createdAtUtc:
            row.created_at_utc instanceof Date
              ? row.created_at_utc.toISOString()
              : String(row.created_at_utc),
        };
      });
    },

    async postDebitNote({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey);
          if (existing) {
            assertIdempotencyActorMatches(
              existing.actorPrincipalId ?? extractActorPrincipalIdFromBody(existing.responseBody),
              ctx.actor.user_id
            );
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            const stored = existing.responseBody;
            return {
              statusCode: 200 as const,
              body: {
                ...stored,
                data: { ...(stored["data"] as Record<string, unknown>), replayed: true },
              },
            };
          }

          const baseRes = await tx.query<{ code: string; minor_unit_scale: number }>(
            `SELECT code, minor_unit_scale
             FROM public.currencies
             WHERE accounting_entity_id = $1 AND is_base = true
             LIMIT 1`,
            [aeId]
          );
          const baseCurr = baseRes.rows[0];
          if (!baseCurr) {
            throw new MizanApiError("VALIDATION_FAILED", "Base currency is not configured for this accounting entity.");
          }

          const currRes = await tx.query<{ minor_unit_scale: number }>(
            `SELECT minor_unit_scale
             FROM public.currencies
             WHERE accounting_entity_id = $1 AND code = $2
             LIMIT 1`,
            [aeId, payload.currency_code]
          );
          const docCurr = currRes.rows[0];
          if (!docCurr) {
            throw new MizanApiError("VALIDATION_FAILED", `Currency '${payload.currency_code}' is not configured.`);
          }

          const accRes = await tx.query<{ id: string; is_postable: boolean }>(
            `SELECT id, is_postable
             FROM public.ledger_accounts
             WHERE accounting_entity_id = $1 AND id = ANY($2::uuid[])`,
            [aeId, [payload.ap_account_id, payload.offset_account_id]]
          );
          const accMap = new Map(accRes.rows.map((r) => [r.id, r]));
          if (!accMap.get(payload.ap_account_id)?.is_postable || !accMap.get(payload.offset_account_id)?.is_postable) {
            throw new MizanApiError("VALIDATION_FAILED", "Both ap_account_id and offset_account_id must exist and be postable.");
          }
          if (payload.ap_account_id === payload.offset_account_id) {
            throw new MizanApiError("VALIDATION_FAILED", "ap_account_id and offset_account_id must differ.");
          }

          const amountMinor = parseBigIntMinorString(payload.amount_minor, "amount_minor");
          const rateNorm = normalizeExchangeRate(payload.exchange_rate);
          const baseAmountMinor = convertMinorToBase(
            amountMinor,
            rateNorm,
            docCurr.minor_unit_scale,
            baseCurr.minor_unit_scale
          );

          const validatedLines: ValidatedPostingLine[] = [
            {
              accountId: payload.ap_account_id,
              currencyCode: payload.currency_code,
              amountMinor,
              exchangeRate: rateNorm,
              baseAmountMinor,
              isFxPosition: false,
            },
            {
              accountId: payload.offset_account_id,
              currencyCode: payload.currency_code,
              amountMinor: -amountMinor,
              exchangeRate: rateNorm,
              baseAmountMinor: -baseAmountMinor,
              isFxPosition: false,
            },
          ];
          validateDoubleEntryPostings(baseCurr.code, validatedLines);

          const jeSeq = await allocateSequenceInTx(tx, aeId, ctx.entity.site_code, "JE");
          const entrySeq = await allocateSequenceInTx(tx, aeId, "GLOBAL", "JE_ENTRY_NUM");
          const dnSeq = await allocateSequenceInTx(tx, aeId, ctx.entity.site_code, "DN");
          const jeDocNum = formatDocumentNumber("JE", ctx.entity.site_code, jeSeq);
          const dnDocNum = formatDocumentNumber("DN", ctx.entity.site_code, dnSeq);

          const jeId = randomUUID();
          const dnId = randomUUID();

          await tx.query(
            `INSERT INTO public.journal_entries (
               id, accounting_entity_id, site_id, document_number, entry_number,
               fiscal_period_id, entry_date, description,
               idempotency_key, request_hash, request_hash_version, reversal_of_id,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8,
               $9, $10, $11, NULL,
               $12, $13, $14,
               $15, $16,
               $17, $18, $19, $20,
               $17, $18, $20
             )`,
            [
              jeId,
              aeId,
              ctx.entity.site_id,
              jeDocNum,
              entrySeq.toString(),
              payload.fiscal_period_id,
              payload.issue_date,
              `Debit Note ${dnDocNum}: ${payload.reason}`,
              `dn-je:${idempotencyKey}`,
              requestHash,
              REQUEST_HASH_VERSION,
              ctx.entity.accounting_entity_name,
              ctx.entity.legal_entity_id,
              ctx.entity.legal_entity_name,
              ctx.entity.site_code,
              ctx.entity.site_name,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
            ]
          );

          for (let i = 0; i < validatedLines.length; i++) {
            const line = validatedLines[i]!;
            await tx.query(
              `INSERT INTO public.postings (
                 accounting_entity_id, journal_entry_id, line_no, account_id,
                 currency_code, amount_minor, exchange_rate, base_amount_minor, memo
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
              [
                aeId,
                jeId,
                i + 1,
                line.accountId,
                line.currencyCode,
                line.amountMinor.toString(),
                line.exchangeRate,
                line.baseAmountMinor.toString(),
                i === 0 ? `AP Reduction (${dnDocNum})` : payload.reason,
              ]
            );
          }

          await tx.query(
            `INSERT INTO public.debit_notes (
               id, accounting_entity_id, site_id, document_number, party_link_id,
               supplier_invoice_id, fiscal_period_id, issue_date,
               currency_code, exchange_rate, amount_minor, base_amount_minor,
               status, reason, journal_entry_id, idempotency_key, request_hash,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8,
               $9, $10, $11, $12,
               'posted', $13, $14, $15, $16,
               $17, $18, $19,
               $20, $21,
               $22, $23, $24, $25,
               $22, $23, $25
             )`,
            [
              dnId,
              aeId,
              ctx.entity.site_id,
              dnDocNum,
              payload.party_link_id,
              payload.supplier_invoice_id ?? null,
              payload.fiscal_period_id,
              payload.issue_date,
              payload.currency_code,
              rateNorm,
              amountMinor.toString(),
              baseAmountMinor.toString(),
              payload.reason,
              jeId,
              idempotencyKey,
              requestHash,
              ctx.entity.accounting_entity_name,
              ctx.entity.legal_entity_id,
              ctx.entity.legal_entity_name,
              ctx.entity.site_code,
              ctx.entity.site_name,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
            ]
          );

          const dnAttribution = buildServerDocumentAttribution({
            documentNumber: dnDocNum,
            entity: ctx.entity,
            actor: ctx.actor,
            nowUtcIso,
          });

          const data = DebitNoteOutputSchema.parse({
            id: dnId,
            document_number: dnDocNum,
            party_link_id: payload.party_link_id,
            supplier_invoice_id: payload.supplier_invoice_id ?? null,
            fiscal_period_id: payload.fiscal_period_id,
            issue_date: payload.issue_date,
            currency_code: payload.currency_code,
            exchange_rate: rateNorm,
            amount_minor: amountMinor.toString(),
            base_amount_minor: baseAmountMinor.toString(),
            status: "posted",
            reason: payload.reason,
            journal_entry_id: jeId,
            replayed: false,
            attribution: dnAttribution,
          });

          const responseBody = {
            ok: true,
            command_id: commandId,
            resource_id: dnId,
            operation_state: "CLOUD_POSTED",
            data,
            attribution: dnAttribution,
            meta,
          };

          await tx.query(
            `INSERT INTO public.idempotency_records (
               accounting_entity_id, idempotency_key, request_hash, request_hash_version,
               state, resource_id, actor_principal_id, response_digest, response_body
             ) VALUES ($1, $2, $3, $4, 'committed', $5, $6, $7, $8::jsonb)`,
            [
              aeId,
              idempotencyKey,
              requestHash,
              REQUEST_HASH_VERSION,
              dnId,
              ctx.actor.user_id,
              digestJson(responseBody),
              JSON.stringify(responseBody),
            ]
          );

          await tx.query(
            `SELECT public.fn_append_audit_log($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              aeId,
              ctx.entity.site_id,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              "debit_note.post",
              "debit_notes",
              dnId,
              dnDocNum,
              `Posted pure financial debit note ${dnDocNum} (${amountMinor.toString()} ${payload.currency_code})`,
              meta.request_id,
            ]
          );

          return { statusCode: 201 as const, body: responseBody };
        }, ctx.actor.user_id);
      } catch (err) {
        mapPgErrorToMizanApiError(err);
      }
    },

    async getSubledgerReconciliation({ accountingEntityId, nowUtcIso }): Promise<SubledgerReconciliationReport> {
      try {
        return await withTenantAppTransaction(runner, accountingEntityId, async (tx) => {
          const res = await tx.query<{
            subledger_code: "AR" | "AP" | "INVENTORY" | "CASH";
            control_account_mapped: boolean;
            subledger_minor: string;
            gl_minor: string;
            variance_minor: string;
            reconciled: boolean;
            fail_closed_reason: string | null;
          }>(
            `SELECT subledger_code, control_account_mapped, subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason
             FROM public.v_reconciliation_ar
             UNION ALL
             SELECT subledger_code, control_account_mapped, subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason
             FROM public.v_reconciliation_ap
             UNION ALL
             SELECT subledger_code, control_account_mapped, subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason
             FROM public.v_reconciliation_inventory
             UNION ALL
             SELECT subledger_code, control_account_mapped, subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason
             FROM public.v_reconciliation_cash`
          );

          const rows = res.rows.map((r) => {
            let failReason: string | null = r.fail_closed_reason;
            if (!r.control_account_mapped) {
              failReason = `Control account posting_map for ${r.subledger_code} is not configured (fail-closed: ${r.fail_closed_reason ?? "CONTROL_ACCOUNT_UNMAPPED"}).`;
            } else if (!r.reconciled && !failReason) {
              failReason = `Subledger-to-GL mismatch detected for ${r.subledger_code}: variance_minor=${r.variance_minor}.`;
            } else if (!r.reconciled && failReason === "SUBLEDGER_GL_VARIANCE_MISMATCH") {
              failReason = `Subledger-to-GL mismatch detected for ${r.subledger_code}: variance_minor=${r.variance_minor}.`;
            }
            return {
              subledger_code: r.subledger_code,
              control_account_mapped: r.control_account_mapped,
              subledger_minor: r.subledger_minor,
              gl_minor: r.gl_minor,
              variance_minor: r.variance_minor,
              reconciled: r.reconciled,
              fail_closed_reason: failReason,
            };
          });

          const allReconciled = rows.length === 4 && rows.every((r) => r.reconciled);
          return SubledgerReconciliationReportSchema.parse({
            accounting_entity_id: accountingEntityId,
            generated_at_utc: nowUtcIso,
            overall_status: allReconciled ? "RECONCILED" : "UNRECONCILED_FAIL_CLOSED",
            rows,
          });
        });
      } catch (err) {
        mapPgErrorToMizanApiError(err);
      }
    },

    async getTrialBalance({ accountingEntityId }) {
      return withTenantAppTransaction(runner, accountingEntityId, async (tx) => {
        const res = await tx.query<{
          account_id: string;
          account_code: string;
          account_name: string;
          account_class: string;
          currency_code: string;
          debit_minor: string;
          credit_minor: string;
          net_base_minor: string;
        }>(
          `SELECT account_id, account_code, account_name, account_class, currency_code,
                  debit_minor::text, credit_minor::text, net_base_minor::text
           FROM public.v_trial_balance
           ORDER BY account_code ASC, currency_code ASC`
        );
        return res.rows;
      });
    },

    async listAuditEvents({ accountingEntityId, limit }) {
      const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
      return withTenantAppTransaction(runner, accountingEntityId, async (tx) => {
        const res = await tx.query<Record<string, unknown>>(
          `SELECT id, site_id, actor_user_id, actor_name, actor_role, action,
                  entity_table, entity_id, document_number, summary, request_id, created_at_utc
           FROM public.audit_logs
           ORDER BY created_at_utc DESC
           LIMIT $1`,
          [safeLimit]
        );
        return res.rows;
      });
    },

    o2c: createPgO2cPersistencePort(runner),
    p2p: createPgP2pPersistencePort(runner),
    batch3: createPgBatch3PersistencePort(runner),
    onboarding: createPgOnboardingPersistencePort(runner),
    wave2b: createPgWave2bPersistencePort(runner),
  };
}
