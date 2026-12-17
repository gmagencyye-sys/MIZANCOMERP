import type { Context, Hono } from "hono";
import type { z } from "zod";
import { assertNoSpoofedAttributionFields, type ServerClock } from "../contracts/attribution.js";
import {
  computeCanonicalRequestHash,
  verifyOptionalClientRequestHash,
} from "../contracts/canonical-hash.js";
import { createCommandEnvelopeSchema } from "../contracts/command-envelope.js";
import { MizanApiError, type ResponseMeta } from "../contracts/error-catalog.js";
import {
  ApplyPayableAllocationsPayloadSchema,
  ApproveStockTransferPayloadSchema,
  ApproveSupplierInvoicePayloadSchema,
  ApproveSupplierPaymentPayloadSchema,
  CancelStockTransferPayloadSchema,
  CreateGoodsReceiptPayloadSchema,
  CreatePurchaseReturnPayloadSchema,
  CreateStockAdjustmentPayloadSchema,
  CreateStockCountPayloadSchema,
  CreateStockTransferPayloadSchema,
  CreateSupplierDebitNotePayloadSchema,
  CreateSupplierInvoicePayloadSchema,
  CreateSupplierPayloadSchema,
  CreateSupplierPaymentPayloadSchema,
  DecideGoodsReceiptPayloadSchema,
  DispatchStockTransferPayloadSchema,
  DisputeOrVoidSupplierInvoicePayloadSchema,
  InspectGoodsReceiptPayloadSchema,
  MatchSupplierInvoicePayloadSchema,
  PostGoodsReceiptPayloadSchema,
  PostPurchaseReturnPayloadSchema,
  PostStockCountPayloadSchema,
  PostSupplierInvoicePayloadSchema,
  PostSupplierPaymentPayloadSchema,
  PreviewPayableAllocationPayloadSchema,
  ReceiveStockTransferPayloadSchema,
  RecordStockCountLinesPayloadSchema,
  RequestSupplierRemittanceChangePayloadSchema,
  ReverseGoodsReceiptPayloadSchema,
  ReviewOrApproveStockCountPayloadSchema,
  ReviewSupplierRemittanceChangePayloadSchema,
  SupplierLifecyclePayloadSchema,
  TransitionPurchaseReturnPayloadSchema,
  UpdateSupplierInvoiceDraftPayloadSchema,
  UpdateSupplierPayloadSchema,
  UpsertP2pMatchingTolerancesPayloadSchema,
} from "../contracts/p2p-schemas.js";
import type { MizanP2pPersistencePort } from "../db/p2p-port.js";
import type { MizanPersistencePort } from "../db/persistence-port.js";
import { assertPermission } from "../security/permissions.js";
import {
  authenticateAndResolveContext,
  type MembershipStore,
  type TokenVerifier,
} from "../security/trusted-context.js";

/**
 * MIZAN ERP — Batch 2 V1.0 P2P & Inventory REST Routes (Hono / ADR-023)
 *
 * All routes live strictly under `/api/v1/entities/:aeId/...` and leave all O2C
 * routes (`/allocations`, `/sales-invoices`, `/cash-receipts`) and pure-financial
 * `/debit-notes` untouched.
 *
 * Uses ONLY canonical keys from the frozen 187-permission catalog.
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

function requireP2pPort(persistence: MizanPersistencePort): MizanP2pPersistencePort {
  if (!persistence.p2p) {
    throw new MizanApiError(
      "DEPENDENCY_UNAVAILABLE",
      "P2P & Inventory PostgreSQL persistence port is not configured on this runtime."
    );
  }
  return persistence.p2p;
}

async function parseCommandRequest<TSchema extends z.ZodTypeAny>(params: {
  readonly c: Context;
  readonly schema: TSchema;
  readonly method: "POST" | "PATCH" | "PUT";
  readonly path: string;
  readonly aeId: string;
  readonly label: string;
  readonly requireIdempotencyKeyHeader: (c: Context) => string;
  readonly forbidLocalDraft?: boolean;
}): Promise<{
  readonly idempotencyKey: string;
  readonly commandId: string;
  readonly executionMode: string;
  readonly expectedVersion?: number;
  readonly payload: z.infer<TSchema>;
  readonly requestHash: string;
}> {
  const idempotencyKey = params.requireIdempotencyKeyHeader(params.c);
  const rawBody: unknown = await params.c.req.json();
  assertNoSpoofedAttributionFields(rawBody);

  const parsed = createCommandEnvelopeSchema(params.schema).safeParse(rawBody);
  if (!parsed.success) {
    throw new MizanApiError("VALIDATION_FAILED", `Invalid ${params.label} command envelope.`, {
      field_errors: parsed.error.issues.map((i) => ({
        path: i.path.join("."),
        code: i.code,
        message: i.message,
      })),
    });
  }
  const env = parsed.data as {
    readonly command_id: string;
    readonly execution_mode: string;
    readonly expected_version?: number;
    readonly payload: z.infer<TSchema>;
  };

  if (params.forbidLocalDraft && env.execution_mode === "CLOUD_LINKED_LOCAL_DRAFT") {
    throw new MizanApiError(
      "CONFLICT",
      "TD-06 Policy: Offline local drafts cannot be auto-posted directly to central books.",
      { conflict_reason: "OFFLINE_DRAFT_AUTO_POST_FORBIDDEN" }
    );
  }

  const rawWirePayload =
    rawBody !== null && typeof rawBody === "object" && "payload" in (rawBody as Record<string, unknown>)
      ? (rawBody as Record<string, unknown>)["payload"]
      : env.payload;

  const { requestHash } = computeCanonicalRequestHash({
    method: params.method,
    path: params.path,
    accountingEntityId: params.aeId,
    payload: rawWirePayload,
    ...(env.expected_version !== undefined ? { expectedVersion: env.expected_version } : {}),
  });
  verifyOptionalClientRequestHash(params.c.req.header("X-Request-Hash"), requestHash);

  return {
    idempotencyKey,
    commandId: env.command_id,
    executionMode: env.execution_mode,
    ...(env.expected_version !== undefined ? { expectedVersion: env.expected_version } : {}),
    payload: env.payload,
    requestHash,
  };
}

export interface RegisterP2pRoutesParams {
  readonly app: Hono;
  readonly tokenVerifier: TokenVerifier;
  readonly membershipStore: MembershipStore;
  readonly persistence: MizanPersistencePort;
  readonly clock: ServerClock;
  readonly buildMeta: (c: Context) => ResponseMeta;
  readonly requireIdempotencyKeyHeader: (c: Context) => string;
}

export function registerP2pRoutes(p: RegisterP2pRoutesParams): void {
  const { app, tokenVerifier, membershipStore, persistence, clock, buildMeta, requireIdempotencyKeyHeader } = p;

  const authEntity = async (c: Context, aeId: string, siteId?: string | null) =>
    authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      accountingEntityId: aeId,
      ...(siteId ? { siteId } : {}),
      tokenVerifier,
      membershipStore,
    });

  // =========================================================================
  // A. SUPPLIERS (Unified Party + Masked Remittance + Maker-Checker + Statement)
  // =========================================================================

  app.get("/api/v1/entities/:aeId/suppliers", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "party_link.read");
    const port = requireP2pPort(persistence);
    const search = c.req.query("search");
    const status = c.req.query("status");
    const suppliers = await port.listSuppliers({
      ctx,
      ...(search ? { search } : {}),
      ...(status ? { status } : {}),
    });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, suppliers }, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/suppliers", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateSupplierPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/suppliers`,
      aeId,
      label: "create supplier",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "party_link.create");
    const port = requireP2pPort(persistence);
    const result = await port.createSupplier({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.get("/api/v1/entities/:aeId/suppliers/:supplierId", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const supplierId = assertUuidParam(c.req.param("supplierId"), "supplierId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "party_link.read");
    const port = requireP2pPort(persistence);
    const supplier = await port.getSupplier({ ctx, supplierId });
    if (!supplier) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier not found in accounting entity.");
    }
    return c.json({ ok: true, data: supplier, meta }, 200);
  });

  app.patch("/api/v1/entities/:aeId/suppliers/:supplierId", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const supplierId = assertUuidParam(c.req.param("supplierId"), "supplierId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: UpdateSupplierPayloadSchema,
      method: "PATCH",
      path: `/api/v1/entities/${aeId}/suppliers/${supplierId}`,
      aeId,
      label: "update supplier",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "party_link.update");
    const port = requireP2pPort(persistence);
    const result = await port.updateSupplier({
      ctx,
      supplierId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/suppliers/:supplierId/lifecycle", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const supplierId = assertUuidParam(c.req.param("supplierId"), "supplierId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: SupplierLifecyclePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/suppliers/${supplierId}/lifecycle`,
      aeId,
      label: "supplier lifecycle",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "party_link.update");
    const port = requireP2pPort(persistence);
    const result = await port.transitionSupplierLifecycle({
      ctx,
      supplierId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/suppliers/:supplierId/remittance-change-requests", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const supplierId = assertUuidParam(c.req.param("supplierId"), "supplierId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: RequestSupplierRemittanceChangePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/suppliers/${supplierId}/remittance-change-requests`,
      aeId,
      label: "remittance change request",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "party_link.update");
    const port = requireP2pPort(persistence);
    const result = await port.requestRemittanceChange({
      ctx,
      supplierId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/suppliers/remittance-change-requests/:requestId/review", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const requestId = assertUuidParam(c.req.param("requestId"), "requestId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: ReviewSupplierRemittanceChangePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/suppliers/remittance-change-requests/${requestId}/review`,
      aeId,
      label: "review remittance change request",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "approval.approve");
    const port = requireP2pPort(persistence);
    const result = await port.reviewRemittanceChange({
      ctx,
      requestId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.get("/api/v1/entities/:aeId/suppliers/:supplierId/statement", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const supplierId = assertUuidParam(c.req.param("supplierId"), "supplierId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "party_link.statement.read");
    const port = requireP2pPort(persistence);
    const statement = await port.getSupplierStatement({ ctx, supplierId });
    return c.json({ ok: true, data: statement, meta }, 200);
  });

  // =========================================================================
  // CONFIGURABLE MATCHING TOLERANCES (CON-13: ZERO HARDCODED DEFAULTS)
  // =========================================================================

  app.get("/api/v1/entities/:aeId/matching-tolerances", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "entity.read");
    const port = requireP2pPort(persistence);
    const tolerances = await port.getMatchingTolerances({ ctx });
    return c.json({ ok: true, data: tolerances, meta }, 200);
  });

  app.put("/api/v1/entities/:aeId/matching-tolerances", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: UpsertP2pMatchingTolerancesPayloadSchema,
      method: "PUT",
      path: `/api/v1/entities/${aeId}/matching-tolerances`,
      aeId,
      label: "matching tolerances",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "entity.settings.manage");
    const port = requireP2pPort(persistence);
    const result = await port.upsertMatchingTolerances({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // =========================================================================
  // B. GOODS RECEIPTS (Inspect -> Accept/Partial/Reject -> Post GRNI / Reverse)
  // =========================================================================

  app.get("/api/v1/entities/:aeId/goods-receipts", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_movement.read");
    const port = requireP2pPort(persistence);
    const partyLinkId = c.req.query("party_link_id");
    const goodsReceipts = await port.listGoodsReceipts({
      ctx,
      ...(partyLinkId ? { partyLinkId: assertUuidParam(partyLinkId, "party_link_id") } : {}),
    });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, goods_receipts: goodsReceipts }, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/goods-receipts", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateGoodsReceiptPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/goods-receipts`,
      aeId,
      label: "create goods receipt",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId, cmd.payload.site_id);
    assertPermission(ctx.actor.role_code, "stock_adjustment.create");
    const port = requireP2pPort(persistence);
    const result = await port.createGoodsReceipt({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.get("/api/v1/entities/:aeId/goods-receipts/:receiptId", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const receiptId = assertUuidParam(c.req.param("receiptId"), "receiptId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_movement.read");
    const port = requireP2pPort(persistence);
    const gr = await port.getGoodsReceipt({ ctx, receiptId });
    if (!gr) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Goods receipt not found.");
    }
    return c.json({ ok: true, data: gr, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/goods-receipts/:receiptId/inspect", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const receiptId = assertUuidParam(c.req.param("receiptId"), "receiptId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: InspectGoodsReceiptPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/goods-receipts/${receiptId}/inspect`,
      aeId,
      label: "inspect goods receipt",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_adjustment.create");
    const port = requireP2pPort(persistence);
    const result = await port.inspectGoodsReceipt({
      ctx,
      receiptId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/goods-receipts/:receiptId/decide", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const receiptId = assertUuidParam(c.req.param("receiptId"), "receiptId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: DecideGoodsReceiptPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/goods-receipts/${receiptId}/decide`,
      aeId,
      label: "decide goods receipt",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "approval.approve");
    const port = requireP2pPort(persistence);
    const result = await port.decideGoodsReceipt({
      ctx,
      receiptId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/goods-receipts/:receiptId/post", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const receiptId = assertUuidParam(c.req.param("receiptId"), "receiptId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: PostGoodsReceiptPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/goods-receipts/${receiptId}/post`,
      aeId,
      label: "post goods receipt",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_adjustment.post");
    const port = requireP2pPort(persistence);
    const result = await port.postGoodsReceipt({
      ctx,
      receiptId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/goods-receipts/:receiptId/reverse", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const receiptId = assertUuidParam(c.req.param("receiptId"), "receiptId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: ReverseGoodsReceiptPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/goods-receipts/${receiptId}/reverse`,
      aeId,
      label: "reverse goods receipt",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_adjustment.post");
    const port = requireP2pPort(persistence);
    const result = await port.reverseGoodsReceipt({
      ctx,
      receiptId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // =========================================================================
  // C. SUPPLIER INVOICES (Draft -> Match -> Approve -> Post GRNI/AP -> Dispute/Void)
  // =========================================================================

  app.get("/api/v1/entities/:aeId/supplier-invoices", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "supplier_invoice.read");
    const port = requireP2pPort(persistence);
    const partyLinkId = c.req.query("party_link_id");
    const invoices = await port.listSupplierInvoices({
      ctx,
      ...(partyLinkId ? { partyLinkId: assertUuidParam(partyLinkId, "party_link_id") } : {}),
    });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, supplier_invoices: invoices }, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/supplier-invoices", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateSupplierInvoicePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/supplier-invoices`,
      aeId,
      label: "create supplier invoice",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId, cmd.payload.site_id);
    assertPermission(ctx.actor.role_code, "supplier_invoice.create");
    const port = requireP2pPort(persistence);
    const result = await port.createSupplierInvoice({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.get("/api/v1/entities/:aeId/supplier-invoices/:invoiceId", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const invoiceId = assertUuidParam(c.req.param("invoiceId"), "invoiceId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "supplier_invoice.read");
    const port = requireP2pPort(persistence);
    const inv = await port.getSupplierInvoice({ ctx, invoiceId });
    if (!inv) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier invoice not found.");
    }
    return c.json({ ok: true, data: inv, meta }, 200);
  });

  app.patch("/api/v1/entities/:aeId/supplier-invoices/:invoiceId", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const invoiceId = assertUuidParam(c.req.param("invoiceId"), "invoiceId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: UpdateSupplierInvoiceDraftPayloadSchema,
      method: "PATCH",
      path: `/api/v1/entities/${aeId}/supplier-invoices/${invoiceId}`,
      aeId,
      label: "update supplier invoice draft",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "supplier_invoice.update");
    const port = requireP2pPort(persistence);
    const result = await port.updateSupplierInvoiceDraft({
      ctx,
      invoiceId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/supplier-invoices/:invoiceId/match", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const invoiceId = assertUuidParam(c.req.param("invoiceId"), "invoiceId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: MatchSupplierInvoicePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/supplier-invoices/${invoiceId}/match`,
      aeId,
      label: "match supplier invoice",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "supplier_invoice.match");
    const port = requireP2pPort(persistence);
    const result = await port.matchSupplierInvoice({
      ctx,
      invoiceId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/supplier-invoices/:invoiceId/approve", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const invoiceId = assertUuidParam(c.req.param("invoiceId"), "invoiceId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: ApproveSupplierInvoicePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/supplier-invoices/${invoiceId}/approve`,
      aeId,
      label: "approve supplier invoice",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "approval.approve");
    const port = requireP2pPort(persistence);
    const result = await port.approveSupplierInvoice({
      ctx,
      invoiceId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/supplier-invoices/:invoiceId/post", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const invoiceId = assertUuidParam(c.req.param("invoiceId"), "invoiceId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: PostSupplierInvoicePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/supplier-invoices/${invoiceId}/post`,
      aeId,
      label: "post supplier invoice",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "supplier_invoice.post");
    const port = requireP2pPort(persistence);
    const result = await port.postSupplierInvoice({
      ctx,
      invoiceId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/supplier-invoices/:invoiceId/status-action", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const invoiceId = assertUuidParam(c.req.param("invoiceId"), "invoiceId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: DisputeOrVoidSupplierInvoicePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/supplier-invoices/${invoiceId}/status-action`,
      aeId,
      label: "supplier invoice status action",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "supplier_invoice.reverse");
    const port = requireP2pPort(persistence);
    const result = await port.disputeOrVoidSupplierInvoice({
      ctx,
      invoiceId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // =========================================================================
  // D. PURCHASE RETURNS & E. SUPPLIER DEBIT NOTES
  // =========================================================================

  app.get("/api/v1/entities/:aeId/purchase-returns", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "purchase_return.read");
    const port = requireP2pPort(persistence);
    const returns = await port.listPurchaseReturns({ ctx });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, purchase_returns: returns }, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/purchase-returns", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreatePurchaseReturnPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/purchase-returns`,
      aeId,
      label: "create purchase return",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "purchase_return.create");
    const port = requireP2pPort(persistence);
    const result = await port.createPurchaseReturn({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.get("/api/v1/entities/:aeId/purchase-returns/:returnId", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const returnId = assertUuidParam(c.req.param("returnId"), "returnId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "purchase_return.read");
    const port = requireP2pPort(persistence);
    const pr = await port.getPurchaseReturn({ ctx, returnId });
    if (!pr) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Purchase return not found.");
    }
    return c.json({ ok: true, data: pr, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/purchase-returns/:returnId/transition", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const returnId = assertUuidParam(c.req.param("returnId"), "returnId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: TransitionPurchaseReturnPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/purchase-returns/${returnId}/transition`,
      aeId,
      label: "transition purchase return",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    if (cmd.payload.target_status === "approved" || cmd.payload.target_status === "rejected") {
      assertPermission(ctx.actor.role_code, "approval.approve");
    } else {
      assertPermission(ctx.actor.role_code, "purchase_return.create");
    }
    const port = requireP2pPort(persistence);
    const result = await port.transitionPurchaseReturn({
      ctx,
      returnId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/purchase-returns/:returnId/post", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const returnId = assertUuidParam(c.req.param("returnId"), "returnId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: PostPurchaseReturnPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/purchase-returns/${returnId}/post`,
      aeId,
      label: "post purchase return",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "purchase_return.post");
    const port = requireP2pPort(persistence);
    const result = await port.postPurchaseReturn({
      ctx,
      returnId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.get("/api/v1/entities/:aeId/supplier-debit-notes", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "purchase_return.read");
    const port = requireP2pPort(persistence);
    const notes = await port.listSupplierDebitNotes({ ctx });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, supplier_debit_notes: notes }, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/supplier-debit-notes", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateSupplierDebitNotePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/supplier-debit-notes`,
      aeId,
      label: "create supplier debit note",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId, cmd.payload.site_id);
    assertPermission(ctx.actor.role_code, "purchase_return.post");
    const port = requireP2pPort(persistence);
    const result = await port.createSupplierDebitNote({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // =========================================================================
  // F. SUPPLIER PAYMENTS, PAYABLES AGING & PAYABLE ALLOCATIONS
  // =========================================================================

  app.get("/api/v1/entities/:aeId/payments", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "payment.read");
    const port = requireP2pPort(persistence);
    const partyLinkId = c.req.query("party_link_id");
    const payments = await port.listPayments({
      ctx,
      ...(partyLinkId ? { partyLinkId: assertUuidParam(partyLinkId, "party_link_id") } : {}),
    });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, payments }, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/payments", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateSupplierPaymentPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/payments`,
      aeId,
      label: "create supplier payment",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId, cmd.payload.site_id);
    assertPermission(ctx.actor.role_code, "payment.create");
    const port = requireP2pPort(persistence);
    const result = await port.createSupplierPayment({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.get("/api/v1/entities/:aeId/payments/:paymentId", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const paymentId = assertUuidParam(c.req.param("paymentId"), "paymentId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "payment.read");
    const port = requireP2pPort(persistence);
    const payment = await port.getPayment({ ctx, paymentId });
    if (!payment) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier payment not found.");
    }
    return c.json({ ok: true, data: payment, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/payments/:paymentId/approve", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const paymentId = assertUuidParam(c.req.param("paymentId"), "paymentId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: ApproveSupplierPaymentPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/payments/${paymentId}/approve`,
      aeId,
      label: "approve supplier payment",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "approval.approve");
    const port = requireP2pPort(persistence);
    const result = await port.approveSupplierPayment({
      ctx,
      paymentId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/payments/:paymentId/post", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const paymentId = assertUuidParam(c.req.param("paymentId"), "paymentId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: PostSupplierPaymentPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/payments/${paymentId}/post`,
      aeId,
      label: "post supplier payment",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "payment.post");
    const port = requireP2pPort(persistence);
    const result = await port.postSupplierPayment({
      ctx,
      paymentId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.get("/api/v1/entities/:aeId/payables", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "report.aging.read");
    const port = requireP2pPort(persistence);
    const asOfDate = c.req.query("as_of_date");
    const partyLinkId = c.req.query("party_link_id");
    const report = await port.getPayablesAging({
      ctx,
      ...(asOfDate ? { asOfDate } : {}),
      ...(partyLinkId ? { partyLinkId: assertUuidParam(partyLinkId, "party_link_id") } : {}),
    });
    return c.json({ ok: true, data: report, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/payable-allocations", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "allocation.read");
    const port = requireP2pPort(persistence);
    const paymentId = c.req.query("payment_id");
    const supplierInvoiceId = c.req.query("supplier_invoice_id");
    const allocations = await port.listPayableAllocations({
      ctx,
      ...(paymentId ? { paymentId: assertUuidParam(paymentId, "payment_id") } : {}),
      ...(supplierInvoiceId ? { supplierInvoiceId: assertUuidParam(supplierInvoiceId, "supplier_invoice_id") } : {}),
    });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, payable_allocations: allocations }, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/payable-allocations/preview", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const rawBody: unknown = await c.req.json();
    assertNoSpoofedAttributionFields(rawBody);
    const parsed = PreviewPayableAllocationPayloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new MizanApiError("VALIDATION_FAILED", "Invalid payable allocation preview payload.", {
        field_errors: parsed.error.issues.map((i: z.ZodIssue) => ({
          path: i.path.join("."),
          code: i.code,
          message: i.message,
        })),
      });
    }
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "allocation.read");
    const port = requireP2pPort(persistence);
    const preview = await port.previewPayableAllocations({ ctx, payload: parsed.data });
    return c.json({ ok: true, data: preview, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/payable-allocations", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: ApplyPayableAllocationsPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/payable-allocations`,
      aeId,
      label: "apply payable allocations",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "allocation.apply");
    const port = requireP2pPort(persistence);
    const result = await port.applyPayableAllocations({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // =========================================================================
  // G. STOCK TRANSFERS (Value-Conserving Single-AE Transfers)
  // =========================================================================

  app.get("/api/v1/entities/:aeId/transfers", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_transfer.read");
    const port = requireP2pPort(persistence);
    const transfers = await port.listStockTransfers({ ctx });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, transfers }, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/transfers", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateStockTransferPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/transfers`,
      aeId,
      label: "create stock transfer",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_transfer.create");
    const port = requireP2pPort(persistence);
    const result = await port.createStockTransfer({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.get("/api/v1/entities/:aeId/transfers/:transferId", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const transferId = assertUuidParam(c.req.param("transferId"), "transferId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_transfer.read");
    const port = requireP2pPort(persistence);
    const transfer = await port.getStockTransfer({ ctx, transferId });
    if (!transfer) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Stock transfer not found.");
    }
    return c.json({ ok: true, data: transfer, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/transfers/:transferId/approve", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const transferId = assertUuidParam(c.req.param("transferId"), "transferId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: ApproveStockTransferPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/transfers/${transferId}/approve`,
      aeId,
      label: "approve stock transfer",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "approval.approve");
    const port = requireP2pPort(persistence);
    const result = await port.approveStockTransfer({
      ctx,
      transferId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/transfers/:transferId/dispatch", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const transferId = assertUuidParam(c.req.param("transferId"), "transferId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: DispatchStockTransferPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/transfers/${transferId}/dispatch`,
      aeId,
      label: "dispatch stock transfer",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_transfer.dispatch");
    const port = requireP2pPort(persistence);
    const result = await port.dispatchStockTransfer({
      ctx,
      transferId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/transfers/:transferId/receive", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const transferId = assertUuidParam(c.req.param("transferId"), "transferId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: ReceiveStockTransferPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/transfers/${transferId}/receive`,
      aeId,
      label: "receive stock transfer",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_transfer.receive");
    const port = requireP2pPort(persistence);
    const result = await port.receiveStockTransfer({
      ctx,
      transferId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/transfers/:transferId/cancel", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const transferId = assertUuidParam(c.req.param("transferId"), "transferId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CancelStockTransferPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/transfers/${transferId}/cancel`,
      aeId,
      label: "cancel stock transfer",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_transfer.cancel");
    const port = requireP2pPort(persistence);
    const result = await port.cancelStockTransfer({
      ctx,
      transferId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // =========================================================================
  // H. STOCK COUNTS & ADJUSTMENTS (Stale Snapshot + Maker-Checker + GL)
  // =========================================================================

  app.get("/api/v1/entities/:aeId/counts", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_count.read");
    const port = requireP2pPort(persistence);
    const counts = await port.listStockCounts({ ctx });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, counts }, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/counts", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateStockCountPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/counts`,
      aeId,
      label: "create stock count",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_count.create");
    const port = requireP2pPort(persistence);
    const result = await port.createStockCount({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.get("/api/v1/entities/:aeId/counts/:countId", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const countId = assertUuidParam(c.req.param("countId"), "countId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_count.read");
    const port = requireP2pPort(persistence);
    const count = await port.getStockCount({ ctx, countId });
    if (!count) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Stock count session not found.");
    }
    return c.json({ ok: true, data: count, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/counts/:countId/lines", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const countId = assertUuidParam(c.req.param("countId"), "countId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: RecordStockCountLinesPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/counts/${countId}/lines`,
      aeId,
      label: "record stock count lines",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_count.record_line");
    const port = requireP2pPort(persistence);
    const result = await port.recordStockCountLines({
      ctx,
      countId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/counts/:countId/review", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const countId = assertUuidParam(c.req.param("countId"), "countId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: ReviewOrApproveStockCountPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/counts/${countId}/review`,
      aeId,
      label: "review/approve stock count",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    if (cmd.payload.decision === "approve") {
      assertPermission(ctx.actor.role_code, "approval.approve");
    } else {
      assertPermission(ctx.actor.role_code, "stock_count.finalize");
    }
    const port = requireP2pPort(persistence);
    const result = await port.reviewOrApproveStockCount({
      ctx,
      countId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.post("/api/v1/entities/:aeId/counts/:countId/post", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const countId = assertUuidParam(c.req.param("countId"), "countId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: PostStockCountPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/counts/${countId}/post`,
      aeId,
      label: "post stock count variance",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_count.post_variance");
    const port = requireP2pPort(persistence);
    const result = await port.postStockCount({
      ctx,
      countId,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      ...(cmd.expectedVersion !== undefined ? { expectedVersion: cmd.expectedVersion } : {}),
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  app.get("/api/v1/entities/:aeId/adjustments", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_adjustment.read");
    const port = requireP2pPort(persistence);
    const adjustments = await port.listStockAdjustments({ ctx });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, adjustments }, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/adjustments", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateStockAdjustmentPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/adjustments`,
      aeId,
      label: "create and post stock adjustment",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_adjustment.post");
    const port = requireP2pPort(persistence);
    const result = await port.createAndPostStockAdjustment({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // =========================================================================
  // I. STOCK CARD & INVENTORY VALUATION (FIFO & WAVG)
  // =========================================================================

  app.get("/api/v1/entities/:aeId/stock", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "stock_movement.read");
    const port = requireP2pPort(persistence);
    const warehouseId = c.req.query("warehouse_id");
    const itemId = c.req.query("item_id");
    const stock = await port.getStockCard({
      ctx,
      ...(warehouseId ? { warehouseId: assertUuidParam(warehouseId, "warehouse_id") } : {}),
      ...(itemId ? { itemId: assertUuidParam(itemId, "item_id") } : {}),
    });
    return c.json({ ok: true, data: stock, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/valuation", async (c) => {
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "fifo_layer.read");
    const port = requireP2pPort(persistence);
    const warehouseId = c.req.query("warehouse_id");
    const itemId = c.req.query("item_id");
    const valuation = await port.getInventoryValuation({
      ctx,
      ...(warehouseId ? { warehouseId: assertUuidParam(warehouseId, "warehouse_id") } : {}),
      ...(itemId ? { itemId: assertUuidParam(itemId, "item_id") } : {}),
    });
    return c.json({ ok: true, data: valuation, meta }, 200);
  });
}
