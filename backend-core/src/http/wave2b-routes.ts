import type { Context, Hono } from "hono";
import type { z } from "zod";
import { assertNoSpoofedAttributionFields, type ServerClock } from "../contracts/attribution.js";
import {
  computeCanonicalRequestHash,
  verifyOptionalClientRequestHash,
} from "../contracts/canonical-hash.js";
import { MizanApiError, type ResponseMeta } from "../contracts/error-catalog.js";
import {
  CreateBatchPayloadSchema,
  CreateItemBarcodePayloadSchema,
  EvaluateAlertsPayloadSchema,
  FefoAllocatePreviewPayloadSchema,
  NotificationPreferencesPayloadSchema,
  UpdateBatchPayloadSchema,
} from "../contracts/wave2b-schemas.js";
import type { MizanPersistencePort } from "../db/persistence-port.js";
import type { MizanWave2bPersistencePort } from "../db/wave2b-port.js";
import { assertPermission, hasPermission } from "../security/permissions.js";
import {
  authenticateActivePrincipal,
  authenticateAndResolveContext,
  type MembershipStore,
  type TokenVerifier,
} from "../security/trusted-context.js";

/**
 * MIZAN ERP — Wave 2B-1 REST Routes:
 *  - Multi-Barcode & Packaging Unit Conversions (M18/M22)
 *  - Batch / Lot Tracking, Expiry Policies & FEFO Allocation Preview (M18/M23)
 *  - M51 Notification Preferences & Notification Feed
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

function requireWave2bPort(persistence: MizanPersistencePort): MizanWave2bPersistencePort {
  if (!persistence.wave2b) {
    throw new MizanApiError(
      "DEPENDENCY_UNAVAILABLE",
      "Wave 2B Barcodes, Batches & Notifications persistence port is not enabled on this runtime."
    );
  }
  return persistence.wave2b;
}

function parseStrictBody<T>(rawBody: unknown, schema: z.ZodType<T>, label: string): T {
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

export function registerWave2bRoutes(deps: {
  readonly app: Hono;
  readonly tokenVerifier: TokenVerifier;
  readonly membershipStore: MembershipStore;
  readonly persistence: MizanPersistencePort;
  readonly clock: ServerClock;
  readonly buildMeta: (c: Context) => ResponseMeta;
  readonly requireIdempotencyKeyHeader: (c: Context) => string;
}): void {
  const { app, tokenVerifier, membershipStore, persistence, clock, buildMeta, requireIdempotencyKeyHeader } = deps;

  // 1. Barcode Lookup (Scanner hardware / POS fast lane)
  app.get("/api/v1/entities/:aeId/items/by-barcode/:barcode", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const barcode = c.req.param("barcode");
    if (!barcode || !barcode.trim()) {
      throw new MizanApiError("VALIDATION_FAILED", "Barcode parameter must not be empty.");
    }
    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      tokenVerifier,
      membershipStore,
      accountingEntityId: aeId,
    });
    assertPermission(ctx.actor.role_code, "item.read");
    const port = requireWave2bPort(persistence);
    const result = await port.lookupBarcode({ ctx, barcode });
    if (!result) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", `Item barcode '${barcode}' not found.`);
    }
    return c.json({ ok: true, data: result, meta }, 200);
  });

  // 2. Register / Attach Barcode to Item
  app.post("/api/v1/entities/:aeId/items/:itemId/barcodes", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const itemId = assertUuidParam(c.req.param("itemId"), "itemId");
    const idempotencyKey = requireIdempotencyKeyHeader(c);
    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      tokenVerifier,
      membershipStore,
      accountingEntityId: aeId,
    });
    assertPermission(ctx.actor.role_code, "item.barcode.manage");
    const rawBody = await c.req.json().catch(() => ({}));
    const payload = parseStrictBody(rawBody, CreateItemBarcodePayloadSchema, "create barcode");
    const { requestHash } = computeCanonicalRequestHash({
      method: c.req.method,
      path: c.req.path,
      accountingEntityId: aeId,
      payload: rawBody,
    });
    verifyOptionalClientRequestHash(c.req.header("X-Request-Hash"), requestHash);

    const port = requireWave2bPort(persistence);
    const result = await port.createBarcode({
      ctx,
      itemId,
      idempotencyKey,
      requestHash,
      payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // 3. List Item Batches / Lots
  app.get("/api/v1/entities/:aeId/batches", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      tokenVerifier,
      membershipStore,
      accountingEntityId: aeId,
    });
    if (!hasPermission(ctx.actor.role_code, "warehouse.read") && !hasPermission(ctx.actor.role_code, "item.read")) {
      throw new MizanApiError("FORBIDDEN", "Permission 'warehouse.read' or 'item.read' required to inspect batches.", {
        required_permission: "warehouse.read",
      });
    }
    const itemId = c.req.query("item_id");
    if (itemId) assertUuidParam(itemId, "item_id");
    const warehouseId = c.req.query("warehouse_id");
    if (warehouseId) assertUuidParam(warehouseId, "warehouse_id");
    const status = c.req.query("status");

    const port = requireWave2bPort(persistence);
    const listParams: {
      readonly ctx: typeof ctx;
      readonly itemId?: string;
      readonly warehouseId?: string;
      readonly status?: string;
    } = {
      ctx,
      ...(itemId ? { itemId } : {}),
      ...(warehouseId ? { warehouseId } : {}),
      ...(status ? { status } : {}),
    };
    const batches = await port.listBatches(listParams);
    return c.json({ ok: true, data: batches, meta }, 200);
  });

  // 4. Create Batch / Lot
  app.post("/api/v1/entities/:aeId/batches", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const idempotencyKey = requireIdempotencyKeyHeader(c);
    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      tokenVerifier,
      membershipStore,
      accountingEntityId: aeId,
    });
    if (!hasPermission(ctx.actor.role_code, "stock_adjustment.create") && !hasPermission(ctx.actor.role_code, "warehouse.location.manage")) {
      throw new MizanApiError("FORBIDDEN", "Permission 'stock_adjustment.create' or 'warehouse.location.manage' required to create batches.", {
        required_permission: "stock_adjustment.create",
      });
    }
    const rawBody = await c.req.json().catch(() => ({}));
    const payload = parseStrictBody(rawBody, CreateBatchPayloadSchema, "create batch");
    const { requestHash } = computeCanonicalRequestHash({
      method: c.req.method,
      path: c.req.path,
      accountingEntityId: aeId,
      payload: rawBody,
    });
    verifyOptionalClientRequestHash(c.req.header("X-Request-Hash"), requestHash);

    const port = requireWave2bPort(persistence);
    const result = await port.createBatch({
      ctx,
      idempotencyKey,
      requestHash,
      payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // 5. Update Batch Status / Expiry / Quantity
  app.patch("/api/v1/entities/:aeId/batches/:batchId", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const batchId = assertUuidParam(c.req.param("batchId"), "batchId");
    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      tokenVerifier,
      membershipStore,
      accountingEntityId: aeId,
    });
    if (!hasPermission(ctx.actor.role_code, "stock_adjustment.create") && !hasPermission(ctx.actor.role_code, "warehouse.location.manage")) {
      throw new MizanApiError("FORBIDDEN", "Permission 'stock_adjustment.create' or 'warehouse.location.manage' required to update batches.", {
        required_permission: "stock_adjustment.create",
      });
    }
    const rawBody = await c.req.json().catch(() => ({}));
    const payload = parseStrictBody(rawBody, UpdateBatchPayloadSchema, "update batch");

    const port = requireWave2bPort(persistence);
    const result = await port.updateBatch({
      ctx,
      batchId,
      payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(result.body, result.statusCode);
  });

  // 6. FEFO Allocation Preview (Pre-dispatch simulation)
  app.post("/api/v1/entities/:aeId/batches/fefo-allocate-preview", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      tokenVerifier,
      membershipStore,
      accountingEntityId: aeId,
    });
    assertPermission(ctx.actor.role_code, "item.read");
    const rawBody = await c.req.json().catch(() => ({}));
    const payload = parseStrictBody(rawBody, FefoAllocatePreviewPayloadSchema, "fefo allocate preview");

    const port = requireWave2bPort(persistence);
    const result = await port.fefoAllocatePreview({
      ctx,
      payload,
    });
    return c.json({ ok: true, data: result, meta }, 200);
  });

  // 7. Get Caller Notification Preferences (Global or Entity-Scoped)
  app.get("/api/v1/me/notification-preferences", async (c) => {
    const meta = buildMeta(c);
    const accountingEntityId = c.req.query("accounting_entity_id");
    let principalId: string;
    if (accountingEntityId) {
      assertUuidParam(accountingEntityId, "accounting_entity_id");
      const ctx = await authenticateAndResolveContext({
        authorizationHeader: c.req.header("Authorization"),
        tokenVerifier,
        membershipStore,
        accountingEntityId,
      });
      principalId = ctx.actor.user_id;
    } else {
      const principal = await authenticateActivePrincipal({
        authorizationHeader: c.req.header("Authorization"),
        tokenVerifier,
        membershipStore,
      });
      principalId = principal.principalId;
    }
    const port = requireWave2bPort(persistence);
    const data = await port.getNotificationPreferences(principalId, accountingEntityId ?? null);
    return c.json({ ok: true, data, meta }, 200);
  });

  // 8. Update Caller Notification Preferences (Global or Entity-Scoped)
  app.put("/api/v1/me/notification-preferences", async (c) => {
    const meta = buildMeta(c);
    const rawBody = await c.req.json().catch(() => ({}));
    const payload = parseStrictBody(rawBody, NotificationPreferencesPayloadSchema, "notification preferences");

    let principalId: string;
    if (payload.accounting_entity_id) {
      const ctx = await authenticateAndResolveContext({
        authorizationHeader: c.req.header("Authorization"),
        tokenVerifier,
        membershipStore,
        accountingEntityId: payload.accounting_entity_id,
      });
      principalId = ctx.actor.user_id;
    } else {
      const principal = await authenticateActivePrincipal({
        authorizationHeader: c.req.header("Authorization"),
        tokenVerifier,
        membershipStore,
      });
      principalId = principal.principalId;
    }

    const port = requireWave2bPort(persistence);
    const data = await port.updateNotificationPreferences({
      principalId,
      payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json({ ok: true, data, meta }, 200);
  });

  // 9. List Caller Notifications
  app.get("/api/v1/me/notifications", async (c) => {
    const meta = buildMeta(c);
    const accountingEntityId = c.req.query("accounting_entity_id");
    let principalId: string;
    if (accountingEntityId) {
      assertUuidParam(accountingEntityId, "accounting_entity_id");
      const ctx = await authenticateAndResolveContext({
        authorizationHeader: c.req.header("Authorization"),
        tokenVerifier,
        membershipStore,
        accountingEntityId,
      });
      principalId = ctx.actor.user_id;
    } else {
      const principal = await authenticateActivePrincipal({
        authorizationHeader: c.req.header("Authorization"),
        tokenVerifier,
        membershipStore,
      });
      principalId = principal.principalId;
    }
    const status = c.req.query("status");
    const limitRaw = c.req.query("limit");
    const limit = limitRaw ? Math.min(Math.max(1, parseInt(limitRaw, 10) || 50), 200) : 50;

    const port = requireWave2bPort(persistence);
    const listParams: {
      readonly principalId: string;
      readonly accountingEntityId?: string;
      readonly status?: string;
      readonly limit?: number;
    } = {
      principalId,
      limit,
      ...(accountingEntityId ? { accountingEntityId } : {}),
      ...(status ? { status } : {}),
    };
    const data = await port.listNotifications(listParams);
    return c.json({ ok: true, data, meta }, 200);
  });

  // 10. Mark Notification as Read
  app.post("/api/v1/me/notifications/:notificationId/read", async (c) => {
    const meta = buildMeta(c);
    const notificationId = assertUuidParam(c.req.param("notificationId"), "notificationId");
    const principal = await authenticateActivePrincipal({
      authorizationHeader: c.req.header("Authorization"),
      tokenVerifier,
      membershipStore,
    });

    const port = requireWave2bPort(persistence);
    const data = await port.markNotificationRead({
      principalId: principal.principalId,
      notificationId,
      nowUtcIso: clock.nowUtcIso(),
    });
    return c.json({ ok: true, data, meta }, 200);
  });

  // 11. Dismiss Notification
  app.post("/api/v1/me/notifications/:notificationId/dismiss", async (c) => {
    const meta = buildMeta(c);
    const notificationId = assertUuidParam(c.req.param("notificationId"), "notificationId");
    const principal = await authenticateActivePrincipal({
      authorizationHeader: c.req.header("Authorization"),
      tokenVerifier,
      membershipStore,
    });

    const port = requireWave2bPort(persistence);
    const data = await port.dismissNotification({
      principalId: principal.principalId,
      notificationId,
      nowUtcIso: clock.nowUtcIso(),
    });
    return c.json({ ok: true, data, meta }, 200);
  });

  // 12. Mark All Notifications as Read
  app.post("/api/v1/me/notifications/read-all", async (c) => {
    const meta = buildMeta(c);
    const principal = await authenticateActivePrincipal({
      authorizationHeader: c.req.header("Authorization"),
      tokenVerifier,
      membershipStore,
    });

    const port = requireWave2bPort(persistence);
    const data = await port.markAllNotificationsRead({
      principalId: principal.principalId,
      nowUtcIso: clock.nowUtcIso(),
    });
    return c.json({ ok: true, data, meta }, 200);
  });

  // 13. Evaluate Alerts & Generate Notifications (Entity Scoped)
  app.post("/api/v1/entities/:aeId/notifications/evaluate-alerts", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      tokenVerifier,
      membershipStore,
      accountingEntityId: aeId,
    });
    assertPermission(ctx.actor.role_code, "entity.read");
    const rawBody = await c.req.json().catch(() => ({}));
    const payload = parseStrictBody(rawBody, EvaluateAlertsPayloadSchema, "evaluate alerts");

    const port = requireWave2bPort(persistence);
    const data = await port.evaluateAlerts({
      ctx,
      payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json({ ok: true, data, meta }, 200);
  });
}
