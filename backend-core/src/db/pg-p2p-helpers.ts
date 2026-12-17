import { createHash, randomUUID } from "node:crypto";
import {
  AccountingConstraintError,
  MoneyOverflowError,
  assertInt64Range,
  convertMinorToBase,
  normalizeExchangeRate,
  safeAdd,
  safeSubtract,
  validateDoubleEntryPostings,
  type ValidatedPostingLine,
} from "../accounting/money-engine.js";
import { assertIdempotencyHashMatches, REQUEST_HASH_VERSION } from "../contracts/canonical-hash.js";
import { attachInternalErrorDiagnostic, MizanApiError } from "../contracts/error-catalog.js";
import { hasPermission, type RoleCode } from "../security/permissions.js";
import {
  assertIdempotencyActorMatches,
  extractActorPrincipalIdFromBody,
  formatDocumentNumber,
} from "./persistence-port.js";
import type { SqlExecutor } from "./pg-migrator.js";

export type PgTxClient = SqlExecutor;
export type P2pPostingLineInput = Omit<ValidatedPostingLine, "isFxPosition"> & {
  readonly isFxPosition?: boolean;
  readonly memo: string;
};

export function safeMultiply(a: bigint, b: bigint): bigint {
  return assertInt64Range(a * b);
}

export function pow10BigInt(scale: number): bigint {
  let acc = 1n;
  for (let i = 0; i < scale; i++) acc *= 10n;
  return acc;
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

export function normalizeDate(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  const s = String(val ?? "");
  return s.length >= 10 ? s.slice(0, 10) : s;
}

export function normalizeIsoTs(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  const s = String(val ?? "");
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

export function digestJson(obj: unknown): string {
  return createHash("sha256").update(JSON.stringify(obj), "utf8").digest("hex");
}

export function normalizeSupplierRef(raw: string): string {
  return raw.trim().replace(/\s+/g, "").toUpperCase();
}

export function maskRemittanceSecret(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const clean = raw.trim();
  if (clean.length === 0) return null;
  if (clean.length <= 4) return "*".repeat(clean.length);
  return `${"*".repeat(Math.min(12, clean.length - 4))}${clean.slice(-4)}`;
}

export function canReadRemittanceDetails(role: RoleCode): boolean {
  return hasPermission(role, "payment.create") || hasPermission(role, "bank_account.update");
}

export function canReadInventoryCost(role: RoleCode): boolean {
  return hasPermission(role, "item.cost.read") || hasPermission(role, "fifo_layer.cost.read");
}

export function mapP2pPgError(err: unknown): never {
  if (err instanceof MizanApiError) throw err;
  if (err instanceof AccountingConstraintError) throw err;
  if (err instanceof MoneyOverflowError) throw err;

  const throwMapped = (apiErr: MizanApiError): never => {
    throw attachInternalErrorDiagnostic(apiErr, err);
  };

  const pgErr = err as { code?: string; message?: string; constraint?: string };
  const msg = pgErr?.message ?? "";
  const code = pgErr?.code ?? "";
  const constraint = pgErr?.constraint ?? "";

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
  if (msg.includes("ITEM_IMMUTABLE_AFTER_STOCK_MOVEMENT")) {
    throwMapped(
      new MizanApiError("CONFLICT", "Item valuation method and inventory settings cannot change after stock movements.", {
        conflict_reason: "ITEM_IMMUTABLE_AFTER_STOCK_MOVEMENT",
      })
    );
  }
  if (
    msg.includes("PAYMENT_OVER_ALLOCATION") ||
    msg.includes("SUPPLIER_INVOICE_OVER_ALLOCATION") ||
    msg.includes("OVER_ALLOCATION")
  ) {
    throwMapped(
      new MizanApiError("CONFLICT", "Allocation exceeds available payment or supplier invoice balance.", {
        conflict_reason: "OVER_ALLOCATION_FORBIDDEN",
      })
    );
  }
  if (msg.includes("PAYABLE_ALLOCATION_CURRENCY_MISMATCH") || msg.includes("PAYABLE_ALLOCATION_PARTY_MISMATCH")) {
    throwMapped(
      new MizanApiError("VALIDATION_FAILED", "Payable allocation supplier and currency must match the payment and invoice.")
    );
  }
  if (
    msg.includes("ALLOCATION_REQUIRES_POSTED_SUPPLIER_INVOICE") ||
    msg.includes("ALLOCATION_REQUIRES_POSTED_PAYMENT")
  ) {
    throwMapped(
      new MizanApiError("CONFLICT", "Payable allocations require both a posted supplier invoice and a posted payment.", {
        conflict_reason: "ALLOCATION_STATE_CONFLICT",
      })
    );
  }
  if (msg.includes("NEGATIVE_STOCK_FORBIDDEN")) {
    throwMapped(
      new MizanApiError("CONFLICT", "Insufficient warehouse stock (negative stock is forbidden by policy).", {
        conflict_reason: "INSUFFICIENT_STOCK",
      })
    );
  }
  if (msg.includes("chk_stock_counts_maker_checker") || constraint === "chk_stock_counts_maker_checker") {
    throwMapped(
      new MizanApiError("FORBIDDEN", "Maker-Checker policy forbids approving your own stock count.", {
        conflict_reason: "MAKER_CHECKER_SELF_APPROVAL_FORBIDDEN",
      })
    );
  }
  if (
    constraint === "uq_supplier_invoices_ae_supplier_ref_norm" ||
    msg.includes("uq_supplier_invoices_ae_supplier_ref_norm")
  ) {
    throwMapped(
      new MizanApiError("CONFLICT", "Duplicate supplier invoice reference detected for this supplier within the entity.", {
        conflict_reason: "DUPLICATE_SUPPLIER_INVOICE_REFERENCE",
      })
    );
  }
  if (constraint === "uq_debit_notes_ae_purchase_return" || msg.includes("uq_debit_notes_ae_purchase_return")) {
    throwMapped(
      new MizanApiError("CONFLICT", "A supplier debit note has already been applied for this purchase return.", {
        conflict_reason: "DUPLICATE_RETURN_DEBIT_NOTE",
      })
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
    throwMapped(
      new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Referenced resource was not found within the authorized entity scope.")
    );
  }
  if (code === "23514" || code === "22003" || code === "22P02") {
    throwMapped(new MizanApiError("VALIDATION_FAILED", "Submitted data violates financial or structural validation rules."));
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
  return throwMapped(
    new MizanApiError("INTERNAL", "An unexpected internal error occurred.", {
      error_category: "INTERNAL",
    })
  );
}

export async function lookupIdempotencyInTx(
  tx: PgTxClient,
  aeId: string,
  key: string,
  incomingRequestHash: string,
  currentActorId?: string
): Promise<{ readonly statusCode: 200; readonly body: Record<string, unknown> } | null> {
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
  assertIdempotencyHashMatches({
    storedHash: row.request_hash,
    incomingHash: incomingRequestHash,
    requestHashVersion: Number(row.request_hash_version),
  });
  const body = { ...row.response_body };
  if (body["data"] && typeof body["data"] === "object" && !Array.isArray(body["data"])) {
    body["data"] = { ...(body["data"] as Record<string, unknown>), replayed: true };
  }
  return { statusCode: 200, body };
}

export async function saveIdempotencyInTx(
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

export async function allocateSeq(
  tx: PgTxClient,
  aeId: string,
  siteScope: string | null,
  seriesCode: string
): Promise<bigint> {
  const res = await tx.query<{ seq: string }>(
    `SELECT public.fn_allocate_document_sequence($1::uuid, $2::text, $3::text)::text AS seq`,
    [aeId, siteScope ?? "GLOBAL", seriesCode]
  );
  return BigInt(res.rows[0]!.seq);
}

export async function appendAudit(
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

export async function appendStateEvent(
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

export async function loadPostingMaps(tx: PgTxClient, aeId: string): Promise<Map<string, string>> {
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

export async function getBaseCurrencyInTx(
  tx: PgTxClient,
  aeId: string
): Promise<{ code: string; minorUnitScale: number }> {
  const res = await tx.query<{ code: string; minor_unit_scale: number }>(
    `SELECT code, minor_unit_scale
     FROM public.currencies
     WHERE accounting_entity_id = $1 AND is_base = true`,
    [aeId]
  );
  if (res.rows.length !== 1) {
    throw new MizanApiError("CONFLICT", "Accounting entity must have exactly one configured base currency.", {
      conflict_reason: "BASE_CURRENCY_UNSET",
    });
  }
  return { code: res.rows[0]!.code, minorUnitScale: Number(res.rows[0]!.minor_unit_scale) };
}

export async function getCurrencyScaleInTx(tx: PgTxClient, aeId: string, currencyCode: string): Promise<number> {
  const res = await tx.query<{ minor_unit_scale: number }>(
    `SELECT minor_unit_scale
     FROM public.currencies
     WHERE accounting_entity_id = $1 AND code = $2
     LIMIT 1`,
    [aeId, currencyCode]
  );
  const row = res.rows[0];
  if (!row) {
    throw new MizanApiError("VALIDATION_FAILED", `Currency '${currencyCode}' is not configured for this accounting entity.`);
  }
  return Number(row.minor_unit_scale);
}

export async function assertOpenFiscalPeriodInTx(
  tx: PgTxClient,
  aeId: string,
  fiscalPeriodId: string,
  docDate: string
): Promise<void> {
  const res = await tx.query<{ id: string; status: string; start_date: unknown; end_date: unknown }>(
    `SELECT id, status, start_date, end_date
     FROM public.fiscal_periods
     WHERE accounting_entity_id = $1 AND id = $2
     LIMIT 1`,
    [aeId, fiscalPeriodId]
  );
  const p = res.rows[0];
  if (!p) {
    throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fiscal period not found in accounting entity.");
  }
  const start = normalizeDate(p.start_date);
  const end = normalizeDate(p.end_date);
  if (p.status !== "open" || docDate < start || docDate > end) {
    throw new MizanApiError(
      "PERIOD_CLOSED",
      `Fiscal period is in status '${p.status}' or does not cover date ${docDate} (${start}..${end}).`,
      { period_id: p.id, period_status: p.status, accounting_date: docDate }
    );
  }
}

export async function resolveAccountChecked(
  tx: PgTxClient,
  aeId: string,
  accountId: string,
  expectedCurrency: string,
  label: string
): Promise<{ id: string; currencyCode: string; minorUnitScale: number }> {
  const res = await tx.query<{
    id: string;
    currency_code: string;
    is_postable: boolean;
    is_active: boolean;
    minor_unit_scale: number;
  }>(
    `SELECT a.id, a.currency_code, a.is_postable, a.is_active, c.minor_unit_scale
     FROM public.ledger_accounts a
     JOIN public.currencies c
       ON c.accounting_entity_id = a.accounting_entity_id AND c.code = a.currency_code
     WHERE a.accounting_entity_id = $1 AND a.id = $2
     LIMIT 1`,
    [aeId, accountId]
  );
  const acc = res.rows[0];
  if (!acc) {
    throw new MizanApiError("VALIDATION_FAILED", `Required GL account for ${label} not found in entity.`);
  }
  if (!acc.is_postable || !acc.is_active) {
    throw new MizanApiError("VALIDATION_FAILED", `GL account for ${label} is inactive or non-postable.`);
  }
  if (acc.currency_code !== expectedCurrency) {
    throw new MizanApiError(
      "VALIDATION_FAILED",
      `Currency mismatch for ${label}: account currency ${acc.currency_code} != expected ${expectedCurrency}.`
    );
  }
  return { id: acc.id, currencyCode: acc.currency_code, minorUnitScale: Number(acc.minor_unit_scale) };
}

export async function insertBalancedJournalEntryInTx(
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
    lines: readonly (Omit<ValidatedPostingLine, "isFxPosition"> & { readonly isFxPosition?: boolean; readonly memo: string })[];
    nowUtcIso: string;
  }
): Promise<{ journalEntryId: string; documentNumber: string }> {
  const aeId = params.ctx.entity.accounting_entity_id;
  const normalizedLines: ValidatedPostingLine[] = params.lines.map((l) => ({
    ...l,
    isFxPosition: l.isFxPosition ?? false,
  }));
  validateDoubleEntryPostings(params.baseCurrencyCode, normalizedLines);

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

export async function syncWarehouseStockDeltaInTx(
  tx: PgTxClient,
  params: {
    aeId: string;
    warehouseId: string;
    itemId: string;
    onHandDeltaScaled: bigint;
    reservedDeltaScaled: bigint;
    nowUtcIso: string;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO public.warehouse_stock (
       accounting_entity_id, warehouse_id, item_id, on_hand_qty_scaled, reserved_qty_scaled, updated_at_utc
     ) VALUES ($1, $2, $3, $4, GREATEST(0, $5), $6)
     ON CONFLICT (accounting_entity_id, warehouse_id, item_id)
     DO UPDATE SET
       on_hand_qty_scaled = public.warehouse_stock.on_hand_qty_scaled + EXCLUDED.on_hand_qty_scaled,
       reserved_qty_scaled = GREATEST(0, public.warehouse_stock.reserved_qty_scaled + $5),
       updated_at_utc = EXCLUDED.updated_at_utc`,
    [
      params.aeId,
      params.warehouseId,
      params.itemId,
      params.onHandDeltaScaled.toString(),
      params.reservedDeltaScaled.toString(),
      params.nowUtcIso,
    ]
  );
}

export async function addInventoryCostLayerInTx(
  tx: PgTxClient,
  params: {
    aeId: string;
    warehouseId: string;
    itemId: string;
    documentNumber: string;
    movementType: "receipt" | "transfer_in" | "adjustment" | "return_in";
    quantityScaled: bigint;
    unitScale: number;
    unitCostBaseMinor: bigint;
    journalEntryId: string | null;
    actorUserId: string;
    actorName: string;
    nowUtcIso: string;
  }
): Promise<{ movementId: string; layerId: string; totalCostBaseMinor: bigint }> {
  const totalCostBaseMinor = divideRoundHalfAway(
    safeMultiply(params.quantityScaled, params.unitCostBaseMinor),
    pow10BigInt(params.unitScale)
  );
  const movementId = randomUUID();
  await tx.query(
    `INSERT INTO public.stock_movements (
       id, accounting_entity_id, document_number, item_id, warehouse_id, movement_type,
       quantity_scaled, unit_scale, unit_cost_minor, total_cost_minor, journal_entry_id,
       created_by_user_id, created_by_name, created_at_utc
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      movementId,
      params.aeId,
      params.documentNumber,
      params.itemId,
      params.warehouseId,
      params.movementType,
      params.quantityScaled.toString(),
      params.unitScale,
      params.unitCostBaseMinor.toString(),
      totalCostBaseMinor.toString(),
      params.journalEntryId,
      params.actorUserId,
      params.actorName,
      params.nowUtcIso,
    ]
  );

  const layerId = randomUUID();
  await tx.query(
    `INSERT INTO public.inventory_fifo_layers (
       id, accounting_entity_id, warehouse_id, item_id, received_at_utc,
       initial_qty_scaled, remaining_qty_scaled, unit_scale, unit_cost_minor, source_movement_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9)`,
    [
      layerId,
      params.aeId,
      params.warehouseId,
      params.itemId,
      params.nowUtcIso,
      params.quantityScaled.toString(),
      params.unitScale,
      params.unitCostBaseMinor.toString(),
      movementId,
    ]
  );

  await syncWarehouseStockDeltaInTx(tx, {
    aeId: params.aeId,
    warehouseId: params.warehouseId,
    itemId: params.itemId,
    onHandDeltaScaled: params.quantityScaled,
    reservedDeltaScaled: 0n,
    nowUtcIso: params.nowUtcIso,
  });

  return { movementId, layerId, totalCostBaseMinor };
}

export interface ConsumedCostSlice {
  readonly qtyScaled: string;
  readonly unitScale: number;
  readonly unitCostMinor: string;
  readonly costMinor: string;
}

/**
 * Deterministic FIFO & WAVG Cost Layer Consumption Engine (Zero Floats, Exact GL Reconciliation).
 *
 * - FIFO: Walks locked layers chronologically (or starting from `preferredLayerId` for source-linked returns),
 *   computing exact deltaCost = valBefore - valAfter on each layer so v_reconciliation_inventory variance === 0.
 * - WAVG: Computes exact weighted-average unit cost across locked active layers for (warehouse, item),
 *   consolidates the remaining pool into a single layer at wavgUnitCost, and emits deltaCost = totalValBefore - newPoolVal
 *   so GL and subledger match bit-for-bit with variance === 0.
 */
export async function consumeInventoryCostLayersInTx(
  tx: PgTxClient,
  params: {
    aeId: string;
    warehouseId: string;
    itemId: string;
    valuationMethod: "fifo" | "wavg";
    quantityScaled: bigint;
    unitScale: number;
    allowNegativeStock: boolean;
    preferredLayerId?: string | null;
    nowUtcIso: string;
  }
): Promise<{
  totalCostMinor: bigint;
  effectiveUnitCostMinor: bigint;
  consumedSlices: ConsumedCostSlice[];
}> {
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
    [params.aeId, params.warehouseId, params.itemId]
  );

  let available = 0n;
  let totalValBefore = 0n;
  for (const lay of layersRes.rows) {
    const q = BigInt(lay.remaining_qty_scaled);
    const c = BigInt(lay.unit_cost_minor);
    const sc = Number(lay.unit_scale);
    available = safeAdd(available, q);
    totalValBefore = safeAdd(totalValBefore, divideRoundHalfAway(safeMultiply(q, c), pow10BigInt(sc)));
  }

  if (available < params.quantityScaled) {
    throw new MizanApiError(
      "CONFLICT",
      `Insufficient stock in warehouse ${params.warehouseId} for item ${params.itemId}: available=${available.toString()}, requested=${params.quantityScaled.toString()}.`,
      { conflict_reason: "INSUFFICIENT_STOCK" }
    );
  }

  if (params.valuationMethod === "wavg" && !params.preferredLayerId) {
    const scalePow = pow10BigInt(params.unitScale);
    const wavgUnitCost = divideRoundHalfAway(safeMultiply(totalValBefore, scalePow), available);
    const remainingAfter = safeSubtract(available, params.quantityScaled);

    for (const lay of layersRes.rows) {
      await tx.query(
        `UPDATE public.inventory_fifo_layers
         SET remaining_qty_scaled = 0
         WHERE accounting_entity_id = $1 AND id = $2`,
        [params.aeId, lay.id]
      );
    }

    let newPoolVal = 0n;
    if (remainingAfter > 0n) {
      newPoolVal = divideRoundHalfAway(safeMultiply(remainingAfter, wavgUnitCost), scalePow);
      await tx.query(
        `INSERT INTO public.inventory_fifo_layers (
           id, accounting_entity_id, warehouse_id, item_id, received_at_utc,
           initial_qty_scaled, remaining_qty_scaled, unit_scale, unit_cost_minor, source_movement_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,NULL)`,
        [
          randomUUID(),
          params.aeId,
          params.warehouseId,
          params.itemId,
          params.nowUtcIso,
          remainingAfter.toString(),
          params.unitScale,
          wavgUnitCost.toString(),
        ]
      );
    }

    const totalCostMinor = safeSubtract(totalValBefore, newPoolVal);
    const effectiveUnitCostMinor =
      params.quantityScaled > 0n
        ? divideRoundHalfAway(safeMultiply(totalCostMinor, scalePow), params.quantityScaled)
        : 0n;

    return {
      totalCostMinor,
      effectiveUnitCostMinor,
      consumedSlices: [
        {
          qtyScaled: params.quantityScaled.toString(),
          unitScale: params.unitScale,
          unitCostMinor: effectiveUnitCostMinor.toString(),
          costMinor: totalCostMinor.toString(),
        },
      ],
    };
  }

  // FIFO (or source-layer historical cost return)
  const orderedLayers = [...layersRes.rows];
  if (params.preferredLayerId) {
    const prefIdx = orderedLayers.findIndex((l) => l.id === params.preferredLayerId);
    if (prefIdx > 0) {
      const [pref] = orderedLayers.splice(prefIdx, 1);
      if (pref) orderedLayers.unshift(pref);
    }
  }

  let remainingToConsume = params.quantityScaled;
  let totalCostMinor = 0n;
  const consumedSlices: ConsumedCostSlice[] = [];

  for (const lay of orderedLayers) {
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
      [params.aeId, lay.id, newRem.toString()]
    );

    totalCostMinor = safeAdd(totalCostMinor, deltaCost);
    consumedSlices.push({
      qtyScaled: take.toString(),
      unitScale: layScale,
      unitCostMinor: layCost.toString(),
      costMinor: deltaCost.toString(),
    });
    remainingToConsume -= take;
  }

  const effectiveUnitCostMinor =
    params.quantityScaled > 0n
      ? divideRoundHalfAway(safeMultiply(totalCostMinor, pow10BigInt(params.unitScale)), params.quantityScaled)
      : 0n;

  return { totalCostMinor, effectiveUnitCostMinor, consumedSlices };
}

export function buildConversionSafeBaseAmount(
  amountMinor: bigint,
  exchangeRate: string,
  txnScale: number,
  baseScale: number
): { normalizedRate: string; baseAmountMinor: bigint } {
  const normalizedRate = normalizeExchangeRate(exchangeRate);
  const baseAmountMinor = convertMinorToBase(amountMinor, normalizedRate, txnScale, baseScale);
  return { normalizedRate, baseAmountMinor };
}
