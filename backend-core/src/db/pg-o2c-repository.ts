import { createHash, randomUUID } from "node:crypto";
import {
  AccountingConstraintError,
  MoneyOverflowError,
  assertInt64Range,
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
import { assertIdempotencyHashMatches, REQUEST_HASH_VERSION } from "../contracts/canonical-hash.js";
import { attachInternalErrorDiagnostic, MizanApiError } from "../contracts/error-catalog.js";
import {
  AllocationOutputSchema,
  CashReceiptOutputSchema,
  CustomerOutputSchema,
  EntityContextOutputSchema,
  ItemOutputSchema,
  SalesInvoiceDetailOutputSchema,
  SalesReturnOutputSchema,
  WarehouseOutputSchema,
} from "../contracts/o2c-schemas.js";
import { getRolePermissions, projectSensitiveFields } from "../security/permissions.js";
import type { MizanO2cPersistencePort } from "./o2c-port.js";
import {
  assertIdempotencyActorMatches,
  extractActorPrincipalIdFromBody,
  formatDocumentNumber,
} from "./persistence-port.js";
import type { SqlExecutor } from "./pg-migrator.js";
import { withTenantAppTransaction, type PgSessionRunner } from "./pg-repository.js";

type PgQueryRunner = PgSessionRunner;
type PgTxClient = SqlExecutor;

function safeMultiply(a: bigint, b: bigint): bigint {
  return assertInt64Range(a * b);
}

function divideRoundHalfAway(numerator: bigint, denominator: bigint): bigint {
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

function normalizeDate(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  const s = String(val);
  return s.length >= 10 ? s.slice(0, 10) : s;
}

function normalizeIsoTs(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  const s = String(val);
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

function digestJson(obj: unknown): string {
  return createHash("sha256").update(JSON.stringify(obj), "utf8").digest("hex");
}

function pow10BigInt(scale: number): bigint {
  let acc = 1n;
  for (let i = 0; i < scale; i++) acc *= 10n;
  return acc;
}

function mapO2cPgError(err: unknown): never {
  if (err instanceof MizanApiError) throw err;
  if (err instanceof AccountingConstraintError) throw err;
  if (err instanceof MoneyOverflowError) throw err;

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
    throwMapped(new MizanApiError("CONFLICT", "Posted or append-only accounting records cannot be modified.", {
      conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
    }));
  }
  if (msg.includes("ITEM_IMMUTABLE_AFTER_STOCK_MOVEMENT")) {
    throwMapped(new MizanApiError("CONFLICT", "Item costing and inventory attributes cannot be modified after stock movements.", {
      conflict_reason: "ITEM_IMMUTABLE_AFTER_STOCK_MOVEMENT",
    }));
  }
  if (msg.includes("OVER_RETURN") || msg.includes("RETURN_QTY_EXCEEDED")) {
    throwMapped(new MizanApiError("CONFLICT", "Return quantity exceeds remaining returnable invoice quantity.", {
      conflict_reason: "OVER_RETURN_FORBIDDEN",
    }));
  }
  if (msg.includes("RECEIPT_OVER_ALLOCATION") || msg.includes("INVOICE_OVER_ALLOCATION")) {
    throwMapped(new MizanApiError("CONFLICT", "Allocation amount exceeds available receipt or invoice balance.", {
      conflict_reason: "OVER_ALLOCATION_FORBIDDEN",
    }));
  }
  if (msg.includes("ALLOCATION_CURRENCY_MISMATCH") || msg.includes("ALLOCATION_PARTY_MISMATCH")) {
    throwMapped(new MizanApiError("VALIDATION_FAILED", "Allocation party and currency must match the receipt and sales invoice."));
  }
  if (msg.includes("ALLOCATION_REQUIRES_POSTED_INVOICE") || msg.includes("ALLOCATION_REQUIRES_NON_REVERSAL_RECEIPT")) {
    throwMapped(new MizanApiError("CONFLICT", "Allocations require both a posted cash receipt and a posted sales invoice.", {
      conflict_reason: "ALLOCATION_STATE_CONFLICT",
    }));
  }
  if (msg.includes("NEGATIVE_STOCK_FORBIDDEN")) {
    throwMapped(new MizanApiError("CONFLICT", "Insufficient warehouse stock for this operation.", {
      conflict_reason: "INSUFFICIENT_STOCK",
    }));
  }
  if (
    msg.includes("WAREHOUSE_NOT_ACTIVE") ||
    msg.includes("WAREHOUSE_CLOSED_IMMUTABLE") ||
    msg.includes("WAREHOUSE_CLOSE_REQUIRES_ZERO_STOCK") ||
    msg.includes("WAREHOUSE_ARCHIVED_EDIT_FORBIDDEN") ||
    msg.includes("WAREHOUSE_HAS_NEGATIVE_STOCK") ||
    msg.includes("WAREHOUSE_HAS_PENDING_OPERATIONS")
  ) {
    throwMapped(new MizanApiError("CONFLICT", "Warehouse status or remaining stock prevents this transition.", {
      conflict_reason: "WAREHOUSE_LIFECYCLE_CONFLICT",
    }));
  }
  if (code === "23505") {
    throwMapped(new MizanApiError("CONFLICT", "A record with the same unique key already exists.", {
      conflict_reason: "UNIQUE_VIOLATION",
    }));
  }
  if (code === "23503") {
    throwMapped(new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Referenced resource was not found within the authorized entity scope."));
  }
  if (code === "23514" || code === "22003" || code === "22P02") {
    throwMapped(new MizanApiError("VALIDATION_FAILED", "Submitted data violates financial or structural validation rules."));
  }
  if (code === "42501") {
    throwMapped(new MizanApiError("FORBIDDEN", "Operation is not permitted for the current security context."));
  }
  if (code === "40001" || code === "40P01") {
    throwMapped(new MizanApiError("CONFLICT", "Concurrent modification detected; please retry safely.", {
      conflict_reason: "CONCURRENCY_CONFLICT",
    }));
  }
  return throwMapped(new MizanApiError("INTERNAL", "An unexpected internal error occurred.", {
    error_category: "INTERNAL",
  }));
}

async function lookupIdempotencyInTx(
  tx: PgTxClient,
  aeId: string,
  key: string,
  currentActorId?: string
): Promise<{
  readonly requestHash: string;
  readonly requestHashVersion: number;
  readonly responseBody: Record<string, unknown>;
} | null> {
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
    [aeId, key]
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
  return {
    requestHash: row.request_hash,
    requestHashVersion: Number(row.request_hash_version),
    responseBody: row.response_body,
  };
}

async function saveIdempotencyInTx(
  tx: PgTxClient,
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
     ) VALUES ($1,$2,$3,$4,'committed',$5,COALESCE($6::uuid, NULLIF(current_setting('app.principal_id', true), '')::uuid),$7,$8::jsonb)`,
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

async function allocateSeq(tx: PgTxClient, aeId: string, siteScope: string | null, seriesCode: string): Promise<bigint> {
  const res = await tx.query<{ seq: string }>(
    `SELECT public.fn_allocate_document_sequence($1::uuid, $2::text, $3::text)::text AS seq`,
    [aeId, siteScope ?? "GLOBAL", seriesCode]
  );
  return BigInt(res.rows[0]!.seq);
}

async function appendAudit(
  tx: PgTxClient,
  params: {
    aeId: string;
    siteId: string | null;
    actorUserId: string;
    actorName: string;
    actorRole: string;
    action: string;
    entityTable: string;
    entityId: string;
    documentNumber: string;
    summary: string;
    requestId: string;
  }
): Promise<void> {
  await tx.query(
    `SELECT public.fn_append_audit_log($1::uuid,$2::uuid,$3::uuid,$4::text,$5::text,$6::text,$7::text,$8::uuid,$9::text,$10::text,$11::text)`,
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

async function appendStateEvent(
  tx: PgTxClient,
  params: {
    aeId: string;
    entityTable: string;
    entityId: string;
    documentNumber: string;
    fromState: string | null;
    toState: string;
    actorUserId: string;
    actorName: string;
    nowUtcIso: string;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO public.document_state_events (
       accounting_entity_id, entity_table, entity_id, document_number,
       from_state, to_state, actor_user_id, actor_name, occurred_at_utc
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      params.aeId,
      params.entityTable,
      params.entityId,
      params.documentNumber,
      params.fromState,
      params.toState,
      params.actorUserId,
      params.actorName,
      params.nowUtcIso,
    ]
  );
}

async function loadPostingMaps(tx: PgTxClient, aeId: string): Promise<Map<string, string>> {
  const res = await tx.query<{ mapping_key: string; account_id: string }>(
    `SELECT mapping_key, account_id
     FROM public.posting_maps
     WHERE accounting_entity_id = $1 AND is_active = true`,
    [aeId]
  );
  const map = new Map<string, string>();
  for (const r of res.rows) map.set(r.mapping_key, r.account_id);
  return map;
}

async function resolveAccountChecked(
  tx: PgTxClient,
  aeId: string,
  accountId: string,
  expectedCurrency: string,
  label: string
): Promise<{ id: string; currencyCode: string; minorUnitScale: number; isFxPosition: boolean }> {
  const res = await tx.query<{
    id: string;
    currency_code: string;
    is_postable: boolean;
    is_active: boolean;
    is_fx_position: boolean;
    minor_unit_scale: number;
  }>(
    `SELECT a.id, a.currency_code, a.is_postable, a.is_active, a.is_fx_position, c.minor_unit_scale
     FROM public.ledger_accounts a
     JOIN public.currencies c
       ON c.accounting_entity_id = a.accounting_entity_id AND c.code = a.currency_code
     WHERE a.accounting_entity_id = $1 AND a.id = $2
     LIMIT 1`,
    [aeId, accountId]
  );
  const acc = res.rows[0];
  if (!acc) {
    throw new MizanApiError("VALIDATION_FAILED", `Required GL account for ${label} (${accountId}) not found in entity.`);
  }
  if (!acc.is_postable || !acc.is_active) {
    throw new MizanApiError("VALIDATION_FAILED", `GL account for ${label} (${accountId}) is inactive or not postable.`);
  }
  if (acc.currency_code !== expectedCurrency) {
    throw new MizanApiError(
      "VALIDATION_FAILED",
      `Currency mismatch for ${label}: account currency ${acc.currency_code} != document currency ${expectedCurrency}.`
    );
  }
  return {
    id: acc.id,
    currencyCode: acc.currency_code,
    minorUnitScale: Number(acc.minor_unit_scale),
    isFxPosition: acc.is_fx_position,
  };
}

async function insertBalancedJournalEntryInTx(
  tx: PgTxClient,
  params: {
    ctx: {
      entity: {
        accounting_entity_id: string;
        accounting_entity_name: string;
        legal_entity_id: string | null;
        legal_entity_name: string | null;
        site_id: string | null;
        site_code: string | null;
        site_name: string | null;
      };
      actor: { user_id: string; display_name: string; role_code: string };
    };
    fiscalPeriodId: string;
    entryDate: string;
    description: string;
    idempotencyKey: string;
    requestHash: string;
    baseCurrencyCode: string;
    lines: readonly (ValidatedPostingLine & { readonly memo: string })[];
    nowUtcIso: string;
  }
): Promise<{ journalEntryId: string; documentNumber: string }> {
  const aeId = params.ctx.entity.accounting_entity_id;
  validateDoubleEntryPostings(params.baseCurrencyCode, params.lines);

  const jeId = randomUUID();
  const docSeq = await allocateSeq(tx, aeId, params.ctx.entity.site_code, "JE");
  const entrySeq = await allocateSeq(tx, aeId, "GLOBAL", "JE_ENTRY_NUM");
  const docNum = formatDocumentNumber("JE", params.ctx.entity.site_code, docSeq);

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
      jeId,
      aeId,
      params.ctx.entity.site_id,
      docNum,
      entrySeq.toString(),
      params.fiscalPeriodId,
      params.entryDate,
      params.description,
      params.idempotencyKey,
      params.requestHash,
      REQUEST_HASH_VERSION,
      params.ctx.entity.accounting_entity_name,
      params.ctx.entity.legal_entity_id,
      params.ctx.entity.legal_entity_name,
      params.ctx.entity.site_code,
      params.ctx.entity.site_name,
      params.ctx.actor.user_id,
      params.ctx.actor.display_name,
      params.ctx.actor.role_code,
      params.nowUtcIso,
      params.ctx.actor.user_id,
      params.ctx.actor.display_name,
      params.nowUtcIso,
      params.ctx.actor.user_id,
      params.ctx.actor.display_name,
      params.nowUtcIso,
    ]
  );

  for (let idx = 0; idx < params.lines.length; idx++) {
    const l = params.lines[idx]!;
    await tx.query(
      `INSERT INTO public.postings (
         accounting_entity_id, journal_entry_id, line_no, account_id,
         currency_code, amount_minor, exchange_rate, base_amount_minor, memo
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        aeId,
        jeId,
        idx + 1,
        l.accountId,
        l.currencyCode,
        l.amountMinor.toString(),
        l.exchangeRate,
        l.baseAmountMinor.toString(),
        l.memo,
      ]
    );
  }

  return { journalEntryId: jeId, documentNumber: docNum };
}

export function createPgO2cPersistencePort(runner: PgQueryRunner): MizanO2cPersistencePort {
  async function loadSalesInvoiceDetailInTx(
    tx: PgTxClient,
    aeId: string,
    invoiceId: string,
    roleCode: string
  ): Promise<Record<string, unknown> | null> {
    const invRes = await tx.query<Record<string, unknown>>(
      `SELECT si.*, wpi.display_name AS customer_name
       FROM public.sales_invoices si
       LEFT JOIN public.accounting_entity_party_links pl
         ON pl.accounting_entity_id = si.accounting_entity_id AND pl.id = si.party_link_id
       LEFT JOIN public.workspace_party_identities wpi
         ON wpi.id = pl.workspace_party_id
       WHERE si.accounting_entity_id = $1 AND si.id = $2
       LIMIT 1`,
      [aeId, invoiceId]
    );
    const inv = invRes.rows[0];
    if (!inv) return null;

    const linesRes = await tx.query<Record<string, unknown>>(
      `SELECT l.*,
              COALESCE((
                SELECT SUM(rl.quantity_scaled)
                FROM public.sales_return_lines rl
                JOIN public.sales_returns sr
                  ON sr.accounting_entity_id = rl.accounting_entity_id AND sr.id = rl.sales_return_id
                WHERE rl.accounting_entity_id = l.accounting_entity_id
                  AND rl.sales_invoice_line_id = l.id
                  AND sr.status = 'posted'
              ), 0)::text AS returned_qty_scaled
       FROM public.sales_invoice_lines l
       WHERE l.accounting_entity_id = $1 AND l.sales_invoice_id = $2
       ORDER BY l.line_no ASC`,
      [aeId, invoiceId]
    );

    const retSumRes = await tx.query<{ total: string }>(
      `SELECT COALESCE(SUM(total_minor), 0)::text AS total
       FROM public.sales_returns
       WHERE accounting_entity_id = $1 AND sales_invoice_id = $2 AND status = 'posted'`,
      [aeId, invoiceId]
    );
    const allocSumRes = await tx.query<{ total: string }>(
      `SELECT COALESCE(SUM(allocated_minor), 0)::text AS total
       FROM public.invoice_payment_allocations
       WHERE accounting_entity_id = $1 AND sales_invoice_id = $2`,
      [aeId, invoiceId]
    );

    const grandTotal = BigInt(String(inv["grand_total_minor"]));
    const subtotal = BigInt(String(inv["subtotal_minor"]));
    const totalCost = BigInt(String(inv["total_cost_minor"] ?? "0"));
    const returnedTotal = BigInt(retSumRes.rows[0]?.total ?? "0");
    const allocatedTotal = BigInt(allocSumRes.rows[0]?.total ?? "0");
    const outstanding = safeSubtract(safeSubtract(grandTotal, returnedTotal), allocatedTotal);
    const grossMargin = safeSubtract(subtotal, totalCost);

    const lines = linesRes.rows.map((l) => {
      const soldQty = BigInt(String(l["quantity_scaled"]));
      const retQty = BigInt(String(l["returned_qty_scaled"] ?? "0"));
      const remQty = soldQty > retQty ? soldQty - retQty : 0n;
      const rawLine: Record<string, unknown> = {
        id: String(l["id"]),
        line_no: Number(l["line_no"]),
        item_id: l["item_id"] ? String(l["item_id"]) : null,
        warehouse_id: l["warehouse_id"] ? String(l["warehouse_id"]) : null,
        description: String(l["description"]),
        quantity_scaled: String(l["quantity_scaled"]),
        unit_scale: Number(l["unit_scale"]),
        unit_price_minor: String(l["unit_price_minor"]),
        line_gross_minor: String(l["line_gross_minor"]),
        tax_rate_bps: Number(l["tax_rate_bps"]),
        tax_amount_minor: String(l["tax_amount_minor"]),
        unit_cost_minor: String(l["unit_cost_minor"] ?? "0"),
        line_cost_minor: String(l["line_cost_minor"] ?? "0"),
        returned_qty_scaled: retQty.toString(),
        remaining_returnable_qty_scaled: remQty.toString(),
      };
      return projectSensitiveFields(roleCode as never, rawLine);
    });

    const attribution = {
      document_number: String(inv["document_number"]),
      entity: {
        accounting_entity_id: String(inv["accounting_entity_id"]),
        accounting_entity_name: String(inv["entity_name_snapshot"]),
        legal_entity_id: inv["legal_entity_id"] ? String(inv["legal_entity_id"]) : null,
        legal_entity_name: inv["legal_entity_name_snapshot"] ? String(inv["legal_entity_name_snapshot"]) : null,
        legal_registration_no: null,
        tax_registration_no: null,
        site_id: inv["site_id"] ? String(inv["site_id"]) : null,
        site_code: inv["site_code_snapshot"] ? String(inv["site_code_snapshot"]) : null,
        site_name: inv["site_name_snapshot"] ? String(inv["site_name_snapshot"]) : null,
        entity_timezone: "UTC",
      },
      created_by: {
        user_id: String(inv["created_by_user_id"]),
        username: String(inv["created_by_name"]),
        display_name: String(inv["created_by_name"]),
        role_code: String(inv["created_by_role"]),
      },
      updated_by: {
        user_id: String(inv["updated_by_user_id"]),
        username: String(inv["updated_by_name"]),
        display_name: String(inv["updated_by_name"]),
        role_code: String(inv["created_by_role"]),
      },
      approved_by: inv["approved_by_user_id"]
        ? {
            user_id: String(inv["approved_by_user_id"]),
            username: String(inv["approved_by_name"] ?? ""),
            display_name: String(inv["approved_by_name"] ?? ""),
            role_code: String(inv["created_by_role"]),
          }
        : null,
      created_at_utc: normalizeIsoTs(inv["created_at_utc"]),
      updated_at_utc: normalizeIsoTs(inv["updated_at_utc"]),
      approved_at_utc: inv["approved_at_utc"] ? normalizeIsoTs(inv["approved_at_utc"]) : null,
    };

    const rawRecord: Record<string, unknown> = {
      id: String(inv["id"]),
      document_number: String(inv["document_number"]),
      status: String(inv["status"]),
      is_validated: Boolean(inv["validated_at_utc"]),
      validated_at_utc: inv["validated_at_utc"] ? normalizeIsoTs(inv["validated_at_utc"]) : null,
      party_id: String(inv["party_link_id"]),
      customer_name: inv["customer_name"] ? String(inv["customer_name"]) : null,
      fiscal_period_id: String(inv["fiscal_period_id"]),
      site_id: inv["site_id"] ? String(inv["site_id"]) : null,
      issue_date: normalizeDate(inv["issue_date"]),
      due_date: normalizeDate(inv["due_date"]),
      currency_code: String(inv["currency_code"]),
      exchange_rate: normalizeExchangeRate(String(inv["exchange_rate"])),
      subtotal_minor: subtotal.toString(),
      tax_total_minor: String(inv["tax_total_minor"]),
      grand_total_minor: grandTotal.toString(),
      base_amount_minor: inv["base_amount_minor"] !== null && inv["base_amount_minor"] !== undefined ? String(inv["base_amount_minor"]) : null,
      returned_total_minor: returnedTotal.toString(),
      allocated_total_minor: allocatedTotal.toString(),
      outstanding_minor: outstanding.toString(),
      journal_entry_id: inv["journal_entry_id"] ? String(inv["journal_entry_id"]) : null,
      version: Number(inv["version"]),
      notes: inv["notes"] ? String(inv["notes"]) : null,
      total_cost_minor: totalCost.toString(),
      gross_margin_minor: grossMargin.toString(),
      lines,
      attribution,
      created_at_utc: normalizeIsoTs(inv["created_at_utc"]),
    };

    return SalesInvoiceDetailOutputSchema.parse(projectSensitiveFields(roleCode as never, rawRecord));
  }

  async function loadSalesReturnDetailInTx(
    tx: PgTxClient,
    aeId: string,
    returnId: string,
    roleCode: string
  ): Promise<Record<string, unknown> | null> {
    const srRes = await tx.query<Record<string, unknown>>(
      `SELECT * FROM public.sales_returns
       WHERE accounting_entity_id = $1 AND id = $2
       LIMIT 1`,
      [aeId, returnId]
    );
    const sr = srRes.rows[0];
    if (!sr) return null;

    const linesRes = await tx.query<Record<string, unknown>>(
      `SELECT * FROM public.sales_return_lines
       WHERE accounting_entity_id = $1 AND sales_return_id = $2
       ORDER BY line_no ASC`,
      [aeId, returnId]
    );

    const lines = linesRes.rows.map((l) => {
      const rawLine: Record<string, unknown> = {
        id: String(l["id"]),
        sales_invoice_line_id: String(l["sales_invoice_line_id"]),
        line_no: Number(l["line_no"]),
        item_id: l["item_id"] ? String(l["item_id"]) : null,
        warehouse_id: l["warehouse_id"] ? String(l["warehouse_id"]) : null,
        description: String(l["description"]),
        quantity_scaled: String(l["quantity_scaled"]),
        unit_scale: Number(l["unit_scale"]),
        unit_price_minor: String(l["unit_price_minor"]),
        line_gross_minor: String(l["line_gross_minor"]),
        tax_rate_bps: Number(l["tax_rate_bps"]),
        tax_amount_minor: String(l["tax_amount_minor"]),
        line_cost_minor: String(l["line_cost_minor"] ?? "0"),
      };
      return projectSensitiveFields(roleCode as never, rawLine);
    });

    const attribution = {
      document_number: String(sr["document_number"]),
      entity: {
        accounting_entity_id: String(sr["accounting_entity_id"]),
        accounting_entity_name: String(sr["entity_name_snapshot"] ?? ""),
        legal_entity_id: sr["legal_entity_id"] ? String(sr["legal_entity_id"]) : null,
        legal_entity_name: sr["legal_entity_name_snapshot"] ? String(sr["legal_entity_name_snapshot"]) : null,
        legal_registration_no: null,
        tax_registration_no: null,
        site_id: sr["site_id"] ? String(sr["site_id"]) : null,
        site_code: sr["site_code_snapshot"] ? String(sr["site_code_snapshot"]) : null,
        site_name: sr["site_name_snapshot"] ? String(sr["site_name_snapshot"]) : null,
        entity_timezone: "UTC",
      },
      created_by: {
        user_id: String(sr["created_by_user_id"]),
        username: String(sr["created_by_name"]),
        display_name: String(sr["created_by_name"]),
        role_code: String(sr["created_by_role"]),
      },
      updated_by: {
        user_id: String(sr["updated_by_user_id"]),
        username: String(sr["updated_by_name"]),
        display_name: String(sr["updated_by_name"]),
        role_code: String(sr["created_by_role"]),
      },
      approved_by: sr["approved_by_user_id"]
        ? {
            user_id: String(sr["approved_by_user_id"]),
            username: String(sr["approved_by_name"] ?? ""),
            display_name: String(sr["approved_by_name"] ?? ""),
            role_code: String(sr["created_by_role"]),
          }
        : null,
      created_at_utc: normalizeIsoTs(sr["created_at_utc"]),
      updated_at_utc: normalizeIsoTs(sr["updated_at_utc"]),
      approved_at_utc: sr["approved_at_utc"] ? normalizeIsoTs(sr["approved_at_utc"]) : null,
    };

    const rawRecord: Record<string, unknown> = {
      id: String(sr["id"]),
      document_number: String(sr["document_number"]),
      status: String(sr["status"]),
      sales_invoice_id: String(sr["sales_invoice_id"]),
      party_id: String(sr["party_link_id"]),
      fiscal_period_id: String(sr["fiscal_period_id"]),
      return_date: normalizeDate(sr["return_date"]),
      currency_code: String(sr["currency_code"]),
      exchange_rate: normalizeExchangeRate(String(sr["exchange_rate"])),
      subtotal_minor: String(sr["subtotal_minor"] ?? "0"),
      tax_total_minor: String(sr["tax_total_minor"] ?? "0"),
      total_minor: String(sr["total_minor"]),
      base_amount_minor: sr["base_amount_minor"] !== null && sr["base_amount_minor"] !== undefined ? String(sr["base_amount_minor"]) : null,
      total_cost_minor: String(sr["total_cost_minor"] ?? "0"),
      reason: String(sr["reason"]),
      journal_entry_id: sr["journal_entry_id"] ? String(sr["journal_entry_id"]) : null,
      version: Number(sr["version"] ?? 1),
      lines,
      attribution,
      created_at_utc: normalizeIsoTs(sr["created_at_utc"]),
    };

    return SalesReturnOutputSchema.parse(projectSensitiveFields(roleCode as never, rawRecord));
  }

  return {
    async getEntityContext({ ctx }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const aeRes = await tx.query<{ workspace_id: string; display_name: string }>(
            `SELECT workspace_id, display_name FROM public.accounting_entities WHERE id = $1 LIMIT 1`,
            [aeId]
          );
          const aeRow = aeRes.rows[0];
          const leRes = await tx.query<{ id: string; legal_name: string; country_code: string | null }>(
            `SELECT le.id, le.legal_name, le.country_code
             FROM public.accounting_entity_legal_entity_links l
             JOIN public.legal_entities le ON le.id = l.legal_entity_id
             WHERE l.accounting_entity_id = $1
             LIMIT 1`,
            [aeId]
          );
          const currenciesRes = await tx.query<{ code: string; name: string; minor_unit_scale: number; is_base: boolean }>(
            `SELECT code, name, minor_unit_scale, is_base FROM public.currencies WHERE accounting_entity_id = $1 ORDER BY is_base DESC, code ASC`,
            [aeId]
          );
          const sitesRes = await tx.query<{ id: string; code: string; name: string; is_active: boolean }>(
            `SELECT id, code, display_name AS name, is_active FROM public.sites WHERE accounting_entity_id = $1 ORDER BY code ASC`,
            [aeId]
          );
          const periodsRes = await tx.query<{ id: string; period_code: string; start_date: unknown; end_date: unknown; status: "open" | "closing" | "closed" | "locked" }>(
            `SELECT id, code AS period_code, start_date, end_date, status FROM public.fiscal_periods WHERE accounting_entity_id = $1 ORDER BY start_date DESC`,
            [aeId]
          );
          const taxRes = await tx.query<{ id: string; code: string; name: string; rate_bps: number; country_code: string | null; is_zatca_applicable: boolean; is_active: boolean }>(
            `SELECT id, code, name, rate_bps, country_code, is_zatca_applicable, is_active FROM public.tax_rates WHERE accounting_entity_id = $1 ORDER BY code ASC`,
            [aeId]
          );
          const accRes = await tx.query<{ id: string; code: string; name: string; account_class: "asset" | "liability" | "equity" | "revenue" | "expense" | "fx_position"; currency_code: string; is_postable: boolean }>(
            `SELECT id, code, name, account_class, currency_code, is_postable FROM public.ledger_accounts WHERE accounting_entity_id = $1 ORDER BY code ASC`,
            [aeId]
          );
          const cashRes = await tx.query<{ id: string; code: string; name: string; ledger_account_id: string; currency_code: string; is_active: boolean }>(
            `SELECT id, code, name, ledger_account_id, currency_code, is_active FROM public.cash_accounts WHERE accounting_entity_id = $1 ORDER BY code ASC`,
            [aeId]
          );
          const bankRes = await tx.query<{ id: string; code: string; name: string; bank_name: string; ledger_account_id: string; currency_code: string; is_active: boolean }>(
            `SELECT id, code, name, bank_name, ledger_account_id, currency_code, is_active FROM public.bank_accounts WHERE accounting_entity_id = $1 ORDER BY code ASC`,
            [aeId]
          );
          const uomRes = await tx.query<{ id: string; code: string; name: string; unit_scale: number }>(
            `SELECT id, code, name, unit_scale FROM public.units_of_measure WHERE accounting_entity_id = $1 ORDER BY code ASC`,
            [aeId]
          );
          const pmRes = await tx.query<{ mapping_key: string; account_id: string }>(
            `SELECT mapping_key, account_id FROM public.posting_maps WHERE accounting_entity_id = $1 AND is_active = true`,
            [aeId]
          );

          const baseCurr = currenciesRes.rows.find((c) => c.is_base) ?? null;
          const postingMaps: Record<string, string> = {};
          for (const pm of pmRes.rows) postingMaps[pm.mapping_key] = pm.account_id;

          return EntityContextOutputSchema.parse({
            accounting_entity_id: aeId,
            accounting_entity_name: aeRow?.display_name ?? ctx.entity.accounting_entity_name,
            workspace_id: aeRow?.workspace_id ?? ctx.workspaceId,
            legal_entity_id: leRes.rows[0]?.id ?? ctx.entity.legal_entity_id,
            legal_entity_name: leRes.rows[0]?.legal_name ?? ctx.entity.legal_entity_name,
            country_code: leRes.rows[0]?.country_code ?? null,
            base_currency: baseCurr
              ? { code: baseCurr.code, name: baseCurr.name, minor_unit_scale: Number(baseCurr.minor_unit_scale) }
              : null,
            currencies: currenciesRes.rows.map((c) => ({
              code: c.code,
              name: c.name,
              minor_unit_scale: Number(c.minor_unit_scale),
              is_base: c.is_base,
            })),
            sites: sitesRes.rows,
            fiscal_periods: periodsRes.rows.map((p) => ({
              id: p.id,
              period_code: p.period_code,
              start_date: normalizeDate(p.start_date),
              end_date: normalizeDate(p.end_date),
              status: p.status,
            })),
            tax_rates: taxRes.rows.map((t) => ({
              ...t,
              rate_bps: Number(t.rate_bps),
            })),
            ledger_accounts: accRes.rows,
            cash_accounts: cashRes.rows,
            bank_accounts: bankRes.rows,
            uoms: uomRes.rows.map((u) => ({ ...u, unit_scale: Number(u.unit_scale) })),
            posting_maps: postingMaps,
            actor: {
              user_id: ctx.actor.user_id,
              username: ctx.actor.username,
              display_name: ctx.actor.display_name,
              role_code: ctx.actor.role_code,
              permissions: [...getRolePermissions(ctx.actor.role_code)],
            },
          });
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    // --- CUSTOMERS ---
    async listCustomers({ ctx, includeInactive }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT pl.*, wpi.display_name, wpi.tax_identifier AS tax_number, wpi.phone, wpi.email
             FROM public.accounting_entity_party_links pl
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE pl.accounting_entity_id = $1
               AND pl.party_kind IN ('customer', 'both')
               AND ($2::boolean = true OR pl.is_active = true)
             ORDER BY pl.created_at_utc DESC`,
            [aeId, Boolean(includeInactive)]
          );
          return res.rows.map((r) =>
            CustomerOutputSchema.parse({
              id: String(r["id"]),
              party_identity_id: String(r["workspace_party_id"]),
              accounting_entity_id: String(r["accounting_entity_id"]),
              code: r["code"] ? String(r["code"]) : null,
              display_name: String(r["display_name"]),
              party_role: String(r["party_kind"]),
              tax_number: r["tax_number"] ? String(r["tax_number"]) : null,
              phone: r["phone"] ? String(r["phone"]) : null,
              email: r["email"] ? String(r["email"]) : null,
              credit_limit_minor: String(r["credit_limit_minor"]),
              payment_terms_days: Number(r["payment_terms_days"] ?? 0),
              ar_account_id: r["ar_account_id"] ? String(r["ar_account_id"]) : (r["control_account_id"] ? String(r["control_account_id"]) : null),
              notes: r["notes"] ? String(r["notes"]) : null,
              is_active: Boolean(r["is_active"]),
              version: Number(r["version"] ?? 1),
              created_at_utc: normalizeIsoTs(r["created_at_utc"]),
              updated_at_utc: normalizeIsoTs(r["updated_at_utc"] ?? r["created_at_utc"]),
            })
          );
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async getCustomer({ ctx, customerId }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT pl.*, wpi.display_name, wpi.tax_identifier AS tax_number, wpi.phone, wpi.email
             FROM public.accounting_entity_party_links pl
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE pl.accounting_entity_id = $1 AND pl.id = $2
               AND pl.party_kind IN ('customer', 'both')
             LIMIT 1`,
            [aeId, customerId]
          );
          const r = res.rows[0];
          if (!r) return null;
          return CustomerOutputSchema.parse({
            id: String(r["id"]),
            party_identity_id: String(r["workspace_party_id"]),
            accounting_entity_id: String(r["accounting_entity_id"]),
            code: r["code"] ? String(r["code"]) : null,
            display_name: String(r["display_name"]),
            party_role: String(r["party_kind"]),
            tax_number: r["tax_number"] ? String(r["tax_number"]) : null,
            phone: r["phone"] ? String(r["phone"]) : null,
            email: r["email"] ? String(r["email"]) : null,
            credit_limit_minor: String(r["credit_limit_minor"]),
            payment_terms_days: Number(r["payment_terms_days"] ?? 0),
            ar_account_id: r["ar_account_id"] ? String(r["ar_account_id"]) : (r["control_account_id"] ? String(r["control_account_id"]) : null),
            notes: r["notes"] ? String(r["notes"]) : null,
            is_active: Boolean(r["is_active"]),
            version: Number(r["version"] ?? 1),
            created_at_utc: normalizeIsoTs(r["created_at_utc"]),
            updated_at_utc: normalizeIsoTs(r["updated_at_utc"] ?? r["created_at_utc"]),
          });
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async createCustomer({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          if (payload.ar_account_id) {
            const arAcc = await tx.query<{ is_postable: boolean; is_active: boolean }>(
              `SELECT is_postable, is_active FROM public.ledger_accounts WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
              [aeId, payload.ar_account_id]
            );
            if (!arAcc.rows[0] || !arAcc.rows[0].is_postable || !arAcc.rows[0].is_active) {
              throw new MizanApiError("VALIDATION_FAILED", "Specified AR account does not exist, is inactive, or is not postable.");
            }
          }

          const creditLimit = parseBigIntMinorString(payload.credit_limit_minor, "credit_limit_minor");
          if (creditLimit < 0n) {
            throw new MizanApiError("VALIDATION_FAILED", "credit_limit_minor cannot be negative.");
          }

          const baseCurrRes = await tx.query<{ code: string }>(
            `SELECT code FROM public.currencies WHERE accounting_entity_id = $1 AND is_base = true LIMIT 1`,
            [aeId]
          );
          const baseCurrCode = baseCurrRes.rows[0]?.code;
          if (!baseCurrCode) {
            throw new MizanApiError("CONFLICT", "Accounting entity must have a configured base currency before creating customers.", {
              conflict_reason: "BASE_CURRENCY_NOT_CONFIGURED",
            });
          }
          const maps = await loadPostingMaps(tx, aeId);
          const controlAccountId = payload.ar_account_id ?? maps.get("ar_control");
          if (!controlAccountId) {
            throw new MizanApiError("CONFLICT", "Posting map 'ar_control' or explicit ar_account_id is required.", {
              conflict_reason: "POSTING_MAP_MISSING",
            });
          }

          const identityRes = await tx.query<{ party_identity_id: string }>(
            `SELECT public.fn_upsert_workspace_party_identity($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text) AS party_identity_id`,
            [
              aeId,
              payload.party_identity_id ?? null,
              payload.display_name,
              payload.tax_number ?? null,
              payload.phone ?? null,
              payload.email ?? null,
            ]
          );
          const partyIdentityId = identityRes.rows[0]!.party_identity_id;
          const linkId = randomUUID();

          await tx.query(
            `INSERT INTO public.accounting_entity_party_links (
               id, accounting_entity_id, workspace_party_id, party_kind, code,
               credit_limit_minor, currency_code, control_account_id,
               payment_terms_days, ar_account_id, notes,
               is_active, version, created_at_utc, updated_at_utc
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,1,$12,$12)`,
            [
              linkId,
              aeId,
              partyIdentityId,
              payload.party_role,
              payload.code,
              creditLimit.toString(),
              baseCurrCode,
              controlAccountId,
              payload.payment_terms_days,
              payload.ar_account_id ?? controlAccountId,
              payload.notes ?? null,
              nowUtcIso,
            ]
          );

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "party_link.create",
            entityTable: "accounting_entity_party_links",
            entityId: linkId,
            documentNumber: payload.code,
            summary: `Created customer ${payload.code} (${payload.display_name})`,
            requestId: meta.request_id,
          });

          const data = CustomerOutputSchema.parse({
            id: linkId,
            party_identity_id: partyIdentityId,
            accounting_entity_id: aeId,
            code: payload.code,
            display_name: payload.display_name,
            party_role: payload.party_role,
            tax_number: payload.tax_number ?? null,
            phone: payload.phone ?? null,
            email: payload.email ?? null,
            credit_limit_minor: creditLimit.toString(),
            payment_terms_days: payload.payment_terms_days,
            ar_account_id: payload.ar_account_id ?? null,
            notes: payload.notes ?? null,
            is_active: true,
            version: 1,
            created_at_utc: nowUtcIso,
            updated_at_utc: nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: linkId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, linkId, responseBody, ctx.actor.user_id);
          return { statusCode: 201, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async updateCustomer({ ctx, customerId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT pl.*, wpi.display_name, wpi.tax_identifier AS tax_number, wpi.phone, wpi.email
             FROM public.accounting_entity_party_links pl
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE pl.accounting_entity_id = $1 AND pl.id = $2
             FOR UPDATE OF pl`,
            [aeId, customerId]
          );
          const cur = curRes.rows[0];
          if (!cur) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Customer not found in entity.", { resource_type: "customer" });
          }
          const curVersion = Number(cur["version"] ?? 1);
          if (expectedVersion !== undefined && curVersion !== expectedVersion) {
            throw new MizanApiError("CONFLICT", `Version conflict: expected ${expectedVersion}, actual ${curVersion}.`, {
              conflict_reason: "VERSION_CONFLICT",
            });
          }

          const nextDisplayName = payload.display_name ?? String(cur["display_name"]);
          const nextTax = payload.tax_number !== undefined ? payload.tax_number : (cur["tax_number"] ? String(cur["tax_number"]) : null);
          const nextPhone = payload.phone !== undefined ? payload.phone : (cur["phone"] ? String(cur["phone"]) : null);
          const nextEmail = payload.email !== undefined ? payload.email : (cur["email"] ? String(cur["email"]) : null);

          await tx.query(
            `SELECT public.fn_upsert_workspace_party_identity($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text)`,
            [aeId, String(cur["workspace_party_id"]), nextDisplayName, nextTax, nextPhone, nextEmail]
          );

          const nextCode = payload.code ?? (cur["code"] ? String(cur["code"]) : null);
          const nextCredit =
            payload.credit_limit_minor !== undefined
              ? parseBigIntMinorString(payload.credit_limit_minor, "credit_limit_minor")
              : BigInt(String(cur["credit_limit_minor"]));
          if (nextCredit < 0n) {
            throw new MizanApiError("VALIDATION_FAILED", "credit_limit_minor cannot be negative.");
          }
          const nextTerms = payload.payment_terms_days ?? Number(cur["payment_terms_days"] ?? 0);
          const nextArAcc = payload.ar_account_id !== undefined ? payload.ar_account_id : (cur["ar_account_id"] ? String(cur["ar_account_id"]) : null);
          const nextNotes = payload.notes !== undefined ? payload.notes : (cur["notes"] ? String(cur["notes"]) : null);
          const nextVersion = curVersion + 1;

          await tx.query(
            `UPDATE public.accounting_entity_party_links
             SET code = $3, credit_limit_minor = $4, payment_terms_days = $5,
                 ar_account_id = $6, notes = $7, version = $8, updated_at_utc = $9
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, customerId, nextCode, nextCredit.toString(), nextTerms, nextArAcc, nextNotes, nextVersion, nowUtcIso]
          );

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "party_link.update",
            entityTable: "accounting_entity_party_links",
            entityId: customerId,
            documentNumber: nextCode ?? customerId.slice(0, 8),
            summary: `Updated customer ${nextDisplayName} (v${nextVersion})`,
            requestId: meta.request_id,
          });

          const data = CustomerOutputSchema.parse({
            id: customerId,
            party_identity_id: String(cur["workspace_party_id"]),
            accounting_entity_id: aeId,
            code: nextCode,
            display_name: nextDisplayName,
            party_role: String(cur["party_kind"]),
            tax_number: nextTax,
            phone: nextPhone,
            email: nextEmail,
            credit_limit_minor: nextCredit.toString(),
            payment_terms_days: nextTerms,
            ar_account_id: nextArAcc,
            notes: nextNotes,
            is_active: Boolean(cur["is_active"]),
            version: nextVersion,
            created_at_utc: normalizeIsoTs(cur["created_at_utc"]),
            updated_at_utc: nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: customerId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, customerId, responseBody, ctx.actor.user_id);
          return { statusCode: 200, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async setCustomerActive({ ctx, customerId, isActive, commandId, idempotencyKey, requestHash, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT pl.*, wpi.display_name, wpi.tax_identifier AS tax_number, wpi.phone, wpi.email
             FROM public.accounting_entity_party_links pl
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE pl.accounting_entity_id = $1 AND pl.id = $2
             FOR UPDATE OF pl`,
            [aeId, customerId]
          );
          const cur = curRes.rows[0];
          if (!cur) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Customer not found in entity.", { resource_type: "customer" });
          }
          const nextVersion = Number(cur["version"] ?? 1) + 1;
          await tx.query(
            `UPDATE public.accounting_entity_party_links
             SET is_active = $3, version = $4, updated_at_utc = $5
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, customerId, isActive, nextVersion, nowUtcIso]
          );

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: isActive ? "party_link.activate" : "party_link.archive",
            entityTable: "accounting_entity_party_links",
            entityId: customerId,
            documentNumber: cur["code"] ? String(cur["code"]) : customerId.slice(0, 8),
            summary: `${isActive ? "Activated" : "Archived"} customer ${String(cur["display_name"])}`,
            requestId: meta.request_id,
          });

          const data = CustomerOutputSchema.parse({
            id: customerId,
            party_identity_id: String(cur["workspace_party_id"]),
            accounting_entity_id: aeId,
            code: cur["code"] ? String(cur["code"]) : null,
            display_name: String(cur["display_name"]),
            party_role: String(cur["party_kind"]),
            tax_number: cur["tax_number"] ? String(cur["tax_number"]) : null,
            phone: cur["phone"] ? String(cur["phone"]) : null,
            email: cur["email"] ? String(cur["email"]) : null,
            credit_limit_minor: String(cur["credit_limit_minor"]),
            payment_terms_days: Number(cur["payment_terms_days"] ?? 0),
            ar_account_id: cur["ar_account_id"] ? String(cur["ar_account_id"]) : null,
            notes: cur["notes"] ? String(cur["notes"]) : null,
            is_active: isActive,
            version: nextVersion,
            created_at_utc: normalizeIsoTs(cur["created_at_utc"]),
            updated_at_utc: nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: customerId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, customerId, responseBody, ctx.actor.user_id);
          return { statusCode: 200, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    // --- UOMS & ITEMS ---
    async listUoms({ ctx }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<{ id: string; code: string; name: string; unit_scale: number }>(
            `SELECT id, code, name, unit_scale FROM public.units_of_measure WHERE accounting_entity_id = $1 ORDER BY code ASC`,
            [aeId]
          );
          return res.rows.map((u) => ({ ...u, unit_scale: Number(u.unit_scale) }));
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async createUom({ ctx, commandId, idempotencyKey, requestHash, payload, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }
          const uomId = randomUUID();
          await tx.query(
            `INSERT INTO public.units_of_measure (id, accounting_entity_id, code, name, unit_scale)
             VALUES ($1,$2,$3,$4,$5)`,
            [uomId, aeId, payload.code, payload.name, payload.unit_scale]
          );
          const data = { id: uomId, code: payload.code, name: payload.name, unit_scale: payload.unit_scale };
          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: uomId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, uomId, responseBody, ctx.actor.user_id);
          return { statusCode: 201, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async listItems({ ctx, includeInactive }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT i.*, u.code AS uom_code, u.unit_scale,
                    EXISTS (
                      SELECT 1 FROM public.stock_movements sm
                      WHERE sm.accounting_entity_id = i.accounting_entity_id AND sm.item_id = i.id
                    ) AS has_stock_movements
             FROM public.items i
             JOIN public.units_of_measure u
               ON u.accounting_entity_id = i.accounting_entity_id AND u.id = i.uom_id
             WHERE i.accounting_entity_id = $1
               AND ($2::boolean = true OR i.is_active = true)
             ORDER BY i.sku ASC`,
            [aeId, Boolean(includeInactive)]
          );
          return res.rows.map((r) =>
            ItemOutputSchema.parse({
              id: String(r["id"]),
              accounting_entity_id: String(r["accounting_entity_id"]),
              sku: String(r["sku"]),
              name: String(r["name"]),
              item_type: String(r["item_type"] ?? "stock"),
              uom_id: String(r["uom_id"]),
              uom_code: String(r["uom_code"]),
              unit_scale: Number(r["unit_scale"]),
              valuation_method: String(r["valuation_method"]),
              default_unit_price_minor: String(r["default_unit_price_minor"] ?? "0"),
              inventory_account_id: r["inventory_account_id"] ? String(r["inventory_account_id"]) : null,
              cogs_account_id: r["cogs_account_id"] ? String(r["cogs_account_id"]) : null,
              revenue_account_id: r["revenue_account_id"] ? String(r["revenue_account_id"]) : null,
              is_active: Boolean(r["is_active"]),
              has_stock_movements: Boolean(r["has_stock_movements"]),
              version: Number(r["version"] ?? 1),
              created_at_utc: normalizeIsoTs(r["created_at_utc"]),
              updated_at_utc: normalizeIsoTs(r["updated_at_utc"] ?? r["created_at_utc"]),
            })
          );
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async getItem({ ctx, itemId }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT i.*, u.code AS uom_code, u.unit_scale,
                    EXISTS (
                      SELECT 1 FROM public.stock_movements sm
                      WHERE sm.accounting_entity_id = i.accounting_entity_id AND sm.item_id = i.id
                    ) AS has_stock_movements
             FROM public.items i
             JOIN public.units_of_measure u
               ON u.accounting_entity_id = i.accounting_entity_id AND u.id = i.uom_id
             WHERE i.accounting_entity_id = $1 AND i.id = $2
             LIMIT 1`,
            [aeId, itemId]
          );
          const r = res.rows[0];
          if (!r) return null;
          return ItemOutputSchema.parse({
            id: String(r["id"]),
            accounting_entity_id: String(r["accounting_entity_id"]),
            sku: String(r["sku"]),
            name: String(r["name"]),
            item_type: String(r["item_type"] ?? "stock"),
            uom_id: String(r["uom_id"]),
            uom_code: String(r["uom_code"]),
            unit_scale: Number(r["unit_scale"]),
            valuation_method: String(r["valuation_method"]),
            default_unit_price_minor: String(r["default_unit_price_minor"] ?? "0"),
            inventory_account_id: r["inventory_account_id"] ? String(r["inventory_account_id"]) : null,
            cogs_account_id: r["cogs_account_id"] ? String(r["cogs_account_id"]) : null,
            revenue_account_id: r["revenue_account_id"] ? String(r["revenue_account_id"]) : null,
            is_active: Boolean(r["is_active"]),
            has_stock_movements: Boolean(r["has_stock_movements"]),
            version: Number(r["version"] ?? 1),
            created_at_utc: normalizeIsoTs(r["created_at_utc"]),
            updated_at_utc: normalizeIsoTs(r["updated_at_utc"] ?? r["created_at_utc"]),
          });
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async createItem({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          const uomRes = await tx.query<{ code: string; unit_scale: number }>(
            `SELECT code, unit_scale FROM public.units_of_measure WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, payload.uom_id]
          );
          const uom = uomRes.rows[0];
          if (!uom) {
            throw new MizanApiError("VALIDATION_FAILED", "UOM not found in accounting entity.");
          }

          if (payload.item_type === "stock" && (!payload.inventory_account_id || !payload.cogs_account_id)) {
            throw new MizanApiError(
              "VALIDATION_FAILED",
              "Stock items require both inventory_account_id and cogs_account_id."
            );
          }

          const accIds = [payload.revenue_account_id, payload.inventory_account_id, payload.cogs_account_id].filter(
            (v): v is string => Boolean(v)
          );
          for (const accId of accIds) {
            const accCheck = await tx.query<{ is_postable: boolean; is_active: boolean }>(
              `SELECT is_postable, is_active FROM public.ledger_accounts WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
              [aeId, accId]
            );
            if (!accCheck.rows[0] || !accCheck.rows[0].is_postable || !accCheck.rows[0].is_active) {
              throw new MizanApiError("VALIDATION_FAILED", `Account ${accId} is missing, inactive, or not postable.`);
            }
          }

          const defaultPrice = parseBigIntMinorString(payload.default_unit_price_minor, "default_unit_price_minor");
          if (defaultPrice < 0n) {
            throw new MizanApiError("VALIDATION_FAILED", "default_unit_price_minor cannot be negative.");
          }

          const maps = await loadPostingMaps(tx, aeId);
          const resolvedInvAccId = payload.inventory_account_id ?? maps.get("inventory_control") ?? payload.revenue_account_id;
          const resolvedCogsAccId = payload.cogs_account_id ?? maps.get("cogs") ?? payload.revenue_account_id;

          const itemId = randomUUID();
          await tx.query(
            `INSERT INTO public.items (
               id, accounting_entity_id, sku, name, item_type, uom_id, valuation_method,
               default_unit_price_minor, inventory_account_id, cogs_account_id, revenue_account_id,
               is_active, version, created_at_utc, updated_at_utc
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,1,$12,$12)`,
            [
              itemId,
              aeId,
              payload.sku,
              payload.name,
              payload.item_type,
              payload.uom_id,
              payload.valuation_method,
              defaultPrice.toString(),
              resolvedInvAccId,
              resolvedCogsAccId,
              payload.revenue_account_id,
              nowUtcIso,
            ]
          );

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "item.create",
            entityTable: "items",
            entityId: itemId,
            documentNumber: payload.sku,
            summary: `Created item ${payload.sku} (${payload.name})`,
            requestId: meta.request_id,
          });

          const data = ItemOutputSchema.parse({
            id: itemId,
            accounting_entity_id: aeId,
            sku: payload.sku,
            name: payload.name,
            item_type: payload.item_type,
            uom_id: payload.uom_id,
            uom_code: uom.code,
            unit_scale: Number(uom.unit_scale),
            valuation_method: payload.valuation_method,
            default_unit_price_minor: defaultPrice.toString(),
            inventory_account_id: payload.inventory_account_id ?? null,
            cogs_account_id: payload.cogs_account_id ?? null,
            revenue_account_id: payload.revenue_account_id,
            is_active: true,
            has_stock_movements: false,
            version: 1,
            created_at_utc: nowUtcIso,
            updated_at_utc: nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: itemId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, itemId, responseBody, ctx.actor.user_id);
          return { statusCode: 201, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async updateItem({ ctx, itemId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.items WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, itemId]
          );
          const cur = curRes.rows[0];
          if (!cur) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Item not found in entity.", { resource_type: "item" });
          }
          const curVersion = Number(cur["version"] ?? 1);
          if (expectedVersion !== undefined && curVersion !== expectedVersion) {
            throw new MizanApiError("CONFLICT", `Version conflict: expected ${expectedVersion}, actual ${curVersion}.`, {
              conflict_reason: "VERSION_CONFLICT",
            });
          }

          const nextSku = payload.sku ?? String(cur["sku"]);
          const nextName = payload.name ?? String(cur["name"]);
          const nextType = payload.item_type ?? String(cur["item_type"] ?? "stock");
          const nextUomId = payload.uom_id ?? String(cur["uom_id"]);
          const nextValuation = payload.valuation_method ?? String(cur["valuation_method"]);
          const nextPrice =
            payload.default_unit_price_minor !== undefined
              ? parseBigIntMinorString(payload.default_unit_price_minor, "default_unit_price_minor")
              : BigInt(String(cur["default_unit_price_minor"] ?? "0"));
          const nextInvAcc = payload.inventory_account_id !== undefined ? payload.inventory_account_id : (cur["inventory_account_id"] ? String(cur["inventory_account_id"]) : null);
          const nextCogsAcc = payload.cogs_account_id !== undefined ? payload.cogs_account_id : (cur["cogs_account_id"] ? String(cur["cogs_account_id"]) : null);
          const nextRevAcc = payload.revenue_account_id ?? (cur["revenue_account_id"] ? String(cur["revenue_account_id"]) : null);
          const nextVersion = curVersion + 1;

          await tx.query(
            `UPDATE public.items
             SET sku = $3, name = $4, item_type = $5, uom_id = $6, valuation_method = $7,
                 default_unit_price_minor = $8, inventory_account_id = $9, cogs_account_id = $10,
                 revenue_account_id = $11, version = $12, updated_at_utc = $13
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              itemId,
              nextSku,
              nextName,
              nextType,
              nextUomId,
              nextValuation,
              nextPrice.toString(),
              nextInvAcc,
              nextCogsAcc,
              nextRevAcc,
              nextVersion,
              nowUtcIso,
            ]
          );

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "item.update",
            entityTable: "items",
            entityId: itemId,
            documentNumber: nextSku,
            summary: `Updated item ${nextSku} (v${nextVersion})`,
            requestId: meta.request_id,
          });

          const data = ItemOutputSchema.parse({
            id: itemId,
            accounting_entity_id: aeId,
            sku: nextSku,
            name: nextName,
            item_type: nextType,
            uom_id: nextUomId,
            valuation_method: nextValuation,
            default_unit_price_minor: nextPrice.toString(),
            inventory_account_id: nextInvAcc,
            cogs_account_id: nextCogsAcc,
            revenue_account_id: nextRevAcc,
            is_active: Boolean(cur["is_active"]),
            version: nextVersion,
            created_at_utc: normalizeIsoTs(cur["created_at_utc"]),
            updated_at_utc: nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: itemId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, itemId, responseBody, ctx.actor.user_id);
          return { statusCode: 200, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async deactivateItem({ ctx, itemId, commandId, idempotencyKey, requestHash, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.items WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, itemId]
          );
          const cur = curRes.rows[0];
          if (!cur) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Item not found in entity.", { resource_type: "item" });
          }
          const nextVersion = Number(cur["version"] ?? 1) + 1;
          await tx.query(
            `UPDATE public.items SET is_active = false, version = $3, updated_at_utc = $4
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, itemId, nextVersion, nowUtcIso]
          );

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "item.deactivate",
            entityTable: "items",
            entityId: itemId,
            documentNumber: String(cur["sku"]),
            summary: `Deactivated item ${String(cur["sku"])}`,
            requestId: meta.request_id,
          });

          const data = ItemOutputSchema.parse({
            id: itemId,
            accounting_entity_id: aeId,
            sku: String(cur["sku"]),
            name: String(cur["name"]),
            item_type: String(cur["item_type"] ?? "stock"),
            uom_id: String(cur["uom_id"]),
            valuation_method: String(cur["valuation_method"]),
            default_unit_price_minor: String(cur["default_unit_price_minor"] ?? "0"),
            inventory_account_id: cur["inventory_account_id"] ? String(cur["inventory_account_id"]) : null,
            cogs_account_id: cur["cogs_account_id"] ? String(cur["cogs_account_id"]) : null,
            revenue_account_id: cur["revenue_account_id"] ? String(cur["revenue_account_id"]) : null,
            is_active: false,
            version: nextVersion,
            created_at_utc: normalizeIsoTs(cur["created_at_utc"]),
            updated_at_utc: nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: itemId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, itemId, responseBody, ctx.actor.user_id);
          return { statusCode: 200, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    // --- WAREHOUSES ---
    async listWarehouses({ ctx }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.warehouses WHERE accounting_entity_id = $1 ORDER BY code ASC`,
            [aeId]
          );
          return res.rows.map((r) =>
            WarehouseOutputSchema.parse({
              id: String(r["id"]),
              accounting_entity_id: String(r["accounting_entity_id"]),
              site_id: r["site_id"] ? String(r["site_id"]) : null,
              code: String(r["code"]),
              name: String(r["name"]),
              status: String(r["status"]),
              allow_negative_stock: Boolean(r["allow_negative_stock"]),
              version: Number(r["version"] ?? 1),
              created_at_utc: normalizeIsoTs(r["created_at_utc"]),
              updated_at_utc: normalizeIsoTs(r["updated_at_utc"]),
            })
          );
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async getWarehouse({ ctx, warehouseId }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.warehouses WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, warehouseId]
          );
          const r = res.rows[0];
          if (!r) return null;
          return WarehouseOutputSchema.parse({
            id: String(r["id"]),
            accounting_entity_id: String(r["accounting_entity_id"]),
            site_id: r["site_id"] ? String(r["site_id"]) : null,
            code: String(r["code"]),
            name: String(r["name"]),
            status: String(r["status"]),
            allow_negative_stock: Boolean(r["allow_negative_stock"]),
            version: Number(r["version"] ?? 1),
            created_at_utc: normalizeIsoTs(r["created_at_utc"]),
            updated_at_utc: normalizeIsoTs(r["updated_at_utc"]),
          });
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async createWarehouse({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }
          const siteId = payload.site_id ?? ctx.entity.site_id;
          if (siteId) {
            const siteRes = await tx.query<{ is_active: boolean }>(
              `SELECT is_active FROM public.sites WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
              [aeId, siteId]
            );
            if (!siteRes.rows[0] || !siteRes.rows[0].is_active) {
              throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Branch/site not found or inactive in entity.");
            }
          }
          const whId = randomUUID();
          await tx.query(
            `INSERT INTO public.warehouses (
               id, accounting_entity_id, site_id, code, name, status,
               allow_negative_stock, version,
               created_by_user_id, created_by_name, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8,$9,$10,$8,$9,$10)`,
            [
              whId,
              aeId,
              siteId,
              payload.code,
              payload.name,
              payload.status,
              payload.allow_negative_stock,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          await appendAudit(tx, {
            aeId,
            siteId,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "warehouse.create",
            entityTable: "warehouses",
            entityId: whId,
            documentNumber: payload.code,
            summary: `Created warehouse ${payload.code} (${payload.name})`,
            requestId: meta.request_id,
          });

          const data = WarehouseOutputSchema.parse({
            id: whId,
            accounting_entity_id: aeId,
            site_id: siteId,
            code: payload.code,
            name: payload.name,
            status: payload.status,
            allow_negative_stock: payload.allow_negative_stock,
            version: 1,
            created_at_utc: nowUtcIso,
            updated_at_utc: nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: whId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, whId, responseBody, ctx.actor.user_id);
          return { statusCode: 201, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async updateWarehouse({ ctx, warehouseId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }
          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.warehouses WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, warehouseId]
          );
          const cur = curRes.rows[0];
          if (!cur) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Warehouse not found in entity.", { resource_type: "warehouse" });
          }
          const curVersion = Number(cur["version"] ?? 1);
          if (expectedVersion !== undefined && curVersion !== expectedVersion) {
            throw new MizanApiError("CONFLICT", `Version conflict: expected ${expectedVersion}, actual ${curVersion}.`, {
              conflict_reason: "VERSION_CONFLICT",
            });
          }
          const nextCode = payload.code ?? String(cur["code"]);
          const nextName = payload.name ?? String(cur["name"]);
          const nextSite = payload.site_id !== undefined ? payload.site_id : (cur["site_id"] ? String(cur["site_id"]) : null);
          const nextAllowNeg = payload.allow_negative_stock ?? Boolean(cur["allow_negative_stock"]);
          const nextVersion = curVersion + 1;

          await tx.query(
            `UPDATE public.warehouses
             SET code = $3, name = $4, site_id = $5, allow_negative_stock = $6, version = $7,
                 updated_by_user_id = $8, updated_by_name = $9, updated_at_utc = $10
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, warehouseId, nextCode, nextName, nextSite, nextAllowNeg, nextVersion, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
          );

          const data = WarehouseOutputSchema.parse({
            id: warehouseId,
            accounting_entity_id: aeId,
            site_id: nextSite,
            code: nextCode,
            name: nextName,
            status: String(cur["status"]),
            allow_negative_stock: nextAllowNeg,
            version: nextVersion,
            created_at_utc: normalizeIsoTs(cur["created_at_utc"]),
            updated_at_utc: nowUtcIso,
          });
          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: warehouseId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, warehouseId, responseBody, ctx.actor.user_id);
          return { statusCode: 200, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async transitionWarehouseLifecycle({ ctx, warehouseId, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }
          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.warehouses WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, warehouseId]
          );
          const cur = curRes.rows[0];
          if (!cur) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Warehouse not found in entity.", { resource_type: "warehouse" });
          }
          const prevStatus = String(cur["status"]);
          const nextVersion = Number(cur["version"] ?? 1) + 1;
          await tx.query(
            `UPDATE public.warehouses
             SET status = $3, version = $4, updated_by_user_id = $5, updated_by_name = $6, updated_at_utc = $7
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, warehouseId, payload.target_status, nextVersion, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
          );

          await appendStateEvent(tx, {
            aeId,
            entityTable: "warehouses",
            entityId: warehouseId,
            documentNumber: String(cur["code"]),
            fromState: prevStatus,
            toState: payload.target_status,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            nowUtcIso,
          });

          await appendAudit(tx, {
            aeId,
            siteId: cur["site_id"] ? String(cur["site_id"]) : ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: `warehouse.${payload.target_status === "active" ? "activate" : payload.target_status === "suspended" ? "suspend" : "close"}`,
            entityTable: "warehouses",
            entityId: warehouseId,
            documentNumber: String(cur["code"]),
            summary: `Warehouse ${String(cur["code"])} ${prevStatus} -> ${payload.target_status}`,
            requestId: meta.request_id,
          });

          const data = WarehouseOutputSchema.parse({
            id: warehouseId,
            accounting_entity_id: aeId,
            site_id: cur["site_id"] ? String(cur["site_id"]) : null,
            code: String(cur["code"]),
            name: String(cur["name"]),
            status: payload.target_status,
            allow_negative_stock: Boolean(cur["allow_negative_stock"]),
            version: nextVersion,
            created_at_utc: normalizeIsoTs(cur["created_at_utc"]),
            updated_at_utc: nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: warehouseId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, warehouseId, responseBody, ctx.actor.user_id);
          return { statusCode: 200, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    // --- SALES INVOICES (LIST, DETAIL, UPDATE DRAFT, VALIDATE, POST) ---
    async listSalesInvoices({ ctx, status }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const idsRes = await tx.query<{ id: string }>(
            `SELECT id FROM public.sales_invoices
             WHERE accounting_entity_id = $1
               AND ($2::text IS NULL OR status = $2::text)
             ORDER BY created_at_utc DESC`,
            [aeId, status ?? null]
          );
          const out: Record<string, unknown>[] = [];
          for (const row of idsRes.rows) {
            const d = await loadSalesInvoiceDetailInTx(tx, aeId, row.id, ctx.actor.role_code);
            if (d) out.push(d);
          }
          return out;
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async getSalesInvoice({ ctx, invoiceId }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, (tx) =>
          loadSalesInvoiceDetailInTx(tx, aeId, invoiceId, ctx.actor.role_code)
        );
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async updateSalesInvoiceDraft({ ctx, invoiceId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          const invRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.sales_invoices WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, invoiceId]
          );
          const inv = invRes.rows[0];
          if (!inv) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Sales invoice not found in entity.", { resource_type: "sales_invoice" });
          }
          if (String(inv["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", `Cannot modify sales invoice in status '${String(inv["status"])}'.`, {
              conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
            });
          }
          const curVersion = Number(inv["version"] ?? 1);
          if (expectedVersion !== undefined && curVersion !== expectedVersion) {
            throw new MizanApiError("CONFLICT", `Version conflict: expected ${expectedVersion}, actual ${curVersion}.`, {
              conflict_reason: "VERSION_CONFLICT",
            });
          }

          const nextPartyId = payload.party_id ?? String(inv["party_link_id"]);
          const nextPeriodId = payload.fiscal_period_id ?? String(inv["fiscal_period_id"]);
          const nextSiteId = payload.site_id !== undefined ? payload.site_id : (inv["site_id"] ? String(inv["site_id"]) : null);
          const nextIssueDate = payload.issue_date ?? normalizeDate(inv["issue_date"]);
          const nextDueDate = payload.due_date ?? normalizeDate(inv["due_date"]);
          const nextCurrCode = payload.currency_code ?? String(inv["currency_code"]);
          const nextFx = normalizeExchangeRate(payload.exchange_rate ?? String(inv["exchange_rate"]));
          const nextNotes = payload.notes !== undefined ? payload.notes : (inv["notes"] ? String(inv["notes"]) : null);

          if (nextDueDate < nextIssueDate) {
            throw new MizanApiError("VALIDATION_FAILED", "due_date cannot precede issue_date.");
          }

          const partyRes = await tx.query<{ is_active: boolean }>(
            `SELECT is_active FROM public.accounting_entity_party_links WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, nextPartyId]
          );
          if (!partyRes.rows[0] || !partyRes.rows[0].is_active) {
            throw new MizanApiError("VALIDATION_FAILED", "Customer is missing or archived.");
          }

          const periodRes = await tx.query<{ status: string; start_date: unknown; end_date: unknown }>(
            `SELECT status, start_date, end_date FROM public.fiscal_periods WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, nextPeriodId]
          );
          const period = periodRes.rows[0];
          if (!period) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fiscal period not found.");
          }
          if (period.status !== "open" || nextIssueDate < normalizeDate(period.start_date) || nextIssueDate > normalizeDate(period.end_date)) {
            throw new MizanApiError("PERIOD_CLOSED", `Fiscal period does not accept ${nextIssueDate} (status=${period.status}).`);
          }

          let subtotal = BigInt(String(inv["subtotal_minor"]));
          let taxTotal = BigInt(String(inv["tax_total_minor"]));
          let totalCost = BigInt(String(inv["total_cost_minor"] ?? "0"));

          if (payload.lines) {
            subtotal = 0n;
            taxTotal = 0n;
            totalCost = 0n;
            await tx.query(`SELECT public.fn_clear_draft_sales_invoice_lines($1::uuid, $2::uuid)`, [aeId, invoiceId]);

            for (let i = 0; i < payload.lines.length; i++) {
              const line = payload.lines[i]!;
              const qtyScaled = parseBigIntMinorString(line.quantity_scaled, "quantity_scaled");
              const unitPrice = parseBigIntMinorString(line.unit_price_minor, "unit_price_minor");
              const lineGross = computeLineGrossMinor(qtyScaled, unitPrice, line.unit_scale);
              const lineTax = computeTaxMinor(lineGross, line.tax_rate_bps);
              const unitCost = line.unit_cost_minor !== undefined ? parseBigIntMinorString(line.unit_cost_minor, "unit_cost_minor") : 0n;
              const lineCost = computeLineGrossMinor(qtyScaled, unitCost, line.unit_scale);
              subtotal = safeAdd(subtotal, lineGross);
              taxTotal = safeAdd(taxTotal, lineTax);
              totalCost = safeAdd(totalCost, lineCost);

              await tx.query(
                `INSERT INTO public.sales_invoice_lines (
                   accounting_entity_id, sales_invoice_id, line_no, item_id, warehouse_id,
                   description, quantity_scaled, unit_scale, unit_price_minor, line_gross_minor,
                   tax_rate_bps, tax_amount_minor, unit_cost_minor, line_cost_minor
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
                [
                  aeId,
                  invoiceId,
                  i + 1,
                  line.item_id ?? null,
                  line.warehouse_id ?? null,
                  line.description.trim(),
                  qtyScaled.toString(),
                  line.unit_scale,
                  unitPrice.toString(),
                  lineGross.toString(),
                  line.tax_rate_bps,
                  lineTax.toString(),
                  unitCost.toString(),
                  lineCost.toString(),
                ]
              );
            }
          }

          const grandTotal = safeAdd(subtotal, taxTotal);
          const currRes = await tx.query<{ code: string; minor_unit_scale: number; is_base: boolean }>(
            `SELECT code, minor_unit_scale, is_base FROM public.currencies WHERE accounting_entity_id = $1`,
            [aeId]
          );
          const baseCurr = currRes.rows.find((c) => c.is_base);
          const txnCurr = currRes.rows.find((c) => c.code === nextCurrCode);
          if (!baseCurr || !txnCurr) {
            throw new MizanApiError("CONFLICT", `Currency '${nextCurrCode}' or entity base currency is not configured.`, {
              conflict_reason: "CURRENCY_NOT_CONFIGURED",
            });
          }
          const baseAmount = convertMinorToBase(grandTotal, nextFx, Number(txnCurr.minor_unit_scale), Number(baseCurr.minor_unit_scale));
          const nextVersion = curVersion + 1;

          await tx.query(
            `UPDATE public.sales_invoices
             SET party_link_id = $3, fiscal_period_id = $4, site_id = $5,
                 issue_date = $6, due_date = $7, currency_code = $8, exchange_rate = $9,
                 subtotal_minor = $10, tax_total_minor = $11, grand_total_minor = $12,
                 base_amount_minor = $13, total_cost_minor = $14, notes = $15,
                 validated_at_utc = NULL, validated_by_user_id = NULL,
                 version = $16, updated_by_user_id = $17, updated_by_name = $18, updated_at_utc = $19
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              invoiceId,
              nextPartyId,
              nextPeriodId,
              nextSiteId,
              nextIssueDate,
              nextDueDate,
              nextCurrCode,
              nextFx,
              subtotal.toString(),
              taxTotal.toString(),
              grandTotal.toString(),
              baseAmount.toString(),
              totalCost.toString(),
              nextNotes,
              nextVersion,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          await appendAudit(tx, {
            aeId,
            siteId: nextSiteId,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "sales_invoice.update",
            entityTable: "sales_invoices",
            entityId: invoiceId,
            documentNumber: String(inv["document_number"]),
            summary: `Updated draft sales invoice ${String(inv["document_number"])} (v${nextVersion})`,
            requestId: meta.request_id,
          });

          const detail = (await loadSalesInvoiceDetailInTx(tx, aeId, invoiceId, ctx.actor.role_code))!;
          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: invoiceId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: detail,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, invoiceId, responseBody, ctx.actor.user_id);
          return { statusCode: 200, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async validateSalesInvoice({ ctx, invoiceId, commandId, idempotencyKey, requestHash, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          const invRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.sales_invoices WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, invoiceId]
          );
          const inv = invRes.rows[0];
          if (!inv) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Sales invoice not found in entity.", { resource_type: "sales_invoice" });
          }
          if (String(inv["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", `Sales invoice is already in status '${String(inv["status"])}'.`, {
              conflict_reason: "ALREADY_POSTED",
            });
          }

          // Validate customer, period, currency, posting maps, lines, items, warehouses
          const partyRes = await tx.query<{ is_active: boolean }>(
            `SELECT is_active FROM public.accounting_entity_party_links WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, String(inv["party_link_id"])]
          );
          if (!partyRes.rows[0] || !partyRes.rows[0].is_active) {
            throw new MizanApiError("VALIDATION_FAILED", "Customer is inactive or missing.");
          }

          const issueDate = normalizeDate(inv["issue_date"]);
          const periodRes = await tx.query<{ status: string; start_date: unknown; end_date: unknown }>(
            `SELECT status, start_date, end_date FROM public.fiscal_periods WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, String(inv["fiscal_period_id"])]
          );
          const period = periodRes.rows[0];
          if (!period || period.status !== "open" || issueDate < normalizeDate(period.start_date) || issueDate > normalizeDate(period.end_date)) {
            throw new MizanApiError("PERIOD_CLOSED", `Fiscal period is closed or does not cover ${issueDate}.`);
          }

          const maps = await loadPostingMaps(tx, aeId);
          const currCode = String(inv["currency_code"]);
          const arAccId = maps.get("ar_control");
          const revAccId = maps.get("sales_revenue");
          if (!arAccId || !revAccId) {
            throw new MizanApiError("CONFLICT", "Posting maps 'ar_control' and 'sales_revenue' must be configured before validation.", {
              conflict_reason: "POSTING_MAP_MISSING",
            });
          }
          await resolveAccountChecked(tx, aeId, arAccId, currCode, "ar_control");
          await resolveAccountChecked(tx, aeId, revAccId, currCode, "sales_revenue");

          if (BigInt(String(inv["tax_total_minor"])) > 0n) {
            const taxAccId = maps.get("tax_output");
            if (!taxAccId) {
              throw new MizanApiError("CONFLICT", "Tax amount > 0 requires 'tax_output' posting map.", {
                conflict_reason: "TAX_CONFIG_MISSING",
              });
            }
            await resolveAccountChecked(tx, aeId, taxAccId, currCode, "tax_output");
          }

          const linesRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.sales_invoice_lines WHERE accounting_entity_id = $1 AND sales_invoice_id = $2 ORDER BY line_no ASC`,
            [aeId, invoiceId]
          );
          if (linesRes.rows.length === 0) {
            throw new MizanApiError("VALIDATION_FAILED", "Sales invoice must contain at least one line.");
          }

          for (const line of linesRes.rows) {
            if (line["item_id"]) {
              const itemRes = await tx.query<{ is_active: boolean; item_type: string }>(
                `SELECT is_active, item_type FROM public.items WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
                [aeId, String(line["item_id"])]
              );
              const item = itemRes.rows[0];
              if (!item || !item.is_active) {
                throw new MizanApiError("VALIDATION_FAILED", `Item ${String(line["item_id"])} is deactivated or missing.`);
              }
              if (item.item_type === "stock") {
                if (!line["warehouse_id"]) {
                  throw new MizanApiError("VALIDATION_FAILED", `Stock line #${String(line["line_no"])} requires an active warehouse_id.`);
                }
                const whRes = await tx.query<{ status: string }>(
                  `SELECT status FROM public.warehouses WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
                  [aeId, String(line["warehouse_id"])]
                );
                if (!whRes.rows[0] || whRes.rows[0].status !== "active") {
                  throw new MizanApiError("CONFLICT", `Warehouse ${String(line["warehouse_id"])} is not active.`, {
                    conflict_reason: "WAREHOUSE_NOT_ACTIVE",
                  });
                }
              }
            }
          }

          const nextVersion = Number(inv["version"] ?? 1) + 1;
          await tx.query(
            `UPDATE public.sales_invoices
             SET validated_at_utc = $3, validated_by_user_id = $4, version = $5,
                 updated_by_user_id = $4, updated_by_name = $6, updated_at_utc = $3
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, invoiceId, nowUtcIso, ctx.actor.user_id, nextVersion, ctx.actor.display_name]
          );

          await appendStateEvent(tx, {
            aeId,
            entityTable: "sales_invoices",
            entityId: invoiceId,
            documentNumber: String(inv["document_number"]),
            fromState: "draft",
            toState: "validated",
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            nowUtcIso,
          });

          const detail = (await loadSalesInvoiceDetailInTx(tx, aeId, invoiceId, ctx.actor.role_code))!;
          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: invoiceId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: detail,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, invoiceId, responseBody, ctx.actor.user_id);
          return { statusCode: 200, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async postSalesInvoice({ ctx, invoiceId, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          const invRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.sales_invoices WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, invoiceId]
          );
          const inv = invRes.rows[0];
          if (!inv) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Sales invoice not found in entity.", { resource_type: "sales_invoice" });
          }
          if (String(inv["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", `Sales invoice is already in status '${String(inv["status"])}'.`, {
              conflict_reason: "ALREADY_POSTED",
            });
          }

          const currCode = String(inv["currency_code"]);
          const fxRate = normalizeExchangeRate(String(inv["exchange_rate"]));
          const issueDate = normalizeDate(inv["issue_date"]);
          const fiscalPeriodId = String(inv["fiscal_period_id"]);
          const docNum = String(inv["document_number"]);

          // Verify customer active
          const partyRes = await tx.query<{ is_active: boolean; ar_account_id: string | null }>(
            `SELECT is_active, ar_account_id
             FROM public.accounting_entity_party_links
             WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, String(inv["party_link_id"])]
          );
          const party = partyRes.rows[0];
          if (!party || !party.is_active) {
            throw new MizanApiError("VALIDATION_FAILED", "Customer is missing or archived.");
          }

          // Verify open fiscal period
          const periodRes = await tx.query<{ status: string; start_date: unknown; end_date: unknown }>(
            `SELECT status, start_date, end_date FROM public.fiscal_periods WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, fiscalPeriodId]
          );
          const period = periodRes.rows[0];
          if (!period || period.status !== "open" || issueDate < normalizeDate(period.start_date) || issueDate > normalizeDate(period.end_date)) {
            throw new MizanApiError("PERIOD_CLOSED", `Fiscal period does not accept posting on ${issueDate}.`);
          }

          // Verify currency & base currency
          const currRes = await tx.query<{ code: string; minor_unit_scale: number; is_base: boolean }>(
            `SELECT code, minor_unit_scale, is_base FROM public.currencies WHERE accounting_entity_id = $1`,
            [aeId]
          );
          const baseCurr = currRes.rows.find((c) => c.is_base);
          const txnCurr = currRes.rows.find((c) => c.code === currCode);
          if (!baseCurr || !txnCurr) {
            throw new MizanApiError("CONFLICT", "Currency or base currency is not configured.", {
              conflict_reason: "CURRENCY_NOT_CONFIGURED",
            });
          }

          // Resolve GL accounts from posting_maps (with optional explicit overrides)
          const maps = await loadPostingMaps(tx, aeId);
          const arAccountId = payload.ar_account_id ?? party.ar_account_id ?? maps.get("ar_control");
          const revenueAccountId = payload.revenue_account_id ?? maps.get("sales_revenue");
          if (!arAccountId || !revenueAccountId) {
            throw new MizanApiError("CONFLICT", "Posting maps 'ar_control' and 'sales_revenue' must be configured.", {
              conflict_reason: "POSTING_MAP_MISSING",
            });
          }
          const arAcc = await resolveAccountChecked(tx, aeId, arAccountId, currCode, "ar_control");
          const defaultRevAcc = await resolveAccountChecked(tx, aeId, revenueAccountId, currCode, "sales_revenue");

          const subtotalMinor = BigInt(String(inv["subtotal_minor"]));
          const taxTotalMinor = BigInt(String(inv["tax_total_minor"]));
          const grandTotalMinor = BigInt(String(inv["grand_total_minor"]));

          let taxAcc: { id: string; currencyCode: string; minorUnitScale: number; isFxPosition: boolean } | null = null;
          if (taxTotalMinor > 0n) {
            const taxAccountId = payload.tax_output_account_id ?? maps.get("tax_output");
            if (!taxAccountId) {
              throw new MizanApiError("CONFLICT", "Tax total > 0 requires 'tax_output' posting map.", {
                conflict_reason: "TAX_CONFIG_MISSING",
              });
            }
            taxAcc = await resolveAccountChecked(tx, aeId, taxAccountId, currCode, "tax_output");
          }

          const linesRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.sales_invoice_lines
             WHERE accounting_entity_id = $1 AND sales_invoice_id = $2
             ORDER BY line_no ASC`,
            [aeId, invoiceId]
          );
          if (linesRes.rows.length === 0) {
            throw new MizanApiError("VALIDATION_FAILED", "Cannot post sales invoice with zero lines.");
          }

          // Process stock consumption (FIFO / WAVG) & compute exact line COGS
          let totalCostBaseMinor = 0n;
          const revenueByAccount = new Map<string, bigint>();
          const cogsByAccount = new Map<string, bigint>();
          const inventoryByAccount = new Map<string, bigint>();

          for (const line of linesRes.rows) {
            const lineId = String(line["id"]);
            const lineGross = BigInt(String(line["line_gross_minor"]));
            const qtyScaled = BigInt(String(line["quantity_scaled"]));
            const unitScale = Number(line["unit_scale"]);
            let revAccId = defaultRevAcc.id;

            if (line["item_id"]) {
              const itemId = String(line["item_id"]);
              const itemRes = await tx.query<{
                id: string;
                is_active: boolean;
                item_type: string;
                valuation_method: string;
                inventory_account_id: string | null;
                cogs_account_id: string | null;
                revenue_account_id: string | null;
              }>(
                `SELECT id, is_active, item_type, valuation_method, inventory_account_id, cogs_account_id, revenue_account_id
                 FROM public.items WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
                [aeId, itemId]
              );
              const item = itemRes.rows[0];
              if (!item || !item.is_active) {
                throw new MizanApiError("VALIDATION_FAILED", `Item ${itemId} is deactivated or missing.`);
              }
              if (item.revenue_account_id) {
                const itemRev = await resolveAccountChecked(tx, aeId, item.revenue_account_id, currCode, "item.revenue_account");
                revAccId = itemRev.id;
              }

              if (item.item_type === "stock") {
                const warehouseId = line["warehouse_id"] ? String(line["warehouse_id"]) : null;
                if (!warehouseId) {
                  throw new MizanApiError("VALIDATION_FAILED", `Stock line #${String(line["line_no"])} requires warehouse_id.`);
                }
                const whRes = await tx.query<{ status: string; allow_negative_stock: boolean; site_id: string | null }>(
                  `SELECT status, allow_negative_stock, site_id
                   FROM public.warehouses WHERE accounting_entity_id = $1 AND id = $2 FOR SHARE`,
                  [aeId, warehouseId]
                );
                const wh = whRes.rows[0];
                if (!wh || wh.status !== "active") {
                  throw new MizanApiError("CONFLICT", `Warehouse ${warehouseId} is not active.`, {
                    conflict_reason: "WAREHOUSE_NOT_ACTIVE",
                  });
                }

                const cogsAccId = payload.cogs_account_id ?? item.cogs_account_id ?? maps.get("cogs");
                const invAccId = payload.inventory_account_id ?? item.inventory_account_id ?? maps.get("inventory_control");
                if (!cogsAccId || !invAccId) {
                  throw new MizanApiError("CONFLICT", "Stock sale requires active 'cogs' and 'inventory_control' accounts.", {
                    conflict_reason: "POSTING_MAP_MISSING",
                  });
                }
                await resolveAccountChecked(tx, aeId, cogsAccId, baseCurr.code, "cogs");
                await resolveAccountChecked(tx, aeId, invAccId, baseCurr.code, "inventory_control");

                // Lock FIFO layers in deterministic chronological order
                const layersRes = await tx.query<{
                  id: string;
                  remaining_qty_scaled: string;
                  unit_scale: number;
                  unit_cost_minor: string;
                }>(
                  `SELECT id, remaining_qty_scaled::text, unit_scale, unit_cost_minor::text
                   FROM public.inventory_fifo_layers
                   WHERE accounting_entity_id = $1 AND warehouse_id = $2 AND item_id = $3 AND remaining_qty_scaled > 0
                   ORDER BY received_at_utc ASC, id ASC
                   FOR UPDATE`,
                  [aeId, warehouseId, itemId]
                );

                let available = 0n;
                for (const lay of layersRes.rows) available = safeAdd(available, BigInt(lay.remaining_qty_scaled));
                if (available < qtyScaled && !wh.allow_negative_stock) {
                  throw new MizanApiError(
                    "CONFLICT",
                    `Insufficient stock for item ${itemId} in warehouse ${warehouseId}: available=${available.toString()}, requested=${qtyScaled.toString()}.`,
                    { conflict_reason: "INSUFFICIENT_STOCK" }
                  );
                }

                let remainingToConsume = qtyScaled;
                let lineConsumedCost = 0n;
                for (const lay of layersRes.rows) {
                  if (remainingToConsume <= 0n) break;
                  const layQty = BigInt(lay.remaining_qty_scaled);
                  const layCost = BigInt(lay.unit_cost_minor);
                  const layScale = Number(lay.unit_scale);
                  const take = layQty >= remainingToConsume ? remainingToConsume : layQty;
                  const newRem = layQty - take;
                  const valBefore = divideRoundHalfAway(safeMultiply(layQty, layCost), pow10BigInt(layScale));
                  const valAfter = divideRoundHalfAway(safeMultiply(newRem, layCost), pow10BigInt(layScale));
                  const deltaCost = safeSubtract(valBefore, valAfter);

                  await tx.query(
                    `UPDATE public.inventory_fifo_layers
                     SET remaining_qty_scaled = $3
                     WHERE accounting_entity_id = $1 AND id = $2`,
                    [aeId, lay.id, newRem.toString()]
                  );
                  lineConsumedCost = safeAdd(lineConsumedCost, deltaCost);
                  remainingToConsume -= take;
                }

                const effUnitCost =
                  qtyScaled > 0n
                    ? divideRoundHalfAway(safeMultiply(lineConsumedCost, pow10BigInt(unitScale)), qtyScaled)
                    : 0n;

                // Record immutable stock movement (issue -> negative quantity_scaled)
                await tx.query(
                  `INSERT INTO public.stock_movements (
                     accounting_entity_id, document_number, item_id, warehouse_id, movement_type,
                     quantity_scaled, unit_scale, unit_cost_minor, total_cost_minor,
                     created_by_user_id, created_by_name, created_at_utc
                   ) VALUES ($1,$2,$3,$4,'issue',$5,$6,$7,$8,$9,$10,$11)`,
                  [
                    aeId,
                    docNum,
                    itemId,
                    warehouseId,
                    (-qtyScaled).toString(),
                    unitScale,
                    effUnitCost.toString(),
                    (-lineConsumedCost).toString(),
                    ctx.actor.user_id,
                    ctx.actor.display_name,
                    nowUtcIso,
                  ]
                );

                // Update warehouse_stock projection (UPDATE first so BEFORE INSERT non-negative trigger does not reject valid deduction)
                const wsUpd = await tx.query(
                  `UPDATE public.warehouse_stock
                   SET on_hand_qty_scaled = on_hand_qty_scaled - $4::bigint,
                       updated_at_utc = $5
                   WHERE accounting_entity_id = $1 AND warehouse_id = $2 AND item_id = $3`,
                  [aeId, warehouseId, itemId, qtyScaled.toString(), nowUtcIso]
                );
                if (!wsUpd.rowCount) {
                  await tx.query(
                    `INSERT INTO public.warehouse_stock (accounting_entity_id, warehouse_id, item_id, on_hand_qty_scaled, reserved_qty_scaled, updated_at_utc)
                     VALUES ($1,$2,$3,$4,0,$5)`,
                    [aeId, warehouseId, itemId, (-qtyScaled).toString(), nowUtcIso]
                  );
                }

                // Persist exact consumed cost on the invoice line BEFORE status flips to 'posted'
                await tx.query(
                  `UPDATE public.sales_invoice_lines
                   SET unit_cost_minor = $3, line_cost_minor = $4
                   WHERE accounting_entity_id = $1 AND id = $2`,
                  [aeId, lineId, effUnitCost.toString(), lineConsumedCost.toString()]
                );

                if (lineConsumedCost > 0n) {
                  totalCostBaseMinor = safeAdd(totalCostBaseMinor, lineConsumedCost);
                  cogsByAccount.set(cogsAccId, safeAdd(cogsByAccount.get(cogsAccId) ?? 0n, lineConsumedCost));
                  inventoryByAccount.set(invAccId, safeAdd(inventoryByAccount.get(invAccId) ?? 0n, lineConsumedCost));
                }
              }
            }

            revenueByAccount.set(revAccId, safeAdd(revenueByAccount.get(revAccId) ?? 0n, lineGross));
          }

          // Build balanced GL lines (using exact base currency conversion)
          const glLines: (ValidatedPostingLine & { readonly memo: string })[] = [];
          const grandTotalBase = convertMinorToBase(grandTotalMinor, fxRate, Number(txnCurr.minor_unit_scale), Number(baseCurr.minor_unit_scale));
          let creditBaseRunning = 0n;

          // DR AR Control
          glLines.push({
            accountId: arAcc.id,
            currencyCode: currCode,
            amountMinor: grandTotalMinor,
            exchangeRate: fxRate,
            baseAmountMinor: grandTotalBase,
            isFxPosition: arAcc.isFxPosition,
            memo: `AR Sales Invoice ${docNum}`,
          });

          // CR Revenue (split by revenue account, absorbing any base rounding dust cleanly on last line)
          const revEntries = Array.from(revenueByAccount.entries());
          for (let i = 0; i < revEntries.length; i++) {
            const [revId, revAmt] = revEntries[i]!;
            const isLastCredit = i === revEntries.length - 1 && !taxAcc;
            const revBase = isLastCredit
              ? safeSubtract(grandTotalBase, creditBaseRunning)
              : convertMinorToBase(revAmt, fxRate, Number(txnCurr.minor_unit_scale), Number(baseCurr.minor_unit_scale));
            creditBaseRunning = safeAdd(creditBaseRunning, revBase);
            glLines.push({
              accountId: revId,
              currencyCode: currCode,
              amountMinor: -revAmt,
              exchangeRate: fxRate,
              baseAmountMinor: -revBase,
              isFxPosition: false,
              memo: `Sales Revenue ${docNum}`,
            });
          }

          // CR Tax Output (if tax > 0)
          if (taxAcc && taxTotalMinor > 0n) {
            const taxBase = safeSubtract(grandTotalBase, creditBaseRunning);
            glLines.push({
              accountId: taxAcc.id,
              currencyCode: currCode,
              amountMinor: -taxTotalMinor,
              exchangeRate: fxRate,
              baseAmountMinor: -taxBase,
              isFxPosition: taxAcc.isFxPosition,
              memo: `Sales Tax Output ${docNum}`,
            });
          }

          // DR COGS / CR Inventory (in base currency)
          for (const [cogsId, amt] of cogsByAccount.entries()) {
            glLines.push({
              accountId: cogsId,
              currencyCode: baseCurr.code,
              amountMinor: amt,
              exchangeRate: "1.000000",
              baseAmountMinor: amt,
              isFxPosition: false,
              memo: `COGS ${docNum}`,
            });
          }
          for (const [invId, amt] of inventoryByAccount.entries()) {
            glLines.push({
              accountId: invId,
              currencyCode: baseCurr.code,
              amountMinor: -amt,
              exchangeRate: "1.000000",
              baseAmountMinor: -amt,
              isFxPosition: false,
              memo: `Inventory Issue ${docNum}`,
            });
          }

          const { journalEntryId } = await insertBalancedJournalEntryInTx(tx, {
            ctx,
            fiscalPeriodId,
            entryDate: issueDate,
            description: `Sales Invoice ${docNum}`,
            idempotencyKey: `je-sinv-${idempotencyKey}`.slice(0, 128),
            requestHash,
            baseCurrencyCode: baseCurr.code,
            lines: glLines,
            nowUtcIso,
          });

          const nextVersion = Number(inv["version"] ?? 1) + 1;
          await tx.query(
            `UPDATE public.sales_invoices
             SET status = 'posted',
                 journal_entry_id = $3,
                 total_cost_minor = $4,
                 base_amount_minor = $5,
                 version = $6,
                 updated_by_user_id = $7,
                 updated_by_name = $8,
                 updated_at_utc = $9,
                 approved_by_user_id = $7,
                 approved_by_name = $8,
                 approved_at_utc = $9
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              invoiceId,
              journalEntryId,
              totalCostBaseMinor.toString(),
              grandTotalBase.toString(),
              nextVersion,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          await appendStateEvent(tx, {
            aeId,
            entityTable: "sales_invoices",
            entityId: invoiceId,
            documentNumber: docNum,
            fromState: "draft",
            toState: "posted",
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            nowUtcIso,
          });

          await appendAudit(tx, {
            aeId,
            siteId: inv["site_id"] ? String(inv["site_id"]) : ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "sales_invoice.post",
            entityTable: "sales_invoices",
            entityId: invoiceId,
            documentNumber: docNum,
            summary: `Posted sales invoice ${docNum} total=${grandTotalMinor.toString()} ${currCode} JE=${journalEntryId}`,
            requestId: meta.request_id,
          });

          const detail = (await loadSalesInvoiceDetailInTx(tx, aeId, invoiceId, ctx.actor.role_code))!;
          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: invoiceId,
            result_version: nextVersion,
            operation_state: "CLOUD_POSTED" as const,
            data: detail,
            effects: [
              { type: "sales_invoice.posted", resource_id: invoiceId },
              { type: "journal_entry.posted", resource_id: journalEntryId },
            ],
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, invoiceId, responseBody, ctx.actor.user_id);
          return { statusCode: 200, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    // --- SALES RETURNS ---
    async listSalesReturns({ ctx }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const idsRes = await tx.query<{ id: string }>(
            `SELECT id FROM public.sales_returns WHERE accounting_entity_id = $1 ORDER BY created_at_utc DESC`,
            [aeId]
          );
          const out: Record<string, unknown>[] = [];
          for (const row of idsRes.rows) {
            const d = await loadSalesReturnDetailInTx(tx, aeId, row.id, ctx.actor.role_code);
            if (d) out.push(d);
          }
          return out;
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async getSalesReturn({ ctx, returnId }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, (tx) =>
          loadSalesReturnDetailInTx(tx, aeId, returnId, ctx.actor.role_code)
        );
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async createSalesReturnDraft({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          const invRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.sales_invoices WHERE accounting_entity_id = $1 AND id = $2 FOR SHARE`,
            [aeId, payload.sales_invoice_id]
          );
          const inv = invRes.rows[0];
          if (!inv) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Original sales invoice not found in entity.");
          }
          if (String(inv["status"]) !== "posted") {
            throw new MizanApiError("CONFLICT", "Sales return requires a posted sales invoice.", {
              conflict_reason: "ORIGINAL_INVOICE_NOT_POSTED",
            });
          }

          const periodRes = await tx.query<{ status: string; start_date: unknown; end_date: unknown }>(
            `SELECT status, start_date, end_date FROM public.fiscal_periods WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, payload.fiscal_period_id]
          );
          const period = periodRes.rows[0];
          if (!period || period.status !== "open" || payload.return_date < normalizeDate(period.start_date) || payload.return_date > normalizeDate(period.end_date)) {
            throw new MizanApiError("PERIOD_CLOSED", `Fiscal period does not accept return_date ${payload.return_date}.`);
          }

          const origLinesRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.sales_invoice_lines WHERE accounting_entity_id = $1 AND sales_invoice_id = $2`,
            [aeId, payload.sales_invoice_id]
          );
          const origLineById = new Map<string, Record<string, unknown>>();
          for (const ol of origLinesRes.rows) origLineById.set(String(ol["id"]), ol);

          let subtotal = 0n;
          let taxTotal = 0n;
          let totalCost = 0n;
          const seenLineIds = new Set<string>();
          const preparedLines: {
            lineNo: number;
            origLineId: string;
            itemId: string | null;
            warehouseId: string | null;
            description: string;
            qtyScaled: bigint;
            unitScale: number;
            unitPrice: bigint;
            unitCost: bigint;
            lineCost: bigint;
            lineGross: bigint;
            taxRateBps: number;
            taxAmount: bigint;
          }[] = [];

          for (let i = 0; i < payload.lines.length; i++) {
            const rl = payload.lines[i]!;
            if (seenLineIds.has(rl.sales_invoice_line_id)) {
              throw new MizanApiError("VALIDATION_FAILED", `Duplicate sales_invoice_line_id ${rl.sales_invoice_line_id} in sales return.`);
            }
            seenLineIds.add(rl.sales_invoice_line_id);

            const orig = origLineById.get(rl.sales_invoice_line_id);
            if (!orig) {
              throw new MizanApiError("VALIDATION_FAILED", `Line ${rl.sales_invoice_line_id} does not belong to sales invoice ${payload.sales_invoice_id}.`);
            }

            const alreadyRetRes = await tx.query<{ qty: string }>(
              `SELECT COALESCE(SUM(srl.quantity_scaled), 0)::text AS qty
               FROM public.sales_return_lines srl
               JOIN public.sales_returns sr
                 ON sr.accounting_entity_id = srl.accounting_entity_id AND sr.id = srl.sales_return_id
               WHERE srl.accounting_entity_id = $1
                 AND srl.sales_invoice_line_id = $2
                 AND sr.status = 'posted'`,
              [aeId, rl.sales_invoice_line_id]
            );
            const soldQty = BigInt(String(orig["quantity_scaled"]));
            const alreadyRetQty = BigInt(alreadyRetRes.rows[0]?.qty ?? "0");
            const reqQty = parseBigIntMinorString(rl.quantity_scaled, "quantity_scaled");
            if (alreadyRetQty + reqQty > soldQty) {
              throw new MizanApiError(
                "CONFLICT",
                `OVER_RETURN_FORBIDDEN: line ${rl.sales_invoice_line_id} sold=${soldQty.toString()}, already_returned=${alreadyRetQty.toString()}, requested=${reqQty.toString()}.`,
                { conflict_reason: "OVER_RETURN_FORBIDDEN" }
              );
            }

            const unitScale = Number(orig["unit_scale"]);
            const unitPrice = BigInt(String(orig["unit_price_minor"]));
            const unitCost = BigInt(String(orig["unit_cost_minor"] ?? "0"));
            const taxRateBps = Number(orig["tax_rate_bps"] ?? 0);
            const lineGross = computeLineGrossMinor(reqQty, unitPrice, unitScale);
            const taxAmount = computeTaxMinor(lineGross, taxRateBps);
            const lineCost = computeLineGrossMinor(reqQty, unitCost, unitScale);
            subtotal = safeAdd(subtotal, lineGross);
            taxTotal = safeAdd(taxTotal, taxAmount);
            totalCost = safeAdd(totalCost, lineCost);

            preparedLines.push({
              lineNo: i + 1,
              origLineId: rl.sales_invoice_line_id,
              itemId: orig["item_id"] ? String(orig["item_id"]) : null,
              warehouseId: rl.warehouse_id ?? (orig["warehouse_id"] ? String(orig["warehouse_id"]) : null),
              description: String(orig["description"]),
              qtyScaled: reqQty,
              unitScale,
              unitPrice,
              unitCost,
              lineCost,
              lineGross,
              taxRateBps,
              taxAmount,
            });
          }

          const totalMinor = safeAdd(subtotal, taxTotal);
          const currCode = String(inv["currency_code"]);
          const fxRate = normalizeExchangeRate(String(inv["exchange_rate"]));
          const currRes = await tx.query<{ code: string; minor_unit_scale: number; is_base: boolean }>(
            `SELECT code, minor_unit_scale, is_base FROM public.currencies WHERE accounting_entity_id = $1`,
            [aeId]
          );
          const baseCurr = currRes.rows.find((c) => c.is_base);
          const txnCurr = currRes.rows.find((c) => c.code === currCode);
          if (!baseCurr || !txnCurr) {
            throw new MizanApiError("CONFLICT", "Currency configuration missing.", { conflict_reason: "CURRENCY_NOT_CONFIGURED" });
          }
          const baseAmount = convertMinorToBase(totalMinor, fxRate, Number(txnCurr.minor_unit_scale), Number(baseCurr.minor_unit_scale));

          const returnId = randomUUID();
          const seq = await allocateSeq(tx, aeId, ctx.entity.site_code, "SRET");
          const docNum = formatDocumentNumber("SRET", ctx.entity.site_code, seq);

          await tx.query(
            `INSERT INTO public.sales_returns (
               id, accounting_entity_id, site_id, document_number, sales_invoice_id,
               party_link_id, fiscal_period_id, return_date, currency_code, exchange_rate,
               subtotal_minor, tax_total_minor, total_minor, base_amount_minor, total_cost_minor,
               status, reason, idempotency_key, request_hash, version,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'draft',$16,$17,$18,1,
               $19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30
             )`,
            [
              returnId,
              aeId,
              payload.site_id ?? (inv["site_id"] ? String(inv["site_id"]) : ctx.entity.site_id),
              docNum,
              payload.sales_invoice_id,
              String(inv["party_link_id"]),
              payload.fiscal_period_id,
              payload.return_date,
              currCode,
              fxRate,
              subtotal.toString(),
              taxTotal.toString(),
              totalMinor.toString(),
              baseAmount.toString(),
              totalCost.toString(),
              payload.reason,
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

          for (const pl of preparedLines) {
            await tx.query(
              `INSERT INTO public.sales_return_lines (
                 accounting_entity_id, sales_return_id, sales_invoice_line_id, line_no,
                 item_id, warehouse_id, description, quantity_scaled, unit_scale,
                 unit_price_minor, unit_cost_minor, line_cost_minor, line_gross_minor,
                 tax_rate_bps, tax_amount_minor
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
              [
                aeId,
                returnId,
                pl.origLineId,
                pl.lineNo,
                pl.itemId,
                pl.warehouseId,
                pl.description,
                pl.qtyScaled.toString(),
                pl.unitScale,
                pl.unitPrice.toString(),
                pl.unitCost.toString(),
                pl.lineCost.toString(),
                pl.lineGross.toString(),
                pl.taxRateBps,
                pl.taxAmount.toString(),
              ]
            );
          }

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "sales_return.create",
            entityTable: "sales_returns",
            entityId: returnId,
            documentNumber: docNum,
            summary: `Created draft sales return ${docNum} for invoice ${String(inv["document_number"])}`,
            requestId: meta.request_id,
          });

          const detail = (await loadSalesReturnDetailInTx(tx, aeId, returnId, ctx.actor.role_code))!;
          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: returnId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data: detail,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, returnId, responseBody, ctx.actor.user_id);
          return { statusCode: 201, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async updateSalesReturnDraft({ ctx, returnId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }
          const srRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.sales_returns WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, returnId]
          );
          const sr = srRes.rows[0];
          if (!sr) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Sales return not found.");
          }
          if (String(sr["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", `Cannot modify sales return in status '${String(sr["status"])}'.`, {
              conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
            });
          }
          const curVersion = Number(sr["version"] ?? 1);
          if (expectedVersion !== undefined && curVersion !== expectedVersion) {
            throw new MizanApiError("CONFLICT", `Version conflict: expected ${expectedVersion}, actual ${curVersion}.`, {
              conflict_reason: "VERSION_CONFLICT",
            });
          }

          const nextReason = payload.reason ?? String(sr["reason"]);
          const nextDate = payload.return_date ?? normalizeDate(sr["return_date"]);
          const nextPeriod = payload.fiscal_period_id ?? String(sr["fiscal_period_id"]);
          let subtotal = BigInt(String(sr["subtotal_minor"] ?? "0"));
          let taxTotal = BigInt(String(sr["tax_total_minor"] ?? "0"));
          let totalCost = BigInt(String(sr["total_cost_minor"] ?? "0"));

          if (payload.lines) {
            const origLinesRes = await tx.query<Record<string, unknown>>(
              `SELECT * FROM public.sales_invoice_lines WHERE accounting_entity_id = $1 AND sales_invoice_id = $2`,
              [aeId, String(sr["sales_invoice_id"])]
            );
            const origMap = new Map(origLinesRes.rows.map((r) => [String(r["id"]), r]));
            subtotal = 0n;
            taxTotal = 0n;
            totalCost = 0n;
            await tx.query(`SELECT public.fn_clear_draft_sales_return_lines($1::uuid, $2::uuid)`, [aeId, returnId]);

            for (let i = 0; i < payload.lines.length; i++) {
              const rl = payload.lines[i]!;
              const orig = origMap.get(rl.sales_invoice_line_id);
              if (!orig) throw new MizanApiError("VALIDATION_FAILED", `Invalid sales_invoice_line_id ${rl.sales_invoice_line_id}.`);
              const reqQty = parseBigIntMinorString(rl.quantity_scaled, "quantity_scaled");
              const unitScale = Number(orig["unit_scale"]);
              const unitPrice = BigInt(String(orig["unit_price_minor"]));
              const unitCost = BigInt(String(orig["unit_cost_minor"] ?? "0"));
              const taxRateBps = Number(orig["tax_rate_bps"] ?? 0);
              const lineGross = computeLineGrossMinor(reqQty, unitPrice, unitScale);
              const taxAmount = computeTaxMinor(lineGross, taxRateBps);
              const lineCost = computeLineGrossMinor(reqQty, unitCost, unitScale);
              subtotal = safeAdd(subtotal, lineGross);
              taxTotal = safeAdd(taxTotal, taxAmount);
              totalCost = safeAdd(totalCost, lineCost);
              await tx.query(
                `INSERT INTO public.sales_return_lines (
                   accounting_entity_id, sales_return_id, sales_invoice_line_id, line_no,
                   item_id, warehouse_id, description, quantity_scaled, unit_scale,
                   unit_price_minor, unit_cost_minor, line_cost_minor, line_gross_minor,
                   tax_rate_bps, tax_amount_minor
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
                [
                  aeId,
                  returnId,
                  rl.sales_invoice_line_id,
                  i + 1,
                  orig["item_id"] ? String(orig["item_id"]) : null,
                  rl.warehouse_id ?? (orig["warehouse_id"] ? String(orig["warehouse_id"]) : null),
                  String(orig["description"]),
                  reqQty.toString(),
                  unitScale,
                  unitPrice.toString(),
                  unitCost.toString(),
                  lineCost.toString(),
                  lineGross.toString(),
                  taxRateBps,
                  taxAmount.toString(),
                ]
              );
            }
          }

          const totalMinor = safeAdd(subtotal, taxTotal);
          const nextVersion = curVersion + 1;
          await tx.query(
            `UPDATE public.sales_returns
             SET fiscal_period_id = $3, return_date = $4, reason = $5,
                 subtotal_minor = $6, tax_total_minor = $7, total_minor = $8, total_cost_minor = $9,
                 version = $10, updated_by_user_id = $11, updated_by_name = $12, updated_at_utc = $13
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              returnId,
              nextPeriod,
              nextDate,
              nextReason,
              subtotal.toString(),
              taxTotal.toString(),
              totalMinor.toString(),
              totalCost.toString(),
              nextVersion,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          const detail = (await loadSalesReturnDetailInTx(tx, aeId, returnId, ctx.actor.role_code))!;
          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: returnId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: detail,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, returnId, responseBody, ctx.actor.user_id);
          return { statusCode: 200, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async postSalesReturn({ ctx, returnId, commandId, idempotencyKey, requestHash, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          const srRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.sales_returns WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, returnId]
          );
          const sr = srRes.rows[0];
          if (!sr) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Sales return not found.");
          }
          if (String(sr["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", `Sales return is already in status '${String(sr["status"])}'.`, {
              conflict_reason: "ALREADY_POSTED",
            });
          }

          const invoiceId = String(sr["sales_invoice_id"]);
          // Serialize all concurrent returns against the SAME original sales_invoice!
          const invRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.sales_invoices WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, invoiceId]
          );
          const inv = invRes.rows[0];
          if (!inv || String(inv["status"]) !== "posted") {
            throw new MizanApiError("CONFLICT", "Original sales invoice must be posted.", {
              conflict_reason: "ORIGINAL_INVOICE_NOT_POSTED",
            });
          }

          const returnDate = normalizeDate(sr["return_date"]);
          const fiscalPeriodId = String(sr["fiscal_period_id"]);
          const periodRes = await tx.query<{ status: string; start_date: unknown; end_date: unknown }>(
            `SELECT status, start_date, end_date FROM public.fiscal_periods WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, fiscalPeriodId]
          );
          const period = periodRes.rows[0];
          if (!period || period.status !== "open" || returnDate < normalizeDate(period.start_date) || returnDate > normalizeDate(period.end_date)) {
            throw new MizanApiError("PERIOD_CLOSED", `Fiscal period does not accept return_date ${returnDate}.`);
          }

          const currCode = String(sr["currency_code"]);
          const fxRate = normalizeExchangeRate(String(sr["exchange_rate"]));
          const currRes = await tx.query<{ code: string; minor_unit_scale: number; is_base: boolean }>(
            `SELECT code, minor_unit_scale, is_base FROM public.currencies WHERE accounting_entity_id = $1`,
            [aeId]
          );
          const baseCurr = currRes.rows.find((c) => c.is_base);
          const txnCurr = currRes.rows.find((c) => c.code === currCode);
          if (!baseCurr || !txnCurr) {
            throw new MizanApiError("CONFLICT", "Currency configuration missing.", { conflict_reason: "CURRENCY_NOT_CONFIGURED" });
          }

          const maps = await loadPostingMaps(tx, aeId);
          const arAccId = maps.get("ar_control");
          const salesReturnsAccId = maps.get("sales_returns") ?? maps.get("sales_revenue");
          if (!arAccId || !salesReturnsAccId) {
            throw new MizanApiError("CONFLICT", "Posting maps 'ar_control' and 'sales_returns' (or 'sales_revenue') are required.", {
              conflict_reason: "POSTING_MAP_MISSING",
            });
          }
          const arAcc = await resolveAccountChecked(tx, aeId, arAccId, currCode, "ar_control");
          const sretAcc = await resolveAccountChecked(tx, aeId, salesReturnsAccId, currCode, "sales_returns");

          const retLinesRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.sales_return_lines
             WHERE accounting_entity_id = $1 AND sales_return_id = $2
             ORDER BY line_no ASC`,
            [aeId, returnId]
          );
          if (retLinesRes.rows.length === 0) {
            throw new MizanApiError("VALIDATION_FAILED", "Sales return must contain at least one line.");
          }

          const subtotalMinor = BigInt(String(sr["subtotal_minor"]));
          const taxTotalMinor = BigInt(String(sr["tax_total_minor"]));
          const totalMinor = BigInt(String(sr["total_minor"]));
          const docNum = String(sr["document_number"]);

          let taxAcc: { id: string; currencyCode: string; minorUnitScale: number; isFxPosition: boolean } | null = null;
          if (taxTotalMinor > 0n) {
            const taxAccId = maps.get("tax_output");
            if (!taxAccId) {
              throw new MizanApiError("CONFLICT", "Tax return requires 'tax_output' posting map.", {
                conflict_reason: "TAX_CONFIG_MISSING",
              });
            }
            taxAcc = await resolveAccountChecked(tx, aeId, taxAccId, currCode, "tax_output");
          }

          let totalRestoredCostBase = 0n;
          const invRestoredByAccount = new Map<string, bigint>();
          const cogsReversedByAccount = new Map<string, bigint>();

          for (const rl of retLinesRes.rows) {
            const origLineId = String(rl["sales_invoice_line_id"]);
            const reqQty = BigInt(String(rl["quantity_scaled"]));
            const unitScale = Number(rl["unit_scale"]);
            const unitCost = BigInt(String(rl["unit_cost_minor"] ?? "0"));

            const origRes = await tx.query<{ quantity_scaled: string; item_id: string | null }>(
              `SELECT quantity_scaled::text, item_id FROM public.sales_invoice_lines
               WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
              [aeId, origLineId]
            );
            const orig = origRes.rows[0];
            if (!orig) {
              throw new MizanApiError("VALIDATION_FAILED", `Original sales invoice line ${origLineId} not found.`);
            }
            const soldQty = BigInt(orig.quantity_scaled);
            const alreadyRetRes = await tx.query<{ qty: string }>(
              `SELECT COALESCE(SUM(srl.quantity_scaled), 0)::text AS qty
               FROM public.sales_return_lines srl
               JOIN public.sales_returns s
                 ON s.accounting_entity_id = srl.accounting_entity_id AND s.id = srl.sales_return_id
               WHERE srl.accounting_entity_id = $1
                 AND srl.sales_invoice_line_id = $2
                 AND s.status = 'posted'`,
              [aeId, origLineId]
            );
            const alreadyRet = BigInt(alreadyRetRes.rows[0]?.qty ?? "0");
            if (alreadyRet + reqQty > soldQty) {
              throw new MizanApiError(
                "CONFLICT",
                `OVER_RETURN_FORBIDDEN: line ${origLineId} sold=${soldQty.toString()}, already_returned=${alreadyRet.toString()}, requested=${reqQty.toString()}.`,
                { conflict_reason: "OVER_RETURN_FORBIDDEN" }
              );
            }

            if (rl["item_id"]) {
              const itemId = String(rl["item_id"]);
              const itemRes = await tx.query<{ item_type: string; inventory_account_id: string | null; cogs_account_id: string | null }>(
                `SELECT item_type, inventory_account_id, cogs_account_id FROM public.items WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
                [aeId, itemId]
              );
              const item = itemRes.rows[0];
              if (item && item.item_type === "stock") {
                const whId = rl["warehouse_id"] ? String(rl["warehouse_id"]) : null;
                if (!whId) {
                  throw new MizanApiError("VALIDATION_FAILED", "Stock return line requires warehouse_id.");
                }
                const whRes = await tx.query<{ status: string }>(
                  `SELECT status FROM public.warehouses WHERE accounting_entity_id = $1 AND id = $2 FOR SHARE`,
                  [aeId, whId]
                );
                if (!whRes.rows[0] || whRes.rows[0].status !== "active") {
                  throw new MizanApiError("CONFLICT", `Return warehouse ${whId} is not active.`, {
                    conflict_reason: "WAREHOUSE_NOT_ACTIVE",
                  });
                }

                const invAccId = item.inventory_account_id ?? maps.get("inventory_control");
                const cogsAccId = item.cogs_account_id ?? maps.get("cogs");
                if (!invAccId || !cogsAccId) {
                  throw new MizanApiError("CONFLICT", "Stock return requires active 'inventory_control' and 'cogs' accounts.", {
                    conflict_reason: "POSTING_MAP_MISSING",
                  });
                }
                await resolveAccountChecked(tx, aeId, invAccId, baseCurr.code, "inventory_control");
                await resolveAccountChecked(tx, aeId, cogsAccId, baseCurr.code, "cogs");

                const restoredCost = computeLineGrossMinor(reqQty, unitCost, unitScale);
                const moveId = randomUUID();

                await tx.query(
                  `INSERT INTO public.stock_movements (
                     id, accounting_entity_id, document_number, item_id, warehouse_id, movement_type,
                     quantity_scaled, unit_scale, unit_cost_minor, total_cost_minor,
                     created_by_user_id, created_by_name, created_at_utc
                   ) VALUES ($1,$2,$3,$4,$5,'return_in',$6,$7,$8,$9,$10,$11,$12)`,
                  [
                    moveId,
                    aeId,
                    docNum,
                    itemId,
                    whId,
                    reqQty.toString(),
                    unitScale,
                    unitCost.toString(),
                    restoredCost.toString(),
                    ctx.actor.user_id,
                    ctx.actor.display_name,
                    nowUtcIso,
                  ]
                );

                // Restore FIFO cost layer matching v_reconciliation_inventory exact formula
                await tx.query(
                  `INSERT INTO public.inventory_fifo_layers (
                     accounting_entity_id, warehouse_id, item_id, received_at_utc,
                     initial_qty_scaled, remaining_qty_scaled, unit_scale, unit_cost_minor, source_movement_id
                   ) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8)`,
                  [aeId, whId, itemId, nowUtcIso, reqQty.toString(), unitScale, unitCost.toString(), moveId]
                );

                await tx.query(
                  `INSERT INTO public.warehouse_stock (accounting_entity_id, warehouse_id, item_id, on_hand_qty_scaled, reserved_qty_scaled, updated_at_utc)
                   VALUES ($1,$2,$3,$4,0,$5)
                   ON CONFLICT (accounting_entity_id, warehouse_id, item_id)
                   DO UPDATE SET on_hand_qty_scaled = public.warehouse_stock.on_hand_qty_scaled + EXCLUDED.on_hand_qty_scaled,
                                 updated_at_utc = EXCLUDED.updated_at_utc`,
                  [aeId, whId, itemId, reqQty.toString(), nowUtcIso]
                );

                if (restoredCost > 0n) {
                  totalRestoredCostBase = safeAdd(totalRestoredCostBase, restoredCost);
                  invRestoredByAccount.set(invAccId, safeAdd(invRestoredByAccount.get(invAccId) ?? 0n, restoredCost));
                  cogsReversedByAccount.set(cogsAccId, safeAdd(cogsReversedByAccount.get(cogsAccId) ?? 0n, restoredCost));
                }
              }
            }
          }

          const totalBase = convertMinorToBase(totalMinor, fxRate, Number(txnCurr.minor_unit_scale), Number(baseCurr.minor_unit_scale));
          const subBase = taxAcc
            ? convertMinorToBase(subtotalMinor, fxRate, Number(txnCurr.minor_unit_scale), Number(baseCurr.minor_unit_scale))
            : totalBase;
          const taxBase = taxAcc ? safeSubtract(totalBase, subBase) : 0n;

          const glLines: (ValidatedPostingLine & { readonly memo: string })[] = [
            {
              accountId: sretAcc.id,
              currencyCode: currCode,
              amountMinor: subtotalMinor,
              exchangeRate: fxRate,
              baseAmountMinor: subBase,
              isFxPosition: sretAcc.isFxPosition,
              memo: `Sales Return ${docNum}`,
            },
          ];
          if (taxAcc && taxTotalMinor > 0n) {
            glLines.push({
              accountId: taxAcc.id,
              currencyCode: currCode,
              amountMinor: taxTotalMinor,
              exchangeRate: fxRate,
              baseAmountMinor: taxBase,
              isFxPosition: taxAcc.isFxPosition,
              memo: `Sales Return Tax Reversal ${docNum}`,
            });
          }
          glLines.push({
            accountId: arAcc.id,
            currencyCode: currCode,
            amountMinor: -totalMinor,
            exchangeRate: fxRate,
            baseAmountMinor: -totalBase,
            isFxPosition: arAcc.isFxPosition,
            memo: `AR Reduction ${docNum}`,
          });

          for (const [invId, amt] of invRestoredByAccount.entries()) {
            glLines.push({
              accountId: invId,
              currencyCode: baseCurr.code,
              amountMinor: amt,
              exchangeRate: "1.000000",
              baseAmountMinor: amt,
              isFxPosition: false,
              memo: `Inventory Return In ${docNum}`,
            });
          }
          for (const [cogsId, amt] of cogsReversedByAccount.entries()) {
            glLines.push({
              accountId: cogsId,
              currencyCode: baseCurr.code,
              amountMinor: -amt,
              exchangeRate: "1.000000",
              baseAmountMinor: -amt,
              isFxPosition: false,
              memo: `COGS Reversal ${docNum}`,
            });
          }

          const { journalEntryId } = await insertBalancedJournalEntryInTx(tx, {
            ctx,
            fiscalPeriodId,
            entryDate: returnDate,
            description: `Sales Return ${docNum} (Invoice ${String(inv["document_number"])})`,
            idempotencyKey: `je-sret-${idempotencyKey}`.slice(0, 128),
            requestHash,
            baseCurrencyCode: baseCurr.code,
            lines: glLines,
            nowUtcIso,
          });

          const nextVersion = Number(sr["version"] ?? 1) + 1;
          await tx.query(
            `UPDATE public.sales_returns
             SET status = 'posted',
                 journal_entry_id = $3,
                 base_amount_minor = $4,
                 total_cost_minor = $5,
                 version = $6,
                 updated_by_user_id = $7,
                 updated_by_name = $8,
                 updated_at_utc = $9,
                 approved_by_user_id = $7,
                 approved_by_name = $8,
                 approved_at_utc = $9
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              returnId,
              journalEntryId,
              totalBase.toString(),
              totalRestoredCostBase.toString(),
              nextVersion,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          await appendStateEvent(tx, {
            aeId,
            entityTable: "sales_returns",
            entityId: returnId,
            documentNumber: docNum,
            fromState: "draft",
            toState: "posted",
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            nowUtcIso,
          });

          await appendAudit(tx, {
            aeId,
            siteId: sr["site_id"] ? String(sr["site_id"]) : ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "sales_return.post",
            entityTable: "sales_returns",
            entityId: returnId,
            documentNumber: docNum,
            summary: `Posted sales return ${docNum} total=${totalMinor.toString()} ${currCode} JE=${journalEntryId}`,
            requestId: meta.request_id,
          });

          const detail = (await loadSalesReturnDetailInTx(tx, aeId, returnId, ctx.actor.role_code))!;
          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: returnId,
            result_version: nextVersion,
            operation_state: "CLOUD_POSTED" as const,
            data: detail,
            effects: [
              { type: "sales_return.posted", resource_id: returnId },
              { type: "journal_entry.posted", resource_id: journalEntryId },
            ],
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, returnId, responseBody, ctx.actor.user_id);
          return { statusCode: 200, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    // --- CASH RECEIPTS (DRAFT -> UPDATE -> POST) ---
    async listCashReceipts({ ctx }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const draftsRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.cash_receipt_drafts
             WHERE accounting_entity_id = $1 AND status = 'draft'
             ORDER BY created_at_utc DESC`,
            [aeId]
          );
          const postedRes = await tx.query<Record<string, unknown>>(
            `SELECT cr.*,
                    COALESCE((
                      SELECT SUM(ipa.allocated_minor)
                      FROM public.invoice_payment_allocations ipa
                      WHERE ipa.accounting_entity_id = cr.accounting_entity_id
                        AND ipa.cash_receipt_id = cr.id
                    ), 0)::text AS allocated_minor
             FROM public.cash_receipts cr
             WHERE cr.accounting_entity_id = $1
             ORDER BY cr.created_at_utc DESC`,
            [aeId]
          );

          const mapRow = (r: Record<string, unknown>, isDraft: boolean) => {
            const amount = BigInt(String(r["amount_minor"]));
            const alloc = isDraft ? 0n : BigInt(String(r["allocated_minor"] ?? "0"));
            const unalloc = safeSubtract(amount, alloc);
            const docNum = String(r["document_number"]);
            return CashReceiptOutputSchema.parse({
              id: String(r["id"]),
              draft_id: isDraft ? String(r["id"]) : (r["draft_id"] ? String(r["draft_id"]) : null),
              document_number: docNum,
              status: isDraft ? String(r["status"]) : "posted",
              party_id: r["party_link_id"] ? String(r["party_link_id"]) : null,
              fiscal_period_id: r["fiscal_period_id"] ? String(r["fiscal_period_id"]) : null,
              receipt_date: normalizeDate(r["receipt_date"]),
              currency_code: String(r["currency_code"]),
              exchange_rate: normalizeExchangeRate(String(r["exchange_rate"])),
              amount_minor: amount.toString(),
              base_amount_minor: r["base_amount_minor"] !== null && r["base_amount_minor"] !== undefined ? String(r["base_amount_minor"]) : null,
              allocated_minor: alloc.toString(),
              unallocated_minor: unalloc.toString(),
              cash_account_id: r["cash_account_id"] ? String(r["cash_account_id"]) : null,
              bank_account_id: r["bank_account_id"] ? String(r["bank_account_id"]) : null,
              reference: r["reference"] ? String(r["reference"]) : null,
              notes: r["notes"] ? String(r["notes"]) : null,
              journal_entry_id: r["journal_entry_id"] ? String(r["journal_entry_id"]) : null,
              version: Number(r["version"] ?? 1),
              attribution: buildServerDocumentAttribution({
                documentNumber: docNum,
                entity: ctx.entity,
                actor: ctx.actor,
                nowUtcIso: normalizeIsoTs(r["created_at_utc"]),
                markApproved: !isDraft,
              }),
              created_at_utc: normalizeIsoTs(r["created_at_utc"]),
            });
          };

          return [
            ...draftsRes.rows.map((r) => mapRow(r, true)),
            ...postedRes.rows.map((r) => mapRow(r, false)),
          ];
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async getCashReceipt({ ctx, receiptId }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const postedRes = await tx.query<Record<string, unknown>>(
            `SELECT cr.*,
                    COALESCE((
                      SELECT SUM(ipa.allocated_minor)
                      FROM public.invoice_payment_allocations ipa
                      WHERE ipa.accounting_entity_id = cr.accounting_entity_id
                        AND ipa.cash_receipt_id = cr.id
                    ), 0)::text AS allocated_minor
             FROM public.cash_receipts cr
             WHERE cr.accounting_entity_id = $1 AND cr.id = $2 LIMIT 1`,
            [aeId, receiptId]
          );
          const posted = postedRes.rows[0];
          if (posted) {
            const amount = BigInt(String(posted["amount_minor"]));
            const alloc = BigInt(String(posted["allocated_minor"] ?? "0"));
            const docNum = String(posted["document_number"]);
            return CashReceiptOutputSchema.parse({
              id: String(posted["id"]),
              draft_id: posted["draft_id"] ? String(posted["draft_id"]) : null,
              document_number: docNum,
              status: "posted",
              party_id: posted["party_link_id"] ? String(posted["party_link_id"]) : null,
              fiscal_period_id: posted["fiscal_period_id"] ? String(posted["fiscal_period_id"]) : null,
              receipt_date: normalizeDate(posted["receipt_date"]),
              currency_code: String(posted["currency_code"]),
              exchange_rate: normalizeExchangeRate(String(posted["exchange_rate"])),
              amount_minor: amount.toString(),
              base_amount_minor: posted["base_amount_minor"] !== null && posted["base_amount_minor"] !== undefined ? String(posted["base_amount_minor"]) : null,
              allocated_minor: alloc.toString(),
              unallocated_minor: safeSubtract(amount, alloc).toString(),
              cash_account_id: posted["cash_account_id"] ? String(posted["cash_account_id"]) : null,
              bank_account_id: posted["bank_account_id"] ? String(posted["bank_account_id"]) : null,
              reference: posted["reference"] ? String(posted["reference"]) : null,
              notes: posted["notes"] ? String(posted["notes"]) : null,
              journal_entry_id: posted["journal_entry_id"] ? String(posted["journal_entry_id"]) : null,
              version: 1,
              attribution: buildServerDocumentAttribution({
                documentNumber: docNum,
                entity: ctx.entity,
                actor: ctx.actor,
                nowUtcIso: normalizeIsoTs(posted["created_at_utc"]),
                markApproved: true,
              }),
              created_at_utc: normalizeIsoTs(posted["created_at_utc"]),
            });
          }

          const draftRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.cash_receipt_drafts WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, receiptId]
          );
          const draft = draftRes.rows[0];
          if (!draft) return null;
          const amount = BigInt(String(draft["amount_minor"]));
          const docNum = String(draft["document_number"]);
          return CashReceiptOutputSchema.parse({
            id: String(draft["id"]),
            draft_id: String(draft["id"]),
            document_number: docNum,
            status: String(draft["status"]),
            party_id: String(draft["party_link_id"]),
            fiscal_period_id: String(draft["fiscal_period_id"]),
            receipt_date: normalizeDate(draft["receipt_date"]),
            currency_code: String(draft["currency_code"]),
            exchange_rate: normalizeExchangeRate(String(draft["exchange_rate"])),
            amount_minor: amount.toString(),
            base_amount_minor: null,
            allocated_minor: "0",
            unallocated_minor: amount.toString(),
            cash_account_id: draft["cash_account_id"] ? String(draft["cash_account_id"]) : null,
            bank_account_id: draft["bank_account_id"] ? String(draft["bank_account_id"]) : null,
            reference: draft["reference"] ? String(draft["reference"]) : null,
            notes: draft["notes"] ? String(draft["notes"]) : null,
            journal_entry_id: null,
            version: Number(draft["version"] ?? 1),
            attribution: buildServerDocumentAttribution({
              documentNumber: docNum,
              entity: ctx.entity,
              actor: ctx.actor,
              nowUtcIso: normalizeIsoTs(draft["created_at_utc"]),
            }),
            created_at_utc: normalizeIsoTs(draft["created_at_utc"]),
          });
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async createCashReceiptDraft({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          const partyRes = await tx.query<{ is_active: boolean }>(
            `SELECT is_active FROM public.accounting_entity_party_links WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, payload.party_id]
          );
          if (!partyRes.rows[0] || !partyRes.rows[0].is_active) {
            throw new MizanApiError("VALIDATION_FAILED", "Customer is missing or archived.");
          }

          const periodRes = await tx.query<{ status: string; start_date: unknown; end_date: unknown }>(
            `SELECT status, start_date, end_date FROM public.fiscal_periods WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, payload.fiscal_period_id]
          );
          const period = periodRes.rows[0];
          if (!period || period.status !== "open" || payload.receipt_date < normalizeDate(period.start_date) || payload.receipt_date > normalizeDate(period.end_date)) {
            throw new MizanApiError("PERIOD_CLOSED", `Fiscal period does not accept receipt_date ${payload.receipt_date}.`);
          }

          if (payload.cash_account_id) {
            const caRes = await tx.query<{ is_active: boolean; currency_code: string }>(
              `SELECT is_active, currency_code FROM public.cash_accounts WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
              [aeId, payload.cash_account_id]
            );
            if (!caRes.rows[0] || !caRes.rows[0].is_active) {
              throw new MizanApiError("VALIDATION_FAILED", "Cash account is missing or inactive.");
            }
            if (caRes.rows[0].currency_code !== payload.currency_code) {
              throw new MizanApiError("VALIDATION_FAILED", "Cash account currency does not match receipt currency.");
            }
          } else if (payload.bank_account_id) {
            const baRes = await tx.query<{ is_active: boolean; currency_code: string }>(
              `SELECT is_active, currency_code FROM public.bank_accounts WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
              [aeId, payload.bank_account_id]
            );
            if (!baRes.rows[0] || !baRes.rows[0].is_active) {
              throw new MizanApiError("VALIDATION_FAILED", "Bank account is missing or inactive.");
            }
            if (baRes.rows[0].currency_code !== payload.currency_code) {
              throw new MizanApiError("VALIDATION_FAILED", "Bank account currency does not match receipt currency.");
            }
          }

          const amountMinor = parseBigIntMinorString(payload.amount_minor, "amount_minor");
          const fxRate = normalizeExchangeRate(payload.exchange_rate);
          const draftId = randomUUID();
          const seq = await allocateSeq(tx, aeId, ctx.entity.site_code, "RCPT-D");
          const docNum = formatDocumentNumber("RCPT-D", ctx.entity.site_code, seq);

          await tx.query(
            `INSERT INTO public.cash_receipt_drafts (
               id, accounting_entity_id, site_id, document_number, party_link_id,
               fiscal_period_id, receipt_date, currency_code, exchange_rate, amount_minor,
               cash_account_id, bank_account_id, reference, notes, status, version,
               idempotency_key, request_hash,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'draft',1,$15,$16,
               $17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28
             )`,
            [
              draftId,
              aeId,
              payload.site_id ?? ctx.entity.site_id,
              docNum,
              payload.party_id,
              payload.fiscal_period_id,
              payload.receipt_date,
              payload.currency_code,
              fxRate,
              amountMinor.toString(),
              payload.cash_account_id ?? null,
              payload.bank_account_id ?? null,
              payload.reference ?? null,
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

          await appendAudit(tx, {
            aeId,
            siteId: payload.site_id ?? ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "cash_receipt.create",
            entityTable: "cash_receipt_drafts",
            entityId: draftId,
            documentNumber: docNum,
            summary: `Created cash receipt draft ${docNum} amount=${amountMinor.toString()} ${payload.currency_code}`,
            requestId: meta.request_id,
          });

          const attribution = buildServerDocumentAttribution({
            documentNumber: docNum,
            entity: ctx.entity,
            actor: ctx.actor,
            nowUtcIso,
          });

          const data = CashReceiptOutputSchema.parse({
            id: draftId,
            draft_id: draftId,
            document_number: docNum,
            status: "draft",
            party_id: payload.party_id,
            fiscal_period_id: payload.fiscal_period_id,
            receipt_date: payload.receipt_date,
            currency_code: payload.currency_code,
            exchange_rate: fxRate,
            amount_minor: amountMinor.toString(),
            base_amount_minor: null,
            allocated_minor: "0",
            unallocated_minor: amountMinor.toString(),
            cash_account_id: payload.cash_account_id ?? null,
            bank_account_id: payload.bank_account_id ?? null,
            reference: payload.reference ?? null,
            notes: payload.notes ?? null,
            journal_entry_id: null,
            version: 1,
            attribution,
            created_at_utc: nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: draftId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, draftId, responseBody, ctx.actor.user_id);
          return { statusCode: 201, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async updateCashReceiptDraft({ ctx, receiptId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }
          const draftRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.cash_receipt_drafts WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, receiptId]
          );
          const draft = draftRes.rows[0];
          if (!draft) {
            // Check if it is an already-posted cash_receipt
            const postedCheck = await tx.query<{ id: string }>(
              `SELECT id FROM public.cash_receipts WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
              [aeId, receiptId]
            );
            if (postedCheck.rows[0]) {
              throw new MizanApiError("CONFLICT", "Posted cash receipt is strictly immutable.", {
                conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
              });
            }
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Cash receipt draft not found.");
          }
          if (String(draft["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", `Cash receipt draft is in status '${String(draft["status"])}'.`, {
              conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
            });
          }
          const curVersion = Number(draft["version"] ?? 1);
          if (expectedVersion !== undefined && curVersion !== expectedVersion) {
            throw new MizanApiError("CONFLICT", `Version conflict: expected ${expectedVersion}, actual ${curVersion}.`, {
              conflict_reason: "VERSION_CONFLICT",
            });
          }

          const nextParty = payload.party_id ?? String(draft["party_link_id"]);
          const nextPeriod = payload.fiscal_period_id ?? String(draft["fiscal_period_id"]);
          const nextDate = payload.receipt_date ?? normalizeDate(draft["receipt_date"]);
          const nextCurr = payload.currency_code ?? String(draft["currency_code"]);
          const nextFx = normalizeExchangeRate(payload.exchange_rate ?? String(draft["exchange_rate"]));
          const nextAmt =
            payload.amount_minor !== undefined
              ? parseBigIntMinorString(payload.amount_minor, "amount_minor")
              : BigInt(String(draft["amount_minor"]));
          const nextCash = payload.cash_account_id !== undefined ? payload.cash_account_id : (draft["cash_account_id"] ? String(draft["cash_account_id"]) : null);
          const nextBank = payload.bank_account_id !== undefined ? payload.bank_account_id : (draft["bank_account_id"] ? String(draft["bank_account_id"]) : null);
          const nextRef = payload.reference !== undefined ? payload.reference : (draft["reference"] ? String(draft["reference"]) : null);
          const nextNotes = payload.notes !== undefined ? payload.notes : (draft["notes"] ? String(draft["notes"]) : null);
          const nextVersion = curVersion + 1;

          await tx.query(
            `UPDATE public.cash_receipt_drafts
             SET party_link_id = $3, fiscal_period_id = $4, receipt_date = $5,
                 currency_code = $6, exchange_rate = $7, amount_minor = $8,
                 cash_account_id = $9, bank_account_id = $10, reference = $11, notes = $12,
                 version = $13, updated_by_user_id = $14, updated_by_name = $15, updated_at_utc = $16
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              receiptId,
              nextParty,
              nextPeriod,
              nextDate,
              nextCurr,
              nextFx,
              nextAmt.toString(),
              nextCash,
              nextBank,
              nextRef,
              nextNotes,
              nextVersion,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          const docNum = String(draft["document_number"]);
          const data = CashReceiptOutputSchema.parse({
            id: receiptId,
            draft_id: receiptId,
            document_number: docNum,
            status: "draft",
            party_id: nextParty,
            fiscal_period_id: nextPeriod,
            receipt_date: nextDate,
            currency_code: nextCurr,
            exchange_rate: nextFx,
            amount_minor: nextAmt.toString(),
            base_amount_minor: null,
            allocated_minor: "0",
            unallocated_minor: nextAmt.toString(),
            cash_account_id: nextCash,
            bank_account_id: nextBank,
            reference: nextRef,
            notes: nextNotes,
            journal_entry_id: null,
            version: nextVersion,
            attribution: buildServerDocumentAttribution({
              documentNumber: docNum,
              entity: ctx.entity,
              actor: ctx.actor,
              nowUtcIso: normalizeIsoTs(draft["created_at_utc"]),
            }),
            created_at_utc: normalizeIsoTs(draft["created_at_utc"]),
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: receiptId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data,
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, receiptId, responseBody, ctx.actor.user_id);
          return { statusCode: 200, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async postCashReceipt({ ctx, draftId, commandId, idempotencyKey, requestHash, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          const draftRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.cash_receipt_drafts WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, draftId]
          );
          const draft = draftRes.rows[0];
          if (!draft) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Cash receipt draft not found.");
          }
          if (String(draft["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", `Cash receipt draft is already '${String(draft["status"])}'.`, {
              conflict_reason: "ALREADY_POSTED",
            });
          }

          const receiptDate = normalizeDate(draft["receipt_date"]);
          const fiscalPeriodId = String(draft["fiscal_period_id"]);
          const currCode = String(draft["currency_code"]);
          const fxRate = normalizeExchangeRate(String(draft["exchange_rate"]));
          const amountMinor = BigInt(String(draft["amount_minor"]));

          const periodRes = await tx.query<{ status: string; start_date: unknown; end_date: unknown }>(
            `SELECT status, start_date, end_date FROM public.fiscal_periods WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, fiscalPeriodId]
          );
          const period = periodRes.rows[0];
          if (!period || period.status !== "open" || receiptDate < normalizeDate(period.start_date) || receiptDate > normalizeDate(period.end_date)) {
            throw new MizanApiError("PERIOD_CLOSED", `Fiscal period does not accept receipt_date ${receiptDate}.`);
          }

          const currRes = await tx.query<{ code: string; minor_unit_scale: number; is_base: boolean }>(
            `SELECT code, minor_unit_scale, is_base FROM public.currencies WHERE accounting_entity_id = $1`,
            [aeId]
          );
          const baseCurr = currRes.rows.find((c) => c.is_base);
          const txnCurr = currRes.rows.find((c) => c.code === currCode);
          if (!baseCurr || !txnCurr) {
            throw new MizanApiError("CONFLICT", "Currency configuration missing.", { conflict_reason: "CURRENCY_NOT_CONFIGURED" });
          }

          // Resolve cash/bank GL account
          let debitAccountId: string | null = null;
          if (draft["cash_account_id"]) {
            const caRes = await tx.query<{ ledger_account_id: string; is_active: boolean }>(
              `SELECT ledger_account_id, is_active FROM public.cash_accounts WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
              [aeId, String(draft["cash_account_id"])]
            );
            if (!caRes.rows[0] || !caRes.rows[0].is_active) {
              throw new MizanApiError("VALIDATION_FAILED", "Cash account is missing or inactive.");
            }
            debitAccountId = caRes.rows[0].ledger_account_id;
          } else if (draft["bank_account_id"]) {
            const baRes = await tx.query<{ ledger_account_id: string; is_active: boolean }>(
              `SELECT ledger_account_id, is_active FROM public.bank_accounts WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
              [aeId, String(draft["bank_account_id"])]
            );
            if (!baRes.rows[0] || !baRes.rows[0].is_active) {
              throw new MizanApiError("VALIDATION_FAILED", "Bank account is missing or inactive.");
            }
            debitAccountId = baRes.rows[0].ledger_account_id;
          }
          if (!debitAccountId) {
            throw new MizanApiError("VALIDATION_FAILED", "Cash or bank account is required.");
          }

          const maps = await loadPostingMaps(tx, aeId);
          const arAccId = maps.get("ar_control");
          if (!arAccId) {
            throw new MizanApiError("CONFLICT", "Posting map 'ar_control' must be configured.", {
              conflict_reason: "POSTING_MAP_MISSING",
            });
          }

          const drAcc = await resolveAccountChecked(tx, aeId, debitAccountId, currCode, "cash_or_bank");
          const crAcc = await resolveAccountChecked(tx, aeId, arAccId, currCode, "ar_control");
          const baseAmount = convertMinorToBase(amountMinor, fxRate, Number(txnCurr.minor_unit_scale), Number(baseCurr.minor_unit_scale));

          const receiptId = randomUUID();
          const seq = await allocateSeq(tx, aeId, ctx.entity.site_code, "RCPT");
          const docNum = formatDocumentNumber("RCPT", ctx.entity.site_code, seq);

          const { journalEntryId } = await insertBalancedJournalEntryInTx(tx, {
            ctx,
            fiscalPeriodId,
            entryDate: receiptDate,
            description: `Cash Receipt ${docNum}`,
            idempotencyKey: `je-rcpt-${idempotencyKey}`.slice(0, 128),
            requestHash,
            baseCurrencyCode: baseCurr.code,
            lines: [
              {
                accountId: drAcc.id,
                currencyCode: currCode,
                amountMinor,
                exchangeRate: fxRate,
                baseAmountMinor: baseAmount,
                isFxPosition: drAcc.isFxPosition,
                memo: `Cash/Bank Inflow ${docNum}`,
              },
              {
                accountId: crAcc.id,
                currencyCode: currCode,
                amountMinor: -amountMinor,
                exchangeRate: fxRate,
                baseAmountMinor: -baseAmount,
                isFxPosition: crAcc.isFxPosition,
                memo: `AR Settlement ${docNum}`,
              },
            ],
            nowUtcIso,
          });

          await tx.query(
            `INSERT INTO public.cash_receipts (
               id, accounting_entity_id, site_id, document_number, receipt_date,
               currency_code, exchange_rate, amount_minor, base_amount_minor, journal_entry_id,
               party_link_id, fiscal_period_id, cash_account_id, bank_account_id,
               reference, notes, draft_id,
               idempotency_key, request_hash,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc,
               approved_by_user_id, approved_by_name, approved_at_utc
             ) VALUES (
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,
               $20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34
             )`,
            [
              receiptId,
              aeId,
              draft["site_id"] ? String(draft["site_id"]) : ctx.entity.site_id,
              docNum,
              receiptDate,
              currCode,
              fxRate,
              amountMinor.toString(),
              baseAmount.toString(),
              journalEntryId,
              String(draft["party_link_id"]),
              fiscalPeriodId,
              draft["cash_account_id"] ? String(draft["cash_account_id"]) : null,
              draft["bank_account_id"] ? String(draft["bank_account_id"]) : null,
              draft["reference"] ? String(draft["reference"]) : null,
              draft["notes"] ? String(draft["notes"]) : null,
              draftId,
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
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          const nextDraftVersion = Number(draft["version"] ?? 1) + 1;
          await tx.query(
            `UPDATE public.cash_receipt_drafts
             SET status = 'posted', posted_cash_receipt_id = $3, version = $4,
                 updated_by_user_id = $5, updated_by_name = $6, updated_at_utc = $7
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, draftId, receiptId, nextDraftVersion, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
          );

          await appendStateEvent(tx, {
            aeId,
            entityTable: "cash_receipts",
            entityId: receiptId,
            documentNumber: docNum,
            fromState: "draft",
            toState: "posted",
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            nowUtcIso,
          });

          await appendAudit(tx, {
            aeId,
            siteId: draft["site_id"] ? String(draft["site_id"]) : ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "cash_receipt.post",
            entityTable: "cash_receipts",
            entityId: receiptId,
            documentNumber: docNum,
            summary: `Posted cash receipt ${docNum} amount=${amountMinor.toString()} ${currCode} JE=${journalEntryId}`,
            requestId: meta.request_id,
          });

          const attribution = buildServerDocumentAttribution({
            documentNumber: docNum,
            entity: ctx.entity,
            actor: ctx.actor,
            nowUtcIso,
            markApproved: true,
          });

          const data = CashReceiptOutputSchema.parse({
            id: receiptId,
            draft_id: draftId,
            document_number: docNum,
            status: "posted",
            party_id: String(draft["party_link_id"]),
            fiscal_period_id: fiscalPeriodId,
            receipt_date: receiptDate,
            currency_code: currCode,
            exchange_rate: fxRate,
            amount_minor: amountMinor.toString(),
            base_amount_minor: baseAmount.toString(),
            allocated_minor: "0",
            unallocated_minor: amountMinor.toString(),
            cash_account_id: draft["cash_account_id"] ? String(draft["cash_account_id"]) : null,
            bank_account_id: draft["bank_account_id"] ? String(draft["bank_account_id"]) : null,
            reference: draft["reference"] ? String(draft["reference"]) : null,
            notes: draft["notes"] ? String(draft["notes"]) : null,
            journal_entry_id: journalEntryId,
            version: 1,
            attribution,
            created_at_utc: nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: receiptId,
            result_version: 1,
            operation_state: "CLOUD_POSTED" as const,
            data,
            effects: [
              { type: "cash_receipt.posted", resource_id: receiptId },
              { type: "journal_entry.posted", resource_id: journalEntryId },
            ],
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, receiptId, responseBody, ctx.actor.user_id);
          return { statusCode: 200, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    // --- ALLOCATIONS ---
    async listAllocations({ ctx, cashReceiptId, salesInvoiceId }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT ipa.*, si.document_number AS sales_invoice_number, cr.document_number AS cash_receipt_number
             FROM public.invoice_payment_allocations ipa
             JOIN public.sales_invoices si
               ON si.accounting_entity_id = ipa.accounting_entity_id AND si.id = ipa.sales_invoice_id
             JOIN public.cash_receipts cr
               ON cr.accounting_entity_id = ipa.accounting_entity_id AND cr.id = ipa.cash_receipt_id
             WHERE ipa.accounting_entity_id = $1
               AND ($2::uuid IS NULL OR ipa.cash_receipt_id = $2::uuid)
               AND ($3::uuid IS NULL OR ipa.sales_invoice_id = $3::uuid)
             ORDER BY ipa.created_at_utc DESC`,
            [aeId, cashReceiptId ?? null, salesInvoiceId ?? null]
          );
          return res.rows.map((r) =>
            AllocationOutputSchema.parse({
              id: String(r["id"]),
              sales_invoice_id: String(r["sales_invoice_id"]),
              sales_invoice_number: String(r["sales_invoice_number"]),
              cash_receipt_id: String(r["cash_receipt_id"]),
              cash_receipt_number: String(r["cash_receipt_number"]),
              allocated_minor: String(r["allocated_minor"]),
              base_allocated_minor: String(r["base_allocated_minor"]),
              created_by_user_id: String(r["created_by_user_id"]),
              created_at_utc: normalizeIsoTs(r["created_at_utc"]),
            })
          );
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },

    async applyAllocations({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const existing = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, ctx.actor.user_id);
          if (existing) {
            assertIdempotencyHashMatches({
              storedHash: existing.requestHash,
              incomingHash: requestHash,
              requestHashVersion: existing.requestHashVersion,
            });
            return { statusCode: 200, body: existing.responseBody };
          }

          // Deterministic ascending invoice order prevents multi-invoice lock deadlocks
          const sortedItems = [...payload.allocations].sort((a, b) =>
            a.sales_invoice_id < b.sales_invoice_id ? -1 : a.sales_invoice_id > b.sales_invoice_id ? 1 : 0
          );

          const created: Record<string, unknown>[] = [];
          for (const item of sortedItems) {
            const amt = parseBigIntMinorString(item.allocated_minor, "allocated_minor");
            const res = await tx.query<{ allocation_id: string; base_allocated_minor: string }>(
              `SELECT allocation_id, base_allocated_minor::text
               FROM public.fn_apply_invoice_payment_allocation($1::uuid, $2::uuid, $3::uuid, $4::bigint, $5::uuid)`,
              [aeId, item.sales_invoice_id, payload.cash_receipt_id, amt.toString(), ctx.actor.user_id]
            );
            const row = res.rows[0]!;
            created.push(
              AllocationOutputSchema.parse({
                id: row.allocation_id,
                sales_invoice_id: item.sales_invoice_id,
                cash_receipt_id: payload.cash_receipt_id,
                allocated_minor: amt.toString(),
                base_allocated_minor: row.base_allocated_minor,
                created_by_user_id: ctx.actor.user_id,
                created_at_utc: nowUtcIso,
              })
            );
          }

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "allocation.apply",
            entityTable: "invoice_payment_allocations",
            entityId: payload.cash_receipt_id,
            documentNumber: `ALLOC-${payload.cash_receipt_id.slice(0, 8).toUpperCase()}`,
            summary: `Applied ${created.length} allocation(s) for receipt ${payload.cash_receipt_id}`,
            requestId: meta.request_id,
          });

          const remRes = await tx.query<{ unallocated_minor: string }>(
            `SELECT (cr.amount_minor - COALESCE((
               SELECT SUM(ipa.allocated_minor)
               FROM public.invoice_payment_allocations ipa
               WHERE ipa.accounting_entity_id = cr.accounting_entity_id
                 AND ipa.cash_receipt_id = cr.id
             ), 0))::text AS unallocated_minor
             FROM public.cash_receipts cr
             WHERE cr.accounting_entity_id = $1 AND cr.id = $2
             LIMIT 1`,
            [aeId, payload.cash_receipt_id]
          );

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: payload.cash_receipt_id,
            result_version: 1,
            operation_state: "CLOUD_POSTED" as const,
            data: {
              cash_receipt_id: payload.cash_receipt_id,
              receipt_unallocated_minor: remRes.rows[0]?.unallocated_minor ?? "0",
              allocations: created,
            },
            effects: created.map((c) => ({ type: "allocation.applied", resource_id: String(c["id"]) })),
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, payload.cash_receipt_id, responseBody, ctx.actor.user_id);
          return { statusCode: 201, body: responseBody };
        });
      } catch (err) {
        mapO2cPgError(err);
      }
    },
  };
}
