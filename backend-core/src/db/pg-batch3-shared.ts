import { createHash, randomUUID } from "node:crypto";
import {
  AccountingConstraintError,
  MoneyOverflowError,
  assertInt64Range,
  convertMinorToBase,
  normalizeExchangeRate,
  validateDoubleEntryPostings,
  type ValidatedPostingLine,
} from "../accounting/money-engine.js";
import { buildServerDocumentAttribution, type DocumentAttribution } from "../contracts/attribution.js";
import { assertIdempotencyHashMatches, REQUEST_HASH_VERSION } from "../contracts/canonical-hash.js";
import { attachInternalErrorDiagnostic, MizanApiError, type ResponseMeta } from "../contracts/error-catalog.js";
import type { TrustedRequestContext } from "../security/trusted-context.js";
import type { SqlExecutor } from "./pg-migrator.js";
import {
  assertIdempotencyActorMatches,
  extractActorPrincipalIdFromBody,
  formatDocumentNumber,
} from "./persistence-port.js";

export function digestJson(obj: unknown): string {
  return createHash("sha256").update(JSON.stringify(obj), "utf8").digest("hex");
}

export function normalizeDate(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  const s = String(val);
  return s.length >= 10 ? s.slice(0, 10) : s;
}

export function normalizeIsoTs(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  const parsed = new Date(String(val));
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

export function safeMultiply(a: bigint, b: bigint): bigint {
  return assertInt64Range(a * b);
}

export function divideRoundHalfAway(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new MizanApiError("VALIDATION_FAILED", "Division denominator must be strictly positive.");
  }
  const neg = numerator < 0n;
  const absNum = neg ? -numerator : numerator;
  const quotient = absNum / denominator;
  const remainder = absNum % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  return assertInt64Range(neg ? -rounded : rounded);
}

export function mapBatch3PgError(err: unknown): never {
  if (err instanceof MizanApiError) throw err;
  if (err instanceof AccountingConstraintError || err instanceof MoneyOverflowError) throw err;

  const throwMapped = (apiErr: MizanApiError): never => {
    throw attachInternalErrorDiagnostic(apiErr, err);
  };

  const pgErr = err as { code?: string; message?: string; constraint?: string };
  const msg = pgErr?.message ?? "";
  const code = pgErr?.code ?? "";

  if (msg.includes("PERIOD_CLOSED")) {
    throwMapped(new MizanApiError("PERIOD_CLOSED", "Fiscal period is closed or does not cover the document date."));
  }
  if (
    msg.includes("POSTED_DOCUMENT_IMMUTABLE") ||
    msg.includes("APPEND_ONLY_VIOLATION") ||
    msg.includes("CHILD_LINE_REPARENT_FORBIDDEN") ||
    msg.includes("INVALID_REVERSAL_MUTATION") ||
    msg.includes("DOCUMENT_IDENTITY_IMMUTABLE")
  ) {
    throwMapped(
      new MizanApiError("CONFLICT", "Posted or append-only accounting records cannot be modified.", {
        conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
      })
    );
  }
  if (
    msg.includes("DOUBLE_REVERSAL_FORBIDDEN") ||
    pgErr?.constraint?.includes("reversal_of")
  ) {
    throwMapped(
      new MizanApiError("CONFLICT", "Document has already been reversed.", {
        conflict_reason: "ALREADY_REVERSED",
      })
    );
  }
  if (pgErr?.constraint === "uq_fixed_assets_ae_source") {
    throwMapped(
      new MizanApiError("CONFLICT", "Asset source has already been capitalized (duplicate capitalization blocked).", {
        conflict_reason: "DUPLICATE_CAPITALIZATION",
      })
    );
  }
  if (pgErr?.constraint === "uq_depr_run_lines_active_asset_period") {
    throwMapped(
      new MizanApiError("CONFLICT", "An active posted depreciation run already exists for an asset in this fiscal period.", {
        conflict_reason: "DUPLICATE_DEPRECIATION_RUN",
      })
    );
  }
  if (pgErr?.constraint === "uq_fixed_asset_disposals_accounting_entity_id_fixed_asset_id_key" || pgErr?.constraint?.includes("fixed_asset_disposals_accounting_entity_id_fixed_asset_id")) {
    throwMapped(
      new MizanApiError("CONFLICT", "Fixed asset has already been disposed.", {
        conflict_reason: "ALREADY_DISPOSED",
      })
    );
  }
  if (pgErr?.constraint?.includes("bank_statement_imports_accounting_entity_id_bank_account_id_f")) {
    throwMapped(
      new MizanApiError("CONFLICT", "Bank statement file (SHA-256) has already been imported for this bank account.", {
        conflict_reason: "DUPLICATE_BANK_STATEMENT",
      })
    );
  }
  if (pgErr?.constraint === "chk_expenses_maker_checker_approval" || pgErr?.constraint === "chk_depreciation_runs_maker_checker") {
    throwMapped(
      new MizanApiError("FORBIDDEN", "Maker-Checker policy forbids approving or closing your own record.")
    );
  }
  if (code === "23505") {
    throwMapped(
      new MizanApiError("CONFLICT", "A record with the same unique key already exists.", {
        conflict_reason: "UNIQUE_VIOLATION",
      })
    );
  }
  if (code === "23503") {
    throwMapped(new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Referenced resource was not found within the authorized entity scope."));
  }
  if (code === "23514" || code === "22003" || code === "22P02") {
    throwMapped(new MizanApiError("VALIDATION_FAILED", `Submitted data violates structural or financial rules: ${msg}`));
  }
  if (code === "42501") {
    throwMapped(new MizanApiError("FORBIDDEN", "Operation is not permitted for the current security context."));
  }
  if (code === "40001" || code === "40P01") {
    throwMapped(
      new MizanApiError("CONFLICT", "Concurrent modification detected; please retry safely.", {
        conflict_reason: "CONCURRENCY_CONFLICT",
      })
    );
  }
  throw attachInternalErrorDiagnostic(
    new MizanApiError("INTERNAL", "Unexpected database failure during Batch 3 transaction."),
    err
  );
}

export async function lookupIdempotency(
  tx: SqlExecutor,
  aeId: string,
  idempotencyKey: string,
  requestHash: string,
  currentActorId?: string
): Promise<Record<string, unknown> | null> {
  const res = await tx.query<{
    request_hash: string;
    request_hash_version: number;
    actor_principal_id: string | null;
    session_principal_id: string | null;
    response_body: Record<string, unknown>;
  }>(
    `SELECT request_hash,
            request_hash_version,
            actor_principal_id,
            NULLIF(current_setting('app.principal_id', true), '') AS session_principal_id,
            response_body
     FROM public.idempotency_records
     WHERE accounting_entity_id = $1 AND idempotency_key = $2
     LIMIT 1`,
    [aeId, idempotencyKey]
  );
  const row = res.rows[0];
  if (!row) return null;
  const effectiveActorId = currentActorId ?? row.session_principal_id;
  if (effectiveActorId) {
    assertIdempotencyActorMatches(
      row.actor_principal_id ?? extractActorPrincipalIdFromBody(row.response_body),
      effectiveActorId
    );
  }
  assertIdempotencyHashMatches({
    storedHash: row.request_hash,
    incomingHash: requestHash,
    requestHashVersion: row.request_hash_version,
  });
  return row.response_body;
}

export async function commitIdempotency(
  tx: SqlExecutor,
  aeId: string,
  idempotencyKey: string,
  requestHash: string,
  resourceId: string,
  responseBody: Record<string, unknown>,
  actorPrincipalId?: string
): Promise<void> {
  const resolvedActorId = actorPrincipalId ?? extractActorPrincipalIdFromBody(responseBody);
  await tx.query(
    `INSERT INTO public.idempotency_records (
       accounting_entity_id, idempotency_key, request_hash, request_hash_version,
       state, resource_id, actor_principal_id, response_digest, response_body
     ) VALUES ($1, $2, $3, $4, 'committed', $5, COALESCE($6::uuid, NULLIF(current_setting('app.principal_id', true), '')::uuid), $7, $8::jsonb)`,
    [
      aeId,
      idempotencyKey,
      requestHash,
      REQUEST_HASH_VERSION,
      resourceId,
      resolvedActorId,
      digestJson(responseBody),
      JSON.stringify(responseBody),
    ]
  );
}

export async function allocateSequence(
  tx: SqlExecutor,
  aeId: string,
  siteScope: string | null,
  seriesCode: string
): Promise<bigint> {
  const res = await tx.query<{ seq: string }>(
    `SELECT public.fn_allocate_document_sequence($1, $2, $3)::text AS seq`,
    [aeId, siteScope ?? "GLOBAL", seriesCode]
  );
  return BigInt(res.rows[0]!.seq);
}

export async function appendAuditLog(
  tx: SqlExecutor,
  ctx: TrustedRequestContext,
  params: {
    readonly action: string;
    readonly table: string;
    readonly entityId: string;
    readonly documentNumber: string | null;
    readonly summary: string;
    readonly requestId: string;
  }
): Promise<void> {
  await tx.query(
    `SELECT public.fn_append_audit_log($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      ctx.entity.accounting_entity_id,
      ctx.entity.site_id,
      ctx.actor.user_id,
      ctx.actor.display_name,
      ctx.actor.role_code,
      params.action,
      params.table,
      params.entityId,
      params.documentNumber,
      params.summary,
      params.requestId,
    ]
  );
}

export async function getBaseCurrency(
  tx: SqlExecutor,
  aeId: string
): Promise<{ readonly code: string; readonly minorUnitScale: number }> {
  const res = await tx.query<{ code: string; minor_unit_scale: number }>(
    `SELECT code, minor_unit_scale
     FROM public.currencies
     WHERE accounting_entity_id = $1 AND is_base = true`,
    [aeId]
  );
  if (res.rows.length !== 1) {
    throw new MizanApiError(
      "VALIDATION_FAILED",
      "Accounting entity must have exactly one configured base currency."
    );
  }
  return { code: res.rows[0]!.code, minorUnitScale: Number(res.rows[0]!.minor_unit_scale) };
}

export async function getCurrencyScale(tx: SqlExecutor, aeId: string, code: string): Promise<number> {
  const res = await tx.query<{ minor_unit_scale: number }>(
    `SELECT minor_unit_scale FROM public.currencies WHERE accounting_entity_id = $1 AND code = $2 LIMIT 1`,
    [aeId, code]
  );
  if (!res.rows[0]) {
    throw new MizanApiError("VALIDATION_FAILED", `Currency '${code}' is not configured in this entity.`);
  }
  return Number(res.rows[0].minor_unit_scale);
}

export async function getPostingMapAccountId(
  tx: SqlExecutor,
  aeId: string,
  mappingKey: string
): Promise<string> {
  const res = await tx.query<{ account_id: string }>(
    `SELECT account_id
     FROM public.posting_maps
     WHERE accounting_entity_id = $1 AND mapping_key = $2 AND is_active = true
     LIMIT 1`,
    [aeId, mappingKey]
  );
  if (!res.rows[0]) {
    throw new MizanApiError(
      "VALIDATION_FAILED",
      `Posting map '${mappingKey}' is not configured (CON-13 fail-closed: configure Chart of Accounts posting map first).`
    );
  }
  return res.rows[0].account_id;
}

export async function verifyPostableAccount(
  tx: SqlExecutor,
  aeId: string,
  accountId: string,
  expectedCurrency?: string
): Promise<{ id: string; code: string; name: string; accountClass: string; currencyCode: string }> {
  const res = await tx.query<{
    id: string;
    code: string;
    name: string;
    account_class: string;
    currency_code: string;
    is_postable: boolean;
    is_active: boolean;
  }>(
    `SELECT id, code, name, account_class, currency_code, is_postable, is_active
     FROM public.ledger_accounts
     WHERE accounting_entity_id = $1 AND id = $2
     LIMIT 1`,
    [aeId, accountId]
  );
  const row = res.rows[0];
  if (!row || !row.is_active || !row.is_postable) {
    throw new MizanApiError("VALIDATION_FAILED", `Ledger account '${accountId}' is missing, inactive, or non-postable.`);
  }
  if (expectedCurrency && row.currency_code !== expectedCurrency) {
    throw new MizanApiError(
      "VALIDATION_FAILED",
      `Ledger account ${row.code} currency '${row.currency_code}' does not match expected '${expectedCurrency}'.`
    );
  }
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    accountClass: row.account_class,
    currencyCode: row.currency_code,
  };
}

export async function postBalancedJournalEntry(params: {
  readonly tx: SqlExecutor;
  readonly ctx: TrustedRequestContext;
  readonly fiscalPeriodId: string;
  readonly entryDate: string;
  readonly description: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly nowUtcIso: string;
  readonly lines: readonly {
    readonly accountId: string;
    readonly currencyCode: string;
    readonly amountMinor: bigint;
    readonly exchangeRate: string;
    readonly baseAmountMinor: bigint;
    readonly exchangeRateRevisionId?: string | null;
    readonly memo: string;
  }[];
}): Promise<{ readonly journalEntryId: string; readonly documentNumber: string }> {
  const { tx, ctx } = params;
  const aeId = ctx.entity.accounting_entity_id;
  const baseCurr = await getBaseCurrency(tx, aeId);

  const nonZeroLines = params.lines.filter((l) => l.amountMinor !== 0n && l.baseAmountMinor !== 0n);
  if (nonZeroLines.length < 2) {
    throw new MizanApiError("VALIDATION_FAILED", "Journal entry requires at least 2 non-zero posting lines.");
  }

  const validated: ValidatedPostingLine[] = nonZeroLines.map((l) => ({
    accountId: l.accountId,
    currencyCode: l.currencyCode,
    amountMinor: l.amountMinor,
    exchangeRate: normalizeExchangeRate(l.exchangeRate),
    baseAmountMinor: l.baseAmountMinor,
    isFxPosition: false,
  }));
  validateDoubleEntryPostings(baseCurr.code, validated);

  const jeSeq = await allocateSequence(tx, aeId, ctx.entity.site_code, "JE");
  const entrySeq = await allocateSequence(tx, aeId, "GLOBAL", "JE_ENTRY_NUM");
  const jeDocNum = formatDocumentNumber("JE", ctx.entity.site_code, jeSeq);
  const jeId = randomUUID();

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
      params.fiscalPeriodId,
      params.entryDate,
      params.description,
      params.idempotencyKey,
      params.requestHash,
      REQUEST_HASH_VERSION,
      ctx.entity.accounting_entity_name,
      ctx.entity.legal_entity_id,
      ctx.entity.legal_entity_name,
      ctx.entity.site_code,
      ctx.entity.site_name,
      ctx.actor.user_id,
      ctx.actor.display_name,
      ctx.actor.role_code,
      params.nowUtcIso,
    ]
  );

  for (let i = 0; i < nonZeroLines.length; i++) {
    const line = nonZeroLines[i]!;
    await tx.query(
      `INSERT INTO public.postings (
         accounting_entity_id, journal_entry_id, line_no, account_id,
         currency_code, amount_minor, exchange_rate, exchange_rate_revision_id, base_amount_minor, memo
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        aeId,
        jeId,
        i + 1,
        line.accountId,
        line.currencyCode,
        line.amountMinor.toString(),
        normalizeExchangeRate(line.exchangeRate),
        line.exchangeRateRevisionId ?? null,
        line.baseAmountMinor.toString(),
        line.memo,
      ]
    );
  }

  return { journalEntryId: jeId, documentNumber: jeDocNum };
}

export function buildAttribution(
  documentNumber: string,
  ctx: TrustedRequestContext,
  nowUtcIso: string
): DocumentAttribution {
  return buildServerDocumentAttribution({
    documentNumber,
    entity: ctx.entity,
    actor: ctx.actor,
    nowUtcIso,
  });
}

export function computeBaseAmount(
  amountMinor: bigint,
  exchangeRate: string,
  txnCurrencyCode: string,
  txnScale: number,
  baseCurrencyCode: string,
  baseScale: number
): bigint {
  if (txnCurrencyCode === baseCurrencyCode && normalizeExchangeRate(exchangeRate) === "1.000000") {
    return amountMinor;
  }
  return convertMinorToBase(amountMinor, normalizeExchangeRate(exchangeRate), txnScale, baseScale);
}

export async function buildReplayResult(
  tx: SqlExecutor,
  aeId: string,
  idempotencyKey: string,
  requestHash: string,
  currentActorId?: string
): Promise<{ statusCode: 200; body: Record<string, unknown> } | null> {
  const existing = await lookupIdempotency(tx, aeId, idempotencyKey, requestHash, currentActorId);
  if (!existing) return null;
  const data = existing["data"];
  const cloned =
    data && typeof data === "object" && !Array.isArray(data)
      ? { ...existing, data: { ...(data as Record<string, unknown>), replayed: true } }
      : existing;
  return { statusCode: 200, body: cloned };
}

export function wrapResponse(params: {
  readonly commandId: string;
  readonly resourceId: string;
  readonly operationState: string;
  readonly data: Record<string, unknown>;
  readonly attribution?: DocumentAttribution;
  readonly meta: ResponseMeta;
}): Record<string, unknown> {
  return {
    ok: true,
    command_id: params.commandId,
    resource_id: params.resourceId,
    operation_state: params.operationState,
    data: params.data,
    ...(params.attribution ? { attribution: params.attribution } : {}),
    meta: params.meta,
  };
}
