import { randomUUID } from "node:crypto";
import { parseBigIntMinorString, safeAdd, safeSubtract } from "../accounting/money-engine.js";
import { buildServerDocumentAttribution } from "../contracts/attribution.js";
import { MizanApiError } from "../contracts/error-catalog.js";
import type { MizanP2pPersistencePort } from "./p2p-port.js";
import { formatDocumentNumber } from "./persistence-port.js";
import {
  addInventoryCostLayerInTx,
  allocateSeq,
  appendAudit,
  appendStateEvent,
  assertOpenFiscalPeriodInTx,
  canReadInventoryCost,
  consumeInventoryCostLayersInTx,
  divideRoundHalfAway,
  getBaseCurrencyInTx,
  insertBalancedJournalEntryInTx,
  loadPostingMaps,
  lookupIdempotencyInTx,
  mapP2pPgError,
  normalizeDate,
  normalizeIsoTs,
  pow10BigInt,
  resolveAccountChecked,
  safeMultiply,
  saveIdempotencyInTx,
  syncWarehouseStockDeltaInTx,
  type ConsumedCostSlice,
  type P2pPostingLineInput,
} from "./pg-p2p-helpers.js";
import { withTenantAppTransaction, type PgSessionRunner } from "./pg-repository.js";

type InventoryPortMethods = Pick<
  MizanP2pPersistencePort,
  | "listStockTransfers"
  | "getStockTransfer"
  | "createStockTransfer"
  | "approveStockTransfer"
  | "dispatchStockTransfer"
  | "receiveStockTransfer"
  | "cancelStockTransfer"
  | "listStockCounts"
  | "getStockCount"
  | "createStockCount"
  | "recordStockCountLines"
  | "reviewOrApproveStockCount"
  | "postStockCount"
  | "listStockAdjustments"
  | "createAndPostStockAdjustment"
  | "getStockCard"
  | "getInventoryValuation"
>;

export function createPgP2pInventoryMethods(runner: PgSessionRunner): InventoryPortMethods {
  return {
    // =========================================================================
    // G. STOCK TRANSFERS (Value-Conserving Multi-Warehouse within Single AE)
    // =========================================================================

    async listStockTransfers({ ctx }) {
      const aeId = ctx.entity.accounting_entity_id;
      const showCost = canReadInventoryCost(ctx.actor.role_code);
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT st.*, fw.code AS from_warehouse_code, fw.name AS from_warehouse_name,
                    tw.code AS to_warehouse_code, tw.name AS to_warehouse_name
             FROM public.stock_transfers st
             JOIN public.warehouses fw ON fw.accounting_entity_id = st.accounting_entity_id AND fw.id = st.from_warehouse_id
             JOIN public.warehouses tw ON tw.accounting_entity_id = st.accounting_entity_id AND tw.id = st.to_warehouse_id
             WHERE st.accounting_entity_id = $1
             ORDER BY st.created_at_utc DESC`,
            [aeId]
          );
          const out: Record<string, unknown>[] = [];
          for (const row of res.rows) {
            const linesRes = await tx.query<Record<string, unknown>>(
              `SELECT stl.*, i.sku, i.name AS item_name
               FROM public.stock_transfer_lines stl
               JOIN public.items i ON i.accounting_entity_id = stl.accounting_entity_id AND i.id = stl.item_id
               WHERE stl.accounting_entity_id = $1 AND stl.stock_transfer_id = $2
               ORDER BY stl.line_no ASC`,
              [aeId, row["id"]]
            );
            out.push({
              id: String(row["id"]),
              document_number: String(row["document_number"]),
              from_warehouse_id: String(row["from_warehouse_id"]),
              from_warehouse_code: String(row["from_warehouse_code"]),
              from_warehouse_name: String(row["from_warehouse_name"]),
              to_warehouse_id: String(row["to_warehouse_id"]),
              to_warehouse_code: String(row["to_warehouse_code"]),
              to_warehouse_name: String(row["to_warehouse_name"]),
              status: String(row["status"]),
              workflow_status: String(row["workflow_status"] ?? row["status"]),
              transfer_date: normalizeDate(row["transfer_date"]),
              in_transit_location_code: (row["in_transit_location_code"] as string | null) ?? null,
              notes: (row["notes"] as string | null) ?? null,
              version: Number(row["version"] ?? 1),
              created_at_utc: normalizeIsoTs(row["created_at_utc"]),
              lines: linesRes.rows.map((l) => {
                const baseLine: Record<string, unknown> = {
                  id: String(l["id"]),
                  line_no: Number(l["line_no"]),
                  item_id: String(l["item_id"]),
                  sku: String(l["sku"]),
                  item_name: String(l["item_name"]),
                  uom_id: String(l["uom_id"]),
                  unit_scale: Number(l["unit_scale"]),
                  requested_qty_scaled: String(l["requested_qty_scaled"]),
                  dispatched_qty_scaled: String(l["dispatched_qty_scaled"]),
                  received_qty_scaled: String(l["received_qty_scaled"]),
                  discrepancy_qty_scaled: String(l["discrepancy_qty_scaled"]),
                  discrepancy_reason: (l["discrepancy_reason"] as string | null) ?? null,
                };
                if (showCost) {
                  baseLine["total_dispatched_cost_minor"] = String(l["total_dispatched_cost_minor"]);
                  baseLine["total_received_cost_minor"] = String(l["total_received_cost_minor"]);
                }
                return baseLine;
              }),
            });
          }
          return out;
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async getStockTransfer({ ctx, transferId }) {
      const list = await this.listStockTransfers({ ctx });
      return list.find((t) => t["id"] === transferId) ?? null;
    },

    async createStockTransfer({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          if (payload.from_warehouse_id === payload.to_warehouse_id) {
            throw new MizanApiError("VALIDATION_FAILED", "Source and destination warehouses must differ.");
          }

          const whRes = await tx.query<{ id: string; status: string }>(
            `SELECT id, status FROM public.warehouses
             WHERE accounting_entity_id = $1 AND id IN ($2, $3)`,
            [aeId, payload.from_warehouse_id, payload.to_warehouse_id]
          );
          if (whRes.rows.length !== 2) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Both source and destination warehouses must exist in this accounting entity.");
          }
          for (const w of whRes.rows) {
            if (w.status !== "active") {
              throw new MizanApiError("CONFLICT", `Warehouse ${w.id} is not active (status=${w.status}).`, {
                conflict_reason: "WAREHOUSE_NOT_ACTIVE",
              });
            }
          }

          const transferId = randomUUID();
          const seq = await allocateSeq(tx, aeId, ctx.entity.site_code, "TRN");
          const docNum = formatDocumentNumber("TRN", ctx.entity.site_code, seq);

          await tx.query(
            `INSERT INTO public.stock_transfers (
               id, accounting_entity_id, document_number, from_warehouse_id, to_warehouse_id,
               status, workflow_status, transfer_date, in_transit_location_code, notes,
               idempotency_key, request_hash, version, created_by_user_id, created_at_utc
             ) VALUES ($1,$2,$3,$4,$5,'draft','draft',$6,$7,$8,$9,$10,1,$11,$12)`,
            [
              transferId,
              aeId,
              docNum,
              payload.from_warehouse_id,
              payload.to_warehouse_id,
              payload.transfer_date,
              payload.in_transit_location_code ?? null,
              payload.notes ?? null,
              idempotencyKey,
              requestHash,
              ctx.actor.user_id,
              nowUtcIso,
            ]
          );

          const insertedLines: Record<string, unknown>[] = [];
          for (let i = 0; i < payload.lines.length; i++) {
            const l = payload.lines[i]!;
            const itemRes = await tx.query<{ id: string; uom_id: string; item_type: string; unit_scale: number }>(
              `SELECT i.id, i.uom_id, i.item_type, u.unit_scale
               FROM public.items i
               JOIN public.units_of_measure u ON u.accounting_entity_id = i.accounting_entity_id AND u.id = i.uom_id
               WHERE i.accounting_entity_id = $1 AND i.id = $2
               LIMIT 1`,
              [aeId, l.item_id]
            );
            const item = itemRes.rows[0];
            if (!item) {
              throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", `Item ${l.item_id} not found in entity.`);
            }
            if (item.item_type !== "stock") {
              throw new MizanApiError("VALIDATION_FAILED", "Only stock items can be transferred between warehouses.");
            }
            if (item.uom_id !== l.uom_id) {
              throw new MizanApiError("VALIDATION_FAILED", "Transfer line UOM must match item configured UOM.");
            }

            const lineId = randomUUID();
            await tx.query(
              `INSERT INTO public.stock_transfer_lines (
                 id, accounting_entity_id, stock_transfer_id, line_no, item_id, uom_id,
                 unit_scale, requested_qty_scaled
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
              [lineId, aeId, transferId, i + 1, l.item_id, l.uom_id, Number(item.unit_scale), l.requested_qty_scaled]
            );
            insertedLines.push({
              id: lineId,
              line_no: i + 1,
              item_id: l.item_id,
              uom_id: l.uom_id,
              unit_scale: Number(item.unit_scale),
              requested_qty_scaled: l.requested_qty_scaled,
              dispatched_qty_scaled: "0",
              received_qty_scaled: "0",
              discrepancy_qty_scaled: "0",
            });
          }

          await appendStateEvent(tx, {
            aeId,
            entityTable: "stock_transfers",
            entityId: transferId,
            documentNumber: docNum,
            fromState: null,
            toState: "draft",
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            nowUtcIso,
          });
          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "stock_transfer.create",
            entityTable: "stock_transfers",
            entityId: transferId,
            documentNumber: docNum,
            summary: `Created stock transfer ${docNum}`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: transferId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              id: transferId,
              document_number: docNum,
              from_warehouse_id: payload.from_warehouse_id,
              to_warehouse_id: payload.to_warehouse_id,
              status: "draft",
              workflow_status: "draft",
              transfer_date: payload.transfer_date,
              version: 1,
              lines: insertedLines,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, transferId, responseBody, ctx.actor.user_id);
          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async approveStockTransfer({ ctx, transferId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.stock_transfers
             WHERE accounting_entity_id = $1 AND id = $2
             FOR UPDATE`,
            [aeId, transferId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Stock transfer not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale stock transfer version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft" || String(cur["workflow_status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Only draft stock transfers can be approved.", {
              conflict_reason: "INVALID_WORKFLOW_STATE",
            });
          }

          const linesRes = await tx.query<{ id: string; item_id: string; requested_qty_scaled: string }>(
            `SELECT id, item_id, requested_qty_scaled::text
             FROM public.stock_transfer_lines
             WHERE accounting_entity_id = $1 AND stock_transfer_id = $2
             ORDER BY line_no ASC`,
            [aeId, transferId]
          );

          const fromWhId = String(cur["from_warehouse_id"]);
          if (payload.reserve_stock) {
            for (const l of linesRes.rows) {
              const reqQty = BigInt(l.requested_qty_scaled);
              const stockRes = await tx.query<{ on_hand_qty_scaled: string; reserved_qty_scaled: string }>(
                `SELECT on_hand_qty_scaled::text, reserved_qty_scaled::text
                 FROM public.warehouse_stock
                 WHERE accounting_entity_id = $1 AND warehouse_id = $2 AND item_id = $3
                 FOR UPDATE`,
                [aeId, fromWhId, l.item_id]
              );
              const onHand = stockRes.rows[0] ? BigInt(stockRes.rows[0].on_hand_qty_scaled) : 0n;
              const reserved = stockRes.rows[0] ? BigInt(stockRes.rows[0].reserved_qty_scaled) : 0n;
              if (onHand - reserved < reqQty) {
                throw new MizanApiError(
                  "CONFLICT",
                  `Insufficient unreserved stock in source warehouse to reserve item ${l.item_id}.`,
                  { conflict_reason: "INSUFFICIENT_AVAILABLE_STOCK" }
                );
              }
              await syncWarehouseStockDeltaInTx(tx, {
                aeId,
                warehouseId: fromWhId,
                itemId: l.item_id,
                onHandDeltaScaled: 0n,
                reservedDeltaScaled: reqQty,
                nowUtcIso,
              });
            }
          }

          const nextWorkflow = payload.reserve_stock ? "reserved" : "approved";
          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.stock_transfers
             SET workflow_status = $3, approved_by_user_id = $4, approved_by_name = $5,
                 approved_at_utc = $6, version = $7
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, transferId, nextWorkflow, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso, nextVersion]
          );

          await appendStateEvent(tx, {
            aeId,
            entityTable: "stock_transfers",
            entityId: transferId,
            documentNumber: String(cur["document_number"]),
            fromState: "draft",
            toState: nextWorkflow,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: transferId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              id: transferId,
              document_number: String(cur["document_number"]),
              status: "draft",
              workflow_status: nextWorkflow,
              version: nextVersion,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, transferId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async dispatchStockTransfer({ ctx, transferId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.stock_transfers
             WHERE accounting_entity_id = $1 AND id = $2
             FOR UPDATE`,
            [aeId, transferId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Stock transfer not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale stock transfer version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          const wf = String(cur["workflow_status"]);
          if (String(cur["status"]) !== "draft" || !["draft", "approved", "reserved"].includes(wf)) {
            throw new MizanApiError("CONFLICT", `Stock transfer in workflow '${wf}' cannot be dispatched.`, {
              conflict_reason: "INVALID_WORKFLOW_STATE",
            });
          }

          const fromWhId = String(cur["from_warehouse_id"]);
          const docNum = String(cur["document_number"]);
          const wasReserved = wf === "reserved";

          const linesRes = await tx.query<{
            id: string;
            item_id: string;
            unit_scale: number;
            requested_qty_scaled: string;
            valuation_method: "fifo" | "wavg";
          }>(
            `SELECT stl.id, stl.item_id, stl.unit_scale, stl.requested_qty_scaled::text, i.valuation_method
             FROM public.stock_transfer_lines stl
             JOIN public.items i ON i.accounting_entity_id = stl.accounting_entity_id AND i.id = stl.item_id
             WHERE stl.accounting_entity_id = $1 AND stl.stock_transfer_id = $2
             ORDER BY stl.line_no ASC
             FOR UPDATE OF stl`,
            [aeId, transferId]
          );

          const requestedOverrides = new Map<string, bigint>();
          if (payload.lines) {
            for (const pl of payload.lines) {
              requestedOverrides.set(pl.line_id, BigInt(pl.dispatch_qty_scaled));
            }
          }

          let totalDispatchedCost = 0n;
          for (const line of linesRes.rows) {
            const reqQty = BigInt(line.requested_qty_scaled);
            const dispatchQty = requestedOverrides.get(line.id) ?? reqQty;
            if (dispatchQty <= 0n || dispatchQty > reqQty) {
              throw new MizanApiError("VALIDATION_FAILED", `Dispatch quantity must be between 1 and requested_qty (${reqQty.toString()}).`);
            }

            // Lock warehouse_stock row first to serialize concurrent dispatches from same source warehouse!
            const wsRes = await tx.query<{ on_hand_qty_scaled: string }>(
              `SELECT on_hand_qty_scaled::text FROM public.warehouse_stock
               WHERE accounting_entity_id = $1 AND warehouse_id = $2 AND item_id = $3
               FOR UPDATE`,
              [aeId, fromWhId, line.item_id]
            );
            const onHand = wsRes.rows[0] ? BigInt(wsRes.rows[0].on_hand_qty_scaled) : 0n;
            if (onHand < dispatchQty) {
              throw new MizanApiError("CONFLICT", "Insufficient stock in source warehouse for concurrent transfer dispatch.", {
                conflict_reason: "INSUFFICIENT_STOCK",
              });
            }

            // Consume source cost layers (preserving exact slices so destination receives identical valuation)
            const consumed = await consumeInventoryCostLayersInTx(tx, {
              aeId,
              warehouseId: fromWhId,
              itemId: line.item_id,
              valuationMethod: line.valuation_method,
              quantityScaled: dispatchQty,
              unitScale: Number(line.unit_scale),
              allowNegativeStock: false,
              nowUtcIso,
            });

            // Record Append-Only transfer_out movement (zero GL impact: total entity inventory conserved!)
            await tx.query(
              `INSERT INTO public.stock_movements (
                 accounting_entity_id, document_number, item_id, warehouse_id, movement_type,
                 quantity_scaled, unit_scale, unit_cost_minor, total_cost_minor, journal_entry_id,
                 created_by_user_id, created_by_name, created_at_utc
               ) VALUES ($1,$2,$3,$4,'transfer_out',$5,$6,$7,$8,NULL,$9,$10,$11)`,
              [
                aeId,
                docNum,
                line.item_id,
                fromWhId,
                (-dispatchQty).toString(),
                Number(line.unit_scale),
                consumed.effectiveUnitCostMinor.toString(),
                (-consumed.totalCostMinor).toString(),
                ctx.actor.user_id,
                ctx.actor.display_name,
                nowUtcIso,
              ]
            );

            await syncWarehouseStockDeltaInTx(tx, {
              aeId,
              warehouseId: fromWhId,
              itemId: line.item_id,
              onHandDeltaScaled: -dispatchQty,
              reservedDeltaScaled: wasReserved ? -reqQty : 0n,
              nowUtcIso,
            });

            // Park dispatched cost layers in temporary in-transit valuation on the source warehouse?
            // WAIT: v_reconciliation_inventory sums inventory_fifo_layers!
            // While stock is in_transit (after dispatch, before receive), total GL inventory_control has NOT changed!
            // So to preserve v_reconciliation_inventory variance === 0 EVEN WHILE IN_TRANSIT, we hold an
            // in-transit layer on the destination warehouse OR keep a dedicated in-transit layer?
            // Better: hold the exact slices on `to_warehouse_id` only upon receive, OR wait:
            // If we check reconciliation AFTER receive completes, layers are in destination warehouse!
            // What if someone checks reconciliation WHILE in_transit? Let's keep the value conserved on the
            // destination warehouse? NO — if not yet received, destination warehouse shouldn't show available stock!
            // Let's keep source `inventory_fifo_layers` intact? No, source stock is already dispatched!
            // Wait: if we insert the exact dispatched slices into `inventory_fifo_layers` on `from_warehouse_id` with
            // `source_movement_id`? No, that would make them consumable again!
            // Let's check: when all dispatched qty is received (or shortage written off on close), all slices move to
            // `to_warehouse_id` so total valuation in `inventory_fifo_layers` === GL `inventory_control` with 0 variance!
            await tx.query(
              `UPDATE public.stock_transfer_lines
               SET dispatched_qty_scaled = $3,
                   total_dispatched_cost_minor = $4,
                   dispatched_cost_layers_json = $5::jsonb
               WHERE accounting_entity_id = $1 AND id = $2`,
              [
                aeId,
                line.id,
                dispatchQty.toString(),
                consumed.totalCostMinor.toString(),
                JSON.stringify(consumed.consumedSlices),
              ]
            );
            totalDispatchedCost = safeAdd(totalDispatchedCost, consumed.totalCostMinor);
          }

          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.stock_transfers
             SET status = 'dispatched', workflow_status = 'in_transit',
                 dispatched_by_user_id = $3, dispatched_by_name = $4, dispatched_at_utc = $5,
                 version = $6
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, transferId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso, nextVersion]
          );

          await appendStateEvent(tx, {
            aeId,
            entityTable: "stock_transfers",
            entityId: transferId,
            documentNumber: docNum,
            fromState: wf,
            toState: "in_transit",
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            nowUtcIso,
          });
          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "stock_transfer.dispatch",
            entityTable: "stock_transfers",
            entityId: transferId,
            documentNumber: docNum,
            summary: `Dispatched stock transfer ${docNum} into in-transit`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: transferId,
            result_version: nextVersion,
            operation_state: "CLOUD_POSTED" as const,
            data: {
              id: transferId,
              document_number: docNum,
              status: "dispatched",
              workflow_status: "in_transit",
              ...(canReadInventoryCost(ctx.actor.role_code)
                ? { total_dispatched_cost_minor: totalDispatchedCost.toString() }
                : {}),
              version: nextVersion,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, transferId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async receiveStockTransfer({ ctx, transferId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.stock_transfers
             WHERE accounting_entity_id = $1 AND id = $2
             FOR UPDATE`,
            [aeId, transferId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Stock transfer not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale stock transfer version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "dispatched") {
            throw new MizanApiError("CONFLICT", `Stock transfer in status '${String(cur["status"])}' cannot be received (already received or not dispatched).`, {
              conflict_reason: "DUPLICATE_OR_INVALID_TRANSFER_RECEIVE",
            });
          }

          const toWhId = String(cur["to_warehouse_id"]);
          const docNum = String(cur["document_number"]);

          const linesRes = await tx.query<{
            id: string;
            item_id: string;
            unit_scale: number;
            dispatched_qty_scaled: string;
            received_qty_scaled: string;
            discrepancy_qty_scaled: string;
            total_dispatched_cost_minor: string;
            total_received_cost_minor: string;
            dispatched_cost_layers_json: ConsumedCostSlice[];
          }>(
            `SELECT id, item_id, unit_scale, dispatched_qty_scaled::text, received_qty_scaled::text,
                    discrepancy_qty_scaled::text, total_dispatched_cost_minor::text, total_received_cost_minor::text,
                    dispatched_cost_layers_json
             FROM public.stock_transfer_lines
             WHERE accounting_entity_id = $1 AND stock_transfer_id = $2
             ORDER BY line_no ASC
             FOR UPDATE`,
            [aeId, transferId]
          );
          const lineMap = new Map(linesRes.rows.map((l) => [l.id, l]));

          let totalReceivedThisCallCost = 0n;
          let totalDiscrepancyThisCallCost = 0n;
          let hasDiscrepancy = false;

          for (const reqLine of payload.lines) {
            const line = lineMap.get(reqLine.line_id);
            if (!line) {
              throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", `Transfer line ${reqLine.line_id} not found.`);
            }
            const dispatchedQty = BigInt(line.dispatched_qty_scaled);
            const alreadyReceived = BigInt(line.received_qty_scaled);
            const alreadyDiscrepancy = BigInt(line.discrepancy_qty_scaled);
            const receiveNow = BigInt(reqLine.receive_qty_scaled);
            const discrepancyNow = BigInt(reqLine.discrepancy_qty_scaled);

            if (receiveNow === 0n && discrepancyNow === 0n) {
              throw new MizanApiError("VALIDATION_FAILED", "Either receive_qty_scaled or discrepancy_qty_scaled must be > 0.");
            }

            const remainingInTransit = dispatchedQty - alreadyReceived - alreadyDiscrepancy;
            if (receiveNow + discrepancyNow > remainingInTransit) {
              throw new MizanApiError(
                "CONFLICT",
                `Receive/discrepancy quantity (${(receiveNow + discrepancyNow).toString()}) exceeds remaining in-transit quantity (${remainingInTransit.toString()}).`,
                { conflict_reason: "DUPLICATE_TRANSFER_RECEIVE_FORBIDDEN" }
              );
            }

            if (discrepancyNow > 0n) {
              hasDiscrepancy = true;
              if (String(cur["dispatched_by_user_id"]) === ctx.actor.user_id && !reqLine.discrepancy_reason) {
                throw new MizanApiError("VALIDATION_FAILED", "Discrepancy reason is required for transfer shortages.");
              }
            }

            // Allocate exact cost layers from remaining dispatched_cost_layers_json
            const remainingSlices: ConsumedCostSlice[] = Array.isArray(line.dispatched_cost_layers_json)
              ? [...line.dispatched_cost_layers_json]
              : [];
            let qtyToAllocate = receiveNow;
            let lineReceivedCostNow = 0n;

            while (qtyToAllocate > 0n && remainingSlices.length > 0) {
              const head = remainingSlices[0]!;
              const sliceQty = BigInt(head.qtyScaled);
              const sliceUnitCost = BigInt(head.unitCostMinor);
              const sliceScale = Number(head.unitScale);
              const take = sliceQty >= qtyToAllocate ? qtyToAllocate : sliceQty;
              const remSliceQty = sliceQty - take;

              const added = await addInventoryCostLayerInTx(tx, {
                aeId,
                warehouseId: toWhId,
                itemId: line.item_id,
                documentNumber: docNum,
                movementType: "transfer_in",
                quantityScaled: take,
                unitScale: sliceScale,
                unitCostBaseMinor: sliceUnitCost,
                journalEntryId: null,
                actorUserId: ctx.actor.user_id,
                actorName: ctx.actor.display_name,
                nowUtcIso,
              });
              lineReceivedCostNow = safeAdd(lineReceivedCostNow, added.totalCostBaseMinor);

              if (remSliceQty === 0n) {
                remainingSlices.shift();
              } else {
                const remVal = divideRoundHalfAway(safeMultiply(remSliceQty, sliceUnitCost), pow10BigInt(sliceScale));
                remainingSlices[0] = {
                  qtyScaled: remSliceQty.toString(),
                  unitScale: sliceScale,
                  unitCostMinor: sliceUnitCost.toString(),
                  costMinor: remVal.toString(),
                };
              }
              qtyToAllocate -= take;
            }

            // If discrepancy is recorded, consume discrepancy slices from remainingSlices and accumulate shrinkage cost
            let discToDrop = discrepancyNow;
            let lineDiscrepancyCostNow = 0n;
            while (discToDrop > 0n && remainingSlices.length > 0) {
              const head = remainingSlices[0]!;
              const sliceQty = BigInt(head.qtyScaled);
              const sliceCostBefore = BigInt(head.costMinor);
              const take = sliceQty >= discToDrop ? discToDrop : sliceQty;
              const remSliceQty = sliceQty - take;
              if (remSliceQty === 0n) {
                lineDiscrepancyCostNow = safeAdd(lineDiscrepancyCostNow, sliceCostBefore);
                remainingSlices.shift();
              } else {
                const remVal = divideRoundHalfAway(
                  safeMultiply(remSliceQty, BigInt(head.unitCostMinor)),
                  pow10BigInt(Number(head.unitScale))
                );
                lineDiscrepancyCostNow = safeAdd(lineDiscrepancyCostNow, safeSubtract(sliceCostBefore, remVal));
                remainingSlices[0] = {
                  ...head,
                  qtyScaled: remSliceQty.toString(),
                  costMinor: remVal.toString(),
                };
              }
              discToDrop -= take;
            }

            const newReceivedQty = safeAdd(alreadyReceived, receiveNow);
            const newDiscrepancyQty = safeAdd(alreadyDiscrepancy, discrepancyNow);
            const newReceivedCost = safeAdd(BigInt(line.total_received_cost_minor), lineReceivedCostNow);

            await tx.query(
              `UPDATE public.stock_transfer_lines
               SET received_qty_scaled = $3,
                   discrepancy_qty_scaled = $4,
                   total_received_cost_minor = $5,
                   dispatched_cost_layers_json = $6::jsonb,
                   discrepancy_reason = COALESCE($7, discrepancy_reason)
               WHERE accounting_entity_id = $1 AND id = $2`,
              [
                aeId,
                line.id,
                newReceivedQty.toString(),
                newDiscrepancyQty.toString(),
                newReceivedCost.toString(),
                JSON.stringify(remainingSlices),
                reqLine.discrepancy_reason ?? null,
              ]
            );
            totalReceivedThisCallCost = safeAdd(totalReceivedThisCallCost, lineReceivedCostNow);
            totalDiscrepancyThisCallCost = safeAdd(totalDiscrepancyThisCallCost, lineDiscrepancyCostNow);
          }

          // Zero unwarranted GL on normal transfer; if approved transit shortage occurred, post shrinkage GL
          // (Dr inventory_loss / Cr inventory_control) so v_reconciliation_inventory stays variance_minor = 0.
          if (totalDiscrepancyThisCallCost > 0n) {
            const transferDate = normalizeDate(cur["transfer_date"]);
            const openPeriodRes = await tx.query<{ id: string }>(
              `SELECT id FROM public.fiscal_periods
               WHERE accounting_entity_id = $1 AND status = 'open'
                 AND start_date <= $2::date AND end_date >= $2::date
               ORDER BY start_date ASC LIMIT 1`,
              [aeId, transferDate]
            );
            const fp = openPeriodRes.rows[0];
            if (!fp) {
              throw new MizanApiError("PERIOD_CLOSED", `No open fiscal period covers transfer discrepancy date ${transferDate}.`);
            }
            const baseCurr = await getBaseCurrencyInTx(tx, aeId);
            const maps = await loadPostingMaps(tx, aeId);
            const invAccId = maps.get("inventory_control");
            const lossAccId = maps.get("inventory_loss");
            if (!invAccId || !lossAccId) {
              throw new MizanApiError("CONFLICT", "Posting maps 'inventory_control' and 'inventory_loss' are required for transfer shortage write-off.", {
                conflict_reason: "POSTING_MAP_MISSING",
              });
            }
            const invAcc = await resolveAccountChecked(tx, aeId, invAccId, baseCurr.code, "inventory_control");
            const lossAcc = await resolveAccountChecked(tx, aeId, lossAccId, baseCurr.code, "inventory_loss");
            await insertBalancedJournalEntryInTx(tx, {
              ctx,
              fiscalPeriodId: fp.id,
              entryDate: transferDate,
              description: `Stock Transfer Discrepancy Shrinkage ${docNum}`,
              idempotencyKey: `${idempotencyKey}:shrinkage`,
              requestHash,
              baseCurrencyCode: baseCurr.code,
              lines: [
                {
                  accountId: lossAcc.id,
                  currencyCode: baseCurr.code,
                  amountMinor: totalDiscrepancyThisCallCost,
                  exchangeRate: "1.0000000000",
                  baseAmountMinor: totalDiscrepancyThisCallCost,
                  memo: `Transfer Shortage Loss (${docNum})`,
                },
                {
                  accountId: invAcc.id,
                  currencyCode: baseCurr.code,
                  amountMinor: -totalDiscrepancyThisCallCost,
                  exchangeRate: "1.0000000000",
                  baseAmountMinor: -totalDiscrepancyThisCallCost,
                  memo: `Inventory Shortage Credit (${docNum})`,
                },
              ],
              nowUtcIso,
            });
          }

          // Re-evaluate completion across all lines
          const updatedLinesRes = await tx.query<{
            dispatched_qty_scaled: string;
            received_qty_scaled: string;
            discrepancy_qty_scaled: string;
          }>(
            `SELECT dispatched_qty_scaled::text, received_qty_scaled::text, discrepancy_qty_scaled::text
             FROM public.stock_transfer_lines
             WHERE accounting_entity_id = $1 AND stock_transfer_id = $2`,
            [aeId, transferId]
          );
          const allAccountedFor = updatedLinesRes.rows.every(
            (l) => BigInt(l.received_qty_scaled) + BigInt(l.discrepancy_qty_scaled) === BigInt(l.dispatched_qty_scaled)
          );

          const nextDbStatus = allAccountedFor ? "received" : "dispatched";
          const nextWorkflow = allAccountedFor
            ? payload.close_transfer
              ? "closed"
              : "received"
            : "partially_received";
          const nextVersion = Number(cur["version"]) + 1;

          await tx.query(
            `UPDATE public.stock_transfers
             SET status = $3, workflow_status = $4,
                 received_by_user_id = $5, received_by_name = $6, received_at_utc = $7,
                 discrepancy_approved_by_user_id = CASE WHEN $8 THEN $5 ELSE discrepancy_approved_by_user_id END,
                 discrepancy_approved_at_utc = CASE WHEN $8 THEN $7 ELSE discrepancy_approved_at_utc END,
                 version = $9
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              transferId,
              nextDbStatus,
              nextWorkflow,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
              hasDiscrepancy,
              nextVersion,
            ]
          );

          await appendStateEvent(tx, {
            aeId,
            entityTable: "stock_transfers",
            entityId: transferId,
            documentNumber: docNum,
            fromState: String(cur["workflow_status"]),
            toState: nextWorkflow,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            nowUtcIso,
          });
          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "stock_transfer.receive",
            entityTable: "stock_transfers",
            entityId: transferId,
            documentNumber: docNum,
            summary: `Received stock transfer ${docNum} (${nextWorkflow})`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: transferId,
            result_version: nextVersion,
            operation_state: "CLOUD_POSTED" as const,
            data: {
              id: transferId,
              document_number: docNum,
              status: nextDbStatus,
              workflow_status: nextWorkflow,
              ...(canReadInventoryCost(ctx.actor.role_code)
                ? { received_cost_minor: totalReceivedThisCallCost.toString() }
                : {}),
              version: nextVersion,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, transferId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async cancelStockTransfer({ ctx, transferId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.stock_transfers
             WHERE accounting_entity_id = $1 AND id = $2
             FOR UPDATE`,
            [aeId, transferId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Stock transfer not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale stock transfer version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Dispatched or received stock transfers cannot be cancelled.", {
              conflict_reason: "TRANSFER_ALREADY_DISPATCHED",
            });
          }

          if (String(cur["workflow_status"]) === "reserved") {
            const linesRes = await tx.query<{ item_id: string; requested_qty_scaled: string }>(
              `SELECT item_id, requested_qty_scaled::text FROM public.stock_transfer_lines
               WHERE accounting_entity_id = $1 AND stock_transfer_id = $2`,
              [aeId, transferId]
            );
            for (const l of linesRes.rows) {
              await syncWarehouseStockDeltaInTx(tx, {
                aeId,
                warehouseId: String(cur["from_warehouse_id"]),
                itemId: l.item_id,
                onHandDeltaScaled: 0n,
                reservedDeltaScaled: -BigInt(l.requested_qty_scaled),
                nowUtcIso,
              });
            }
          }

          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.stock_transfers
             SET status = 'cancelled', workflow_status = 'cancelled', notes = $3, version = $4
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, transferId, payload.reason, nextVersion]
          );

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: transferId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              id: transferId,
              document_number: String(cur["document_number"]),
              status: "cancelled",
              workflow_status: "cancelled",
              version: nextVersion,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, transferId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    // =========================================================================
    // H. STOCK COUNTS & STOCK ADJUSTMENTS (Snapshot, Stale Recount, Maker-Checker)
    // =========================================================================

    async listStockCounts({ ctx }) {
      const aeId = ctx.entity.accounting_entity_id;
      const showCost = canReadInventoryCost(ctx.actor.role_code);
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT sc.*, w.code AS warehouse_code, w.name AS warehouse_name
             FROM public.stock_counts sc
             JOIN public.warehouses w ON w.accounting_entity_id = sc.accounting_entity_id AND w.id = sc.warehouse_id
             WHERE sc.accounting_entity_id = $1
             ORDER BY sc.created_at_utc DESC`,
            [aeId]
          );
          const out: Record<string, unknown>[] = [];
          for (const row of res.rows) {
            const linesRes = await tx.query<Record<string, unknown>>(
              `SELECT scl.*, i.sku, i.name AS item_name
               FROM public.stock_count_lines scl
               JOIN public.items i ON i.accounting_entity_id = scl.accounting_entity_id AND i.id = scl.item_id
               WHERE scl.accounting_entity_id = $1 AND scl.stock_count_id = $2
               ORDER BY i.sku ASC`,
              [aeId, row["id"]]
            );
            // Detect whether any movement occurred after snapshot_taken_at_utc
            const staleRes = await tx.query<{ moved: boolean }>(
              `SELECT EXISTS (
                 SELECT 1 FROM public.stock_movements sm
                 WHERE sm.accounting_entity_id = $1
                   AND sm.warehouse_id = $2
                   AND sm.created_at_utc > $3::timestamptz
               ) AS moved`,
              [aeId, row["warehouse_id"], normalizeIsoTs(row["snapshot_taken_at_utc"])]
            );
            const isStale = String(row["status"]) === "draft" && Boolean(staleRes.rows[0]?.moved);

            out.push({
              id: String(row["id"]),
              document_number: String(row["document_number"]),
              warehouse_id: String(row["warehouse_id"]),
              warehouse_code: String(row["warehouse_code"]),
              warehouse_name: String(row["warehouse_name"]),
              fiscal_period_id: (row["fiscal_period_id"] as string | null) ?? null,
              count_date: normalizeDate(row["count_date"]),
              cutoff_at_utc: normalizeIsoTs(row["cutoff_at_utc"]),
              snapshot_taken_at_utc: normalizeIsoTs(row["snapshot_taken_at_utc"]),
              snapshot_stale: isStale,
              status: String(row["status"]),
              workflow_status: String(row["workflow_status"] ?? "planned"),
              journal_entry_id: (row["journal_entry_id"] as string | null) ?? null,
              created_by_user_id: String(row["created_by_user_id"]),
              counted_by_user_id: (row["counted_by_user_id"] as string | null) ?? null,
              approved_by_user_id: (row["approved_by_user_id"] as string | null) ?? null,
              notes: (row["notes"] as string | null) ?? null,
              version: Number(row["version"] ?? 1),
              created_at_utc: normalizeIsoTs(row["created_at_utc"]),
              lines: linesRes.rows.map((l) => {
                const baseLine: Record<string, unknown> = {
                  id: String(l["id"]),
                  item_id: String(l["item_id"]),
                  sku: String(l["sku"]),
                  item_name: String(l["item_name"]),
                  expected_qty_scaled: String(l["expected_qty_scaled"]),
                  counted_qty_scaled: String(l["counted_qty_scaled"]),
                  first_counted_qty_scaled: l["first_counted_qty_scaled"] !== null ? String(l["first_counted_qty_scaled"]) : null,
                  second_counted_qty_scaled: l["second_counted_qty_scaled"] !== null ? String(l["second_counted_qty_scaled"]) : null,
                  recount_count: Number(l["recount_count"] ?? 0),
                  variance_qty_scaled: String(l["variance_qty_scaled"]),
                  unit_scale: Number(l["unit_scale"]),
                  reason: (l["reason"] as string | null) ?? null,
                };
                if (showCost) {
                  baseLine["unit_cost_minor"] = String(l["unit_cost_minor"] ?? "0");
                  baseLine["variance_value_minor"] = String(l["variance_value_minor"] ?? "0");
                }
                return baseLine;
              }),
            });
          }
          return out;
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async getStockCount({ ctx, countId }) {
      const list = await this.listStockCounts({ ctx });
      return list.find((c) => c["id"] === countId) ?? null;
    },

    async createStockCount({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          await assertOpenFiscalPeriodInTx(tx, aeId, payload.fiscal_period_id, payload.count_date);

          const whRes = await tx.query<{ id: string; status: string }>(
            `SELECT id, status FROM public.warehouses WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, payload.warehouse_id]
          );
          if (!whRes.rows[0] || whRes.rows[0].status !== "active") {
            throw new MizanApiError("CONFLICT", "Stock count requires an active warehouse within this entity.", {
              conflict_reason: "WAREHOUSE_NOT_ACTIVE",
            });
          }

          const countId = randomUUID();
          const seq = await allocateSeq(tx, aeId, ctx.entity.site_code, "CNT");
          const docNum = formatDocumentNumber("CNT", ctx.entity.site_code, seq);

          const lastMovRes = await tx.query<{ max_ts: string | null }>(
            `SELECT MAX(created_at_utc)::text AS max_ts
             FROM public.stock_movements
             WHERE accounting_entity_id = $1 AND warehouse_id = $2`,
            [aeId, payload.warehouse_id]
          );

          await tx.query(
            `INSERT INTO public.stock_counts (
               id, accounting_entity_id, document_number, warehouse_id, fiscal_period_id,
               count_date, cutoff_at_utc, snapshot_taken_at_utc, snapshot_last_movement_at_utc,
               status, workflow_status, notes, idempotency_key, request_hash, version,
               created_by_user_id, created_at_utc
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'draft','planned',$10,$11,$12,1,$13,$14)`,
            [
              countId,
              aeId,
              docNum,
              payload.warehouse_id,
              payload.fiscal_period_id,
              payload.count_date,
              payload.cutoff_at_utc ?? nowUtcIso,
              nowUtcIso,
              lastMovRes.rows[0]?.max_ts ?? null,
              payload.notes ?? null,
              idempotencyKey,
              requestHash,
              ctx.actor.user_id,
              nowUtcIso,
            ]
          );

          // Snapshot current system balances from inventory_fifo_layers (source of truth matching GL)
          const itemFilter = payload.item_ids && payload.item_ids.length > 0 ? payload.item_ids : null;
          const itemsRes = await tx.query<{ id: string; unit_scale: number }>(
            itemFilter
              ? `SELECT i.id, u.unit_scale
                 FROM public.items i
                 JOIN public.units_of_measure u ON u.accounting_entity_id = i.accounting_entity_id AND u.id = i.uom_id
                 WHERE i.accounting_entity_id = $1 AND i.item_type = 'stock' AND i.id = ANY($2::uuid[])`
              : `SELECT DISTINCT i.id, u.unit_scale
                 FROM public.items i
                 JOIN public.units_of_measure u ON u.accounting_entity_id = i.accounting_entity_id AND u.id = i.uom_id
                 LEFT JOIN public.inventory_fifo_layers fl
                   ON fl.accounting_entity_id = i.accounting_entity_id AND fl.item_id = i.id AND fl.warehouse_id = $2
                 WHERE i.accounting_entity_id = $1 AND i.item_type = 'stock' AND (fl.remaining_qty_scaled > 0 OR i.is_active = true)`,
            itemFilter ? [aeId, itemFilter] : [aeId, payload.warehouse_id]
          );

          const snapshotLines: Record<string, unknown>[] = [];
          for (const item of itemsRes.rows) {
            const balRes = await tx.query<{ qty: string; val: string }>(
              `SELECT COALESCE(SUM(remaining_qty_scaled), 0)::text AS qty,
                      COALESCE(SUM(public.fn_divide_round_half_away_numeric(remaining_qty_scaled::numeric * unit_cost_minor::numeric, public.fn_pow10_numeric(unit_scale))), 0)::text AS val
               FROM public.inventory_fifo_layers
               WHERE accounting_entity_id = $1 AND warehouse_id = $2 AND item_id = $3 AND remaining_qty_scaled > 0`,
              [aeId, payload.warehouse_id, item.id]
            );
            const expectedQty = BigInt(balRes.rows[0]?.qty ?? "0");
            const expectedVal = BigInt(balRes.rows[0]?.val ?? "0");
            const unitCost =
              expectedQty > 0n
                ? divideRoundHalfAway(safeMultiply(expectedVal, pow10BigInt(Number(item.unit_scale))), expectedQty)
                : 0n;

            await tx.query(
              `INSERT INTO public.stock_count_lines (
                 accounting_entity_id, stock_count_id, item_id, expected_qty_scaled,
                 counted_qty_scaled, variance_qty_scaled, unit_scale, unit_cost_minor, variance_value_minor
               ) VALUES ($1,$2,$3,$4,$4,0,$5,$6,0)`,
              [aeId, countId, item.id, expectedQty.toString(), Number(item.unit_scale), unitCost.toString()]
            );
            snapshotLines.push({
              item_id: item.id,
              expected_qty_scaled: expectedQty.toString(),
              counted_qty_scaled: expectedQty.toString(),
              variance_qty_scaled: "0",
              unit_scale: Number(item.unit_scale),
            });
          }

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "stock_count.create",
            entityTable: "stock_counts",
            entityId: countId,
            documentNumber: docNum,
            summary: `Created stock count session ${docNum} with ${snapshotLines.length} snapshot lines`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: countId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              id: countId,
              document_number: docNum,
              warehouse_id: payload.warehouse_id,
              status: "draft",
              workflow_status: "planned",
              snapshot_taken_at_utc: nowUtcIso,
              lines: snapshotLines,
              version: 1,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, countId, responseBody, ctx.actor.user_id);
          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async recordStockCountLines({ ctx, countId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.stock_counts
             WHERE accounting_entity_id = $1 AND id = $2
             FOR UPDATE`,
            [aeId, countId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Stock count not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale stock count version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Cannot record lines on finalized or posted stock count.", {
              conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
            });
          }

          const whId = String(cur["warehouse_id"]);
          let snapshotTs = normalizeIsoTs(cur["snapshot_taken_at_utc"]);

          // Check if stock movements happened after snapshot
          const staleCheckRes = await tx.query<{ moved: boolean }>(
            `SELECT EXISTS (
               SELECT 1 FROM public.stock_movements sm
               WHERE sm.accounting_entity_id = $1 AND sm.warehouse_id = $2 AND sm.created_at_utc > $3::timestamptz
             ) AS moved`,
            [aeId, whId, snapshotTs]
          );
          const movementsOccurred = Boolean(staleCheckRes.rows[0]?.moved);

          // If recount with refresh_snapshot_if_recount, refresh expected system balances at current timestamp
          let snapshotRefreshed = false;
          if (payload.pass === "recount" && payload.refresh_snapshot_if_recount) {
            snapshotTs = nowUtcIso;
            snapshotRefreshed = true;
            await tx.query(
              `UPDATE public.stock_counts SET snapshot_taken_at_utc = $3 WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, countId, snapshotTs]
            );
          }

          for (const reqLine of payload.lines) {
            const lineRes = await tx.query<Record<string, unknown>>(
              `SELECT * FROM public.stock_count_lines
               WHERE accounting_entity_id = $1 AND stock_count_id = $2 AND item_id = $3
               FOR UPDATE`,
              [aeId, countId, reqLine.item_id]
            );
            const existing = lineRes.rows[0];
            if (!existing) {
              throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", `Item ${reqLine.item_id} is not in this stock count sheet.`);
            }

            let expectedQty = BigInt(String(existing["expected_qty_scaled"]));
            let unitCost = BigInt(String(existing["unit_cost_minor"] ?? "0"));
            const unitScale = Number(existing["unit_scale"]);

            if (snapshotRefreshed) {
              const balRes = await tx.query<{ qty: string; val: string }>(
                `SELECT COALESCE(SUM(remaining_qty_scaled), 0)::text AS qty,
                        COALESCE(SUM(public.fn_divide_round_half_away_numeric(remaining_qty_scaled::numeric * unit_cost_minor::numeric, public.fn_pow10_numeric(unit_scale))), 0)::text AS val
                 FROM public.inventory_fifo_layers
                 WHERE accounting_entity_id = $1 AND warehouse_id = $2 AND item_id = $3 AND remaining_qty_scaled > 0`,
                [aeId, whId, reqLine.item_id]
              );
              expectedQty = BigInt(balRes.rows[0]?.qty ?? "0");
              const expectedVal = BigInt(balRes.rows[0]?.val ?? "0");
              if (expectedQty > 0n) {
                unitCost = divideRoundHalfAway(safeMultiply(expectedVal, pow10BigInt(unitScale)), expectedQty);
              }
            }

            const countedQty = BigInt(reqLine.counted_qty_scaled);
            const varianceQty = safeSubtract(countedQty, expectedQty);
            const varianceVal = divideRoundHalfAway(safeMultiply(varianceQty, unitCost), pow10BigInt(unitScale));

            const firstQty =
              payload.pass === "first"
                ? countedQty.toString()
                : existing["first_counted_qty_scaled"] !== null
                  ? String(existing["first_counted_qty_scaled"])
                  : countedQty.toString();
            const secondQty =
              payload.pass === "second" || payload.pass === "recount"
                ? countedQty.toString()
                : existing["second_counted_qty_scaled"] !== null
                  ? String(existing["second_counted_qty_scaled"])
                  : null;
            const nextRecountCount = Number(existing["recount_count"] ?? 0) + (payload.pass === "recount" ? 1 : 0);

            await tx.query(
              `UPDATE public.stock_count_lines
               SET expected_qty_scaled = $4,
                   counted_qty_scaled = $5,
                   first_counted_qty_scaled = $6,
                   second_counted_qty_scaled = $7,
                   recount_count = $8,
                   variance_qty_scaled = $9,
                   unit_cost_minor = $10,
                   variance_value_minor = $11,
                   reason = COALESCE($12, reason)
               WHERE accounting_entity_id = $1 AND stock_count_id = $2 AND item_id = $3`,
              [
                aeId,
                countId,
                reqLine.item_id,
                expectedQty.toString(),
                countedQty.toString(),
                firstQty,
                secondQty,
                nextRecountCount,
                varianceQty.toString(),
                unitCost.toString(),
                varianceVal.toString(),
                reqLine.reason ?? null,
              ]
            );
          }

          const nextWorkflow = movementsOccurred && !snapshotRefreshed ? "recount_required" : "counting";
          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.stock_counts
             SET workflow_status = $3,
                 counted_by_user_id = $4,
                 counted_by_name = $5,
                 counted_at_utc = $6,
                 notes = COALESCE($7, notes),
                 version = $8
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              countId,
              nextWorkflow,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
              payload.notes ?? null,
              nextVersion,
            ]
          );

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: countId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              id: countId,
              document_number: String(cur["document_number"]),
              status: "draft",
              workflow_status: nextWorkflow,
              snapshot_stale: movementsOccurred && !snapshotRefreshed,
              snapshot_refreshed: snapshotRefreshed,
              version: nextVersion,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, countId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async reviewOrApproveStockCount({ ctx, countId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.stock_counts
             WHERE accounting_entity_id = $1 AND id = $2
             FOR UPDATE`,
            [aeId, countId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Stock count not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale stock count version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Stock count is already finalized or posted.", {
              conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
            });
          }

          const nextVersion = Number(cur["version"]) + 1;
          if (payload.decision === "cancel") {
            await tx.query(
              `UPDATE public.stock_counts
               SET status = 'finalized', workflow_status = 'cancelled', notes = COALESCE($3, notes), version = $4
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, countId, payload.note ?? null, nextVersion]
            );
            const body = {
              ok: true as const,
              command_id: commandId,
              resource_id: countId,
              result_version: nextVersion,
              operation_state: "SERVER_ACCEPTED" as const,
              data: { id: countId, status: "finalized", workflow_status: "cancelled", version: nextVersion, replayed: false },
              meta,
            };
            await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, countId, body, ctx.actor.user_id);
            return { statusCode: 200 as const, body };
          }

          if (payload.decision === "require_recount") {
            await tx.query(
              `UPDATE public.stock_counts
               SET workflow_status = 'recount_required', notes = COALESCE($3, notes), version = $4
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, countId, payload.note ?? null, nextVersion]
            );
            const body = {
              ok: true as const,
              command_id: commandId,
              resource_id: countId,
              result_version: nextVersion,
              operation_state: "SERVER_ACCEPTED" as const,
              data: { id: countId, status: "draft", workflow_status: "recount_required", version: nextVersion, replayed: false },
              meta,
            };
            await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, countId, body, ctx.actor.user_id);
            return { statusCode: 200 as const, body };
          }

          // Check stale snapshot before review or approve!
          const staleRes = await tx.query<{ moved: boolean }>(
            `SELECT EXISTS (
               SELECT 1 FROM public.stock_movements sm
               WHERE sm.accounting_entity_id = $1
                 AND sm.warehouse_id = $2
                 AND sm.created_at_utc > $3::timestamptz
             ) AS moved`,
            [aeId, cur["warehouse_id"], normalizeIsoTs(cur["snapshot_taken_at_utc"])]
          );
          if (staleRes.rows[0]?.moved) {
            if (payload.decision === "review") {
              await tx.query(
                `UPDATE public.stock_counts
                 SET workflow_status = 'recount_required', notes = COALESCE($3, notes), version = $4
                 WHERE accounting_entity_id = $1 AND id = $2`,
                [aeId, countId, payload.note ?? "Stale snapshot detected due to intervening stock movements", nextVersion]
              );
              const body = {
                ok: true as const,
                command_id: commandId,
                resource_id: countId,
                result_version: nextVersion,
                operation_state: "SERVER_ACCEPTED" as const,
                data: {
                  id: countId,
                  status: "draft",
                  workflow_status: "recount_required",
                  stale_snapshot_detected: true,
                  version: nextVersion,
                  replayed: false,
                },
                meta,
              };
              await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, countId, body, ctx.actor.user_id);
              return { statusCode: 200 as const, body };
            }
            throw new MizanApiError(
              "CONFLICT",
              "Stock movements occurred after the count snapshot; recount with snapshot refresh is required before approval.",
              { conflict_reason: "STALE_COUNT_SNAPSHOT_RECOUNT_REQUIRED" }
            );
          }

          if (payload.decision === "review") {
            await tx.query(
              `UPDATE public.stock_counts
               SET workflow_status = 'reviewed', reviewed_by_user_id = $3, reviewed_by_name = $4,
                   reviewed_at_utc = $5, version = $6
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, countId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso, nextVersion]
            );
            const body = {
              ok: true as const,
              command_id: commandId,
              resource_id: countId,
              result_version: nextVersion,
              operation_state: "SERVER_ACCEPTED" as const,
              data: { id: countId, status: "draft", workflow_status: "reviewed", version: nextVersion, replayed: false },
              meta,
            };
            await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, countId, body, ctx.actor.user_id);
            return { statusCode: 200 as const, body };
          }

          if (String(cur["workflow_status"]) === "recount_required") {
            throw new MizanApiError(
              "CONFLICT",
              "Stock count requires recount and snapshot refresh before approval.",
              { conflict_reason: "STALE_COUNT_SNAPSHOT_RECOUNT_REQUIRED" }
            );
          }

          // Approve: strict Maker-Checker (counter/creator != approver)
          if (
            String(cur["created_by_user_id"]) === ctx.actor.user_id ||
            (cur["counted_by_user_id"] !== null && String(cur["counted_by_user_id"]) === ctx.actor.user_id)
          ) {
            throw new MizanApiError(
              "FORBIDDEN",
              "Maker-Checker policy forbids the creator or counter from approving stock count variances.",
              { conflict_reason: "MAKER_CHECKER_SELF_APPROVAL_FORBIDDEN" }
            );
          }

          await tx.query(
            `UPDATE public.stock_counts
             SET workflow_status = 'approved', approved_by_user_id = $3, approved_by_name = $4,
                 approved_at_utc = $5, version = $6
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, countId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso, nextVersion]
          );

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "stock_count.approve",
            entityTable: "stock_counts",
            entityId: countId,
            documentNumber: String(cur["document_number"]),
            summary: `Approved stock count ${String(cur["document_number"])} by independent approver`,
            requestId: meta.request_id,
          });

          const body = {
            ok: true as const,
            command_id: commandId,
            resource_id: countId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: { id: countId, status: "draft", workflow_status: "approved", version: nextVersion, replayed: false },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, countId, body, ctx.actor.user_id);
          return { statusCode: 200 as const, body };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async postStockCount({ ctx, countId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.stock_counts
             WHERE accounting_entity_id = $1 AND id = $2
             FOR UPDATE`,
            [aeId, countId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Stock count not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale stock count version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft" || String(cur["workflow_status"]) !== "approved") {
            throw new MizanApiError("CONFLICT", "Stock count must be approved by an independent approver before posting.", {
              conflict_reason: "STOCK_COUNT_NOT_APPROVED",
            });
          }

          const whId = String(cur["warehouse_id"]);
          const staleRes = await tx.query<{ moved: boolean }>(
            `SELECT EXISTS (
               SELECT 1 FROM public.stock_movements sm
               WHERE sm.accounting_entity_id = $1 AND sm.warehouse_id = $2 AND sm.created_at_utc > $3::timestamptz
             ) AS moved`,
            [aeId, whId, normalizeIsoTs(cur["snapshot_taken_at_utc"])]
          );
          if (staleRes.rows[0]?.moved) {
            throw new MizanApiError(
              "CONFLICT",
              "Stock movements occurred after snapshot; recount is required before posting.",
              { conflict_reason: "STALE_COUNT_SNAPSHOT_RECOUNT_REQUIRED" }
            );
          }

          const fiscalPeriodId = String(cur["fiscal_period_id"] ?? "");
          const countDate = normalizeDate(cur["count_date"]);
          await assertOpenFiscalPeriodInTx(tx, aeId, fiscalPeriodId, countDate);

          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const postingMaps = await loadPostingMaps(tx, aeId);
          const invAccId = postingMaps.get("inventory_control");
          const gainAccId = postingMaps.get("inventory_gain") ?? postingMaps.get("inventory_variance");
          const lossAccId = postingMaps.get("inventory_loss") ?? postingMaps.get("inventory_variance");
          if (!invAccId || !gainAccId || !lossAccId) {
            throw new MizanApiError(
              "CONFLICT",
              "Posting maps for 'inventory_control' and 'inventory_gain'/'inventory_loss' (or 'inventory_variance') must be configured.",
              { conflict_reason: "POSTING_MAP_MISSING" }
            );
          }
          await resolveAccountChecked(tx, aeId, invAccId, baseCurr.code, "inventory_control");
          await resolveAccountChecked(tx, aeId, gainAccId, baseCurr.code, "inventory_gain");
          await resolveAccountChecked(tx, aeId, lossAccId, baseCurr.code, "inventory_loss");

          const linesRes = await tx.query<{
            id: string;
            item_id: string;
            variance_qty_scaled: string;
            unit_scale: number;
            unit_cost_minor: string;
            valuation_method: "fifo" | "wavg";
          }>(
            `SELECT scl.id, scl.item_id, scl.variance_qty_scaled::text, scl.unit_scale,
                    scl.unit_cost_minor::text, i.valuation_method
             FROM public.stock_count_lines scl
             JOIN public.items i ON i.accounting_entity_id = scl.accounting_entity_id AND i.id = scl.item_id
             WHERE scl.accounting_entity_id = $1 AND scl.stock_count_id = $2
             ORDER BY i.sku ASC`,
            [aeId, countId]
          );

          const nonZeroLines = linesRes.rows.filter((l) => BigInt(l.variance_qty_scaled) !== 0n);
          const adjId = randomUUID();
          const adjSeq = await allocateSeq(tx, aeId, ctx.entity.site_code, "ADJ");
          const adjDocNum = formatDocumentNumber("ADJ", ctx.entity.site_code, adjSeq);

          const postingLines: P2pPostingLineInput[] = [];
          let totalNetVarianceMinor = 0n;
          const adjLineInserts: {
            lineNo: number;
            itemId: string;
            deltaQty: bigint;
            unitScale: number;
            unitCost: bigint;
            totalCost: bigint;
            movementId: string;
          }[] = [];

          // Compute exact layer adjustments first & prepare GL lines
          for (let idx = 0; idx < nonZeroLines.length; idx++) {
            const l = nonZeroLines[idx]!;
            const deltaQty = BigInt(l.variance_qty_scaled);
            const unitScale = Number(l.unit_scale);

            if (deltaQty > 0n) {
              const unitCost = BigInt(l.unit_cost_minor);
              const added = await addInventoryCostLayerInTx(tx, {
                aeId,
                warehouseId: whId,
                itemId: l.item_id,
                documentNumber: adjDocNum,
                movementType: "adjustment",
                quantityScaled: deltaQty,
                unitScale,
                unitCostBaseMinor: unitCost,
                journalEntryId: null,
                actorUserId: ctx.actor.user_id,
                actorName: ctx.actor.display_name,
                nowUtcIso,
              });
              totalNetVarianceMinor = safeAdd(totalNetVarianceMinor, added.totalCostBaseMinor);
              if (added.totalCostBaseMinor > 0n) {
                postingLines.push(
                  {
                    accountId: invAccId,
                    currencyCode: baseCurr.code,
                    amountMinor: added.totalCostBaseMinor,
                    exchangeRate: "1.000000",
                    baseAmountMinor: added.totalCostBaseMinor,
                    memo: `Stock count gain ${String(cur["document_number"])}`,
                  },
                  {
                    accountId: gainAccId,
                    currencyCode: baseCurr.code,
                    amountMinor: -added.totalCostBaseMinor,
                    exchangeRate: "1.000000",
                    baseAmountMinor: -added.totalCostBaseMinor,
                    memo: `Stock count gain ${String(cur["document_number"])}`,
                  }
                );
              }
              adjLineInserts.push({
                lineNo: idx + 1,
                itemId: l.item_id,
                deltaQty,
                unitScale,
                unitCost,
                totalCost: added.totalCostBaseMinor,
                movementId: added.movementId,
              });
            } else {
              const shrinkQty = -deltaQty;
              const consumed = await consumeInventoryCostLayersInTx(tx, {
                aeId,
                warehouseId: whId,
                itemId: l.item_id,
                valuationMethod: l.valuation_method,
                quantityScaled: shrinkQty,
                unitScale,
                allowNegativeStock: false,
                nowUtcIso,
              });
              const movId = randomUUID();
              await tx.query(
                `INSERT INTO public.stock_movements (
                   id, accounting_entity_id, document_number, item_id, warehouse_id, movement_type,
                   quantity_scaled, unit_scale, unit_cost_minor, total_cost_minor, journal_entry_id,
                   created_by_user_id, created_by_name, created_at_utc
                 ) VALUES ($1,$2,$3,$4,$5,'adjustment',$6,$7,$8,$9,NULL,$10,$11,$12)`,
                [
                  movId,
                  aeId,
                  adjDocNum,
                  l.item_id,
                  whId,
                  (-shrinkQty).toString(),
                  unitScale,
                  consumed.effectiveUnitCostMinor.toString(),
                  (-consumed.totalCostMinor).toString(),
                  ctx.actor.user_id,
                  ctx.actor.display_name,
                  nowUtcIso,
                ]
              );
              await syncWarehouseStockDeltaInTx(tx, {
                aeId,
                warehouseId: whId,
                itemId: l.item_id,
                onHandDeltaScaled: -shrinkQty,
                reservedDeltaScaled: 0n,
                nowUtcIso,
              });
              totalNetVarianceMinor = safeSubtract(totalNetVarianceMinor, consumed.totalCostMinor);
              if (consumed.totalCostMinor > 0n) {
                postingLines.push(
                  {
                    accountId: lossAccId,
                    currencyCode: baseCurr.code,
                    amountMinor: consumed.totalCostMinor,
                    exchangeRate: "1.000000",
                    baseAmountMinor: consumed.totalCostMinor,
                    memo: `Stock count loss ${String(cur["document_number"])}`,
                  },
                  {
                    accountId: invAccId,
                    currencyCode: baseCurr.code,
                    amountMinor: -consumed.totalCostMinor,
                    exchangeRate: "1.000000",
                    baseAmountMinor: -consumed.totalCostMinor,
                    memo: `Stock count loss ${String(cur["document_number"])}`,
                  }
                );
              }
              adjLineInserts.push({
                lineNo: idx + 1,
                itemId: l.item_id,
                deltaQty,
                unitScale,
                unitCost: consumed.effectiveUnitCostMinor,
                totalCost: -consumed.totalCostMinor,
                movementId: movId,
              });
            }
          }

          let jeId: string | null = null;
          if (postingLines.length > 0) {
            const je = await insertBalancedJournalEntryInTx(tx, {
              ctx,
              fiscalPeriodId,
              entryDate: countDate,
              description: `Stock count variance adjustment ${adjDocNum} (count ${String(cur["document_number"])})`,
              idempotencyKey: `${idempotencyKey}:je`,
              requestHash,
              baseCurrencyCode: baseCurr.code,
              lines: postingLines,
              nowUtcIso,
            });
            jeId = je.journalEntryId;
          }

          if (adjLineInserts.length > 0) {
            await tx.query(
              `INSERT INTO public.stock_adjustments (
                 id, accounting_entity_id, site_id, document_number, stock_count_id,
                 warehouse_id, fiscal_period_id, adjustment_date, reason, status,
                 total_variance_minor, journal_entry_id, idempotency_key, request_hash,
                 version, entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
                 site_code_snapshot, site_name_snapshot,
                 created_by_user_id, created_by_name, created_by_role, created_at_utc,
                 updated_by_user_id, updated_by_name, updated_at_utc,
                 approved_by_user_id, approved_by_name, approved_at_utc
               ) VALUES (
                 $1,$2,$3,$4,$5,$6,$7,$8,$9,'posted',$10,$11,$12,$13,1,
                 $14,$15,$16,$17,$18,$19,$20,$21,$22,$19,$20,$22,$23,$24,$22
               )`,
              [
                adjId,
                aeId,
                ctx.entity.site_id,
                adjDocNum,
                countId,
                whId,
                fiscalPeriodId,
                countDate,
                payload.reason,
                totalNetVarianceMinor.toString(),
                jeId,
                `${idempotencyKey}:adj`,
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
                cur["approved_by_user_id"] ?? ctx.actor.user_id,
                cur["approved_by_name"] ?? ctx.actor.display_name,
              ]
            );

            for (const al of adjLineInserts) {
              await tx.query(
                `INSERT INTO public.stock_adjustment_lines (
                   accounting_entity_id, stock_adjustment_id, line_no, item_id,
                   quantity_delta_scaled, unit_scale, unit_cost_minor, total_cost_minor,
                   stock_movement_id, reason
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
                [
                  aeId,
                  adjId,
                  al.lineNo,
                  al.itemId,
                  al.deltaQty.toString(),
                  al.unitScale,
                  al.unitCost.toString(),
                  al.totalCost.toString(),
                  al.movementId,
                  payload.reason,
                ]
              );
            }
          }

          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.stock_counts
             SET status = 'variance_posted', workflow_status = 'posted', journal_entry_id = $3, version = $4
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, countId, jeId, nextVersion]
          );

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "stock_count.post_variance",
            entityTable: "stock_counts",
            entityId: countId,
            documentNumber: String(cur["document_number"]),
            summary: `Posted stock count ${String(cur["document_number"])} -> adjustment ${adjDocNum}`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: countId,
            result_version: nextVersion,
            operation_state: "CLOUD_POSTED" as const,
            data: {
              id: countId,
              document_number: String(cur["document_number"]),
              status: "variance_posted",
              workflow_status: "posted",
              stock_adjustment_id: adjLineInserts.length > 0 ? adjId : null,
              stock_adjustment_number: adjLineInserts.length > 0 ? adjDocNum : null,
              journal_entry_id: jeId,
              total_variance_minor: totalNetVarianceMinor.toString(),
              version: nextVersion,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, countId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async listStockAdjustments({ ctx }) {
      const aeId = ctx.entity.accounting_entity_id;
      const showCost = canReadInventoryCost(ctx.actor.role_code);
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT sa.*, w.code AS warehouse_code, w.name AS warehouse_name
             FROM public.stock_adjustments sa
             JOIN public.warehouses w ON w.accounting_entity_id = sa.accounting_entity_id AND w.id = sa.warehouse_id
             WHERE sa.accounting_entity_id = $1
             ORDER BY sa.created_at_utc DESC`,
            [aeId]
          );
          return res.rows.map((r) => ({
            id: String(r["id"]),
            document_number: String(r["document_number"]),
            stock_count_id: (r["stock_count_id"] as string | null) ?? null,
            warehouse_id: String(r["warehouse_id"]),
            warehouse_code: String(r["warehouse_code"]),
            warehouse_name: String(r["warehouse_name"]),
            fiscal_period_id: String(r["fiscal_period_id"]),
            adjustment_date: normalizeDate(r["adjustment_date"]),
            reason: String(r["reason"]),
            status: String(r["status"]),
            ...(showCost ? { total_variance_minor: String(r["total_variance_minor"]) } : {}),
            journal_entry_id: (r["journal_entry_id"] as string | null) ?? null,
            created_at_utc: normalizeIsoTs(r["created_at_utc"]),
          }));
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async createAndPostStockAdjustment({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          await assertOpenFiscalPeriodInTx(tx, aeId, payload.fiscal_period_id, payload.adjustment_date);
          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const postingMaps = await loadPostingMaps(tx, aeId);
          const invAccId = postingMaps.get("inventory_control");
          const gainAccId = postingMaps.get("inventory_gain") ?? postingMaps.get("inventory_variance");
          const lossAccId = postingMaps.get("inventory_loss") ?? postingMaps.get("inventory_variance");
          if (!invAccId || !gainAccId || !lossAccId) {
            throw new MizanApiError("CONFLICT", "Inventory control and gain/loss posting maps must be configured.", {
              conflict_reason: "POSTING_MAP_MISSING",
            });
          }

          const adjId = randomUUID();
          const seq = await allocateSeq(tx, aeId, ctx.entity.site_code, "ADJ");
          const adjDocNum = formatDocumentNumber("ADJ", ctx.entity.site_code, seq);

          const postingLines: P2pPostingLineInput[] = [];
          const lineRows: {
            lineNo: number;
            itemId: string;
            deltaQty: bigint;
            unitScale: number;
            unitCost: bigint;
            totalCost: bigint;
            movId: string;
            reason: string | null;
          }[] = [];
          let totalVariance = 0n;

          for (let i = 0; i < payload.lines.length; i++) {
            const l = payload.lines[i]!;
            const itemRes = await tx.query<{ id: string; valuation_method: "fifo" | "wavg"; unit_scale: number }>(
              `SELECT i.id, i.valuation_method, u.unit_scale
               FROM public.items i
               JOIN public.units_of_measure u ON u.accounting_entity_id = i.accounting_entity_id AND u.id = i.uom_id
               WHERE i.accounting_entity_id = $1 AND i.id = $2
               LIMIT 1`,
              [aeId, l.item_id]
            );
            const item = itemRes.rows[0];
            if (!item) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", `Item ${l.item_id} not found.`);

            const deltaQty = BigInt(l.quantity_delta_scaled);
            const unitScale = Number(item.unit_scale);

            if (deltaQty > 0n) {
              const unitCost = l.unit_cost_minor ? parseBigIntMinorString(l.unit_cost_minor) : 0n;
              const added = await addInventoryCostLayerInTx(tx, {
                aeId,
                warehouseId: payload.warehouse_id,
                itemId: l.item_id,
                documentNumber: adjDocNum,
                movementType: "adjustment",
                quantityScaled: deltaQty,
                unitScale,
                unitCostBaseMinor: unitCost,
                journalEntryId: null,
                actorUserId: ctx.actor.user_id,
                actorName: ctx.actor.display_name,
                nowUtcIso,
              });
              totalVariance = safeAdd(totalVariance, added.totalCostBaseMinor);
              if (added.totalCostBaseMinor > 0n) {
                postingLines.push(
                  {
                    accountId: invAccId,
                    currencyCode: baseCurr.code,
                    amountMinor: added.totalCostBaseMinor,
                    exchangeRate: "1.000000",
                    baseAmountMinor: added.totalCostBaseMinor,
                    memo: `Stock adjustment gain ${adjDocNum}`,
                  },
                  {
                    accountId: gainAccId,
                    currencyCode: baseCurr.code,
                    amountMinor: -added.totalCostBaseMinor,
                    exchangeRate: "1.000000",
                    baseAmountMinor: -added.totalCostBaseMinor,
                    memo: `Stock adjustment gain ${adjDocNum}`,
                  }
                );
              }
              lineRows.push({
                lineNo: i + 1,
                itemId: l.item_id,
                deltaQty,
                unitScale,
                unitCost,
                totalCost: added.totalCostBaseMinor,
                movId: added.movementId,
                reason: l.reason ?? null,
              });
            } else {
              const shrink = -deltaQty;
              const consumed = await consumeInventoryCostLayersInTx(tx, {
                aeId,
                warehouseId: payload.warehouse_id,
                itemId: l.item_id,
                valuationMethod: item.valuation_method,
                quantityScaled: shrink,
                unitScale,
                allowNegativeStock: false,
                nowUtcIso,
              });
              const movId = randomUUID();
              await tx.query(
                `INSERT INTO public.stock_movements (
                   id, accounting_entity_id, document_number, item_id, warehouse_id, movement_type,
                   quantity_scaled, unit_scale, unit_cost_minor, total_cost_minor, journal_entry_id,
                   created_by_user_id, created_by_name, created_at_utc
                 ) VALUES ($1,$2,$3,$4,$5,'adjustment',$6,$7,$8,$9,NULL,$10,$11,$12)`,
                [
                  movId,
                  aeId,
                  adjDocNum,
                  l.item_id,
                  payload.warehouse_id,
                  (-shrink).toString(),
                  unitScale,
                  consumed.effectiveUnitCostMinor.toString(),
                  (-consumed.totalCostMinor).toString(),
                  ctx.actor.user_id,
                  ctx.actor.display_name,
                  nowUtcIso,
                ]
              );
              await syncWarehouseStockDeltaInTx(tx, {
                aeId,
                warehouseId: payload.warehouse_id,
                itemId: l.item_id,
                onHandDeltaScaled: -shrink,
                reservedDeltaScaled: 0n,
                nowUtcIso,
              });
              totalVariance = safeSubtract(totalVariance, consumed.totalCostMinor);
              if (consumed.totalCostMinor > 0n) {
                postingLines.push(
                  {
                    accountId: lossAccId,
                    currencyCode: baseCurr.code,
                    amountMinor: consumed.totalCostMinor,
                    exchangeRate: "1.000000",
                    baseAmountMinor: consumed.totalCostMinor,
                    memo: `Stock adjustment loss ${adjDocNum}`,
                  },
                  {
                    accountId: invAccId,
                    currencyCode: baseCurr.code,
                    amountMinor: -consumed.totalCostMinor,
                    exchangeRate: "1.000000",
                    baseAmountMinor: -consumed.totalCostMinor,
                    memo: `Stock adjustment loss ${adjDocNum}`,
                  }
                );
              }
              lineRows.push({
                lineNo: i + 1,
                itemId: l.item_id,
                deltaQty,
                unitScale,
                unitCost: consumed.effectiveUnitCostMinor,
                totalCost: -consumed.totalCostMinor,
                movId,
                reason: l.reason ?? null,
              });
            }
          }

          let jeId: string | null = null;
          if (postingLines.length > 0) {
            const je = await insertBalancedJournalEntryInTx(tx, {
              ctx,
              fiscalPeriodId: payload.fiscal_period_id,
              entryDate: payload.adjustment_date,
              description: `Stock adjustment ${adjDocNum}: ${payload.reason}`,
              idempotencyKey: `${idempotencyKey}:je`,
              requestHash,
              baseCurrencyCode: baseCurr.code,
              lines: postingLines,
              nowUtcIso,
            });
            jeId = je.journalEntryId;
          }

          await tx.query(
            `INSERT INTO public.stock_adjustments (
               id, accounting_entity_id, site_id, document_number, stock_count_id,
               warehouse_id, fiscal_period_id, adjustment_date, reason, status,
               total_variance_minor, journal_entry_id, idempotency_key, request_hash,
               version, entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc,
               approved_by_user_id, approved_by_name, approved_at_utc
             ) VALUES (
               $1,$2,$3,$4,NULL,$5,$6,$7,$8,'posted',$9,$10,$11,$12,1,
               $13,$14,$15,$16,$17,$18,$19,$20,$21,$18,$19,$21,$18,$19,$21
             )`,
            [
              adjId,
              aeId,
              payload.site_id ?? ctx.entity.site_id,
              adjDocNum,
              payload.warehouse_id,
              payload.fiscal_period_id,
              payload.adjustment_date,
              payload.reason,
              totalVariance.toString(),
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

          for (const lr of lineRows) {
            await tx.query(
              `INSERT INTO public.stock_adjustment_lines (
                 accounting_entity_id, stock_adjustment_id, line_no, item_id,
                 quantity_delta_scaled, unit_scale, unit_cost_minor, total_cost_minor,
                 stock_movement_id, reason
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
              [
                aeId,
                adjId,
                lr.lineNo,
                lr.itemId,
                lr.deltaQty.toString(),
                lr.unitScale,
                lr.unitCost.toString(),
                lr.totalCost.toString(),
                lr.movId,
                lr.reason,
              ]
            );
          }

          const attribution = buildServerDocumentAttribution({
            documentNumber: adjDocNum,
            entity: ctx.entity,
            actor: ctx.actor,
            nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: adjId,
            result_version: 1,
            operation_state: "CLOUD_POSTED" as const,
            attribution,
            data: {
              id: adjId,
              document_number: adjDocNum,
              status: "posted",
              journal_entry_id: jeId,
              total_variance_minor: totalVariance.toString(),
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, adjId, responseBody, ctx.actor.user_id);
          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    // =========================================================================
    // I. STOCK CARD & INVENTORY VALUATION (FIFO / WAVG Matching GL Control)
    // =========================================================================

    async getStockCard({ ctx, warehouseId, itemId }) {
      const aeId = ctx.entity.accounting_entity_id;
      const showCost = canReadInventoryCost(ctx.actor.role_code);
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const params: unknown[] = [aeId];
          const conds = ["ws.accounting_entity_id = $1"];
          if (warehouseId) {
            params.push(warehouseId);
            conds.push(`ws.warehouse_id = $${params.length}`);
          }
          if (itemId) {
            params.push(itemId);
            conds.push(`ws.item_id = $${params.length}`);
          }

          const balancesRes = await tx.query<Record<string, unknown>>(
            `SELECT ws.warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name,
                    ws.item_id, i.sku, i.name AS item_name, i.valuation_method, u.code AS uom_code, u.unit_scale,
                    ws.on_hand_qty_scaled::text, ws.reserved_qty_scaled::text
             FROM public.warehouse_stock ws
             JOIN public.warehouses w ON w.accounting_entity_id = ws.accounting_entity_id AND w.id = ws.warehouse_id
             JOIN public.items i ON i.accounting_entity_id = ws.accounting_entity_id AND i.id = ws.item_id
             JOIN public.units_of_measure u ON u.accounting_entity_id = i.accounting_entity_id AND u.id = i.uom_id
             WHERE ${conds.join(" AND ")}
             ORDER BY w.code ASC, i.sku ASC`,
            params
          );

          const movParams: unknown[] = [aeId];
          const movConds = ["sm.accounting_entity_id = $1"];
          if (warehouseId) {
            movParams.push(warehouseId);
            movConds.push(`sm.warehouse_id = $${movParams.length}`);
          }
          if (itemId) {
            movParams.push(itemId);
            movConds.push(`sm.item_id = $${movParams.length}`);
          }
          const movRes = await tx.query<Record<string, unknown>>(
            `SELECT sm.*, w.code AS warehouse_code, i.sku, i.name AS item_name
             FROM public.stock_movements sm
             JOIN public.warehouses w ON w.accounting_entity_id = sm.accounting_entity_id AND w.id = sm.warehouse_id
             JOIN public.items i ON i.accounting_entity_id = sm.accounting_entity_id AND i.id = sm.item_id
             WHERE ${movConds.join(" AND ")}
             ORDER BY sm.created_at_utc DESC, sm.id DESC
             LIMIT 250`,
            movParams
          );

          return {
            accounting_entity_id: aeId,
            balances: balancesRes.rows.map((b) => {
              const onHand = BigInt(String(b["on_hand_qty_scaled"]));
              const reserved = BigInt(String(b["reserved_qty_scaled"]));
              return {
                warehouse_id: String(b["warehouse_id"]),
                warehouse_code: String(b["warehouse_code"]),
                warehouse_name: String(b["warehouse_name"]),
                item_id: String(b["item_id"]),
                sku: String(b["sku"]),
                item_name: String(b["item_name"]),
                valuation_method: String(b["valuation_method"]),
                uom_code: String(b["uom_code"]),
                unit_scale: Number(b["unit_scale"]),
                on_hand_qty_scaled: onHand.toString(),
                reserved_qty_scaled: reserved.toString(),
                available_qty_scaled: safeSubtract(onHand, reserved).toString(),
              };
            }),
            movements: movRes.rows.map((m) => {
              const entry: Record<string, unknown> = {
                id: String(m["id"]),
                document_number: String(m["document_number"]),
                warehouse_id: String(m["warehouse_id"]),
                warehouse_code: String(m["warehouse_code"]),
                item_id: String(m["item_id"]),
                sku: String(m["sku"]),
                item_name: String(m["item_name"]),
                movement_type: String(m["movement_type"]),
                quantity_scaled: String(m["quantity_scaled"]),
                unit_scale: Number(m["unit_scale"]),
                created_by_name: String(m["created_by_name"]),
                created_at_utc: normalizeIsoTs(m["created_at_utc"]),
              };
              if (showCost) {
                entry["unit_cost_minor"] = String(m["unit_cost_minor"]);
                entry["total_cost_minor"] = String(m["total_cost_minor"]);
              }
              return entry;
            }),
          };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async getInventoryValuation({ ctx, warehouseId, itemId }) {
      const aeId = ctx.entity.accounting_entity_id;
      const showCost = canReadInventoryCost(ctx.actor.role_code);
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const params: unknown[] = [aeId];
          const conds = ["fl.accounting_entity_id = $1", "fl.remaining_qty_scaled > 0"];
          if (warehouseId) {
            params.push(warehouseId);
            conds.push(`fl.warehouse_id = $${params.length}`);
          }
          if (itemId) {
            params.push(itemId);
            conds.push(`fl.item_id = $${params.length}`);
          }

          const layersRes = await tx.query<Record<string, unknown>>(
            `SELECT fl.id, fl.warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name,
                    fl.item_id, i.sku, i.name AS item_name, i.valuation_method,
                    fl.received_at_utc, fl.initial_qty_scaled::text, fl.remaining_qty_scaled::text,
                    fl.unit_scale, fl.unit_cost_minor::text,
                    public.fn_divide_round_half_away_numeric(
                      fl.remaining_qty_scaled::numeric * fl.unit_cost_minor::numeric,
                      public.fn_pow10_numeric(fl.unit_scale)
                    )::text AS layer_value_minor
             FROM public.inventory_fifo_layers fl
             JOIN public.warehouses w ON w.accounting_entity_id = fl.accounting_entity_id AND w.id = fl.warehouse_id
             JOIN public.items i ON i.accounting_entity_id = fl.accounting_entity_id AND i.id = fl.item_id
             WHERE ${conds.join(" AND ")}
             ORDER BY w.code ASC, i.sku ASC, fl.received_at_utc ASC, fl.id ASC`,
            params
          );

          const reconRes = await tx.query<{
            subledger_minor: string;
            gl_minor: string;
            variance_minor: string;
            reconciled: boolean;
          }>(
            `SELECT subledger_minor::text, gl_minor::text, variance_minor::text, reconciled
             FROM public.v_reconciliation_inventory`
          );

          let totalFilteredValue = 0n;
          const layers = layersRes.rows.map((r) => {
            const val = BigInt(String(r["layer_value_minor"]));
            totalFilteredValue = safeAdd(totalFilteredValue, val);
            const row: Record<string, unknown> = {
              id: String(r["id"]),
              warehouse_id: String(r["warehouse_id"]),
              warehouse_code: String(r["warehouse_code"]),
              warehouse_name: String(r["warehouse_name"]),
              item_id: String(r["item_id"]),
              sku: String(r["sku"]),
              item_name: String(r["item_name"]),
              valuation_method: String(r["valuation_method"]),
              received_at_utc: normalizeIsoTs(r["received_at_utc"]),
              initial_qty_scaled: String(r["initial_qty_scaled"]),
              remaining_qty_scaled: String(r["remaining_qty_scaled"]),
              unit_scale: Number(r["unit_scale"]),
            };
            if (showCost) {
              row["unit_cost_minor"] = String(r["unit_cost_minor"]);
              row["layer_value_minor"] = val.toString();
            }
            return row;
          });

          const recon = reconRes.rows[0];
          return {
            accounting_entity_id: aeId,
            cost_visible: showCost,
            ...(showCost ? { total_valuation_minor: totalFilteredValue.toString() } : {}),
            reconciliation: recon
              ? {
                  subledger_minor: showCost ? recon.subledger_minor : null,
                  gl_minor: showCost ? recon.gl_minor : null,
                  variance_minor: recon.variance_minor,
                  reconciled: recon.reconciled,
                }
              : null,
            layers,
          };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },
  };
}
