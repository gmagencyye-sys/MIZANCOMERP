import { randomUUID } from "node:crypto";
import { assertIdempotencyHashMatches, REQUEST_HASH_VERSION } from "../contracts/canonical-hash.js";
import { MizanApiError, type ResponseMeta } from "../contracts/error-catalog.js";
import {
  CANONICAL_NOTIFICATION_CATEGORIES,
  type BarcodeLookupOutput,
  type BatchStatus,
  type CreateBatchPayload,
  type CreateItemBarcodePayload,
  type EvaluateAlertsOutput,
  type EvaluateAlertsPayload,
  type ExpiryPolicy,
  type FefoAllocatePreviewOutput,
  type FefoAllocatePreviewPayload,
  type ItemBarcodeOutput,
  type ItemBatchOutput,
  type NotificationCategory,
  type NotificationOutput,
  type NotificationPreferencesOutput,
  type NotificationPreferencesPayload,
  type UpdateBatchPayload,
} from "../contracts/wave2b-schemas.js";
import { projectSensitiveFields } from "../security/permissions.js";
import type { TrustedRequestContext } from "../security/trusted-context.js";
import type { BackendCoreRepository, CommandExecutionResult } from "./persistence-port.js";
import { assertIdempotencyActorMatches, extractActorPrincipalIdFromBody } from "./persistence-port.js";

/**
 * MIZAN ERP — Wave 2B-1.1 Persistence Port:
 *  - Barcodes & Packaging
 *  - Batches, Provenance, Expiry & FEFO Allocation Preview
 *  - M51 Notification Preferences (Global & Per-Entity) & Notifications Feed
 */

export function defaultCanonicalCategoriesMap(): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const cat of CANONICAL_NOTIFICATION_CATEGORIES) {
    map[cat] = true;
  }
  return map;
}

export function defaultCanonicalChannelsMap(): Record<string, boolean> {
  return {
    in_app: true,
    email: false,
    sms: false,
    browser_push: false,
  };
}

export interface MizanWave2bPersistencePort {
  lookupBarcode(params: {
    readonly ctx: TrustedRequestContext;
    readonly barcode: string;
  }): Promise<BarcodeLookupOutput | null>;

  createBarcode(params: {
    readonly ctx: TrustedRequestContext;
    readonly itemId: string;
    readonly idempotencyKey: string;
    readonly requestHash: string;
    readonly payload: CreateItemBarcodePayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;

  listBatches(params: {
    readonly ctx: TrustedRequestContext;
    readonly itemId?: string;
    readonly warehouseId?: string;
    readonly status?: string;
  }): Promise<readonly ItemBatchOutput[]>;

  createBatch(params: {
    readonly ctx: TrustedRequestContext;
    readonly idempotencyKey: string;
    readonly requestHash: string;
    readonly payload: CreateBatchPayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;

  updateBatch(params: {
    readonly ctx: TrustedRequestContext;
    readonly batchId: string;
    readonly payload: UpdateBatchPayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;

  fefoAllocatePreview(params: {
    readonly ctx: TrustedRequestContext;
    readonly payload: FefoAllocatePreviewPayload;
  }): Promise<FefoAllocatePreviewOutput>;

  getNotificationPreferences(
    principalId: string,
    accountingEntityId?: string | null
  ): Promise<NotificationPreferencesOutput>;

  updateNotificationPreferences(params: {
    readonly principalId: string;
    readonly payload: NotificationPreferencesPayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<NotificationPreferencesOutput>;

  listNotifications(params: {
    readonly principalId: string;
    readonly accountingEntityId?: string;
    readonly status?: string;
    readonly limit?: number;
  }): Promise<readonly NotificationOutput[]>;

  markNotificationRead(params: {
    readonly principalId: string;
    readonly notificationId: string;
    readonly nowUtcIso: string;
  }): Promise<NotificationOutput>;

  dismissNotification(params: {
    readonly principalId: string;
    readonly notificationId: string;
    readonly nowUtcIso: string;
  }): Promise<NotificationOutput>;

  markAllNotificationsRead(params: {
    readonly principalId: string;
    readonly nowUtcIso: string;
  }): Promise<{ readonly updated_count: number }>;

  evaluateAlerts(params: {
    readonly ctx: TrustedRequestContext;
    readonly payload: EvaluateAlertsPayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<EvaluateAlertsOutput>;
}

export interface StoredBarcodeRecord {
  readonly id: string;
  readonly accountingEntityId: string;
  readonly itemId: string;
  readonly barcode: string;
  readonly barcodeFormat: string;
  readonly isPrimary: boolean;
  readonly packageName: string | null;
  readonly uomId: string | null;
  readonly conversionNumerator: string;
  readonly conversionDenominator: string;
  readonly unitPriceMinor: string | null;
  readonly unitCostMinor: string | null;
  readonly isActive: boolean;
  readonly createdAtUtc: string;
}

export interface StoredBatchRecord {
  readonly id: string;
  readonly accountingEntityId: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly lotNumber: string;
  status: BatchStatus;
  quantityOnHandScaled: bigint;
  reservedQuantityScaled: bigint;
  readonly unitScale: number;
  productionDate: string | null;
  readonly receivedDate: string;
  expiryDate: string | null;
  supplierPartyId: string | null;
  sourceDocumentType: string | null;
  sourceDocumentId: string | null;
  readonly createdAtUtc: string;
  updatedAtUtc: string;
}

function toBatchOutput(b: StoredBatchRecord): ItemBatchOutput {
  return {
    id: b.id,
    accounting_entity_id: b.accountingEntityId,
    item_id: b.itemId,
    warehouse_id: b.warehouseId,
    lot_number: b.lotNumber,
    status: b.status,
    quantity_on_hand_scaled: b.quantityOnHandScaled.toString(),
    reserved_quantity_scaled: b.reservedQuantityScaled.toString(),
    unit_scale: b.unitScale,
    production_date: b.productionDate,
    received_date: b.receivedDate,
    expiry_date: b.expiryDate,
    supplier_party_id: b.supplierPartyId,
    source_document_type: b.sourceDocumentType,
    source_document_id: b.sourceDocumentId,
    created_at_utc: b.createdAtUtc,
    updated_at_utc: b.updatedAtUtc,
  };
}

function parseIsoDateUtcDay(iso: string): number {
  const parts = iso.split("-");
  const y = Number.parseInt(parts[0] ?? "1970", 10);
  const m = Number.parseInt(parts[1] ?? "1", 10);
  const d = Number.parseInt(parts[2] ?? "1", 10);
  return Math.trunc(Date.UTC(y, m - 1, d) / 86_400_000);
}

export function createInMemoryWave2bPersistencePort(coreRepo: BackendCoreRepository): MizanWave2bPersistencePort {
  const barcodesMap = new Map<string, StoredBarcodeRecord>();
  const barcodesByAeAndCode = new Map<string, string>();
  const batchesMap = new Map<string, StoredBatchRecord>();
  const batchesByUniqueLot = new Map<string, string>();
  const prefsMap = new Map<string, NotificationPreferencesOutput>(); // `${principalId}|${aeId ?? "GLOBAL"}`
  const notifsMap = new Map<string, NotificationOutput>();
  const notifDedupe = new Set<string>();

  return {
    async lookupBarcode({ ctx, barcode }) {
      const aeId = ctx.entity.accounting_entity_id;
      const bcId = barcodesByAeAndCode.get(`${aeId}|${barcode}`);
      if (!bcId) return null;
      const bc = barcodesMap.get(bcId);
      if (!bc || !bc.isActive) return null;

      const projectedBc = projectSensitiveFields(ctx.actor.role_code, {
        id: bc.id,
        accounting_entity_id: bc.accountingEntityId,
        item_id: bc.itemId,
        barcode: bc.barcode,
        barcode_format: bc.barcodeFormat,
        is_primary: bc.isPrimary,
        package_name: bc.packageName,
        uom_id: bc.uomId,
        conversion_numerator: bc.conversionNumerator,
        conversion_denominator: bc.conversionDenominator,
        unit_price_minor: bc.unitPriceMinor,
        unit_cost_minor: bc.unitCostMinor,
        is_active: bc.isActive,
        created_at_utc: bc.createdAtUtc,
      }) as unknown as ItemBarcodeOutput;

      return {
        barcode: projectedBc,
        item: {
          id: bc.itemId,
          accounting_entity_id: aeId,
          sku: "ITEM-SKU",
          name: "Item Name",
          uom_id: bc.uomId ?? randomUUID(),
          valuation_method: "fifo",
          track_batches: true,
          track_expiry: true,
          expiry_policy: "WARN",
          min_stock_scaled: "0",
          is_active: true,
        },
      };
    },

    async createBarcode({ ctx, itemId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      const idemComposite = `${aeId}|${idempotencyKey}`;
      const existingIdem = coreRepo.idempotencyRecords.get(idemComposite);
      if (existingIdem) {
        assertIdempotencyActorMatches(
          existingIdem.actorPrincipalId ?? extractActorPrincipalIdFromBody(existingIdem.responseBody),
          ctx.actor.user_id
        );
        assertIdempotencyHashMatches({
          storedHash: existingIdem.requestHash,
          incomingHash: requestHash,
          requestHashVersion: existingIdem.requestHashVersion,
        });
        return { statusCode: 200, body: existingIdem.responseBody };
      }

      const compositeKey = `${aeId}|${payload.barcode}`;
      if (barcodesByAeAndCode.has(compositeKey)) {
        throw new MizanApiError("CONFLICT", `Barcode '${payload.barcode}' already exists for this accounting entity.`, {
          conflict_reason: "DUPLICATE_BARCODE",
        });
      }

      const id = randomUUID();
      const rec: StoredBarcodeRecord = {
        id,
        accountingEntityId: aeId,
        itemId,
        barcode: payload.barcode,
        barcodeFormat: payload.barcode_format,
        isPrimary: payload.is_primary,
        packageName: payload.package_name ?? null,
        uomId: payload.uom_id ?? null,
        conversionNumerator: String(payload.conversion_numerator),
        conversionDenominator: String(payload.conversion_denominator),
        unitPriceMinor: payload.unit_price_minor ?? null,
        unitCostMinor: payload.unit_cost_minor ?? null,
        isActive: payload.is_active,
        createdAtUtc: nowUtcIso,
      };

      barcodesMap.set(id, rec);
      barcodesByAeAndCode.set(compositeKey, id);

      const outputBarcode: ItemBarcodeOutput = {
        id,
        accounting_entity_id: aeId,
        item_id: itemId,
        barcode: payload.barcode,
        barcode_format: payload.barcode_format,
        is_primary: payload.is_primary,
        package_name: payload.package_name ?? null,
        uom_id: payload.uom_id ?? null,
        conversion_numerator: String(payload.conversion_numerator),
        conversion_denominator: String(payload.conversion_denominator),
        unit_price_minor: payload.unit_price_minor ?? null,
        unit_cost_minor: payload.unit_cost_minor ?? null,
        is_active: payload.is_active,
        created_at_utc: nowUtcIso,
      };

      const projectedData = projectSensitiveFields(ctx.actor.role_code, outputBarcode as unknown as Record<string, unknown>);
      const responseBody = {
        ok: true,
        resource_id: id,
        data: projectedData,
        meta,
      };

      coreRepo.idempotencyRecords.set(idemComposite, {
        accountingEntityId: aeId,
        key: idempotencyKey,
        requestHash,
        requestHashVersion: REQUEST_HASH_VERSION,
        resourceId: id,
        actorPrincipalId: ctx.actor.user_id,
        responseBody,
      });

      return { statusCode: 201, body: responseBody };
    },

    async listBatches({ ctx, itemId, warehouseId, status }) {
      const aeId = ctx.entity.accounting_entity_id;
      const results: ItemBatchOutput[] = [];
      for (const b of batchesMap.values()) {
        if (b.accountingEntityId !== aeId) continue;
        if (itemId && b.itemId !== itemId) continue;
        if (warehouseId && b.warehouseId !== warehouseId) continue;
        if (status && b.status !== status) continue;
        results.push(toBatchOutput(b));
      }
      return results;
    },

    async createBatch({ ctx, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      const idemComposite = `${aeId}|${idempotencyKey}`;
      const existingIdem = coreRepo.idempotencyRecords.get(idemComposite);
      if (existingIdem) {
        assertIdempotencyActorMatches(
          existingIdem.actorPrincipalId ?? extractActorPrincipalIdFromBody(existingIdem.responseBody),
          ctx.actor.user_id
        );
        assertIdempotencyHashMatches({
          storedHash: existingIdem.requestHash,
          incomingHash: requestHash,
          requestHashVersion: existingIdem.requestHashVersion,
        });
        return { statusCode: 200, body: existingIdem.responseBody };
      }

      const compositeKey = `${aeId}|${payload.item_id}|${payload.warehouse_id}|${payload.lot_number}`;
      if (batchesByUniqueLot.has(compositeKey)) {
        throw new MizanApiError(
          "CONFLICT",
          `Batch with lot number '${payload.lot_number}' already exists in this warehouse.`,
          { conflict_reason: "DUPLICATE_LOT_NUMBER" }
        );
      }

      if (payload.production_date && payload.expiry_date && payload.expiry_date < payload.production_date) {
        throw new MizanApiError("VALIDATION_FAILED", "expiry_date must be greater than or equal to production_date.");
      }

      const id = randomUUID();
      const rec: StoredBatchRecord = {
        id,
        accountingEntityId: aeId,
        itemId: payload.item_id,
        warehouseId: payload.warehouse_id,
        lotNumber: payload.lot_number,
        status: payload.status,
        quantityOnHandScaled: BigInt(payload.quantity_on_hand_scaled),
        reservedQuantityScaled: BigInt(payload.reserved_quantity_scaled),
        unitScale: payload.unit_scale,
        productionDate: payload.production_date ?? null,
        receivedDate: payload.received_date,
        expiryDate: payload.expiry_date ?? null,
        supplierPartyId: payload.supplier_party_id ?? null,
        sourceDocumentType: payload.source_document_type ?? null,
        sourceDocumentId: payload.source_document_id ?? null,
        createdAtUtc: nowUtcIso,
        updatedAtUtc: nowUtcIso,
      };

      batchesMap.set(id, rec);
      batchesByUniqueLot.set(compositeKey, id);

      const responseBody = {
        ok: true,
        resource_id: id,
        data: toBatchOutput(rec),
        meta,
      };

      coreRepo.idempotencyRecords.set(idemComposite, {
        accountingEntityId: aeId,
        key: idempotencyKey,
        requestHash,
        requestHashVersion: REQUEST_HASH_VERSION,
        resourceId: id,
        actorPrincipalId: ctx.actor.user_id,
        responseBody,
      });

      return { statusCode: 201, body: responseBody };
    },

    async updateBatch({ ctx, batchId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      const batch = batchesMap.get(batchId);
      if (!batch || batch.accountingEntityId !== aeId) {
        throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Item batch not found.");
      }

      const nextProduction = payload.production_date !== undefined ? payload.production_date : batch.productionDate;
      const nextExpiry = payload.expiry_date !== undefined ? payload.expiry_date : batch.expiryDate;
      if (nextProduction && nextExpiry && nextExpiry < nextProduction) {
        throw new MizanApiError("VALIDATION_FAILED", "expiry_date must be greater than or equal to production_date.");
      }

      if (payload.status !== undefined) batch.status = payload.status;
      if (payload.production_date !== undefined) batch.productionDate = payload.production_date;
      if (payload.expiry_date !== undefined) batch.expiryDate = payload.expiry_date;
      if (payload.quantity_on_hand_scaled !== undefined) batch.quantityOnHandScaled = BigInt(payload.quantity_on_hand_scaled);
      if (payload.reserved_quantity_scaled !== undefined) batch.reservedQuantityScaled = BigInt(payload.reserved_quantity_scaled);
      if (payload.supplier_party_id !== undefined) batch.supplierPartyId = payload.supplier_party_id;
      if (payload.source_document_type !== undefined) batch.sourceDocumentType = payload.source_document_type;
      if (payload.source_document_id !== undefined) batch.sourceDocumentId = payload.source_document_id;
      batch.updatedAtUtc = nowUtcIso;

      return {
        statusCode: 200,
        body: {
          ok: true,
          data: toBatchOutput(batch),
          meta,
        },
      };
    },

    async fefoAllocatePreview({ ctx, payload }) {
      const aeId = ctx.entity.accounting_entity_id;
      const asOf = payload.as_of_date ?? new Date().toISOString().slice(0, 10);
      const reqQty = BigInt(payload.requested_quantity_scaled);

      const candidateBatches = Array.from(batchesMap.values()).filter(
        (b) =>
          b.accountingEntityId === aeId &&
          b.itemId === payload.item_id &&
          (!payload.warehouse_id || b.warehouseId === payload.warehouse_id) &&
          b.status !== "QUARANTINED" &&
          b.status !== "DEPLETED" &&
          b.quantityOnHandScaled > b.reservedQuantityScaled
      );

      // Sort FEFO: earliest expiry_date ASC NULLS LAST, received_date ASC, id ASC
      candidateBatches.sort((a, b) => {
        if (a.expiryDate && b.expiryDate) {
          if (a.expiryDate !== b.expiryDate) return a.expiryDate.localeCompare(b.expiryDate);
        } else if (a.expiryDate && !b.expiryDate) return -1;
        else if (!a.expiryDate && b.expiryDate) return 1;

        if (a.receivedDate !== b.receivedDate) return a.receivedDate.localeCompare(b.receivedDate);
        return a.id.localeCompare(b.id);
      });

      let remaining = reqQty;
      let totalAllocated = 0n;
      let hasExpired = false;
      let hasNearExpiry = false;
      const allocations: FefoAllocatePreviewOutput["allocations"] = [];

      for (const b of candidateBatches) {
        if (remaining <= 0n) break;
        const available = b.quantityOnHandScaled - b.reservedQuantityScaled;
        if (available <= 0n) continue;

        const isExpired = b.status === "EXPIRED" || Boolean(b.expiryDate && b.expiryDate < asOf);
        let isNearExpiry = false;
        if (!isExpired && b.expiryDate && b.expiryDate >= asOf) {
          const diffDays = parseIsoDateUtcDay(b.expiryDate) - parseIsoDateUtcDay(asOf);
          if (diffDays <= 30) {
            isNearExpiry = true;
          }
        }
        if (isExpired) hasExpired = true;
        if (isNearExpiry) hasNearExpiry = true;

        const alloc = available >= remaining ? remaining : available;
        remaining -= alloc;
        totalAllocated += alloc;

        let warning: string | null = null;
        if (isExpired) {
          warning = `Batch ${b.lotNumber} expired on ${b.expiryDate ?? asOf}`;
        } else if (isNearExpiry) {
          warning = `Batch ${b.lotNumber} is near expiry (expires on ${b.expiryDate})`;
        }

        allocations.push({
          batch_id: b.id,
          lot_number: b.lotNumber,
          warehouse_id: b.warehouseId,
          expiry_date: b.expiryDate,
          status: b.status,
          available_quantity_scaled: available.toString(),
          allocated_quantity_scaled: alloc.toString(),
          is_expired: isExpired,
          is_expiring_soon: isNearExpiry,
          warning,
        });
      }

      const expiryPolicy = (coreRepo.itemExpiryPolicies?.get(payload.item_id) ?? "WARN") as ExpiryPolicy;
      const blocked = expiryPolicy === "BLOCK" && hasExpired;

      return {
        item_id: payload.item_id,
        requested_quantity_scaled: reqQty.toString(),
        allocated_quantity_scaled: totalAllocated.toString(),
        remaining_unallocated_scaled: remaining.toString(),
        allocations,
        expiry_policy: expiryPolicy,
        has_expired_batches: hasExpired,
        has_near_expiry_batches: hasNearExpiry,
        blocked,
        message: blocked
          ? "Allocation blocked by expiry policy: expired batches cannot be issued."
          : hasExpired
          ? `Allocation includes expired batches per ${expiryPolicy} policy.`
          : hasNearExpiry
          ? `Allocation includes batches near expiry per ${expiryPolicy} policy.`
          : "FEFO allocation preview computed successfully.",
      };
    },

    async getNotificationPreferences(principalId, accountingEntityId = null) {
      const targetAeId = accountingEntityId ?? null;
      const key = `${principalId}|${targetAeId ?? "GLOBAL"}`;
      const existing = prefsMap.get(key);
      if (existing) return existing;
      const globalFallback = targetAeId ? prefsMap.get(`${principalId}|GLOBAL`) : undefined;
      const def: NotificationPreferencesOutput = globalFallback
        ? {
            ...globalFallback,
            accounting_entity_id: targetAeId,
            categories: { ...globalFallback.categories, SECURITY_ALERT: true },
            channels: { ...globalFallback.channels, in_app: true },
          }
        : {
            principal_id: principalId,
            accounting_entity_id: targetAeId,
            global_enabled: true,
            expiry_alerts_enabled: true,
            expiry_lead_days: 30,
            lead_days: [30, 15, 7, 1],
            reminder_time_local: "09:00",
            timezone: "UTC",
            quiet_hours_start: null,
            quiet_hours_end: null,
            categories: defaultCanonicalCategoriesMap(),
            channels: defaultCanonicalChannelsMap(),
            updated_at_utc: new Date().toISOString(),
          };
      prefsMap.set(key, def);
      return def;
    },

    async updateNotificationPreferences({ principalId, payload, nowUtcIso }) {
      const targetAeId = payload.accounting_entity_id ?? null;
      const key = `${principalId}|${targetAeId ?? "GLOBAL"}`;
      const current = await this.getNotificationPreferences(principalId, targetAeId);
      const nextLeadDays = payload.lead_days ?? current.lead_days;
      const nextExpiryLeadDays =
        payload.expiry_lead_days ??
        (payload.lead_days && payload.lead_days.length > 0 ? payload.lead_days[0]! : current.expiry_lead_days);

      const updated: NotificationPreferencesOutput = {
        principal_id: principalId,
        accounting_entity_id: targetAeId,
        global_enabled: payload.global_enabled ?? current.global_enabled,
        expiry_alerts_enabled: payload.expiry_alerts_enabled ?? current.expiry_alerts_enabled,
        expiry_lead_days: nextExpiryLeadDays,
        lead_days: nextLeadDays,
        reminder_time_local: payload.reminder_time_local ?? current.reminder_time_local,
        timezone: payload.timezone ?? current.timezone,
        quiet_hours_start: payload.quiet_hours_start !== undefined ? payload.quiet_hours_start : current.quiet_hours_start,
        quiet_hours_end: payload.quiet_hours_end !== undefined ? payload.quiet_hours_end : current.quiet_hours_end,
        categories: { ...current.categories, ...(payload.categories ?? {}), SECURITY_ALERT: true },
        channels: { ...current.channels, ...(payload.channels ?? {}), in_app: true },
        updated_at_utc: nowUtcIso,
      };
      prefsMap.set(key, updated);
      return updated;
    },

    async listNotifications({ principalId, accountingEntityId, status, limit }) {
      const results: NotificationOutput[] = [];
      const max = limit ?? 50;
      for (const n of notifsMap.values()) {
        if (n.principal_id !== principalId) continue;
        if (accountingEntityId && n.accounting_entity_id !== accountingEntityId) continue;
        if (status && n.status !== status) continue;
        results.push(n);
        if (results.length >= max) break;
      }
      return results;
    },

    async markNotificationRead({ principalId, notificationId, nowUtcIso }) {
      const notif = notifsMap.get(notificationId);
      if (!notif || notif.principal_id !== principalId) {
        throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Notification not found.");
      }
      const updated: NotificationOutput = {
        ...notif,
        status: "read",
        read_at_utc: nowUtcIso,
      };
      notifsMap.set(notificationId, updated);
      return updated;
    },

    async dismissNotification({ principalId, notificationId, nowUtcIso }) {
      const notif = notifsMap.get(notificationId);
      if (!notif || notif.principal_id !== principalId) {
        throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Notification not found.");
      }
      const updated: NotificationOutput = {
        ...notif,
        status: "dismissed",
        dismissed_at_utc: nowUtcIso,
      };
      notifsMap.set(notificationId, updated);
      return updated;
    },

    async markAllNotificationsRead({ principalId, nowUtcIso }) {
      let updatedCount = 0;
      for (const [id, notif] of notifsMap.entries()) {
        if (notif.principal_id === principalId && notif.status === "unread") {
          notifsMap.set(id, { ...notif, status: "read", read_at_utc: nowUtcIso });
          updatedCount++;
        }
      }
      return { updated_count: updatedCount };
    },

    async evaluateAlerts({ ctx, payload, nowUtcIso }) {
      const aeId = ctx.entity.accounting_entity_id;
      const principalId = ctx.actor.user_id;
      const asOf = payload.as_of_date ?? nowUtcIso.slice(0, 10);
      const entityPrefs = prefsMap.get(`${principalId}|${aeId}`);
      const globalPrefs = prefsMap.get(`${principalId}|GLOBAL`);
      const effectivePrefs = entityPrefs ?? globalPrefs ?? (await this.getNotificationPreferences(principalId, null));
      const effectiveElectiveEnabled =
        effectivePrefs.global_enabled && (globalPrefs ? globalPrefs.global_enabled : true);
      const leadDays = Math.max(1, Math.min(3650, effectivePrefs.expiry_lead_days || 30));
      const asOfDay = parseIsoDateUtcDay(asOf);
      const generatedAlerts: NotificationOutput[] = [];

      if (effectiveElectiveEnabled && effectivePrefs.expiry_alerts_enabled) {
        for (const b of batchesMap.values()) {
          if (b.accountingEntityId !== aeId || !b.expiryDate) continue;
          if (b.status === "QUARANTINED" || b.status === "DEPLETED") continue;
          const isExpired = b.status === "EXPIRED" || b.expiryDate < asOf;
          const diffDays = parseIsoDateUtcDay(b.expiryDate) - asOfDay;
          if (!isExpired && diffDays > leadDays) continue;
          const category: NotificationCategory = isExpired ? "BATCH_EXPIRED" : "BATCH_EXPIRING";
          if (effectivePrefs.categories[category] === false) continue;

          const dedupeKey = `batch_${b.id}_${b.expiryDate}_${category}`;
          const dedupeComposite = `${principalId}|${dedupeKey}`;
          if (!notifDedupe.has(dedupeComposite)) {
            notifDedupe.add(dedupeComposite);
            const notifId = randomUUID();
            const notif: NotificationOutput = {
              id: notifId,
              principal_id: principalId,
              accounting_entity_id: aeId,
              category,
              severity: isExpired ? "CRITICAL" : "WARNING",
              title: isExpired ? `Expired Batch: Lot ${b.lotNumber}` : `Expiring Batch: Lot ${b.lotNumber}`,
              body: `Batch lot ${b.lotNumber} (${b.quantityOnHandScaled} units) expires on ${b.expiryDate}.`,
              dedupe_key: dedupeKey,
              status: "unread",
              read_at_utc: null,
              dismissed_at_utc: null,
              metadata: { batch_id: b.id, lot_number: b.lotNumber, expiry_date: b.expiryDate },
              created_at_utc: nowUtcIso,
            };
            notifsMap.set(notifId, notif);
            generatedAlerts.push(notif);
          }
        }
      }

      // Mandatory SECURITY_ALERT evaluation — NEVER bypassed by global_enabled === false
      for (const sec of coreRepo.securityAuditEvents ?? []) {
        if (sec.accountingEntityId !== aeId) continue;
        const dedupeKey = `security_alert_${sec.id}`;
        const dedupeComposite = `${principalId}|${dedupeKey}`;
        if (!notifDedupe.has(dedupeComposite)) {
          notifDedupe.add(dedupeComposite);
          const notifId = randomUUID();
          const notif: NotificationOutput = {
            id: notifId,
            principal_id: principalId,
            accounting_entity_id: aeId,
            category: "SECURITY_ALERT",
            severity: "CRITICAL",
            title: `Security Alert: ${sec.action}`,
            body: sec.summary,
            dedupe_key: dedupeKey,
            status: "unread",
            read_at_utc: null,
            dismissed_at_utc: null,
            metadata: { audit_log_id: sec.id, action: sec.action },
            created_at_utc: nowUtcIso,
          };
          notifsMap.set(notifId, notif);
          generatedAlerts.push(notif);
        }
      }

      return {
        accounting_entity_id: aeId,
        evaluated_at_utc: nowUtcIso,
        alerts_generated_count: generatedAlerts.length,
        alerts: generatedAlerts,
        channel_results: {
          in_app: { attempted: true, status: "DELIVERED" },
          email: { attempted: false, status: "PROVIDER_NOT_CONFIGURED", reason: "Email gateway unconfigured" },
          sms: { attempted: false, status: "PROVIDER_NOT_CONFIGURED", reason: "SMS gateway unconfigured" },
          browser_push: { attempted: false, status: "PROVIDER_NOT_CONFIGURED", reason: "Web Push VAPID gateway unconfigured" },
        },
      };
    },
  };
}
