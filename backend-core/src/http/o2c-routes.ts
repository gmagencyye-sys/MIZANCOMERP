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
  ApplyAllocationsPayloadSchema,
  CreateCashReceiptDraftPayloadSchema,
  CreateCustomerPayloadSchema,
  CreateItemPayloadSchema,
  CreateSalesReturnPayloadSchema,
  CreateUomPayloadSchema,
  CreateWarehousePayloadSchema,
  CustomerLifecyclePayloadSchema,
  ItemLifecyclePayloadSchema,
  PostCashReceiptPayloadSchema,
  PostSalesInvoicePayloadSchema,
  PostSalesReturnPayloadSchema,
  UpdateCashReceiptDraftPayloadSchema,
  UpdateCustomerPayloadSchema,
  UpdateItemPayloadSchema,
  UpdateSalesInvoiceDraftPayloadSchema,
  UpdateSalesReturnDraftPayloadSchema,
  UpdateWarehousePayloadSchema,
  ValidateSalesInvoicePayloadSchema,
  WarehouseLifecyclePayloadSchema,
} from "../contracts/o2c-schemas.js";
import type { MizanO2cPersistencePort } from "../db/o2c-port.js";
import type { MizanPersistencePort } from "../db/persistence-port.js";
import { assertPermission } from "../security/permissions.js";
import {
  authenticateAndResolveContext,
  type MembershipStore,
  type TokenVerifier,
} from "../security/trusted-context.js";

/**
 * MIZAN ERP — P1 V1.0 O2C REST Routes (Hono / ADR-023)
 *
 * Registers the complete operational Order-to-Cash surface:
 *   Entity Context, Customers, UOMs, Items, Warehouses,
 *   Sales Invoices (read/update/validate/post), Sales Returns (draft/update/post),
 *   Cash Receipts (draft/update/post), and Allocations (list/apply).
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

function requireO2cPort(persistence: MizanPersistencePort): MizanO2cPersistencePort {
  if (!persistence.o2c) {
    throw new MizanApiError(
      "DEPENDENCY_UNAVAILABLE",
      "O2C PostgreSQL persistence port is not configured on this runtime."
    );
  }
  return persistence.o2c;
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

export interface RegisterO2cRoutesParams {
  readonly app: Hono;
  readonly tokenVerifier: TokenVerifier;
  readonly membershipStore: MembershipStore;
  readonly persistence: MizanPersistencePort;
  readonly clock: ServerClock;
  readonly buildMeta: (c: Context) => ResponseMeta;
  readonly requireIdempotencyKeyHeader: (c: Context) => string;
}

export function registerO2cRoutes(p: RegisterO2cRoutesParams): void {
  const { app, tokenVerifier, membershipStore, persistence, clock, buildMeta, requireIdempotencyKeyHeader } = p;

  const authEntity = async (c: Context, aeId: string, siteId?: string | null) =>
    authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      accountingEntityId: aeId,
      ...(siteId ? { siteId } : {}),
      tokenVerifier,
      membershipStore,
    });

  // ===========================================================================
  // 1. Authoritative Entity Context Bootstrap (Replaces any hardcoded USD defaults)
  // ===========================================================================
  app.get("/api/v1/entities/:aeId/context", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "entity.read");
    const o2c = requireO2cPort(persistence);
    const data = await o2c.getEntityContext({ ctx });
    return c.json({ ok: true, data, meta }, 200);
  });

  // ===========================================================================
  // 2. Customers (M06: accounting_entity_party_links + workspace_party_identities)
  // ===========================================================================
  app.get("/api/v1/entities/:aeId/customers", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const includeInactive = c.req.query("include_inactive") === "true";
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "party_link.read");
    const o2c = requireO2cPort(persistence);
    const items = await o2c.listCustomers({ ctx, includeInactive });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, items }, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/customers/:customerId", async (c) => {
    const aeId = c.req.param("aeId");
    const customerId = assertUuidParam(c.req.param("customerId"), "customerId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "party_link.read");
    const o2c = requireO2cPort(persistence);
    const data = await o2c.getCustomer({ ctx, customerId });
    if (!data) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Customer not found within authorized entity scope.", {
        resource_type: "customer",
      });
    }
    return c.json({ ok: true, data, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/customers", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateCustomerPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/customers`,
      aeId,
      label: "create customer",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "party_link.create");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.createCustomer({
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

  app.patch("/api/v1/entities/:aeId/customers/:customerId", async (c) => {
    const aeId = c.req.param("aeId");
    const customerId = assertUuidParam(c.req.param("customerId"), "customerId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: UpdateCustomerPayloadSchema,
      method: "PATCH",
      path: `/api/v1/entities/${aeId}/customers/${customerId}`,
      aeId,
      label: "update customer",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "party_link.update");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.updateCustomer({
      ctx,
      customerId,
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

  app.post("/api/v1/entities/:aeId/customers/:customerId/archive", async (c) => {
    const aeId = c.req.param("aeId");
    const customerId = assertUuidParam(c.req.param("customerId"), "customerId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CustomerLifecyclePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/customers/${customerId}/archive`,
      aeId,
      label: "archive customer",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "party_link.update");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.setCustomerActive({
      ctx,
      customerId,
      isActive: false,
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

  app.post("/api/v1/entities/:aeId/customers/:customerId/activate", async (c) => {
    const aeId = c.req.param("aeId");
    const customerId = assertUuidParam(c.req.param("customerId"), "customerId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CustomerLifecyclePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/customers/${customerId}/activate`,
      aeId,
      label: "activate customer",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "party_link.update");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.setCustomerActive({
      ctx,
      customerId,
      isActive: true,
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

  // ===========================================================================
  // 3. UOMs & Items (M22 / M18)
  // ===========================================================================
  app.get("/api/v1/entities/:aeId/uoms", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "uom.read");
    const o2c = requireO2cPort(persistence);
    const items = await o2c.listUoms({ ctx });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, items }, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/uoms", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateUomPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/uoms`,
      aeId,
      label: "create UOM",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "uom.create");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.createUom({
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

  app.get("/api/v1/entities/:aeId/items", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const includeInactive = c.req.query("include_inactive") === "true";
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "item.read");
    const o2c = requireO2cPort(persistence);
    const items = await o2c.listItems({ ctx, includeInactive });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, items }, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/items/:itemId", async (c) => {
    const aeId = c.req.param("aeId");
    const itemId = assertUuidParam(c.req.param("itemId"), "itemId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "item.read");
    const o2c = requireO2cPort(persistence);
    const data = await o2c.getItem({ ctx, itemId });
    if (!data) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Item not found within authorized entity scope.", {
        resource_type: "item",
      });
    }
    return c.json({ ok: true, data, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/items", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateItemPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/items`,
      aeId,
      label: "create item",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "item.create");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.createItem({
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

  app.patch("/api/v1/entities/:aeId/items/:itemId", async (c) => {
    const aeId = c.req.param("aeId");
    const itemId = assertUuidParam(c.req.param("itemId"), "itemId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: UpdateItemPayloadSchema,
      method: "PATCH",
      path: `/api/v1/entities/${aeId}/items/${itemId}`,
      aeId,
      label: "update item",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "item.update");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.updateItem({
      ctx,
      itemId,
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

  app.post("/api/v1/entities/:aeId/items/:itemId/deactivate", async (c) => {
    const aeId = c.req.param("aeId");
    const itemId = assertUuidParam(c.req.param("itemId"), "itemId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: ItemLifecyclePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/items/${itemId}/deactivate`,
      aeId,
      label: "deactivate item",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "item.deactivate");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.deactivateItem({
      ctx,
      itemId,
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

  // ===========================================================================
  // 4. Warehouses (M19 / CON-05 Lifecycle)
  // ===========================================================================
  app.get("/api/v1/entities/:aeId/warehouses", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "warehouse.read");
    const o2c = requireO2cPort(persistence);
    const items = await o2c.listWarehouses({ ctx });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, items }, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/warehouses/:warehouseId", async (c) => {
    const aeId = c.req.param("aeId");
    const warehouseId = assertUuidParam(c.req.param("warehouseId"), "warehouseId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "warehouse.read");
    const o2c = requireO2cPort(persistence);
    const data = await o2c.getWarehouse({ ctx, warehouseId });
    if (!data) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Warehouse not found within authorized entity scope.", {
        resource_type: "warehouse",
      });
    }
    return c.json({ ok: true, data, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/warehouses", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateWarehousePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/warehouses`,
      aeId,
      label: "create warehouse",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId, cmd.payload.site_id);
    assertPermission(ctx.actor.role_code, "warehouse.create");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.createWarehouse({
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

  app.patch("/api/v1/entities/:aeId/warehouses/:warehouseId", async (c) => {
    const aeId = c.req.param("aeId");
    const warehouseId = assertUuidParam(c.req.param("warehouseId"), "warehouseId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: UpdateWarehousePayloadSchema,
      method: "PATCH",
      path: `/api/v1/entities/${aeId}/warehouses/${warehouseId}`,
      aeId,
      label: "update warehouse",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId, cmd.payload.site_id);
    assertPermission(ctx.actor.role_code, "warehouse.update");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.updateWarehouse({
      ctx,
      warehouseId,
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

  app.post("/api/v1/entities/:aeId/warehouses/:warehouseId/lifecycle", async (c) => {
    const aeId = c.req.param("aeId");
    const warehouseId = assertUuidParam(c.req.param("warehouseId"), "warehouseId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: WarehouseLifecyclePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/warehouses/${warehouseId}/lifecycle`,
      aeId,
      label: "warehouse lifecycle transition",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    const requiredPerm =
      cmd.payload.target_status === "active"
        ? "warehouse.activate"
        : cmd.payload.target_status === "suspended"
          ? "warehouse.suspend"
          : "warehouse.close";
    assertPermission(ctx.actor.role_code, requiredPerm);
    const o2c = requireO2cPort(persistence);
    const result = await o2c.transitionWarehouseLifecycle({
      ctx,
      warehouseId,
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

  // ===========================================================================
  // 5. Sales Invoices (M10: List, Get, Update Draft, Validate, Post)
  // ===========================================================================
  app.get("/api/v1/entities/:aeId/sales-invoices", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const status = c.req.query("status");
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "sales_invoice.read");
    const o2c = requireO2cPort(persistence);
    const items = await o2c.listSalesInvoices({ ctx, ...(status ? { status } : {}) });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, items }, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/sales-invoices/:invoiceId", async (c) => {
    const aeId = c.req.param("aeId");
    const invoiceId = assertUuidParam(c.req.param("invoiceId"), "invoiceId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "sales_invoice.read");
    const o2c = requireO2cPort(persistence);
    const data = await o2c.getSalesInvoice({ ctx, invoiceId });
    if (!data) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Sales invoice not found within authorized entity scope.", {
        resource_type: "sales_invoice",
      });
    }
    return c.json({ ok: true, data, meta }, 200);
  });

  app.patch("/api/v1/entities/:aeId/sales-invoices/:invoiceId", async (c) => {
    const aeId = c.req.param("aeId");
    const invoiceId = assertUuidParam(c.req.param("invoiceId"), "invoiceId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: UpdateSalesInvoiceDraftPayloadSchema,
      method: "PATCH",
      path: `/api/v1/entities/${aeId}/sales-invoices/${invoiceId}`,
      aeId,
      label: "update sales invoice draft",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId, cmd.payload.site_id);
    assertPermission(ctx.actor.role_code, "sales_invoice.update");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.updateSalesInvoiceDraft({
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

  app.post("/api/v1/entities/:aeId/sales-invoices/:invoiceId/validate", async (c) => {
    const aeId = c.req.param("aeId");
    const invoiceId = assertUuidParam(c.req.param("invoiceId"), "invoiceId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: ValidateSalesInvoicePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/sales-invoices/${invoiceId}/validate`,
      aeId,
      label: "validate sales invoice",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "sales_invoice.update");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.validateSalesInvoice({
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

  app.post("/api/v1/entities/:aeId/sales-invoices/:invoiceId/post", async (c) => {
    const aeId = c.req.param("aeId");
    const invoiceId = assertUuidParam(c.req.param("invoiceId"), "invoiceId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: PostSalesInvoicePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/sales-invoices/${invoiceId}/post`,
      aeId,
      label: "post sales invoice",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "sales_invoice.post");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.postSalesInvoice({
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

  // ===========================================================================
  // 6. Sales Returns (M12 / CON-08 Canonical: /sales-returns)
  // ===========================================================================
  app.get("/api/v1/entities/:aeId/sales-returns", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "sales_return.read");
    const o2c = requireO2cPort(persistence);
    const items = await o2c.listSalesReturns({ ctx });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, items }, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/sales-returns/:returnId", async (c) => {
    const aeId = c.req.param("aeId");
    const returnId = assertUuidParam(c.req.param("returnId"), "returnId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "sales_return.read");
    const o2c = requireO2cPort(persistence);
    const data = await o2c.getSalesReturn({ ctx, returnId });
    if (!data) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Sales return not found within authorized entity scope.", {
        resource_type: "sales_return",
      });
    }
    return c.json({ ok: true, data, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/sales-returns", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateSalesReturnPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/sales-returns`,
      aeId,
      label: "create sales return draft",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId, cmd.payload.site_id);
    assertPermission(ctx.actor.role_code, "sales_return.create");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.createSalesReturnDraft({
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

  app.patch("/api/v1/entities/:aeId/sales-returns/:returnId", async (c) => {
    const aeId = c.req.param("aeId");
    const returnId = assertUuidParam(c.req.param("returnId"), "returnId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: UpdateSalesReturnDraftPayloadSchema,
      method: "PATCH",
      path: `/api/v1/entities/${aeId}/sales-returns/${returnId}`,
      aeId,
      label: "update sales return draft",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "sales_return.create");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.updateSalesReturnDraft({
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

  app.post("/api/v1/entities/:aeId/sales-returns/:returnId/post", async (c) => {
    const aeId = c.req.param("aeId");
    const returnId = assertUuidParam(c.req.param("returnId"), "returnId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: PostSalesReturnPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/sales-returns/${returnId}/post`,
      aeId,
      label: "post sales return",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "sales_return.post");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.postSalesReturn({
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

  // ===========================================================================
  // 7. Cash Receipts (M28 / CON-08 Canonical: /cash-receipts)
  // ===========================================================================
  app.get("/api/v1/entities/:aeId/cash-receipts", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "cash_receipt.read");
    const o2c = requireO2cPort(persistence);
    const items = await o2c.listCashReceipts({ ctx });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, items }, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/cash-receipts/:receiptId", async (c) => {
    const aeId = c.req.param("aeId");
    const receiptId = assertUuidParam(c.req.param("receiptId"), "receiptId");
    const meta = buildMeta(c);
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "cash_receipt.read");
    const o2c = requireO2cPort(persistence);
    const data = await o2c.getCashReceipt({ ctx, receiptId });
    if (!data) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Cash receipt not found within authorized entity scope.", {
        resource_type: "cash_receipt",
      });
    }
    return c.json({ ok: true, data, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/cash-receipts", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: CreateCashReceiptDraftPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/cash-receipts`,
      aeId,
      label: "create cash receipt draft",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId, cmd.payload.site_id);
    assertPermission(ctx.actor.role_code, "cash_receipt.create");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.createCashReceiptDraft({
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

  app.patch("/api/v1/entities/:aeId/cash-receipts/:receiptId", async (c) => {
    const aeId = c.req.param("aeId");
    const receiptId = assertUuidParam(c.req.param("receiptId"), "receiptId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: UpdateCashReceiptDraftPayloadSchema,
      method: "PATCH",
      path: `/api/v1/entities/${aeId}/cash-receipts/${receiptId}`,
      aeId,
      label: "update cash receipt draft",
      requireIdempotencyKeyHeader,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "cash_receipt.create");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.updateCashReceiptDraft({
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

  app.post("/api/v1/entities/:aeId/cash-receipts/:receiptId/post", async (c) => {
    const aeId = c.req.param("aeId");
    const draftId = assertUuidParam(c.req.param("receiptId"), "receiptId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: PostCashReceiptPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/cash-receipts/${draftId}/post`,
      aeId,
      label: "post cash receipt",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "cash_receipt.post");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.postCashReceipt({
      ctx,
      draftId,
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

  // ===========================================================================
  // 8. Invoice Payment Allocations (M30: Atomic Partial / Multi-Invoice)
  // ===========================================================================
  app.get("/api/v1/entities/:aeId/allocations", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const cashReceiptId = c.req.query("cash_receipt_id");
    const salesInvoiceId = c.req.query("sales_invoice_id");
    if (cashReceiptId) assertUuidParam(cashReceiptId, "cash_receipt_id");
    if (salesInvoiceId) assertUuidParam(salesInvoiceId, "sales_invoice_id");
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "allocation.read");
    const o2c = requireO2cPort(persistence);
    const items = await o2c.listAllocations({
      ctx,
      ...(cashReceiptId ? { cashReceiptId } : {}),
      ...(salesInvoiceId ? { salesInvoiceId } : {}),
    });
    return c.json({ ok: true, data: { accounting_entity_id: aeId, items }, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/allocations", async (c) => {
    const aeId = c.req.param("aeId");
    const meta = buildMeta(c);
    const cmd = await parseCommandRequest({
      c,
      schema: ApplyAllocationsPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/allocations`,
      aeId,
      label: "apply receipt allocations",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const ctx = await authEntity(c, aeId);
    assertPermission(ctx.actor.role_code, "allocation.apply");
    const o2c = requireO2cPort(persistence);
    const result = await o2c.applyAllocations({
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
}
