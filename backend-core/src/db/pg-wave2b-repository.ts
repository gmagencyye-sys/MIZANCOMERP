import { createHash, randomUUID } from "node:crypto";
import { assertIdempotencyHashMatches, REQUEST_HASH_VERSION } from "../contracts/canonical-hash.js";
import { attachInternalErrorDiagnostic, MizanApiError } from "../contracts/error-catalog.js";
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
  type ItemBatchOutput,
  type NotificationCategory,
  type NotificationOutput,
  type NotificationPreferencesOutput,
  type NotificationPreferencesPayload,
  type NotificationSeverity,
  type NotificationStatus,
  type UpdateBatchPayload,
} from "../contracts/wave2b-schemas.js";
import { projectSensitiveFields } from "../security/permissions.js";
import type {
  CommandExecutionResult,
  StoredIdempotencyRecord,
} from "./persistence-port.js";
import { assertIdempotencyActorMatches, extractActorPrincipalIdFromBody } from "./persistence-port.js";
import type { SqlExecutor } from "./pg-migrator.js";
import {
  type PgSessionRunner,
  withPrincipalAppTransaction,
  withTenantAppTransaction,
} from "./pg-repository.js";
import {
  defaultCanonicalCategoriesMap,
  defaultCanonicalChannelsMap,
  type MizanWave2bPersistencePort,
} from "./wave2b-port.js";

function normalizeDate(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  const s = String(val ?? "");
  return s.length >= 10 ? s.slice(0, 10) : s;
}

function parseIsoDateUtcDay(iso: string): number {
  const parts = iso.split("-");
  const y = Number.parseInt(parts[0] ?? "1970", 10);
  const m = Number.parseInt(parts[1] ?? "1", 10);
  const d = Number.parseInt(parts[2] ?? "1", 10);
  return Math.trunc(Date.UTC(y, m - 1, d) / 86_400_000);
}

function normalizeIsoTs(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  const s = String(val ?? "");
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

function digestJson(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function mapWave2bPgError(err: unknown): never {
  if (err instanceof MizanApiError) throw err;

  const throwMapped = (apiErr: MizanApiError): never => {
    throw attachInternalErrorDiagnostic(apiErr, err);
  };

  const pgErr = err as { code?: string; message?: string; constraint?: string };
  const msg = pgErr?.message ?? "";
  const code = pgErr?.code ?? "";
  const constraint = pgErr?.constraint ?? "";

  if (
    constraint === "uq_item_barcodes_ae_barcode" ||
    constraint === "item_barcodes_accounting_entity_id_barcode_key" ||
    msg.includes("uq_item_barcodes_ae_barcode") ||
    msg.includes("item_barcodes_accounting_entity_id_barcode_key")
  ) {
    throwMapped(
      new MizanApiError("CONFLICT", "Barcode already exists for this accounting entity.", {
        conflict_reason: "DUPLICATE_BARCODE",
      })
    );
  }

  if (
    constraint === "uq_item_batches_ae_item_wh_lot" ||
    constraint === "item_batches_accounting_entity_id_item_id_warehouse_id_lot_number_key" ||
    msg.includes("uq_item_batches_ae_item_wh_lot") ||
    msg.includes("item_batches_accounting_entity_id_item_id_warehouse_id_lot_number_key") ||
    constraint === "uq_item_batches_ae_id"
  ) {
    throwMapped(
      new MizanApiError("CONFLICT", "Batch lot number already exists for this item and warehouse.", {
        conflict_reason: "DUPLICATE_LOT_NUMBER",
      })
    );
  }

  if (code === "42501") {
    throwMapped(new MizanApiError("FORBIDDEN", "Database security policy denied this operation."));
  }

  if (code === "23505") {
    throwMapped(new MizanApiError("CONFLICT", "Duplicate record violates unique database constraints."));
  }

  if (code === "23503" || code === "23514") {
    throwMapped(new MizanApiError("VALIDATION_FAILED", "Operation violates database integrity rules."));
  }

  throw err;
}

async function lookupIdempotencyInTx(
  tx: SqlExecutor,
  accountingEntityId: string,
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
    `SELECT accounting_entity_id, idempotency_key, request_hash, request_hash_version,
            resource_id, actor_principal_id, response_body
     FROM public.idempotency_records
     WHERE accounting_entity_id = $1 AND idempotency_key = $2
     LIMIT 1`,
    [accountingEntityId, idempotencyKey]
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    accountingEntityId: row.accounting_entity_id,
    key: row.idempotency_key,
    requestHash: row.request_hash,
    requestHashVersion: row.request_hash_version,
    resourceId: row.resource_id,
    actorPrincipalId: row.actor_principal_id,
    responseBody: row.response_body,
  };
}

async function recordIdempotencyInTx(
  tx: SqlExecutor,
  params: {
    readonly accountingEntityId: string;
    readonly key: string;
    readonly requestHash: string;
    readonly requestHashVersion: number;
    readonly resourceId: string;
    readonly actorPrincipalId: string;
    readonly responseBody: Record<string, unknown>;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO public.idempotency_records (
       accounting_entity_id, idempotency_key, request_hash, request_hash_version,
       state, resource_id, actor_principal_id, response_digest, response_body
     ) VALUES ($1, $2, $3, $4, 'committed', $5, $6, $7, $8::jsonb)`,
    [
      params.accountingEntityId,
      params.key,
      params.requestHash,
      params.requestHashVersion,
      params.resourceId,
      params.actorPrincipalId,
      digestJson(params.responseBody),
      JSON.stringify(params.responseBody),
    ]
  );
}

interface BatchPgRow {
  id: string;
  accounting_entity_id: string;
  item_id: string;
  warehouse_id: string;
  lot_number: string;
  status: string;
  quantity_on_hand_scaled: string;
  reserved_quantity_scaled: string;
  unit_scale: number;
  production_date: unknown;
  received_date: unknown;
  expiry_date: unknown;
  supplier_party_id: string | null;
  source_document_type: string | null;
  source_document_id: string | null;
  created_at_utc: unknown;
  updated_at_utc: unknown;
}

function mapBatchRow(r: BatchPgRow): ItemBatchOutput {
  return {
    id: r.id,
    accounting_entity_id: r.accounting_entity_id,
    item_id: r.item_id,
    warehouse_id: r.warehouse_id,
    lot_number: r.lot_number,
    status: r.status as BatchStatus,
    quantity_on_hand_scaled: r.quantity_on_hand_scaled,
    reserved_quantity_scaled: r.reserved_quantity_scaled,
    unit_scale: r.unit_scale,
    production_date: r.production_date ? normalizeDate(r.production_date) : null,
    received_date: normalizeDate(r.received_date),
    expiry_date: r.expiry_date ? normalizeDate(r.expiry_date) : null,
    supplier_party_id: r.supplier_party_id ?? null,
    source_document_type: r.source_document_type ?? null,
    source_document_id: r.source_document_id ?? null,
    created_at_utc: normalizeIsoTs(r.created_at_utc),
    updated_at_utc: normalizeIsoTs(r.updated_at_utc),
  };
}

interface PrefsPgRow {
  principal_id: string;
  accounting_entity_id: string | null;
  global_enabled: boolean;
  expiry_alerts_enabled: boolean;
  expiry_lead_days: number;
  lead_days_json: number[];
  reminder_time_local: string;
  timezone: string;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  categories_json: Record<string, boolean>;
  channels_json: Record<string, boolean>;
  updated_at_utc: unknown;
}

function normalizeCategories(raw: Record<string, boolean> | null | undefined): Record<string, boolean> {
  const out = defaultCanonicalCategoriesMap();
  if (raw && typeof raw === "object") {
    for (const cat of CANONICAL_NOTIFICATION_CATEGORIES) {
      if (typeof raw[cat] === "boolean") {
        out[cat] = raw[cat];
      }
    }
  }
  out["SECURITY_ALERT"] = true;
  return out;
}

function normalizeChannels(raw: Record<string, boolean> | null | undefined): Record<string, boolean> {
  const out = defaultCanonicalChannelsMap();
  if (raw && typeof raw === "object") {
    if (typeof raw["email"] === "boolean") out["email"] = raw["email"];
    if (typeof raw["sms"] === "boolean") out["sms"] = raw["sms"];
    if (typeof raw["browser_push"] === "boolean") out["browser_push"] = raw["browser_push"];
    else if (typeof raw["push"] === "boolean") out["browser_push"] = raw["push"];
  }
  out["in_app"] = true;
  return out;
}

function mapPrefsRow(r: PrefsPgRow): NotificationPreferencesOutput {
  return {
    principal_id: r.principal_id,
    accounting_entity_id: r.accounting_entity_id ?? null,
    global_enabled: r.global_enabled,
    expiry_alerts_enabled: r.expiry_alerts_enabled,
    expiry_lead_days: typeof r.expiry_lead_days === "number" ? r.expiry_lead_days : 30,
    lead_days: Array.isArray(r.lead_days_json) ? r.lead_days_json : [30, 15, 7, 1],
    reminder_time_local: r.reminder_time_local,
    timezone: r.timezone,
    quiet_hours_start: r.quiet_hours_start,
    quiet_hours_end: r.quiet_hours_end,
    categories: normalizeCategories(r.categories_json),
    channels: normalizeChannels(r.channels_json),
    updated_at_utc: normalizeIsoTs(r.updated_at_utc),
  };
}

async function resolvePrefsInTx(
  tx: SqlExecutor,
  principalId: string,
  accountingEntityId: string | null,
  insertIfMissing = true
): Promise<NotificationPreferencesOutput> {
  const res = await tx.query<PrefsPgRow>(
    accountingEntityId
      ? `SELECT principal_id, accounting_entity_id, global_enabled, expiry_alerts_enabled,
                expiry_lead_days, lead_days_json, reminder_time_local, timezone,
                quiet_hours_start, quiet_hours_end, categories_json, channels_json, updated_at_utc
         FROM public.notification_preferences
         WHERE principal_id = $1 AND accounting_entity_id = $2
         LIMIT 1`
      : `SELECT principal_id, accounting_entity_id, global_enabled, expiry_alerts_enabled,
                expiry_lead_days, lead_days_json, reminder_time_local, timezone,
                quiet_hours_start, quiet_hours_end, categories_json, channels_json, updated_at_utc
         FROM public.notification_preferences
         WHERE principal_id = $1 AND accounting_entity_id IS NULL
         LIMIT 1`,
    accountingEntityId ? [principalId, accountingEntityId] : [principalId]
  );

  if (res.rows[0]) {
    return mapPrefsRow(res.rows[0]);
  }

  // If entity-specific row doesn't exist and we don't want to insert one yet (e.g. evaluateAlerts), check global fallback
  if (!insertIfMissing && accountingEntityId) {
    const globalRes = await tx.query<PrefsPgRow>(
      `SELECT principal_id, accounting_entity_id, global_enabled, expiry_alerts_enabled,
              expiry_lead_days, lead_days_json, reminder_time_local, timezone,
              quiet_hours_start, quiet_hours_end, categories_json, channels_json, updated_at_utc
       FROM public.notification_preferences
       WHERE principal_id = $1 AND accounting_entity_id IS NULL
       LIMIT 1`,
      [principalId]
    );
    if (globalRes.rows[0]) {
      return mapPrefsRow(globalRes.rows[0]);
    }
    return {
      principal_id: principalId,
      accounting_entity_id: accountingEntityId,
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
  }

  const defaultCategories = JSON.stringify(defaultCanonicalCategoriesMap());
  const defaultChannels = JSON.stringify(defaultCanonicalChannelsMap());

  const globalRow = accountingEntityId
    ? (
        await tx.query<PrefsPgRow>(
          `SELECT principal_id, accounting_entity_id, global_enabled, expiry_alerts_enabled,
                  expiry_lead_days, lead_days_json, reminder_time_local, timezone,
                  quiet_hours_start, quiet_hours_end, categories_json, channels_json, updated_at_utc
           FROM public.notification_preferences
           WHERE principal_id = $1 AND accounting_entity_id IS NULL
           LIMIT 1`,
          [principalId]
        )
      ).rows[0]
    : null;

  const initGlobalEnabled = globalRow ? globalRow.global_enabled : true;
  const initExpiryAlertsEnabled = globalRow ? globalRow.expiry_alerts_enabled : true;
  const initExpiryLeadDays = globalRow ? globalRow.expiry_lead_days : 30;
  const initLeadDays = globalRow ? JSON.stringify(globalRow.lead_days_json) : '[30, 15, 7, 1]';
  const initReminderTime = globalRow ? globalRow.reminder_time_local : "09:00";
  const initTimezone = globalRow ? globalRow.timezone : "UTC";
  const initQuietStart = globalRow ? globalRow.quiet_hours_start : null;
  const initQuietEnd = globalRow ? globalRow.quiet_hours_end : null;
  const initCategories = globalRow ? JSON.stringify(normalizeCategories(globalRow.categories_json)) : defaultCategories;
  const initChannels = globalRow ? JSON.stringify(normalizeChannels(globalRow.channels_json)) : defaultChannels;

  const insertRes = accountingEntityId
    ? await tx.query<PrefsPgRow>(
        `INSERT INTO public.notification_preferences (
           principal_id, accounting_entity_id, global_enabled, expiry_alerts_enabled,
           expiry_lead_days, lead_days_json, reminder_time_local, timezone,
           quiet_hours_start, quiet_hours_end, categories_json, channels_json
         ) VALUES (
           $1, $2, $3, $4, $5, $6::jsonb,
           $7, $8, $9, $10, $11::jsonb, $12::jsonb
         )
         ON CONFLICT (principal_id, accounting_entity_id) WHERE accounting_entity_id IS NOT NULL
         DO UPDATE SET updated_at_utc = now()
         RETURNING principal_id, accounting_entity_id, global_enabled, expiry_alerts_enabled,
                   expiry_lead_days, lead_days_json, reminder_time_local, timezone,
                   quiet_hours_start, quiet_hours_end, categories_json, channels_json, updated_at_utc`,
        [
          principalId,
          accountingEntityId,
          initGlobalEnabled,
          initExpiryAlertsEnabled,
          initExpiryLeadDays,
          initLeadDays,
          initReminderTime,
          initTimezone,
          initQuietStart,
          initQuietEnd,
          initCategories,
          initChannels,
        ]
      )
    : await tx.query<PrefsPgRow>(
        `INSERT INTO public.notification_preferences (
           principal_id, accounting_entity_id, global_enabled, expiry_alerts_enabled,
           expiry_lead_days, lead_days_json, reminder_time_local, timezone,
           quiet_hours_start, quiet_hours_end, categories_json, channels_json
         ) VALUES (
           $1, NULL, true, true, 30, '[30, 15, 7, 1]'::jsonb,
           '09:00', 'UTC', NULL, NULL, $2::jsonb, $3::jsonb
         )
         ON CONFLICT (principal_id) WHERE accounting_entity_id IS NULL
         DO UPDATE SET updated_at_utc = now()
         RETURNING principal_id, accounting_entity_id, global_enabled, expiry_alerts_enabled,
                   expiry_lead_days, lead_days_json, reminder_time_local, timezone,
                   quiet_hours_start, quiet_hours_end, categories_json, channels_json, updated_at_utc`,
        [principalId, defaultCategories, defaultChannels]
      );

  return mapPrefsRow(insertRes.rows[0]!);
}

export function createPgWave2bPersistencePort(runner: PgSessionRunner): MizanWave2bPersistencePort {
  return {
    async lookupBarcode({ ctx, barcode }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<{
            id: string;
            accounting_entity_id: string;
            item_id: string;
            barcode: string;
            barcode_format: string;
            is_primary: boolean;
            package_name: string | null;
            uom_id: string | null;
            conversion_numerator: string;
            conversion_denominator: string;
            unit_price_minor: string | null;
            unit_cost_minor: string | null;
            is_active: boolean;
            created_at_utc: unknown;
            sku: string;
            name: string;
            item_uom_id: string;
            valuation_method: string;
            track_batches: boolean;
            track_expiry: boolean;
            expiry_policy: string;
            min_stock_scaled: string;
            item_is_active: boolean;
          }>(
            `SELECT b.id, b.accounting_entity_id, b.item_id, b.barcode, b.barcode_format, b.is_primary,
                    b.package_name, b.uom_id, b.conversion_numerator::text, b.conversion_denominator::text,
                    b.unit_price_minor::text, b.unit_cost_minor::text, b.is_active, b.created_at_utc,
                    i.sku, i.name, i.uom_id AS item_uom_id, i.valuation_method, i.track_batches,
                    i.track_expiry, i.expiry_policy, i.min_stock_scaled::text, i.is_active AS item_is_active
             FROM public.item_barcodes b
             JOIN public.items i
               ON i.accounting_entity_id = b.accounting_entity_id AND i.id = b.item_id
             WHERE b.accounting_entity_id = $1
               AND b.barcode = $2
               AND b.is_active = true
             LIMIT 1`,
            [aeId, barcode.trim()]
          );

          const row = res.rows[0];
          if (!row) return null;

          const rawBarcodeObj = {
            id: row.id,
            accounting_entity_id: row.accounting_entity_id,
            item_id: row.item_id,
            barcode: row.barcode,
            barcode_format: row.barcode_format,
            is_primary: row.is_primary,
            package_name: row.package_name,
            uom_id: row.uom_id,
            conversion_numerator: row.conversion_numerator,
            conversion_denominator: row.conversion_denominator,
            unit_price_minor: row.unit_price_minor,
            unit_cost_minor: row.unit_cost_minor,
            is_active: row.is_active,
            created_at_utc: normalizeIsoTs(row.created_at_utc),
          };

          const projectedBarcode = projectSensitiveFields(ctx.actor.role_code, rawBarcodeObj);

          return {
            barcode: {
              id: String(projectedBarcode["id"]),
              accounting_entity_id: String(projectedBarcode["accounting_entity_id"]),
              item_id: String(projectedBarcode["item_id"]),
              barcode: String(projectedBarcode["barcode"]),
              barcode_format: String(projectedBarcode["barcode_format"]),
              is_primary: Boolean(projectedBarcode["is_primary"]),
              package_name: (projectedBarcode["package_name"] as string | null) ?? null,
              uom_id: (projectedBarcode["uom_id"] as string | null) ?? null,
              conversion_numerator: String(projectedBarcode["conversion_numerator"]),
              conversion_denominator: String(projectedBarcode["conversion_denominator"]),
              unit_price_minor: (projectedBarcode["unit_price_minor"] as string | null) ?? null,
              unit_cost_minor: (projectedBarcode["unit_cost_minor"] as string | null) ?? null,
              is_active: Boolean(projectedBarcode["is_active"]),
              created_at_utc: String(projectedBarcode["created_at_utc"]),
            },
            item: {
              id: row.item_id,
              accounting_entity_id: row.accounting_entity_id,
              sku: row.sku,
              name: row.name,
              uom_id: row.item_uom_id,
              valuation_method: row.valuation_method,
              track_batches: Boolean(row.track_batches),
              track_expiry: Boolean(row.track_expiry),
              expiry_policy: row.expiry_policy as ExpiryPolicy,
              min_stock_scaled: row.min_stock_scaled,
              is_active: Boolean(row.item_is_active),
            },
          };
        });
      } catch (err) {
        mapWave2bPgError(err);
      }
    },

    async createBarcode({ ctx, itemId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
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
            return {
              statusCode: 200 as const,
              body: {
                ...existing.responseBody,
                data: { ...(existing.responseBody["data"] as Record<string, unknown>), replayed: true },
              },
            };
          }

          const itemCheck = await tx.query<{ id: string }>(
            `SELECT id FROM public.items WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, itemId]
          );
          if (!itemCheck.rows[0]) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Referenced item not found.");
          }

          if (payload.uom_id) {
            const uomCheck = await tx.query<{ id: string }>(
              `SELECT id FROM public.units_of_measure WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, payload.uom_id]
            );
            if (!uomCheck.rows[0]) {
              throw new MizanApiError("VALIDATION_FAILED", "Referenced unit_of_measure not found.");
            }
          }

          const id = randomUUID();
          await tx.query(
            `INSERT INTO public.item_barcodes (
               id, accounting_entity_id, item_id, barcode, barcode_format, is_primary,
               package_name, uom_id, conversion_numerator, conversion_denominator,
               unit_price_minor, unit_cost_minor, is_active, created_at_utc
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7, $8, $9::bigint, $10::bigint, $11::bigint, $12::bigint, $13, $14
             )`,
            [
              id,
              aeId,
              itemId,
              payload.barcode.trim(),
              payload.barcode_format,
              payload.is_primary,
              payload.package_name ?? null,
              payload.uom_id ?? null,
              payload.conversion_numerator,
              payload.conversion_denominator,
              payload.unit_price_minor ?? null,
              payload.unit_cost_minor ?? null,
              payload.is_active,
              nowUtcIso,
            ]
          );

          const rawData = {
            id,
            accounting_entity_id: aeId,
            item_id: itemId,
            barcode: payload.barcode.trim(),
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

          const projected = projectSensitiveFields(ctx.actor.role_code, rawData);
          const responseBody = {
            ok: true as const,
            resource_id: id,
            data: projected,
            meta,
          };

          await recordIdempotencyInTx(tx, {
            accountingEntityId: aeId,
            key: idempotencyKey,
            requestHash,
            requestHashVersion: REQUEST_HASH_VERSION,
            resourceId: id,
            actorPrincipalId: ctx.actor.user_id,
            responseBody,
          });

          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapWave2bPgError(err);
      }
    },

    async listBatches({ ctx, itemId, warehouseId, status }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<BatchPgRow>(
            `SELECT id, accounting_entity_id, item_id, warehouse_id, lot_number, status,
                    quantity_on_hand_scaled::text, reserved_quantity_scaled::text, unit_scale,
                    production_date, received_date, expiry_date,
                    supplier_party_id, source_document_type, source_document_id,
                    created_at_utc, updated_at_utc
             FROM public.item_batches
             WHERE accounting_entity_id = $1
               AND ($2::uuid IS NULL OR item_id = $2::uuid)
               AND ($3::uuid IS NULL OR warehouse_id = $3::uuid)
               AND ($4::text IS NULL OR status = $4::text)
             ORDER BY received_date DESC, created_at_utc DESC`,
            [aeId, itemId ?? null, warehouseId ?? null, status ?? null]
          );

          return res.rows.map(mapBatchRow);
        });
      } catch (err) {
        mapWave2bPgError(err);
      }
    },

    async createBatch({ ctx, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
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
            return {
              statusCode: 200 as const,
              body: {
                ...existing.responseBody,
                data: { ...(existing.responseBody["data"] as Record<string, unknown>), replayed: true },
              },
            };
          }

          const itemCheck = await tx.query<{ id: string }>(
            `SELECT id FROM public.items WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, payload.item_id]
          );
          if (!itemCheck.rows[0]) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Referenced item not found.");
          }

          const whCheck = await tx.query<{ id: string }>(
            `SELECT id FROM public.warehouses WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, payload.warehouse_id]
          );
          if (!whCheck.rows[0]) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Referenced warehouse not found.");
          }

          if (payload.supplier_party_id) {
            const supCheck = await tx.query<{ id: string }>(
              `SELECT id FROM public.accounting_entity_party_links WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, payload.supplier_party_id]
            );
            if (!supCheck.rows[0]) {
              throw new MizanApiError("VALIDATION_FAILED", "Referenced supplier_party_id not found.");
            }
          }

          const id = randomUUID();
          await tx.query(
            `INSERT INTO public.item_batches (
               id, accounting_entity_id, item_id, warehouse_id, lot_number, status,
               quantity_on_hand_scaled, reserved_quantity_scaled, unit_scale,
               production_date, received_date, expiry_date,
               supplier_party_id, source_document_type, source_document_id,
               created_at_utc, updated_at_utc
             ) VALUES (
               $1, $2, $3, $4, $5, $6,
               $7::bigint, $8::bigint, $9,
               $10::date, $11::date, $12::date,
               $13::uuid, $14::text, $15::uuid,
               $16, $16
             )`,
            [
              id,
              aeId,
              payload.item_id,
              payload.warehouse_id,
              payload.lot_number.trim(),
              payload.status,
              payload.quantity_on_hand_scaled,
              payload.reserved_quantity_scaled,
              payload.unit_scale,
              payload.production_date ?? null,
              payload.received_date,
              payload.expiry_date ?? null,
              payload.supplier_party_id ?? null,
              payload.source_document_type ?? null,
              payload.source_document_id ?? null,
              nowUtcIso,
            ]
          );

          const data: ItemBatchOutput = {
            id,
            accounting_entity_id: aeId,
            item_id: payload.item_id,
            warehouse_id: payload.warehouse_id,
            lot_number: payload.lot_number.trim(),
            status: payload.status,
            quantity_on_hand_scaled: payload.quantity_on_hand_scaled,
            reserved_quantity_scaled: payload.reserved_quantity_scaled,
            unit_scale: payload.unit_scale,
            production_date: payload.production_date ?? null,
            received_date: payload.received_date,
            expiry_date: payload.expiry_date ?? null,
            supplier_party_id: payload.supplier_party_id ?? null,
            source_document_type: payload.source_document_type ?? null,
            source_document_id: payload.source_document_id ?? null,
            created_at_utc: nowUtcIso,
            updated_at_utc: nowUtcIso,
          };

          const responseBody = {
            ok: true as const,
            resource_id: id,
            data,
            meta,
          };

          await recordIdempotencyInTx(tx, {
            accountingEntityId: aeId,
            key: idempotencyKey,
            requestHash,
            requestHashVersion: REQUEST_HASH_VERSION,
            resourceId: id,
            actorPrincipalId: ctx.actor.user_id,
            responseBody,
          });

          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapWave2bPgError(err);
      }
    },

    async updateBatch({ ctx, batchId, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          if (payload.supplier_party_id) {
            const supCheck = await tx.query<{ id: string }>(
              `SELECT id FROM public.accounting_entity_party_links WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, payload.supplier_party_id]
            );
            if (!supCheck.rows[0]) {
              throw new MizanApiError("VALIDATION_FAILED", "Referenced supplier_party_id not found.");
            }
          }

          const res = await tx.query<BatchPgRow>(
            `UPDATE public.item_batches
             SET status = COALESCE($3, status),
                 production_date = CASE WHEN $4::boolean THEN $5::date ELSE production_date END,
                 expiry_date = CASE WHEN $6::boolean THEN $7::date ELSE expiry_date END,
                 quantity_on_hand_scaled = COALESCE($8::bigint, quantity_on_hand_scaled),
                 reserved_quantity_scaled = COALESCE($9::bigint, reserved_quantity_scaled),
                 supplier_party_id = CASE WHEN $10::boolean THEN $11::uuid ELSE supplier_party_id END,
                 source_document_type = CASE WHEN $12::boolean THEN $13::text ELSE source_document_type END,
                 source_document_id = CASE WHEN $14::boolean THEN $15::uuid ELSE source_document_id END,
                 updated_at_utc = $16
             WHERE accounting_entity_id = $1 AND id = $2
             RETURNING id, accounting_entity_id, item_id, warehouse_id, lot_number, status,
                       quantity_on_hand_scaled::text, reserved_quantity_scaled::text, unit_scale,
                       production_date, received_date, expiry_date,
                       supplier_party_id, source_document_type, source_document_id,
                       created_at_utc, updated_at_utc`,
            [
              aeId,
              batchId,
              payload.status ?? null,
              payload.production_date !== undefined,
              payload.production_date ?? null,
              payload.expiry_date !== undefined,
              payload.expiry_date ?? null,
              payload.quantity_on_hand_scaled ?? null,
              payload.reserved_quantity_scaled ?? null,
              payload.supplier_party_id !== undefined,
              payload.supplier_party_id ?? null,
              payload.source_document_type !== undefined,
              payload.source_document_type ?? null,
              payload.source_document_id !== undefined,
              payload.source_document_id ?? null,
              nowUtcIso,
            ]
          );

          const row = res.rows[0];
          if (!row) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Item batch not found.");
          }

          return { statusCode: 200 as const, body: { ok: true, data: mapBatchRow(row), meta } };
        });
      } catch (err) {
        mapWave2bPgError(err);
      }
    },

    async fefoAllocatePreview({ ctx, payload }) {
      const aeId = ctx.entity.accounting_entity_id;
      const asOf = payload.as_of_date ?? new Date().toISOString().slice(0, 10);
      const reqQty = BigInt(payload.requested_quantity_scaled);

      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const itemRes = await tx.query<{ expiry_policy: string }>(
            `SELECT expiry_policy FROM public.items WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, payload.item_id]
          );
          if (!itemRes.rows[0]) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Referenced item not found.");
          }
          const expiryPolicy = (itemRes.rows[0].expiry_policy ?? "WARN") as ExpiryPolicy;

          const batchRes = await tx.query<{
            id: string;
            lot_number: string;
            warehouse_id: string;
            expiry_date: unknown;
            status: string;
            available_scaled: string;
          }>(
            `SELECT id, lot_number, warehouse_id, expiry_date, status,
                    (quantity_on_hand_scaled - reserved_quantity_scaled)::text AS available_scaled
             FROM public.item_batches
             WHERE accounting_entity_id = $1
               AND item_id = $2
               AND ($3::uuid IS NULL OR warehouse_id = $3::uuid)
               AND status NOT IN ('QUARANTINED', 'DEPLETED')
               AND (quantity_on_hand_scaled - reserved_quantity_scaled) > 0
             ORDER BY expiry_date ASC NULLS LAST, received_date ASC, id ASC`,
            [aeId, payload.item_id, payload.warehouse_id ?? null]
          );

          let remaining = reqQty;
          let totalAllocated = 0n;
          let hasExpired = false;
          let hasNearExpiry = false;
          const allocations: FefoAllocatePreviewOutput["allocations"] = [];

          for (const b of batchRes.rows) {
            if (remaining <= 0n) break;
            const available = BigInt(b.available_scaled);
            if (available <= 0n) continue;

            const expStr = b.expiry_date ? normalizeDate(b.expiry_date) : null;
            const isExpired = b.status === "EXPIRED" || Boolean(expStr && expStr < asOf);
            let isNearExpiry = false;
            if (!isExpired && expStr && expStr >= asOf) {
              const diffDays = parseIsoDateUtcDay(expStr) - parseIsoDateUtcDay(asOf);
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
              warning = `Batch ${b.lot_number} expired on ${expStr ?? asOf}`;
            } else if (isNearExpiry) {
              warning = `Batch ${b.lot_number} is near expiry (expires on ${expStr})`;
            }

            allocations.push({
              batch_id: b.id,
              lot_number: b.lot_number,
              warehouse_id: b.warehouse_id,
              expiry_date: expStr,
              status: b.status as BatchStatus,
              available_quantity_scaled: available.toString(),
              allocated_quantity_scaled: alloc.toString(),
              is_expired: isExpired,
              is_expiring_soon: isNearExpiry,
              warning,
            });
          }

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
        });
      } catch (err) {
        mapWave2bPgError(err);
      }
    },

    async getNotificationPreferences(principalId, accountingEntityId = null) {
      try {
        return await withPrincipalAppTransaction(runner, principalId, async (tx) =>
          resolvePrefsInTx(tx, principalId, accountingEntityId ?? null, true)
        );
      } catch (err) {
        mapWave2bPgError(err);
      }
    },

    async updateNotificationPreferences({ principalId, payload, nowUtcIso }) {
      const targetAeId = payload.accounting_entity_id ?? null;
      try {
        return await withPrincipalAppTransaction(runner, principalId, async (tx) => {
          const current = await resolvePrefsInTx(tx, principalId, targetAeId, true);
          const mergedCategories = normalizeCategories({
            ...current.categories,
            ...(payload.categories ?? {}),
            SECURITY_ALERT: true,
          });
          const mergedChannels = normalizeChannels({
            ...current.channels,
            ...(payload.channels ?? {}),
            in_app: true,
          });
          const mergedLeadDays = payload.lead_days ?? current.lead_days;
          const mergedExpiryLeadDays =
            payload.expiry_lead_days ??
            (payload.lead_days && payload.lead_days.length > 0 ? payload.lead_days[0]! : current.expiry_lead_days);

          const commonValues = [
            principalId,
            payload.global_enabled ?? current.global_enabled,
            payload.expiry_alerts_enabled ?? current.expiry_alerts_enabled,
            mergedExpiryLeadDays,
            JSON.stringify(mergedLeadDays),
            payload.reminder_time_local ?? current.reminder_time_local,
            payload.timezone ?? current.timezone,
            payload.quiet_hours_start !== undefined ? payload.quiet_hours_start : current.quiet_hours_start,
            payload.quiet_hours_end !== undefined ? payload.quiet_hours_end : current.quiet_hours_end,
            JSON.stringify(mergedCategories),
            JSON.stringify(mergedChannels),
            nowUtcIso,
          ];

          const res = targetAeId
            ? await tx.query<PrefsPgRow>(
                `INSERT INTO public.notification_preferences (
                   principal_id, accounting_entity_id, global_enabled, expiry_alerts_enabled,
                   expiry_lead_days, lead_days_json, reminder_time_local, timezone,
                   quiet_hours_start, quiet_hours_end, categories_json, channels_json, updated_at_utc
                 ) VALUES (
                   $1, $13, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12
                 )
                 ON CONFLICT (principal_id, accounting_entity_id) WHERE accounting_entity_id IS NOT NULL
                 DO UPDATE SET
                   global_enabled = EXCLUDED.global_enabled,
                   expiry_alerts_enabled = EXCLUDED.expiry_alerts_enabled,
                   expiry_lead_days = EXCLUDED.expiry_lead_days,
                   lead_days_json = EXCLUDED.lead_days_json,
                   reminder_time_local = EXCLUDED.reminder_time_local,
                   timezone = EXCLUDED.timezone,
                   quiet_hours_start = EXCLUDED.quiet_hours_start,
                   quiet_hours_end = EXCLUDED.quiet_hours_end,
                   categories_json = EXCLUDED.categories_json,
                   channels_json = EXCLUDED.channels_json,
                   updated_at_utc = EXCLUDED.updated_at_utc
                 RETURNING principal_id, accounting_entity_id, global_enabled, expiry_alerts_enabled,
                           expiry_lead_days, lead_days_json, reminder_time_local, timezone,
                           quiet_hours_start, quiet_hours_end, categories_json, channels_json, updated_at_utc`,
                [...commonValues, targetAeId]
              )
            : await tx.query<PrefsPgRow>(
                `INSERT INTO public.notification_preferences (
                   principal_id, accounting_entity_id, global_enabled, expiry_alerts_enabled,
                   expiry_lead_days, lead_days_json, reminder_time_local, timezone,
                   quiet_hours_start, quiet_hours_end, categories_json, channels_json, updated_at_utc
                 ) VALUES (
                   $1, NULL, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12
                 )
                 ON CONFLICT (principal_id) WHERE accounting_entity_id IS NULL
                 DO UPDATE SET
                   global_enabled = EXCLUDED.global_enabled,
                   expiry_alerts_enabled = EXCLUDED.expiry_alerts_enabled,
                   expiry_lead_days = EXCLUDED.expiry_lead_days,
                   lead_days_json = EXCLUDED.lead_days_json,
                   reminder_time_local = EXCLUDED.reminder_time_local,
                   timezone = EXCLUDED.timezone,
                   quiet_hours_start = EXCLUDED.quiet_hours_start,
                   quiet_hours_end = EXCLUDED.quiet_hours_end,
                   categories_json = EXCLUDED.categories_json,
                   channels_json = EXCLUDED.channels_json,
                   updated_at_utc = EXCLUDED.updated_at_utc
                 RETURNING principal_id, accounting_entity_id, global_enabled, expiry_alerts_enabled,
                           expiry_lead_days, lead_days_json, reminder_time_local, timezone,
                           quiet_hours_start, quiet_hours_end, categories_json, channels_json, updated_at_utc`,
                commonValues
              );

          return mapPrefsRow(res.rows[0]!);
        });
      } catch (err) {
        mapWave2bPgError(err);
      }
    },

    async listNotifications({ principalId, accountingEntityId, status, limit }) {
      try {
        return await withPrincipalAppTransaction(runner, principalId, async (tx) => {
          const res = await tx.query<{
            id: string;
            principal_id: string;
            accounting_entity_id: string | null;
            category: string;
            severity: string;
            title: string;
            body: string;
            dedupe_key: string;
            status: string;
            read_at_utc: unknown;
            dismissed_at_utc: unknown;
            metadata_json: Record<string, unknown>;
            created_at_utc: unknown;
          }>(
            `SELECT id, principal_id, accounting_entity_id, category, severity,
                    title, body, dedupe_key, status, read_at_utc, dismissed_at_utc,
                    metadata_json, created_at_utc
             FROM public.notifications
             WHERE principal_id = $1
               AND ($2::text IS NULL OR status = $2::text)
               AND ($4::uuid IS NULL OR accounting_entity_id = $4::uuid)
             ORDER BY created_at_utc DESC
             LIMIT $3`,
            [principalId, status ?? null, limit ?? 50, accountingEntityId ?? null]
          );

          return res.rows.map((r): NotificationOutput => ({
            id: r.id,
            principal_id: r.principal_id,
            accounting_entity_id: r.accounting_entity_id,
            category: r.category as NotificationCategory,
            severity: r.severity as NotificationSeverity,
            title: r.title,
            body: r.body,
            dedupe_key: r.dedupe_key,
            status: r.status as NotificationStatus,
            read_at_utc: r.read_at_utc ? normalizeIsoTs(r.read_at_utc) : null,
            dismissed_at_utc: r.dismissed_at_utc ? normalizeIsoTs(r.dismissed_at_utc) : null,
            metadata: r.metadata_json ?? {},
            created_at_utc: normalizeIsoTs(r.created_at_utc),
          }));
        });
      } catch (err) {
        mapWave2bPgError(err);
      }
    },

    async markNotificationRead({ principalId, notificationId, nowUtcIso }) {
      try {
        return await withPrincipalAppTransaction(runner, principalId, async (tx) => {
          const res = await tx.query<{
            id: string;
            principal_id: string;
            accounting_entity_id: string | null;
            category: string;
            severity: string;
            title: string;
            body: string;
            dedupe_key: string;
            status: string;
            read_at_utc: unknown;
            dismissed_at_utc: unknown;
            metadata_json: Record<string, unknown>;
            created_at_utc: unknown;
          }>(
            `UPDATE public.notifications
             SET status = 'read',
                 read_at_utc = $3
             WHERE principal_id = $1 AND id = $2
             RETURNING id, principal_id, accounting_entity_id, category, severity,
                       title, body, dedupe_key, status, read_at_utc, dismissed_at_utc,
                       metadata_json, created_at_utc`,
            [principalId, notificationId, nowUtcIso]
          );

          const r = res.rows[0];
          if (!r) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Notification not found.");
          }

          return {
            id: r.id,
            principal_id: r.principal_id,
            accounting_entity_id: r.accounting_entity_id,
            category: r.category as NotificationCategory,
            severity: r.severity as NotificationSeverity,
            title: r.title,
            body: r.body,
            dedupe_key: r.dedupe_key,
            status: r.status as NotificationStatus,
            read_at_utc: r.read_at_utc ? normalizeIsoTs(r.read_at_utc) : null,
            dismissed_at_utc: r.dismissed_at_utc ? normalizeIsoTs(r.dismissed_at_utc) : null,
            metadata: r.metadata_json ?? {},
            created_at_utc: normalizeIsoTs(r.created_at_utc),
          };
        });
      } catch (err) {
        mapWave2bPgError(err);
      }
    },

    async dismissNotification({ principalId, notificationId, nowUtcIso }) {
      try {
        return await withPrincipalAppTransaction(runner, principalId, async (tx) => {
          const res = await tx.query<{
            id: string;
            principal_id: string;
            accounting_entity_id: string | null;
            category: string;
            severity: string;
            title: string;
            body: string;
            dedupe_key: string;
            status: string;
            read_at_utc: unknown;
            dismissed_at_utc: unknown;
            metadata_json: Record<string, unknown>;
            created_at_utc: unknown;
          }>(
            `UPDATE public.notifications
             SET status = 'dismissed',
                 dismissed_at_utc = $3
             WHERE principal_id = $1 AND id = $2
             RETURNING id, principal_id, accounting_entity_id, category, severity,
                       title, body, dedupe_key, status, read_at_utc, dismissed_at_utc,
                       metadata_json, created_at_utc`,
            [principalId, notificationId, nowUtcIso]
          );

          const r = res.rows[0];
          if (!r) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Notification not found.");
          }

          return {
            id: r.id,
            principal_id: r.principal_id,
            accounting_entity_id: r.accounting_entity_id,
            category: r.category as NotificationCategory,
            severity: r.severity as NotificationSeverity,
            title: r.title,
            body: r.body,
            dedupe_key: r.dedupe_key,
            status: r.status as NotificationStatus,
            read_at_utc: r.read_at_utc ? normalizeIsoTs(r.read_at_utc) : null,
            dismissed_at_utc: r.dismissed_at_utc ? normalizeIsoTs(r.dismissed_at_utc) : null,
            metadata: r.metadata_json ?? {},
            created_at_utc: normalizeIsoTs(r.created_at_utc),
          };
        });
      } catch (err) {
        mapWave2bPgError(err);
      }
    },

    async markAllNotificationsRead({ principalId, nowUtcIso }) {
      try {
        return await withPrincipalAppTransaction(runner, principalId, async (tx) => {
          const res = await tx.query(
            `UPDATE public.notifications
             SET status = 'read',
                 read_at_utc = $2
             WHERE principal_id = $1 AND status = 'unread'`,
            [principalId, nowUtcIso]
          );
          return { updated_count: res.rowCount ?? 0 };
        });
      } catch (err) {
        mapWave2bPgError(err);
      }
    },

    async evaluateAlerts({ ctx, payload, nowUtcIso }) {
      const aeId = ctx.entity.accounting_entity_id;
      const principalId = ctx.actor.user_id;
      const asOf = payload.as_of_date ?? nowUtcIso.slice(0, 10);

      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const prefs = await resolvePrefsInTx(tx, principalId, aeId, false);
          let globalMasterEnabled = true;
          if (prefs.accounting_entity_id !== null) {
            const globalMasterRes = await tx.query<{ global_enabled: boolean }>(
              `SELECT global_enabled
               FROM public.notification_preferences
               WHERE principal_id = $1 AND accounting_entity_id IS NULL
               LIMIT 1`,
              [principalId]
            );
            if (globalMasterRes.rows[0]) {
              globalMasterEnabled = globalMasterRes.rows[0].global_enabled;
            }
          }
          const effectiveElectiveEnabled = prefs.global_enabled && globalMasterEnabled;
          const leadDays = Math.max(1, Math.min(3650, prefs.expiry_lead_days || 30));
          const generatedAlerts: NotificationOutput[] = [];

          if (effectiveElectiveEnabled) {
            if (prefs.expiry_alerts_enabled) {
              const batchRows = await tx.query<{
                batch_id: string;
                lot_number: string;
                warehouse_id: string;
                status: string;
                expiry_date: unknown;
                quantity_scaled: string;
                item_id: string;
                sku: string;
                item_name: string;
              }>(
                `SELECT b.id AS batch_id, b.lot_number, b.warehouse_id, b.status, b.expiry_date,
                        (b.quantity_on_hand_scaled - b.reserved_quantity_scaled)::text AS quantity_scaled,
                        i.id AS item_id, i.sku, i.name AS item_name
                 FROM public.item_batches b
                 JOIN public.items i
                   ON i.accounting_entity_id = b.accounting_entity_id AND i.id = b.item_id
                 WHERE b.accounting_entity_id = $1
                   AND b.expiry_date IS NOT NULL
                   AND b.status IN ('ACTIVE', 'EXPIRED')
                   AND (b.quantity_on_hand_scaled - b.reserved_quantity_scaled) > 0
                   AND b.expiry_date <= ($2::date + ($3::integer * interval '1 day'))
                 ORDER BY b.expiry_date ASC`,
                [aeId, asOf, leadDays]
              );

              for (const b of batchRows.rows) {
                const expDate = normalizeDate(b.expiry_date);
                const isExpired = b.status === "EXPIRED" || expDate < asOf;
                const category: NotificationCategory = isExpired ? "BATCH_EXPIRED" : "BATCH_EXPIRING";
                if (prefs.categories[category] === false) continue;

                const dedupeKey = `batch_${b.batch_id}_${expDate}_${category}`;
                const insRes = await tx.query<{
                  id: string;
                  principal_id: string;
                  accounting_entity_id: string | null;
                  category: string;
                  severity: string;
                  title: string;
                  body: string;
                  dedupe_key: string;
                  status: string;
                  read_at_utc: unknown;
                  dismissed_at_utc: unknown;
                  metadata_json: Record<string, unknown>;
                  created_at_utc: unknown;
                }>(
                  `INSERT INTO public.notifications (
                     id, principal_id, accounting_entity_id, category, severity,
                     title, body, dedupe_key, status, metadata_json, created_at_utc
                   ) VALUES (
                     $1, $2, $3, $4, $5, $6, $7, $8, 'unread', $9::jsonb, $10
                   )
                   ON CONFLICT (principal_id, dedupe_key) DO NOTHING
                   RETURNING id, principal_id, accounting_entity_id, category, severity,
                             title, body, dedupe_key, status, read_at_utc, dismissed_at_utc,
                             metadata_json, created_at_utc`,
                  [
                    randomUUID(),
                    principalId,
                    aeId,
                    category,
                    isExpired ? "CRITICAL" : "WARNING",
                    isExpired
                      ? `Expired Batch: ${b.item_name} (Lot ${b.lot_number})`
                      : `Expiring Batch: ${b.item_name} (Lot ${b.lot_number})`,
                    `Lot ${b.lot_number} (${b.quantity_scaled} units) ${isExpired ? "expired on" : "expires on"} ${expDate}.`,
                    dedupeKey,
                    JSON.stringify({ batch_id: b.batch_id, lot_number: b.lot_number, expiry_date: expDate, item_id: b.item_id }),
                    nowUtcIso,
                  ]
                );

                if (insRes.rows[0]) {
                  const r = insRes.rows[0];
                  generatedAlerts.push({
                    id: r.id,
                    principal_id: r.principal_id,
                    accounting_entity_id: r.accounting_entity_id,
                    category: r.category as NotificationCategory,
                    severity: r.severity as NotificationSeverity,
                    title: r.title,
                    body: r.body,
                    dedupe_key: r.dedupe_key,
                    status: r.status as NotificationStatus,
                    read_at_utc: null,
                    dismissed_at_utc: null,
                    metadata: r.metadata_json ?? {},
                    created_at_utc: normalizeIsoTs(r.created_at_utc),
                  });
                }
              }
            }

            if (prefs.categories["STOCK_LOW"] !== false) {
              const lowStockRows = await tx.query<{
                item_id: string;
                sku: string;
                name: string;
                min_stock_scaled: string;
                total_stock_scaled: string;
              }>(
                `SELECT i.id AS item_id, i.sku, i.name, i.min_stock_scaled::text,
                        COALESCE(SUM(b.quantity_on_hand_scaled), 0)::text AS total_stock_scaled
                 FROM public.items i
                 LEFT JOIN public.item_batches b
                   ON b.accounting_entity_id = i.accounting_entity_id AND b.item_id = i.id AND b.status = 'ACTIVE'
                 WHERE i.accounting_entity_id = $1
                   AND i.min_stock_scaled > 0
                 GROUP BY i.id, i.sku, i.name, i.min_stock_scaled
                 HAVING COALESCE(SUM(b.quantity_on_hand_scaled), 0) < i.min_stock_scaled`,
                [aeId]
              );

              for (const item of lowStockRows.rows) {
                const dedupeKey = `low_stock_${item.item_id}_${asOf}`;
                const insRes = await tx.query<{
                  id: string;
                  principal_id: string;
                  accounting_entity_id: string | null;
                  category: string;
                  severity: string;
                  title: string;
                  body: string;
                  dedupe_key: string;
                  status: string;
                  read_at_utc: unknown;
                  dismissed_at_utc: unknown;
                  metadata_json: Record<string, unknown>;
                  created_at_utc: unknown;
                }>(
                  `INSERT INTO public.notifications (
                     id, principal_id, accounting_entity_id, category, severity,
                     title, body, dedupe_key, status, metadata_json, created_at_utc
                   ) VALUES (
                     $1, $2, $3, 'STOCK_LOW', 'WARNING', $4, $5, $6, 'unread', $7::jsonb, $8
                   )
                   ON CONFLICT (principal_id, dedupe_key) DO NOTHING
                   RETURNING id, principal_id, accounting_entity_id, category, severity,
                             title, body, dedupe_key, status, read_at_utc, dismissed_at_utc,
                             metadata_json, created_at_utc`,
                  [
                    randomUUID(),
                    principalId,
                    aeId,
                    `Low Stock Warning: ${item.name} (${item.sku})`,
                    `Current stock (${item.total_stock_scaled}) is below minimum stock threshold (${item.min_stock_scaled}).`,
                    dedupeKey,
                    JSON.stringify({
                      item_id: item.item_id,
                      min_stock_scaled: item.min_stock_scaled,
                      total_stock_scaled: item.total_stock_scaled,
                    }),
                    nowUtcIso,
                  ]
                );

                if (insRes.rows[0]) {
                  const r = insRes.rows[0];
                  generatedAlerts.push({
                    id: r.id,
                    principal_id: r.principal_id,
                    accounting_entity_id: r.accounting_entity_id,
                    category: r.category as NotificationCategory,
                    severity: r.severity as NotificationSeverity,
                    title: r.title,
                    body: r.body,
                    dedupe_key: r.dedupe_key,
                    status: r.status as NotificationStatus,
                    read_at_utc: null,
                    dismissed_at_utc: null,
                    metadata: r.metadata_json ?? {},
                    created_at_utc: normalizeIsoTs(r.created_at_utc),
                  });
                }
              }
            }
          }

          // Mandatory SECURITY_ALERT evaluation — NEVER bypassed by global_enabled === false
          const securityAuditRows = await tx.query<{
            id: string;
            action: string;
            summary: string;
            created_at_utc: unknown;
          }>(
            `SELECT id, action, summary, created_at_utc
             FROM public.audit_logs
             WHERE accounting_entity_id = $1
               AND (
                 action ILIKE '%SECURITY%'
                 OR action ILIKE '%ALERT%'
                 OR action IN ('UNAUTHORIZED_ACCESS', 'SUSPICIOUS_LOGIN', 'PERMISSION_REVOKED')
               )
             ORDER BY created_at_utc DESC
             LIMIT 10`,
            [aeId]
          );

          for (const sec of securityAuditRows.rows) {
            const dedupeKey = `security_alert_${sec.id}`;
            const insRes = await tx.query<{
              id: string;
              principal_id: string;
              accounting_entity_id: string | null;
              category: string;
              severity: string;
              title: string;
              body: string;
              dedupe_key: string;
              status: string;
              read_at_utc: unknown;
              dismissed_at_utc: unknown;
              metadata_json: Record<string, unknown>;
              created_at_utc: unknown;
            }>(
              `INSERT INTO public.notifications (
                 id, principal_id, accounting_entity_id, category, severity,
                 title, body, dedupe_key, status, metadata_json, created_at_utc
               ) VALUES (
                 $1, $2, $3, 'SECURITY_ALERT', 'CRITICAL', $4, $5, $6, 'unread', $7::jsonb, $8
               )
               ON CONFLICT (principal_id, dedupe_key) DO NOTHING
               RETURNING id, principal_id, accounting_entity_id, category, severity,
                         title, body, dedupe_key, status, read_at_utc, dismissed_at_utc,
                         metadata_json, created_at_utc`,
              [
                randomUUID(),
                principalId,
                aeId,
                `Security Alert: ${sec.action}`,
                sec.summary,
                dedupeKey,
                JSON.stringify({ audit_log_id: sec.id, action: sec.action }),
                nowUtcIso,
              ]
            );

            if (insRes.rows[0]) {
              const r = insRes.rows[0];
              generatedAlerts.push({
                id: r.id,
                principal_id: r.principal_id,
                accounting_entity_id: r.accounting_entity_id,
                category: r.category as NotificationCategory,
                severity: r.severity as NotificationSeverity,
                title: r.title,
                body: r.body,
                dedupe_key: r.dedupe_key,
                status: r.status as NotificationStatus,
                read_at_utc: null,
                dismissed_at_utc: null,
                metadata: r.metadata_json ?? {},
                created_at_utc: normalizeIsoTs(r.created_at_utc),
              });
            }
          }

          return {
            accounting_entity_id: aeId,
            evaluated_at_utc: nowUtcIso,
            alerts_generated_count: generatedAlerts.length,
            alerts: generatedAlerts,
            channel_results: {
              in_app: { attempted: true, status: "DELIVERED" },
              email: {
                attempted: false,
                status: "PROVIDER_NOT_CONFIGURED",
                reason: "Email provider is not configured (fail-closed).",
              },
              sms: {
                attempted: false,
                status: "PROVIDER_NOT_CONFIGURED",
                reason: "SMS provider is not configured (fail-closed).",
              },
              browser_push: {
                attempted: false,
                status: "PROVIDER_NOT_CONFIGURED",
                reason: "Browser Push VAPID provider is not configured (fail-closed).",
              },
            },
          };
        }, principalId);
      } catch (err) {
        mapWave2bPgError(err);
      }
    },
  };
}
