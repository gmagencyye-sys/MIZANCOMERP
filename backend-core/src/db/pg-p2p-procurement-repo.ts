import { randomUUID } from "node:crypto";
import {
  computeLineGrossMinor,
  computeTaxMinor,
  parseBigIntMinorString,
  safeAdd,
  safeSubtract,
} from "../accounting/money-engine.js";
import { buildServerDocumentAttribution } from "../contracts/attribution.js";
import { MizanApiError } from "../contracts/error-catalog.js";
import { SupplierOutputSchema } from "../contracts/p2p-schemas.js";
import type { MizanP2pPersistencePort } from "./p2p-port.js";
import { formatDocumentNumber } from "./persistence-port.js";
import {
  addInventoryCostLayerInTx,
  allocateSeq,
  appendAudit,
  appendStateEvent,
  assertOpenFiscalPeriodInTx,
  buildConversionSafeBaseAmount,
  canReadInventoryCost,
  canReadRemittanceDetails,
  consumeInventoryCostLayersInTx,
  divideRoundHalfAway,
  getBaseCurrencyInTx,
  getCurrencyScaleInTx,
  insertBalancedJournalEntryInTx,
  loadPostingMaps,
  lookupIdempotencyInTx,
  mapP2pPgError,
  maskRemittanceSecret,
  normalizeDate,
  normalizeIsoTs,
  normalizeSupplierRef,
  pow10BigInt,
  resolveAccountChecked,
  safeMultiply,
  saveIdempotencyInTx,
  syncWarehouseStockDeltaInTx,
  type P2pPostingLineInput,
  type PgTxClient,
} from "./pg-p2p-helpers.js";
import { createPgP2pInventoryMethods } from "./pg-p2p-inventory-repo.js";
import { withTenantAppTransaction, type PgSessionRunner } from "./pg-repository.js";

async function computeSupplierOpenSummaryInTx(
  tx: PgTxClient,
  aeId: string,
  partyLinkId: string
): Promise<{ openPayableMinor: bigint; openInvoiceCount: number }> {
  const res = await tx.query<{
    id: string;
    grand_total_minor: string;
    returned_minor: string;
    dn_minor: string;
    allocated_minor: string;
  }>(
    `SELECT
       si.id,
       si.grand_total_minor::text,
       COALESCE((
         SELECT SUM(CASE WHEN pr.reversal_of_id IS NULL THEN pr.total_minor ELSE -pr.total_minor END)
         FROM public.purchase_returns pr
         WHERE pr.accounting_entity_id = si.accounting_entity_id
           AND pr.supplier_invoice_id = si.id
           AND pr.status = 'posted'
       ), 0)::text AS returned_minor,
       COALESCE((
         SELECT SUM(CASE WHEN dn.reversal_of_id IS NULL THEN dn.amount_minor ELSE -dn.amount_minor END)
         FROM public.debit_notes dn
         WHERE dn.accounting_entity_id = si.accounting_entity_id
           AND dn.supplier_invoice_id = si.id
           AND dn.status = 'posted'
       ), 0)::text AS dn_minor,
       COALESCE((
         SELECT SUM(spa.allocated_minor)
         FROM public.supplier_payable_allocations spa
         WHERE spa.accounting_entity_id = si.accounting_entity_id
           AND spa.supplier_invoice_id = si.id
       ), 0)::text AS allocated_minor
     FROM public.supplier_invoices si
     WHERE si.accounting_entity_id = $1
       AND si.party_link_id = $2
       AND si.status = 'posted'
       AND si.reversal_of_id IS NULL`,
    [aeId, partyLinkId]
  );

  let openPayableMinor = 0n;
  let openInvoiceCount = 0;
  for (const r of res.rows) {
    const net =
      BigInt(r.grand_total_minor) -
      BigInt(r.returned_minor) -
      BigInt(r.dn_minor) -
      BigInt(r.allocated_minor);
    if (net > 0n) {
      openPayableMinor = safeAdd(openPayableMinor, net);
      openInvoiceCount += 1;
    }
  }
  return { openPayableMinor, openInvoiceCount };
}

function projectSupplierRecord(
  row: Record<string, unknown>,
  openSummary: { openPayableMinor: bigint; openInvoiceCount: number },
  canSeeRemittance: boolean
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    id: String(row["id"]),
    workspace_party_id: String(row["workspace_party_id"]),
    accounting_entity_id: String(row["accounting_entity_id"]),
    code: String(row["code"]),
    display_name: String(row["display_name"]),
    party_kind: String(row["party_kind"]),
    supplier_status: String(row["supplier_status"] ?? "active"),
    is_active: Boolean(row["is_active"]),
    tax_number: (row["tax_identifier"] as string | null) ?? null,
    phone: (row["phone"] as string | null) ?? null,
    email: (row["email"] as string | null) ?? null,
    address_text: (row["address_text"] as string | null) ?? null,
    currency_code: String(row["currency_code"]),
    payment_terms_days: Number(row["payment_terms_days"] ?? 0),
    ap_account_id: (row["ap_account_id"] as string | null) ?? null,
    control_account_id: String(row["control_account_id"]),
    duplicate_tax_review_flag: Boolean(row["duplicate_tax_review_flag"] ?? false),
    duplicate_tax_review_note: (row["duplicate_tax_review_note"] as string | null) ?? null,
    open_payable_minor: openSummary.openPayableMinor.toString(),
    open_invoice_count: openSummary.openInvoiceCount,
    notes: (row["notes"] as string | null) ?? null,
    version: Number(row["version"] ?? 1),
    created_at_utc: normalizeIsoTs(row["created_at_utc"]),
    updated_at_utc: normalizeIsoTs(row["updated_at_utc"]),
  };
  if (canSeeRemittance) {
    base["remittance_bank_name"] = (row["remittance_bank_name"] as string | null) ?? null;
    base["remittance_account_masked"] = (row["remittance_account_masked"] as string | null) ?? null;
    base["remittance_iban_masked"] = (row["remittance_iban_protected"] as string | null) ?? null;
    base["remittance_beneficiary_name"] = (row["remittance_beneficiary_name"] as string | null) ?? null;
  }
  return SupplierOutputSchema.parse(base);
}

export function createPgP2pPersistencePort(runner: PgSessionRunner): MizanP2pPersistencePort {
  const inventoryMethods = createPgP2pInventoryMethods(runner);

  return {
    ...inventoryMethods,

    // =========================================================================
    // A. SUPPLIERS CRUD, UNIFIED PARTY, REMITTANCE MAKER-CHECKER & STATEMENT
    // =========================================================================

    async listSuppliers({ ctx, search, status }) {
      const aeId = ctx.entity.accounting_entity_id;
      const showRemit = canReadRemittanceDetails(ctx.actor.role_code);
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const params: unknown[] = [aeId];
          const conds = ["pl.accounting_entity_id = $1", "pl.party_kind IN ('supplier', 'both')"];
          if (status) {
            params.push(status);
            conds.push(`pl.supplier_status = $${params.length}`);
          }
          if (search && search.trim().length > 0) {
            params.push(`%${search.trim().toLowerCase()}%`);
            conds.push(
              `(LOWER(wpi.display_name) LIKE $${params.length} OR LOWER(pl.code) LIKE $${params.length} OR LOWER(COALESCE(wpi.tax_identifier, '')) LIKE $${params.length})`
            );
          }

          const res = await tx.query<Record<string, unknown>>(
            `SELECT pl.*, wpi.display_name, wpi.tax_identifier, wpi.phone, wpi.email
             FROM public.accounting_entity_party_links pl
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE ${conds.join(" AND ")}
             ORDER BY pl.code ASC`,
            params
          );

          const out: Record<string, unknown>[] = [];
          for (const row of res.rows) {
            const summary = await computeSupplierOpenSummaryInTx(tx, aeId, String(row["id"]));
            out.push(projectSupplierRecord(row, summary, showRemit));
          }
          return out;
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async getSupplier({ ctx, supplierId }) {
      const aeId = ctx.entity.accounting_entity_id;
      const showRemit = canReadRemittanceDetails(ctx.actor.role_code);
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT pl.*, wpi.display_name, wpi.tax_identifier, wpi.phone, wpi.email
             FROM public.accounting_entity_party_links pl
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE pl.accounting_entity_id = $1 AND pl.id = $2 AND pl.party_kind IN ('supplier', 'both')
             LIMIT 1`,
            [aeId, supplierId]
          );
          const row = res.rows[0];
          if (!row) return null;
          const summary = await computeSupplierOpenSummaryInTx(tx, aeId, supplierId);
          const projected = projectSupplierRecord(row, summary, showRemit);

          if (showRemit) {
            const reqRes = await tx.query<Record<string, unknown>>(
              `SELECT id, status, proposed_bank_name, proposed_account_masked, proposed_iban_protected,
                      proposed_beneficiary_name, reason, requested_by_user_id, requested_by_name,
                      requested_at_utc, reviewed_by_user_id, reviewed_by_name, reviewed_at_utc, review_note
               FROM public.supplier_remittance_change_requests
               WHERE accounting_entity_id = $1 AND party_link_id = $2
               ORDER BY requested_at_utc DESC
               LIMIT 20`,
              [aeId, supplierId]
            );
            projected["remittance_change_requests"] = reqRes.rows.map((r) => ({
              ...r,
              requested_at_utc: normalizeIsoTs(r["requested_at_utc"]),
              reviewed_at_utc: r["reviewed_at_utc"] ? normalizeIsoTs(r["reviewed_at_utc"]) : null,
            }));
          }
          return projected;
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async createSupplier({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      const showRemit = canReadRemittanceDetails(ctx.actor.role_code);
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const currencyCode = payload.preferred_currency_code ?? baseCurr.code;
          await getCurrencyScaleInTx(tx, aeId, currencyCode);

          const maps = await loadPostingMaps(tx, aeId);
          const controlAccountId = payload.ap_account_id ?? maps.get("ap_control");
          if (!controlAccountId) {
            throw new MizanApiError("CONFLICT", "Creating a supplier requires a configured 'ap_control' posting map or explicit ap_account_id.", {
              conflict_reason: "POSTING_MAP_MISSING",
            });
          }

          // Duplicate tax ID detection (flag for review instead of silent merge!)
          let dupTaxFlag = false;
          let dupTaxNote: string | null = null;
          if (payload.tax_number && payload.tax_number.trim().length > 0) {
            const normTax = payload.tax_number.trim().toUpperCase();
            const dupRes = await tx.query<{ code: string; display_name: string }>(
              `SELECT pl.code, wpi.display_name
               FROM public.accounting_entity_party_links pl
               JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
               WHERE pl.accounting_entity_id = $1
                 AND UPPER(TRIM(COALESCE(wpi.tax_identifier, ''))) = $2
                 AND ($3::uuid IS NULL OR pl.workspace_party_id <> $3::uuid)
               LIMIT 1`,
              [aeId, normTax, payload.party_identity_id ?? null]
            );
            if (dupRes.rows[0]) {
              dupTaxFlag = true;
              dupTaxNote = `Potential duplicate tax ID matching party ${dupRes.rows[0].code} (${dupRes.rows[0].display_name}); flagged for review.`;
            }
          }

          // Upsert unified Workspace Party Identity (allows dual customer+supplier on same Party!)
          const upsertedRes = await tx.query<{ id: string }>(
            `SELECT public.fn_upsert_workspace_party_identity($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text) AS id`,
            [
              aeId,
              payload.party_identity_id ?? null,
              payload.display_name,
              payload.tax_number ?? null,
              payload.phone ?? null,
              payload.email ?? null,
            ]
          );
          const workspacePartyId = upsertedRes.rows[0]!.id;

          // If an existing customer link exists for this workspace_party_id in this AE, upgrade it to party_kind='both'
          const existingLinkRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.accounting_entity_party_links
             WHERE accounting_entity_id = $1 AND workspace_party_id = $2
             FOR UPDATE`,
            [aeId, workspacePartyId]
          );

          const maskedAccount = maskRemittanceSecret(payload.remittance_account_number);
          const maskedIban = maskRemittanceSecret(payload.remittance_iban);

          let supplierId: string;
          let resultVersion = 1;

          if (existingLinkRes.rows[0]) {
            const ex = existingLinkRes.rows[0];
            supplierId = String(ex["id"]);
            resultVersion = Number(ex["version"] ?? 1) + 1;
            const upgradedKind = String(ex["party_kind"]) === "customer" ? "both" : payload.party_role;
            await tx.query(
              `UPDATE public.accounting_entity_party_links
               SET party_kind = $3,
                   supplier_status = 'active',
                   address_text = COALESCE($4, address_text),
                   payment_terms_days = $5,
                   ap_account_id = COALESCE($6, ap_account_id),
                   remittance_bank_name = COALESCE($7, remittance_bank_name),
                   remittance_account_masked = COALESCE($8, remittance_account_masked),
                   remittance_iban_protected = COALESCE($9, remittance_iban_protected),
                   remittance_beneficiary_name = COALESCE($10, remittance_beneficiary_name),
                   duplicate_tax_review_flag = $11,
                   duplicate_tax_review_note = $12,
                   notes = COALESCE($13, notes),
                   version = $14,
                   updated_at_utc = $15
               WHERE accounting_entity_id = $1 AND id = $2`,
              [
                aeId,
                supplierId,
                upgradedKind,
                payload.address_text ?? null,
                payload.payment_terms_days,
                controlAccountId,
                payload.remittance_bank_name ?? null,
                maskedAccount,
                maskedIban,
                payload.remittance_beneficiary_name ?? null,
                dupTaxFlag,
                dupTaxNote,
                payload.notes ?? null,
                resultVersion,
                nowUtcIso,
              ]
            );
          } else {
            supplierId = randomUUID();
            await tx.query(
              `INSERT INTO public.accounting_entity_party_links (
                 id, accounting_entity_id, workspace_party_id, party_kind, code,
                 credit_limit_minor, currency_code, control_account_id, ap_account_id,
                 payment_terms_days, supplier_status, address_text,
                 remittance_bank_name, remittance_account_masked, remittance_iban_protected,
                 remittance_beneficiary_name, duplicate_tax_review_flag, duplicate_tax_review_note,
                 notes, is_active, version, created_at_utc, updated_at_utc
               ) VALUES (
                 $1,$2,$3,$4,$5,0,$6,$7,$7,$8,'active',$9,$10,$11,$12,$13,$14,$15,$16,true,1,$17,$17
               )`,
              [
                supplierId,
                aeId,
                workspacePartyId,
                payload.party_role,
                payload.code,
                currencyCode,
                controlAccountId,
                payload.payment_terms_days,
                payload.address_text ?? null,
                payload.remittance_bank_name ?? null,
                maskedAccount,
                maskedIban,
                payload.remittance_beneficiary_name ?? null,
                dupTaxFlag,
                dupTaxNote,
                payload.notes ?? null,
                nowUtcIso,
              ]
            );
          }

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "party_link.create",
            entityTable: "accounting_entity_party_links",
            entityId: supplierId,
            documentNumber: payload.code,
            summary: `Created/linked supplier ${payload.code} (${payload.display_name})`,
            requestId: meta.request_id,
          });

          const freshRes = await tx.query<Record<string, unknown>>(
            `SELECT pl.*, wpi.display_name, wpi.tax_identifier, wpi.phone, wpi.email
             FROM public.accounting_entity_party_links pl
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE pl.accounting_entity_id = $1 AND pl.id = $2`,
            [aeId, supplierId]
          );
          const data = projectSupplierRecord(freshRes.rows[0]!, { openPayableMinor: 0n, openInvoiceCount: 0 }, showRemit);

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: supplierId,
            result_version: resultVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: { ...data, replayed: false },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, supplierId, responseBody, ctx.actor.user_id);
          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async updateSupplier({ ctx, supplierId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      const showRemit = canReadRemittanceDetails(ctx.actor.role_code);
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT pl.*, wpi.display_name, wpi.tax_identifier, wpi.phone, wpi.email
             FROM public.accounting_entity_party_links pl
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE pl.accounting_entity_id = $1 AND pl.id = $2 AND pl.party_kind IN ('supplier', 'both')
             FOR UPDATE OF pl`,
            [aeId, supplierId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale supplier version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["supplier_status"]) === "closed") {
            throw new MizanApiError("CONFLICT", "Closed supplier cannot be edited.", { conflict_reason: "SUPPLIER_CLOSED" });
          }

          // Block changing currency_code after financial documents exist
          if (payload.preferred_currency_code && payload.preferred_currency_code !== String(cur["currency_code"])) {
            await getCurrencyScaleInTx(tx, aeId, payload.preferred_currency_code);
            const usedRes = await tx.query<{ used: boolean }>(
              `SELECT (
                 EXISTS(SELECT 1 FROM public.supplier_invoices WHERE accounting_entity_id = $1 AND party_link_id = $2)
                 OR EXISTS(SELECT 1 FROM public.payments WHERE accounting_entity_id = $1 AND party_link_id = $2)
               ) AS used`,
              [aeId, supplierId]
            );
            if (usedRes.rows[0]?.used) {
              throw new MizanApiError("CONFLICT", "Cannot change supplier currency after invoices or payments exist.", {
                conflict_reason: "SUPPLIER_IN_USE",
              });
            }
          }

          if (
            payload.display_name !== undefined ||
            payload.tax_number !== undefined ||
            payload.phone !== undefined ||
            payload.email !== undefined
          ) {
            await tx.query(
              `SELECT public.fn_upsert_workspace_party_identity($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text)`,
              [
                aeId,
                String(cur["workspace_party_id"]),
                payload.display_name ?? String(cur["display_name"]),
                payload.tax_number !== undefined ? payload.tax_number : (cur["tax_identifier"] as string | null),
                payload.phone !== undefined ? payload.phone : (cur["phone"] as string | null),
                payload.email !== undefined ? payload.email : (cur["email"] as string | null),
              ]
            );
          }

          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.accounting_entity_party_links
             SET code = COALESCE($3, code),
                 party_kind = COALESCE($4, party_kind),
                 address_text = CASE WHEN $5::boolean THEN $6 ELSE address_text END,
                 currency_code = COALESCE($7, currency_code),
                 payment_terms_days = COALESCE($8, payment_terms_days),
                 ap_account_id = COALESCE($9, ap_account_id),
                 notes = CASE WHEN $10::boolean THEN $11 ELSE notes END,
                 version = $12,
                 updated_at_utc = $13
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              supplierId,
              payload.code ?? null,
              payload.party_role ?? null,
              payload.address_text !== undefined,
              payload.address_text ?? null,
              payload.preferred_currency_code ?? null,
              payload.payment_terms_days ?? null,
              payload.ap_account_id ?? null,
              payload.notes !== undefined,
              payload.notes ?? null,
              nextVersion,
              nowUtcIso,
            ]
          );

          const freshRes = await tx.query<Record<string, unknown>>(
            `SELECT pl.*, wpi.display_name, wpi.tax_identifier, wpi.phone, wpi.email
             FROM public.accounting_entity_party_links pl
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE pl.accounting_entity_id = $1 AND pl.id = $2`,
            [aeId, supplierId]
          );
          const summary = await computeSupplierOpenSummaryInTx(tx, aeId, supplierId);
          const data = projectSupplierRecord(freshRes.rows[0]!, summary, showRemit);

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: supplierId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: { ...data, replayed: false },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, supplierId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async transitionSupplierLifecycle({ ctx, supplierId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.accounting_entity_party_links
             WHERE accounting_entity_id = $1 AND id = $2 AND party_kind IN ('supplier', 'both')
             FOR UPDATE`,
            [aeId, supplierId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale supplier version.", { conflict_reason: "VERSION_CONFLICT" });
          }

          if (payload.target_status === "closed") {
            const summary = await computeSupplierOpenSummaryInTx(tx, aeId, supplierId);
            if (summary.openPayableMinor > 0n) {
              throw new MizanApiError("CONFLICT", "Cannot close supplier while open payable balance remains.", {
                conflict_reason: "SUPPLIER_OPEN_BALANCE",
              });
            }
          }

          const nextVersion = Number(cur["version"]) + 1;
          const isActive = payload.target_status === "active";
          await tx.query(
            `UPDATE public.accounting_entity_party_links
             SET supplier_status = $3, is_active = $4, version = $5, updated_at_utc = $6
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, supplierId, payload.target_status, isActive, nextVersion, nowUtcIso]
          );

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "party_link.update",
            entityTable: "accounting_entity_party_links",
            entityId: supplierId,
            documentNumber: String(cur["code"]),
            summary: `Supplier ${String(cur["code"])} status changed to ${payload.target_status}`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: supplierId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              id: supplierId,
              supplier_status: payload.target_status,
              is_active: isActive,
              version: nextVersion,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, supplierId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async requestRemittanceChange({ ctx, supplierId, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const supRes = await tx.query<{ id: string; code: string }>(
            `SELECT id, code FROM public.accounting_entity_party_links
             WHERE accounting_entity_id = $1 AND id = $2 AND party_kind IN ('supplier', 'both')
             LIMIT 1`,
            [aeId, supplierId]
          );
          if (!supRes.rows[0]) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier not found.");

          const reqId = randomUUID();
          const maskedAcc = maskRemittanceSecret(payload.proposed_account_number);
          const maskedIban = maskRemittanceSecret(payload.proposed_iban);

          await tx.query(
            `INSERT INTO public.supplier_remittance_change_requests (
               id, accounting_entity_id, party_link_id, status,
               proposed_bank_name, proposed_account_masked, proposed_iban_protected,
               proposed_beneficiary_name, reason, requested_by_user_id, requested_by_name, requested_at_utc
             ) VALUES ($1,$2,$3,'pending',$4,$5,$6,$7,$8,$9,$10,$11)`,
            [
              reqId,
              aeId,
              supplierId,
              payload.proposed_bank_name,
              maskedAcc,
              maskedIban,
              payload.proposed_beneficiary_name,
              payload.reason,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: reqId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              id: reqId,
              party_link_id: supplierId,
              status: "pending",
              proposed_bank_name: payload.proposed_bank_name,
              proposed_account_masked: maskedAcc,
              proposed_iban_masked: maskedIban,
              proposed_beneficiary_name: payload.proposed_beneficiary_name,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, reqId, responseBody, ctx.actor.user_id);
          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async reviewRemittanceChange({ ctx, requestId, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const reqRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.supplier_remittance_change_requests
             WHERE accounting_entity_id = $1 AND id = $2
             FOR UPDATE`,
            [aeId, requestId]
          );
          const req = reqRes.rows[0];
          if (!req) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Remittance change request not found.");
          if (String(req["status"]) !== "pending") {
            throw new MizanApiError("CONFLICT", "Remittance change request has already been reviewed.", {
              conflict_reason: "ALREADY_REVIEWED",
            });
          }
          if (String(req["requested_by_user_id"]) === ctx.actor.user_id) {
            throw new MizanApiError(
              "FORBIDDEN",
              "Maker-Checker policy forbids approving or rejecting your own remittance change request.",
              { conflict_reason: "MAKER_CHECKER_SELF_APPROVAL_FORBIDDEN" }
            );
          }

          const newStatus = payload.decision === "approve" ? "approved" : "rejected";
          await tx.query(
            `UPDATE public.supplier_remittance_change_requests
             SET status = $3, reviewed_by_user_id = $4, reviewed_by_name = $5,
                 reviewed_at_utc = $6, review_note = $7
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, requestId, newStatus, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso, payload.review_note]
          );

          if (newStatus === "approved") {
            await tx.query(
              `UPDATE public.accounting_entity_party_links
               SET remittance_bank_name = $3,
                   remittance_account_masked = $4,
                   remittance_iban_protected = $5,
                   remittance_beneficiary_name = $6,
                   version = version + 1,
                   updated_at_utc = $7
               WHERE accounting_entity_id = $1 AND id = $2`,
              [
                aeId,
                req["party_link_id"],
                req["proposed_bank_name"],
                req["proposed_account_masked"],
                req["proposed_iban_protected"],
                req["proposed_beneficiary_name"],
                nowUtcIso,
              ]
            );
          }

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: requestId,
            result_version: 2,
            operation_state: "SERVER_ACCEPTED" as const,
            data: { id: requestId, status: newStatus, replayed: false },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, requestId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async getSupplierStatement({ ctx, supplierId }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const supRes = await tx.query<Record<string, unknown>>(
            `SELECT pl.id, pl.code, pl.currency_code, pl.supplier_status, wpi.display_name
             FROM public.accounting_entity_party_links pl
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE pl.accounting_entity_id = $1 AND pl.id = $2
             LIMIT 1`,
            [aeId, supplierId]
          );
          const sup = supRes.rows[0];
          if (!sup) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier not found.");

          const ledgerRes = await tx.query<{
            doc_type: string;
            doc_id: string;
            document_number: string;
            doc_date: unknown;
            currency_code: string;
            debit_minor: string;
            credit_minor: string;
            reference: string | null;
          }>(
            `SELECT 'supplier_invoice' AS doc_type, id AS doc_id, document_number, issue_date AS doc_date,
                    currency_code, '0'::text AS debit_minor, grand_total_minor::text AS credit_minor,
                    supplier_reference AS reference
             FROM public.supplier_invoices
             WHERE accounting_entity_id = $1 AND party_link_id = $2 AND status = 'posted' AND reversal_of_id IS NULL
             UNION ALL
             SELECT 'purchase_return' AS doc_type, id AS doc_id, document_number, return_date AS doc_date,
                    currency_code, total_minor::text AS debit_minor, '0'::text AS credit_minor,
                    supplier_note_reference AS reference
             FROM public.purchase_returns
             WHERE accounting_entity_id = $1 AND party_link_id = $2 AND status = 'posted' AND reversal_of_id IS NULL
             UNION ALL
             SELECT 'debit_note' AS doc_type, id AS doc_id, document_number, issue_date AS doc_date,
                    currency_code, amount_minor::text AS debit_minor, '0'::text AS credit_minor,
                    reason AS reference
             FROM public.debit_notes
             WHERE accounting_entity_id = $1 AND party_link_id = $2 AND status = 'posted' AND reversal_of_id IS NULL
             UNION ALL
             SELECT 'payment' AS doc_type, id AS doc_id, document_number, payment_date AS doc_date,
                    currency_code, amount_minor::text AS debit_minor, '0'::text AS credit_minor,
                    external_reference AS reference
             FROM public.payments
             WHERE accounting_entity_id = $1 AND party_link_id = $2 AND status = 'posted' AND reversal_of_id IS NULL
             ORDER BY doc_date ASC, document_number ASC`,
            [aeId, supplierId]
          );

          let runningBalance = 0n;
          const entries = ledgerRes.rows.map((r) => {
            const dr = BigInt(r.debit_minor);
            const cr = BigInt(r.credit_minor);
            runningBalance = safeSubtract(safeAdd(runningBalance, cr), dr);
            return {
              doc_type: r.doc_type,
              doc_id: r.doc_id,
              document_number: r.document_number,
              doc_date: normalizeDate(r.doc_date),
              currency_code: r.currency_code,
              debit_minor: dr.toString(),
              credit_minor: cr.toString(),
              running_payable_minor: runningBalance.toString(),
              reference: r.reference,
            };
          });

          return {
            supplier_id: supplierId,
            supplier_code: String(sup["code"]),
            supplier_name: String(sup["display_name"]),
            supplier_status: String(sup["supplier_status"]),
            currency_code: String(sup["currency_code"]),
            closing_payable_minor: runningBalance.toString(),
            entries,
          };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    // =========================================================================
    // B. P2P MATCHING TOLERANCES CONFIGURATION (Global-Neutral CON-13)
    // =========================================================================

    async getMatchingTolerances({ ctx }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.p2p_matching_tolerances WHERE accounting_entity_id = $1 LIMIT 1`,
            [aeId]
          );
          const row = res.rows[0];
          if (!row) {
            return {
              accounting_entity_id: aeId,
              configured: false,
              qty_tolerance_bps: null,
              price_tolerance_bps: null,
              tax_tolerance_minor: null,
              require_maker_checker_above_minor: null,
              block_payment_on_hold: true,
              allow_unallocated_supplier_advance: false,
              updated_at_utc: null,
            };
          }
          return {
            accounting_entity_id: aeId,
            configured: true,
            qty_tolerance_bps: Number(row["qty_tolerance_bps"]),
            price_tolerance_bps: Number(row["price_tolerance_bps"]),
            tax_tolerance_minor: String(row["tax_tolerance_minor"]),
            require_maker_checker_above_minor: String(row["require_maker_checker_above_minor"]),
            block_payment_on_hold: Boolean(row["block_payment_on_hold"]),
            allow_unallocated_supplier_advance: Boolean(row["allow_unallocated_supplier_advance"]),
            updated_at_utc: normalizeIsoTs(row["updated_at_utc"]),
          };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async upsertMatchingTolerances({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const id = randomUUID();
          await tx.query(
            `INSERT INTO public.p2p_matching_tolerances (
               id, accounting_entity_id, qty_tolerance_bps, price_tolerance_bps, tax_tolerance_minor,
               require_maker_checker_above_minor, block_payment_on_hold, allow_unallocated_supplier_advance,
               updated_by_user_id, updated_at_utc
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
             ON CONFLICT (accounting_entity_id)
             DO UPDATE SET
               qty_tolerance_bps = EXCLUDED.qty_tolerance_bps,
               price_tolerance_bps = EXCLUDED.price_tolerance_bps,
               tax_tolerance_minor = EXCLUDED.tax_tolerance_minor,
               require_maker_checker_above_minor = EXCLUDED.require_maker_checker_above_minor,
               block_payment_on_hold = EXCLUDED.block_payment_on_hold,
               allow_unallocated_supplier_advance = EXCLUDED.allow_unallocated_supplier_advance,
               updated_by_user_id = EXCLUDED.updated_by_user_id,
               updated_at_utc = EXCLUDED.updated_at_utc`,
            [
              id,
              aeId,
              payload.qty_tolerance_bps,
              payload.price_tolerance_bps,
              payload.tax_tolerance_minor,
              payload.require_maker_checker_above_minor,
              payload.block_payment_on_hold,
              payload.allow_unallocated_supplier_advance,
              ctx.actor.user_id,
              nowUtcIso,
            ]
          );

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: aeId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              accounting_entity_id: aeId,
              configured: true,
              ...payload,
              updated_at_utc: nowUtcIso,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, aeId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        }, ctx.actor.user_id);
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    // =========================================================================
    // C. GOODS RECEIPTS (Inspection, Quarantine, GRNI, Atomic Stock Layers)
    // =========================================================================

    async listGoodsReceipts({ ctx, status, partyLinkId }) {
      const aeId = ctx.entity.accounting_entity_id;
      const showCost = canReadInventoryCost(ctx.actor.role_code);
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const params: unknown[] = [aeId];
          const conds = ["gr.accounting_entity_id = $1"];
          if (status) {
            params.push(status);
            conds.push(`(gr.status = $${params.length} OR gr.workflow_status = $${params.length})`);
          }
          if (partyLinkId) {
            params.push(partyLinkId);
            conds.push(`gr.party_link_id = $${params.length}`);
          }

          const res = await tx.query<Record<string, unknown>>(
            `SELECT gr.*, w.code AS warehouse_code, w.name AS warehouse_name,
                    pl.code AS supplier_code, wpi.display_name AS supplier_name
             FROM public.goods_receipts gr
             JOIN public.warehouses w ON w.accounting_entity_id = gr.accounting_entity_id AND w.id = gr.warehouse_id
             JOIN public.accounting_entity_party_links pl ON pl.accounting_entity_id = gr.accounting_entity_id AND pl.id = gr.party_link_id
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE ${conds.join(" AND ")}
             ORDER BY gr.created_at_utc DESC`,
            params
          );

          const out: Record<string, unknown>[] = [];
          for (const row of res.rows) {
            const linesRes = await tx.query<Record<string, unknown>>(
              `SELECT grl.*, i.sku, i.name AS item_name, u.code AS uom_code,
                      COALESCE((
                        SELECT SUM(sil.quantity_scaled)
                        FROM public.supplier_invoice_lines sil
                        JOIN public.supplier_invoices si
                          ON si.accounting_entity_id = sil.accounting_entity_id AND si.id = sil.supplier_invoice_id
                        WHERE sil.accounting_entity_id = grl.accounting_entity_id
                          AND sil.goods_receipt_line_id = grl.id
                          AND si.reversal_of_id IS NULL
                          AND si.workflow_status <> 'voided'
                      ), 0)::text AS invoiced_qty_scaled,
                      COALESCE((
                        SELECT SUM(prl.quantity_scaled)
                        FROM public.purchase_return_lines prl
                        JOIN public.purchase_returns pr
                          ON pr.accounting_entity_id = prl.accounting_entity_id AND pr.id = prl.purchase_return_id
                        WHERE prl.accounting_entity_id = grl.accounting_entity_id
                          AND prl.goods_receipt_line_id = grl.id
                          AND pr.status = 'posted'
                          AND pr.reversal_of_id IS NULL
                      ), 0)::text AS returned_qty_scaled
               FROM public.goods_receipt_lines grl
               JOIN public.items i ON i.accounting_entity_id = grl.accounting_entity_id AND i.id = grl.item_id
               JOIN public.units_of_measure u ON u.accounting_entity_id = grl.accounting_entity_id AND u.id = grl.uom_id
               WHERE grl.accounting_entity_id = $1 AND grl.goods_receipt_id = $2
               ORDER BY grl.line_no ASC`,
              [aeId, row["id"]]
            );

            out.push({
              id: String(row["id"]),
              document_number: String(row["document_number"]),
              party_link_id: String(row["party_link_id"]),
              supplier_code: String(row["supplier_code"]),
              supplier_name: String(row["supplier_name"]),
              warehouse_id: String(row["warehouse_id"]),
              warehouse_code: String(row["warehouse_code"]),
              warehouse_name: String(row["warehouse_name"]),
              fiscal_period_id: (row["fiscal_period_id"] as string | null) ?? null,
              receipt_date: normalizeDate(row["receipt_date"]),
              currency_code: (row["currency_code"] as string | null) ?? null,
              exchange_rate: String(row["exchange_rate"] ?? "1.000000"),
              external_po_reference: (row["external_po_reference"] as string | null) ?? null,
              warehouse_location_code: (row["warehouse_location_code"] as string | null) ?? null,
              status: String(row["status"]),
              workflow_status: String(row["workflow_status"] ?? row["status"]),
              journal_entry_id: (row["journal_entry_id"] as string | null) ?? null,
              reversal_of_id: (row["reversal_of_id"] as string | null) ?? null,
              notes: (row["notes"] as string | null) ?? null,
              rejection_reason: (row["rejection_reason"] as string | null) ?? null,
              version: Number(row["version"] ?? 1),
              created_at_utc: normalizeIsoTs(row["created_at_utc"]),
              lines: linesRes.rows.map((l) => {
                const accepted = BigInt(String(l["accepted_qty_scaled"]));
                const invoiced = BigInt(String(l["invoiced_qty_scaled"]));
                const returned = BigInt(String(l["returned_qty_scaled"]));
                const lineObj: Record<string, unknown> = {
                  id: String(l["id"]),
                  line_no: Number(l["line_no"]),
                  item_id: String(l["item_id"]),
                  sku: String(l["sku"]),
                  item_name: String(l["item_name"]),
                  uom_id: String(l["uom_id"]),
                  uom_code: String(l["uom_code"]),
                  unit_scale: Number(l["unit_scale"]),
                  received_qty_scaled: String(l["received_qty_scaled"]),
                  accepted_qty_scaled: accepted.toString(),
                  rejected_qty_scaled: String(l["rejected_qty_scaled"]),
                  quarantine_qty_scaled: String(l["quarantine_qty_scaled"]),
                  invoiced_qty_scaled: invoiced.toString(),
                  returned_qty_scaled: returned.toString(),
                  remaining_invoiceable_qty_scaled: (accepted - invoiced > 0n ? accepted - invoiced : 0n).toString(),
                  remaining_returnable_qty_scaled: (accepted - returned > 0n ? accepted - returned : 0n).toString(),
                  rejection_reason: (l["rejection_reason"] as string | null) ?? null,
                  stock_movement_id: (l["stock_movement_id"] as string | null) ?? null,
                  fifo_layer_id: (l["fifo_layer_id"] as string | null) ?? null,
                };
                if (showCost) {
                  lineObj["unit_cost_minor"] = String(l["unit_cost_minor"]);
                  lineObj["base_unit_cost_minor"] = String(l["base_unit_cost_minor"]);
                  lineObj["accepted_value_base_minor"] = String(l["accepted_value_base_minor"]);
                }
                return lineObj;
              }),
            });
          }
          return out;
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async getGoodsReceipt({ ctx, receiptId }) {
      const list = await this.listGoodsReceipts({ ctx });
      return list.find((r) => r["id"] === receiptId) ?? null;
    },

    async createGoodsReceipt({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          await assertOpenFiscalPeriodInTx(tx, aeId, payload.fiscal_period_id, payload.receipt_date);
          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const txnScale = await getCurrencyScaleInTx(tx, aeId, payload.currency_code);

          // Validate supplier in AE
          const supRes = await tx.query<{ id: string; supplier_status: string; party_kind: string }>(
            `SELECT id, supplier_status, party_kind
             FROM public.accounting_entity_party_links
             WHERE accounting_entity_id = $1 AND id = $2
             LIMIT 1`,
            [aeId, payload.party_link_id]
          );
          const sup = supRes.rows[0];
          if (!sup || !["supplier", "both"].includes(sup.party_kind)) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier not found in this accounting entity.");
          }
          if (sup.supplier_status === "closed") {
            throw new MizanApiError("CONFLICT", "Cannot create goods receipt for a closed supplier.", {
              conflict_reason: "SUPPLIER_CLOSED",
            });
          }

          // Validate active warehouse in AE
          const whRes = await tx.query<{ id: string; status: string }>(
            `SELECT id, status FROM public.warehouses WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, payload.warehouse_id]
          );
          if (!whRes.rows[0] || whRes.rows[0].status !== "active") {
            throw new MizanApiError("CONFLICT", "Goods receipt requires an active warehouse within this accounting entity.", {
              conflict_reason: "WAREHOUSE_NOT_ACTIVE",
            });
          }

          const receiptId = randomUUID();
          const seq = await allocateSeq(tx, aeId, ctx.entity.site_code, "GRN");
          const docNum = formatDocumentNumber("GRN", ctx.entity.site_code, seq);

          await tx.query(
            `INSERT INTO public.goods_receipts (
               id, accounting_entity_id, site_id, document_number, party_link_id, warehouse_id,
               fiscal_period_id, receipt_date, currency_code, exchange_rate, external_po_reference,
               warehouse_location_code, status, workflow_status, notes, idempotency_key, request_hash,
               version, entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'draft','draft',$13,$14,$15,1,
               $16,$17,$18,$19,$20,$21,$22,$23,$24,$21,$22,$24
             )`,
            [
              receiptId,
              aeId,
              payload.site_id ?? ctx.entity.site_id,
              docNum,
              payload.party_link_id,
              payload.warehouse_id,
              payload.fiscal_period_id,
              payload.receipt_date,
              payload.currency_code,
              payload.exchange_rate,
              payload.external_po_reference ?? null,
              payload.warehouse_location_code ?? null,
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
            ]
          );

          const linesOut: Record<string, unknown>[] = [];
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
            if (!item) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", `Item ${l.item_id} not found in entity.`);
            if (item.item_type !== "stock") {
              throw new MizanApiError("VALIDATION_FAILED", "Goods receipts accept stock items only.");
            }
            if (item.uom_id !== l.uom_id) {
              throw new MizanApiError("VALIDATION_FAILED", "Goods receipt line UOM must match item configured UOM.");
            }

            const unitCostMinor = parseBigIntMinorString(l.unit_cost_minor);
            const { baseAmountMinor: baseUnitCost } = buildConversionSafeBaseAmount(
              unitCostMinor,
              payload.exchange_rate,
              txnScale,
              baseCurr.minorUnitScale
            );

            const lineId = randomUUID();
            await tx.query(
              `INSERT INTO public.goods_receipt_lines (
                 id, accounting_entity_id, goods_receipt_id, line_no, item_id, uom_id, unit_scale,
                 received_qty_scaled, accepted_qty_scaled, rejected_qty_scaled, quarantine_qty_scaled,
                 unit_cost_minor, base_unit_cost_minor, accepted_value_base_minor
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,0,0,$9,$10,0)`,
              [
                lineId,
                aeId,
                receiptId,
                i + 1,
                l.item_id,
                l.uom_id,
                Number(item.unit_scale),
                l.received_qty_scaled,
                unitCostMinor.toString(),
                baseUnitCost.toString(),
              ]
            );
            linesOut.push({
              id: lineId,
              line_no: i + 1,
              item_id: l.item_id,
              uom_id: l.uom_id,
              unit_scale: Number(item.unit_scale),
              received_qty_scaled: l.received_qty_scaled,
              accepted_qty_scaled: "0",
              rejected_qty_scaled: "0",
              quarantine_qty_scaled: "0",
              unit_cost_minor: unitCostMinor.toString(),
              base_unit_cost_minor: baseUnitCost.toString(),
            });
          }

          await appendStateEvent(tx, {
            aeId,
            entityTable: "goods_receipts",
            entityId: receiptId,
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
            action: "goods_receipt.create",
            entityTable: "goods_receipts",
            entityId: receiptId,
            documentNumber: docNum,
            summary: `Created goods receipt draft ${docNum}`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: receiptId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              id: receiptId,
              document_number: docNum,
              status: "draft",
              workflow_status: "draft",
              version: 1,
              lines: linesOut,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, receiptId, responseBody, ctx.actor.user_id);
          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async inspectGoodsReceipt({ ctx, receiptId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.goods_receipts WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, receiptId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Goods receipt not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale goods receipt version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Posted or reversed goods receipts cannot be inspected.", {
              conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
            });
          }

          for (const l of payload.lines) {
            const lineRes = await tx.query<{ received_qty_scaled: string; unit_scale: number; base_unit_cost_minor: string }>(
              `SELECT received_qty_scaled::text, unit_scale, base_unit_cost_minor::text
               FROM public.goods_receipt_lines
               WHERE accounting_entity_id = $1 AND goods_receipt_id = $2 AND id = $3
               FOR UPDATE`,
              [aeId, receiptId, l.line_id]
            );
            const ex = lineRes.rows[0];
            if (!ex) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", `Goods receipt line ${l.line_id} not found.`);

            const recQty = BigInt(ex.received_qty_scaled);
            const accQty = BigInt(l.accepted_qty_scaled);
            const rejQty = BigInt(l.rejected_qty_scaled);
            if (accQty + rejQty !== recQty) {
              throw new MizanApiError(
                "VALIDATION_FAILED",
                `Accepted (${accQty.toString()}) + rejected (${rejQty.toString()}) must equal received quantity (${recQty.toString()}).`
              );
            }
            if (rejQty > 0n && (!l.rejection_reason || l.rejection_reason.trim().length < 2)) {
              throw new MizanApiError("VALIDATION_FAILED", "Rejection reason is required when rejected quantity > 0.");
            }
            const accVal = divideRoundHalfAway(
              safeMultiply(accQty, BigInt(ex.base_unit_cost_minor)),
              pow10BigInt(Number(ex.unit_scale))
            );
            await tx.query(
              `UPDATE public.goods_receipt_lines
               SET accepted_qty_scaled = $4, rejected_qty_scaled = $5, quarantine_qty_scaled = $5,
                   accepted_value_base_minor = $6, rejection_reason = $7
               WHERE accounting_entity_id = $1 AND goods_receipt_id = $2 AND id = $3`,
              [aeId, receiptId, l.line_id, accQty.toString(), rejQty.toString(), accVal.toString(), l.rejection_reason ?? null]
            );
          }

          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.goods_receipts
             SET workflow_status = 'inspected', inspected_by_user_id = $3, inspected_by_name = $4,
                 inspected_at_utc = $5, notes = COALESCE($6, notes), version = $7,
                 updated_by_user_id = $3, updated_by_name = $4, updated_at_utc = $5
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, receiptId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso, payload.notes ?? null, nextVersion]
          );

          await appendStateEvent(tx, {
            aeId,
            entityTable: "goods_receipts",
            entityId: receiptId,
            documentNumber: String(cur["document_number"]),
            fromState: String(cur["workflow_status"]),
            toState: "inspected",
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: receiptId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: { id: receiptId, status: "draft", workflow_status: "inspected", version: nextVersion, replayed: false },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, receiptId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async decideGoodsReceipt({ ctx, receiptId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.goods_receipts WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, receiptId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Goods receipt not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale goods receipt version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft" || String(cur["workflow_status"]) !== "inspected") {
            throw new MizanApiError("CONFLICT", "Goods receipt must be inspected before acceptance or rejection.", {
              conflict_reason: "INSPECTION_REQUIRED_BEFORE_ACCEPT",
            });
          }

          const linesRes = await tx.query<{ received_qty_scaled: string; accepted_qty_scaled: string; rejected_qty_scaled: string }>(
            `SELECT received_qty_scaled::text, accepted_qty_scaled::text, rejected_qty_scaled::text
             FROM public.goods_receipt_lines
             WHERE accounting_entity_id = $1 AND goods_receipt_id = $2`,
            [aeId, receiptId]
          );

          let totalAccepted = 0n;
          let totalRejected = 0n;
          for (const l of linesRes.rows) {
            totalAccepted = safeAdd(totalAccepted, BigInt(l.accepted_qty_scaled));
            totalRejected = safeAdd(totalRejected, BigInt(l.rejected_qty_scaled));
          }

          // Segregation of Duties: receiver != quality/variance approver when there are rejections/variances
          if (totalRejected > 0n && String(cur["created_by_user_id"]) === ctx.actor.user_id) {
            throw new MizanApiError(
              "FORBIDDEN",
              "Segregation of Duties: the receiver cannot approve quality/quantity variances on their own goods receipt.",
              { conflict_reason: "MAKER_CHECKER_SELF_APPROVAL_FORBIDDEN" }
            );
          }

          let nextWorkflow: "accepted" | "partially_accepted" | "rejected";
          if (payload.decision === "reject" || totalAccepted === 0n) {
            nextWorkflow = "rejected";
          } else if (totalRejected > 0n) {
            nextWorkflow = "partially_accepted";
          } else {
            nextWorkflow = "accepted";
          }

          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.goods_receipts
             SET workflow_status = $3, approved_by_user_id = $4, approved_by_name = $5,
                 approved_at_utc = $6, rejection_reason = COALESCE($7, rejection_reason),
                 notes = COALESCE($8, notes), version = $9,
                 updated_by_user_id = $4, updated_by_name = $5, updated_at_utc = $6
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              receiptId,
              nextWorkflow,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
              payload.rejection_reason ?? null,
              payload.notes ?? null,
              nextVersion,
            ]
          );

          await appendStateEvent(tx, {
            aeId,
            entityTable: "goods_receipts",
            entityId: receiptId,
            documentNumber: String(cur["document_number"]),
            fromState: "inspected",
            toState: nextWorkflow,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: receiptId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: { id: receiptId, status: "draft", workflow_status: nextWorkflow, version: nextVersion, replayed: false },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, receiptId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async postGoodsReceipt({ ctx, receiptId, commandId, idempotencyKey, requestHash, expectedVersion, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.goods_receipts WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, receiptId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Goods receipt not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale goods receipt version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Goods receipt is already posted.", { conflict_reason: "ALREADY_POSTED" });
          }
          const wf = String(cur["workflow_status"]);
          if (wf !== "accepted" && wf !== "partially_accepted") {
            throw new MizanApiError(
              "CONFLICT",
              `Goods receipt must be accepted or partially_accepted before posting (current=${wf}).`,
              { conflict_reason: "GOODS_RECEIPT_NOT_ACCEPTED" }
            );
          }

          const fiscalPeriodId = String(cur["fiscal_period_id"]);
          const receiptDate = normalizeDate(cur["receipt_date"]);
          await assertOpenFiscalPeriodInTx(tx, aeId, fiscalPeriodId, receiptDate);

          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const maps = await loadPostingMaps(tx, aeId);
          const invAccId = maps.get("inventory_control");
          const grniAccId = maps.get("grni_control");
          if (!invAccId || !grniAccId) {
            throw new MizanApiError(
              "CONFLICT",
              "Posting maps for 'inventory_control' and 'grni_control' must be configured before posting goods receipts.",
              { conflict_reason: "POSTING_MAP_MISSING" }
            );
          }
          await resolveAccountChecked(tx, aeId, invAccId, baseCurr.code, "inventory_control");
          await resolveAccountChecked(tx, aeId, grniAccId, baseCurr.code, "grni_control");

          const linesRes = await tx.query<{
            id: string;
            item_id: string;
            unit_scale: number;
            accepted_qty_scaled: string;
            base_unit_cost_minor: string;
          }>(
            `SELECT id, item_id, unit_scale, accepted_qty_scaled::text, base_unit_cost_minor::text
             FROM public.goods_receipt_lines
             WHERE accounting_entity_id = $1 AND goods_receipt_id = $2
             ORDER BY line_no ASC
             FOR UPDATE`,
            [aeId, receiptId]
          );

          const docNum = String(cur["document_number"]);
          const whId = String(cur["warehouse_id"]);
          let totalAcceptedBase = 0n;
          const lineLinks: { lineId: string; movId: string; layerId: string; valBase: bigint }[] = [];

          // Compute exact value & prepare JE FIRST so stock_movements can carry journal_entry_id
          const acceptedLines = linesRes.rows.filter((l) => BigInt(l.accepted_qty_scaled) > 0n);
          for (const l of acceptedLines) {
            const val = divideRoundHalfAway(
              safeMultiply(BigInt(l.accepted_qty_scaled), BigInt(l.base_unit_cost_minor)),
              pow10BigInt(Number(l.unit_scale))
            );
            totalAcceptedBase = safeAdd(totalAcceptedBase, val);
          }

          let jeId: string | null = null;
          if (totalAcceptedBase > 0n) {
            const je = await insertBalancedJournalEntryInTx(tx, {
              ctx,
              fiscalPeriodId,
              entryDate: receiptDate,
              description: `Goods receipt ${docNum} (Dr Inventory / Cr GRNI)`,
              idempotencyKey: `${idempotencyKey}:je`,
              requestHash,
              baseCurrencyCode: baseCurr.code,
              lines: [
                {
                  accountId: invAccId,
                  currencyCode: baseCurr.code,
                  amountMinor: totalAcceptedBase,
                  exchangeRate: "1.000000",
                  baseAmountMinor: totalAcceptedBase,
                  memo: `GRN ${docNum} inventory recognition`,
                },
                {
                  accountId: grniAccId,
                  currencyCode: baseCurr.code,
                  amountMinor: -totalAcceptedBase,
                  exchangeRate: "1.000000",
                  baseAmountMinor: -totalAcceptedBase,
                  memo: `GRN ${docNum} GRNI accrual`,
                },
              ],
              nowUtcIso,
            });
            jeId = je.journalEntryId;
          }

          for (const l of acceptedLines) {
            const added = await addInventoryCostLayerInTx(tx, {
              aeId,
              warehouseId: whId,
              itemId: l.item_id,
              documentNumber: docNum,
              movementType: "receipt",
              quantityScaled: BigInt(l.accepted_qty_scaled),
              unitScale: Number(l.unit_scale),
              unitCostBaseMinor: BigInt(l.base_unit_cost_minor),
              journalEntryId: jeId,
              actorUserId: ctx.actor.user_id,
              actorName: ctx.actor.display_name,
              nowUtcIso,
            });
            lineLinks.push({ lineId: l.id, movId: added.movementId, layerId: added.layerId, valBase: added.totalCostBaseMinor });
          }

          // Link stock_movement_id & fifo_layer_id on lines WHILE parent is still draft!
          for (const lk of lineLinks) {
            await tx.query(
              `UPDATE public.goods_receipt_lines
               SET stock_movement_id = $3, fifo_layer_id = $4, accepted_value_base_minor = $5
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, lk.lineId, lk.movId, lk.layerId, lk.valBase.toString()]
            );
          }

          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.goods_receipts
             SET status = 'posted', workflow_status = 'posted', journal_entry_id = $3, version = $4,
                 updated_by_user_id = $5, updated_by_name = $6, updated_at_utc = $7
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, receiptId, jeId, nextVersion, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
          );

          await appendStateEvent(tx, {
            aeId,
            entityTable: "goods_receipts",
            entityId: receiptId,
            documentNumber: docNum,
            fromState: wf,
            toState: "posted",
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
            action: "goods_receipt.post",
            entityTable: "goods_receipts",
            entityId: receiptId,
            documentNumber: docNum,
            summary: `Posted goods receipt ${docNum} (Inventory/GRNI=${totalAcceptedBase.toString()})`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: receiptId,
            result_version: nextVersion,
            operation_state: "CLOUD_POSTED" as const,
            data: {
              id: receiptId,
              document_number: docNum,
              status: "posted",
              workflow_status: "posted",
              journal_entry_id: jeId,
              total_accepted_base_minor: totalAcceptedBase.toString(),
              version: nextVersion,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, receiptId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async reverseGoodsReceipt({ ctx, receiptId, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          await assertOpenFiscalPeriodInTx(tx, aeId, payload.fiscal_period_id, payload.reversal_date);

          const origRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.goods_receipts WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, receiptId]
          );
          const orig = origRes.rows[0];
          if (!orig) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Goods receipt not found.");
          if (String(orig["status"]) !== "posted" || orig["reversal_of_id"] !== null) {
            throw new MizanApiError("CONFLICT", "Only posted original goods receipts can be reversed.", {
              conflict_reason: "INVALID_REVERSAL_STATE",
            });
          }

          // Block reversal if any line has been invoiced
          const invRefRes = await tx.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt
             FROM public.supplier_invoice_lines sil
             JOIN public.goods_receipt_lines grl
               ON grl.accounting_entity_id = sil.accounting_entity_id AND grl.id = sil.goods_receipt_line_id
             WHERE grl.accounting_entity_id = $1 AND grl.goods_receipt_id = $2`,
            [aeId, receiptId]
          );
          if (Number(invRefRes.rows[0]?.cnt ?? "0") > 0) {
            throw new MizanApiError("CONFLICT", "Cannot reverse goods receipt that is already linked to supplier invoices.", {
              conflict_reason: "GOODS_RECEIPT_INVOICED",
            });
          }

          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const maps = await loadPostingMaps(tx, aeId);
          const invAccId = maps.get("inventory_control")!;
          const grniAccId = maps.get("grni_control")!;

          const revId = randomUUID();
          const seq = await allocateSeq(tx, aeId, ctx.entity.site_code, "GRN");
          const revDocNum = formatDocumentNumber("GRN", ctx.entity.site_code, seq);

          const linesRes = await tx.query<{
            id: string;
            item_id: string;
            uom_id: string;
            unit_scale: number;
            accepted_qty_scaled: string;
            unit_cost_minor: string;
            base_unit_cost_minor: string;
            fifo_layer_id: string | null;
            valuation_method: "fifo" | "wavg";
          }>(
            `SELECT grl.id, grl.item_id, grl.uom_id, grl.unit_scale, grl.accepted_qty_scaled::text,
                    grl.unit_cost_minor::text, grl.base_unit_cost_minor::text, grl.fifo_layer_id, i.valuation_method
             FROM public.goods_receipt_lines grl
             JOIN public.items i ON i.accounting_entity_id = grl.accounting_entity_id AND i.id = grl.item_id
             WHERE grl.accounting_entity_id = $1 AND grl.goods_receipt_id = $2`,
            [aeId, receiptId]
          );

          let totalRevCost = 0n;
          const whId = String(orig["warehouse_id"]);
          for (const l of linesRes.rows) {
            const qty = BigInt(l.accepted_qty_scaled);
            if (qty <= 0n) continue;
            const consumed = await consumeInventoryCostLayersInTx(tx, {
              aeId,
              warehouseId: whId,
              itemId: l.item_id,
              valuationMethod: l.valuation_method,
              quantityScaled: qty,
              unitScale: Number(l.unit_scale),
              allowNegativeStock: false,
              preferredLayerId: l.fifo_layer_id,
              nowUtcIso,
            });
            await tx.query(
              `INSERT INTO public.stock_movements (
                 accounting_entity_id, document_number, item_id, warehouse_id, movement_type,
                 quantity_scaled, unit_scale, unit_cost_minor, total_cost_minor, journal_entry_id,
                 created_by_user_id, created_by_name, created_at_utc
               ) VALUES ($1,$2,$3,$4,'return_out',$5,$6,$7,$8,NULL,$9,$10,$11)`,
              [
                aeId,
                revDocNum,
                l.item_id,
                whId,
                (-qty).toString(),
                Number(l.unit_scale),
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
              onHandDeltaScaled: -qty,
              reservedDeltaScaled: 0n,
              nowUtcIso,
            });
            totalRevCost = safeAdd(totalRevCost, consumed.totalCostMinor);
          }

          let jeId: string | null = null;
          if (totalRevCost > 0n) {
            const je = await insertBalancedJournalEntryInTx(tx, {
              ctx,
              fiscalPeriodId: payload.fiscal_period_id,
              entryDate: payload.reversal_date,
              description: `Reversal of goods receipt ${String(orig["document_number"])}: ${payload.reason}`,
              idempotencyKey: `${idempotencyKey}:je`,
              requestHash,
              baseCurrencyCode: baseCurr.code,
              lines: [
                {
                  accountId: grniAccId,
                  currencyCode: baseCurr.code,
                  amountMinor: totalRevCost,
                  exchangeRate: "1.000000",
                  baseAmountMinor: totalRevCost,
                  memo: `Reverse GRNI ${String(orig["document_number"])}`,
                },
                {
                  accountId: invAccId,
                  currencyCode: baseCurr.code,
                  amountMinor: -totalRevCost,
                  exchangeRate: "1.000000",
                  baseAmountMinor: -totalRevCost,
                  memo: `Reverse Inventory ${String(orig["document_number"])}`,
                },
              ],
              nowUtcIso,
            });
            jeId = je.journalEntryId;
          }

          // Insert independent reversal goods_receipt row (0010/0012 Append-Only rule: original stays immutable!)
          await tx.query(
            `INSERT INTO public.goods_receipts (
               id, accounting_entity_id, site_id, document_number, party_link_id, warehouse_id,
               fiscal_period_id, receipt_date, currency_code, exchange_rate, status, workflow_status,
               reversal_of_id, notes, journal_entry_id, idempotency_key, request_hash, version,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'posted','reversed',$11,$12,$13,$14,$15,1,
               $16,$17,$18,$19,$16,$17,$19
             )`,
            [
              revId,
              aeId,
              orig["site_id"],
              revDocNum,
              orig["party_link_id"],
              whId,
              payload.fiscal_period_id,
              payload.reversal_date,
              orig["currency_code"],
              orig["exchange_rate"],
              receiptId,
              payload.reason,
              jeId,
              idempotencyKey,
              requestHash,
              ctx.actor.user_id,
              ctx.actor.display_name,
              ctx.actor.role_code,
              nowUtcIso,
            ]
          );

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: revId,
            result_version: 1,
            operation_state: "CLOUD_POSTED" as const,
            data: {
              id: revId,
              document_number: revDocNum,
              reversal_of_id: receiptId,
              status: "posted",
              workflow_status: "reversed",
              journal_entry_id: jeId,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, revId, responseBody, ctx.actor.user_id);
          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    // =========================================================================
    // D. SUPPLIER INVOICES (Create, Update, Match, Exceptions, Approve, Post, Dispute/Void)
    // =========================================================================

    async listSupplierInvoices({ ctx, status, partyLinkId }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const params: unknown[] = [aeId];
          const conds = ["si.accounting_entity_id = $1", "si.reversal_of_id IS NULL"];
          if (status) {
            params.push(status);
            conds.push(`(si.status = $${params.length} OR si.workflow_status = $${params.length})`);
          }
          if (partyLinkId) {
            params.push(partyLinkId);
            conds.push(`si.party_link_id = $${params.length}`);
          }

          const res = await tx.query<Record<string, unknown>>(
            `SELECT si.*, pl.code AS supplier_code, wpi.display_name AS supplier_name,
                    COALESCE((
                      SELECT SUM(CASE WHEN pr.reversal_of_id IS NULL THEN pr.total_minor ELSE -pr.total_minor END)
                      FROM public.purchase_returns pr
                      WHERE pr.accounting_entity_id = si.accounting_entity_id
                        AND pr.supplier_invoice_id = si.id AND pr.status = 'posted'
                    ), 0)::text AS returned_minor,
                    COALESCE((
                      SELECT SUM(CASE WHEN dn.reversal_of_id IS NULL THEN dn.amount_minor ELSE -dn.amount_minor END)
                      FROM public.debit_notes dn
                      WHERE dn.accounting_entity_id = si.accounting_entity_id
                        AND dn.supplier_invoice_id = si.id AND dn.status = 'posted'
                    ), 0)::text AS debit_note_minor,
                    COALESCE((
                      SELECT SUM(spa.allocated_minor)
                      FROM public.supplier_payable_allocations spa
                      WHERE spa.accounting_entity_id = si.accounting_entity_id
                        AND spa.supplier_invoice_id = si.id
                    ), 0)::text AS paid_minor,
                    (
                      SELECT d.dispute_state
                      FROM public.supplier_invoice_disputes d
                      WHERE d.accounting_entity_id = si.accounting_entity_id
                        AND d.supplier_invoice_id = si.id
                      ORDER BY d.created_at_utc DESC LIMIT 1
                    ) AS latest_dispute_state,
                    EXISTS(
                      SELECT 1 FROM public.supplier_invoices rev
                      WHERE rev.accounting_entity_id = si.accounting_entity_id
                        AND rev.reversal_of_id = si.id
                    ) AS is_voided_by_reversal
             FROM public.supplier_invoices si
             JOIN public.accounting_entity_party_links pl
               ON pl.accounting_entity_id = si.accounting_entity_id AND pl.id = si.party_link_id
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE ${conds.join(" AND ")}
             ORDER BY si.created_at_utc DESC`,
            params
          );

          const out: Record<string, unknown>[] = [];
          for (const r of res.rows) {
            const grand = BigInt(String(r["grand_total_minor"]));
            const ret = BigInt(String(r["returned_minor"]));
            const dn = BigInt(String(r["debit_note_minor"]));
            const paid = BigInt(String(r["paid_minor"]));
            const outstanding = grand - ret - dn - paid;
            const isVoided = Boolean(r["is_voided_by_reversal"]) || String(r["workflow_status"]) === "voided";
            let effectiveStatus = String(r["workflow_status"]);
            if (isVoided) effectiveStatus = "voided";
            else if (String(r["latest_dispute_state"] ?? "") === "disputed") effectiveStatus = "disputed";
            else if (String(r["status"]) === "posted") {
              if (outstanding <= 0n) effectiveStatus = "paid";
              else if (paid > 0n || ret > 0n || dn > 0n) effectiveStatus = "partially_paid";
              else effectiveStatus = "posted";
            }

            const linesRes = await tx.query<Record<string, unknown>>(
              `SELECT * FROM public.supplier_invoice_lines
               WHERE accounting_entity_id = $1 AND supplier_invoice_id = $2
               ORDER BY line_no ASC`,
              [aeId, r["id"]]
            );

            out.push({
              id: String(r["id"]),
              document_number: String(r["document_number"]),
              party_link_id: String(r["party_link_id"]),
              supplier_code: String(r["supplier_code"]),
              supplier_name: String(r["supplier_name"]),
              fiscal_period_id: String(r["fiscal_period_id"]),
              supplier_reference: (r["supplier_reference"] as string | null) ?? null,
              supplier_invoice_date: r["supplier_invoice_date"] ? normalizeDate(r["supplier_invoice_date"]) : normalizeDate(r["issue_date"]),
              issue_date: normalizeDate(r["issue_date"]),
              due_date: normalizeDate(r["due_date"]),
              currency_code: String(r["currency_code"]),
              exchange_rate: String(r["exchange_rate"]),
              subtotal_minor: String(r["subtotal_minor"]),
              discount_minor: String(r["discount_minor"] ?? "0"),
              charges_minor: String(r["charges_minor"] ?? "0"),
              tax_total_minor: String(r["tax_total_minor"]),
              recoverable_tax_minor: String(r["recoverable_tax_minor"] ?? "0"),
              non_recoverable_tax_minor: String(r["non_recoverable_tax_minor"] ?? "0"),
              grand_total_minor: grand.toString(),
              paid_minor: paid.toString(),
              returned_minor: ret.toString(),
              debit_note_minor: dn.toString(),
              outstanding_minor: (outstanding > 0n ? outstanding : 0n).toString(),
              status: String(r["status"]),
              workflow_status: effectiveStatus,
              match_status: String(r["match_status"] ?? "unmatched"),
              match_exceptions: Array.isArray(r["match_exceptions_json"]) ? r["match_exceptions_json"] : [],
              journal_entry_id: (r["journal_entry_id"] as string | null) ?? null,
              created_by_user_id: String(r["created_by_user_id"]),
              approved_by_user_id: (r["approved_by_user_id"] as string | null) ?? null,
              version: Number(r["version"] ?? 1),
              created_at_utc: normalizeIsoTs(r["created_at_utc"]),
              lines: linesRes.rows.map((l) => ({
                id: String(l["id"]),
                line_no: Number(l["line_no"]),
                line_kind: String(l["line_kind"] ?? "stock"),
                goods_receipt_line_id: (l["goods_receipt_line_id"] as string | null) ?? null,
                item_id: (l["item_id"] as string | null) ?? null,
                warehouse_id: (l["warehouse_id"] as string | null) ?? null,
                expense_account_id: (l["expense_account_id"] as string | null) ?? null,
                description: String(l["description"]),
                quantity_scaled: String(l["quantity_scaled"]),
                unit_scale: Number(l["unit_scale"]),
                unit_cost_minor: String(l["unit_cost_minor"]),
                discount_minor: String(l["discount_minor"] ?? "0"),
                charges_minor: String(l["charges_minor"] ?? "0"),
                line_gross_minor: String(l["line_gross_minor"]),
                tax_rate_id: (l["tax_rate_id"] as string | null) ?? null,
                tax_rate_bps: Number(l["tax_rate_bps"] ?? 0),
                tax_amount_minor: String(l["tax_amount_minor"] ?? "0"),
                is_tax_recoverable: Boolean(l["is_tax_recoverable"] ?? false),
              })),
            });
          }
          return out;
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async getSupplierInvoice({ ctx, invoiceId }) {
      const list = await this.listSupplierInvoices({ ctx });
      return list.find((inv) => inv["id"] === invoiceId) ?? null;
    },

    async createSupplierInvoice({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          await assertOpenFiscalPeriodInTx(tx, aeId, payload.fiscal_period_id, payload.issue_date);
          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const txnScale = await getCurrencyScaleInTx(tx, aeId, payload.currency_code);

          const supRes = await tx.query<{ id: string; party_kind: string; supplier_status: string }>(
            `SELECT id, party_kind, supplier_status
             FROM public.accounting_entity_party_links
             WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, payload.party_link_id]
          );
          if (!supRes.rows[0] || !["supplier", "both"].includes(supRes.rows[0].party_kind)) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier not found in entity.");
          }

          const refNormalized = normalizeSupplierRef(payload.supplier_reference);
          const invId = randomUUID();
          const seq = await allocateSeq(tx, aeId, ctx.entity.site_code, "PINV");
          const docNum = formatDocumentNumber("PINV", ctx.entity.site_code, seq);

          let subtotal = 0n;
          let taxTotal = 0n;
          let recTaxTotal = 0n;
          let nonRecTaxTotal = 0n;

          const computedLines: {
            lineNo: number;
            lineKind: string;
            grLineId: string | null;
            itemId: string | null;
            warehouseId: string | null;
            uomId: string | null;
            expenseAccountId: string | null;
            description: string;
            qtyScaled: bigint;
            unitScale: number;
            unitCostMinor: bigint;
            discountMinor: bigint;
            chargesMinor: bigint;
            lineGrossMinor: bigint;
            taxRateId: string | null;
            taxRateBps: number;
            taxAmountMinor: bigint;
            isTaxRecoverable: boolean;
          }[] = [];

          for (let i = 0; i < payload.lines.length; i++) {
            const l = payload.lines[i]!;
            const qtyScaled = BigInt(l.quantity_scaled);
            const unitCostMinor = parseBigIntMinorString(l.unit_cost_minor);
            const disc = parseBigIntMinorString(l.discount_minor);
            const chg = parseBigIntMinorString(l.charges_minor);
            const grossRaw = computeLineGrossMinor(qtyScaled, unitCostMinor, l.unit_scale);
            const lineGross = safeAdd(safeSubtract(grossRaw, disc), chg);
            if (lineGross < 0n) {
              throw new MizanApiError("VALIDATION_FAILED", `Line ${i + 1} net amount cannot be negative.`);
            }

            let taxBps = l.tax_rate_bps ?? 0;
            let isRecoverable = l.is_tax_recoverable ?? false;
            if (l.tax_rate_id) {
              const trRes = await tx.query<{ rate_bps: number; is_input_recoverable: boolean; is_active: boolean }>(
                `SELECT rate_bps, is_input_recoverable, is_active
                 FROM public.tax_rates
                 WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
                [aeId, l.tax_rate_id]
              );
              const tr = trRes.rows[0];
              if (!tr || !tr.is_active) {
                throw new MizanApiError("VALIDATION_FAILED", `Configured tax rate ${l.tax_rate_id} not found or inactive.`);
              }
              taxBps = Number(tr.rate_bps);
              isRecoverable = Boolean(tr.is_input_recoverable);
            }

            const taxAmt = computeTaxMinor(lineGross, taxBps);
            subtotal = safeAdd(subtotal, lineGross);
            taxTotal = safeAdd(taxTotal, taxAmt);
            if (isRecoverable) recTaxTotal = safeAdd(recTaxTotal, taxAmt);
            else nonRecTaxTotal = safeAdd(nonRecTaxTotal, taxAmt);

            computedLines.push({
              lineNo: i + 1,
              lineKind: l.line_kind,
              grLineId: l.goods_receipt_line_id ?? null,
              itemId: l.item_id ?? null,
              warehouseId: l.warehouse_id ?? null,
              uomId: l.uom_id ?? null,
              expenseAccountId: l.expense_account_id ?? null,
              description: l.description,
              qtyScaled,
              unitScale: l.unit_scale,
              unitCostMinor,
              discountMinor: disc,
              chargesMinor: chg,
              lineGrossMinor: lineGross,
              taxRateId: l.tax_rate_id ?? null,
              taxRateBps: taxBps,
              taxAmountMinor: taxAmt,
              isTaxRecoverable: isRecoverable,
            });
          }

          const headerDisc = parseBigIntMinorString(payload.discount_minor);
          const headerChg = parseBigIntMinorString(payload.charges_minor);
          const grandTotal = safeAdd(safeAdd(safeSubtract(subtotal, headerDisc), headerChg), taxTotal);
          if (grandTotal <= 0n) {
            throw new MizanApiError("VALIDATION_FAILED", "Supplier invoice grand total must be > 0.");
          }
          const { normalizedRate, baseAmountMinor } = buildConversionSafeBaseAmount(
            grandTotal,
            payload.exchange_rate,
            txnScale,
            baseCurr.minorUnitScale
          );

          await tx.query(
            `INSERT INTO public.supplier_invoices (
               id, accounting_entity_id, site_id, document_number, supplier_reference,
               supplier_reference_normalized, supplier_invoice_date, status, workflow_status,
               match_status, party_link_id, fiscal_period_id, issue_date, due_date,
               payment_terms_days, currency_code, exchange_rate, subtotal_minor,
               discount_minor, charges_minor, tax_total_minor, recoverable_tax_minor,
               non_recoverable_tax_minor, grand_total_minor, base_amount_minor, notes,
               idempotency_key, request_hash, version,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1,$2,$3,$4,$5,$6,$7,'draft','draft','unmatched',$8,$9,$10,$11,$12,$13,$14,
               $15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,1,
               $26,$27,$28,$29,$30,$31,$32,$33,$34,$31,$32,$34
             )`,
            [
              invId,
              aeId,
              payload.site_id ?? ctx.entity.site_id,
              docNum,
              payload.supplier_reference,
              refNormalized,
              payload.supplier_invoice_date,
              payload.party_link_id,
              payload.fiscal_period_id,
              payload.issue_date,
              payload.due_date,
              payload.payment_terms_days,
              payload.currency_code,
              normalizedRate,
              subtotal.toString(),
              headerDisc.toString(),
              headerChg.toString(),
              taxTotal.toString(),
              recTaxTotal.toString(),
              nonRecTaxTotal.toString(),
              grandTotal.toString(),
              baseAmountMinor.toString(),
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
            ]
          );

          for (const cl of computedLines) {
            await tx.query(
              `INSERT INTO public.supplier_invoice_lines (
                 accounting_entity_id, supplier_invoice_id, line_no, line_kind, goods_receipt_line_id,
                 item_id, warehouse_id, uom_id, expense_account_id, description,
                 quantity_scaled, unit_scale, unit_cost_minor, discount_minor, charges_minor,
                 line_gross_minor, tax_rate_id, tax_rate_bps, tax_amount_minor, is_tax_recoverable
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
              [
                aeId,
                invId,
                cl.lineNo,
                cl.lineKind,
                cl.grLineId,
                cl.itemId,
                cl.warehouseId,
                cl.uomId,
                cl.expenseAccountId,
                cl.description,
                cl.qtyScaled.toString(),
                cl.unitScale,
                cl.unitCostMinor.toString(),
                cl.discountMinor.toString(),
                cl.chargesMinor.toString(),
                cl.lineGrossMinor.toString(),
                cl.taxRateId,
                cl.taxRateBps,
                cl.taxAmountMinor.toString(),
                cl.isTaxRecoverable,
              ]
            );
          }

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "supplier_invoice.create",
            entityTable: "supplier_invoices",
            entityId: invId,
            documentNumber: docNum,
            summary: `Created supplier invoice draft ${docNum} (ref ${payload.supplier_reference})`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: invId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              id: invId,
              document_number: docNum,
              supplier_reference: payload.supplier_reference,
              status: "draft",
              workflow_status: "draft",
              match_status: "unmatched",
              grand_total_minor: grandTotal.toString(),
              recoverable_tax_minor: recTaxTotal.toString(),
              non_recoverable_tax_minor: nonRecTaxTotal.toString(),
              version: 1,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, invId, responseBody, ctx.actor.user_id);
          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async updateSupplierInvoiceDraft({ ctx, invoiceId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.supplier_invoices WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, invoiceId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier invoice not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale supplier invoice version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Posted supplier invoices are immutable.", {
              conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
            });
          }

          const nextRef = payload.supplier_reference ?? String(cur["supplier_reference"] ?? "");
          const nextRefNorm = nextRef ? normalizeSupplierRef(nextRef) : null;
          const nextRate = payload.exchange_rate ?? String(cur["exchange_rate"]);
          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const txnScale = await getCurrencyScaleInTx(tx, aeId, String(cur["currency_code"]));

          let subtotal = BigInt(String(cur["subtotal_minor"]));
          let taxTotal = BigInt(String(cur["tax_total_minor"]));
          let recTax = BigInt(String(cur["recoverable_tax_minor"] ?? "0"));
          let nonRecTax = BigInt(String(cur["non_recoverable_tax_minor"] ?? "0"));

          if (payload.lines) {
            await tx.query(`SELECT public.fn_clear_draft_supplier_invoice_lines($1::uuid, $2::uuid)`, [aeId, invoiceId]);
            subtotal = 0n;
            taxTotal = 0n;
            recTax = 0n;
            nonRecTax = 0n;
            for (let i = 0; i < payload.lines.length; i++) {
              const l = payload.lines[i]!;
              const qtyScaled = BigInt(l.quantity_scaled);
              const unitCostMinor = parseBigIntMinorString(l.unit_cost_minor);
              const disc = parseBigIntMinorString(l.discount_minor);
              const chg = parseBigIntMinorString(l.charges_minor);
              const lineGross = safeAdd(safeSubtract(computeLineGrossMinor(qtyScaled, unitCostMinor, l.unit_scale), disc), chg);
              let taxBps = l.tax_rate_bps ?? 0;
              let isRec = l.is_tax_recoverable ?? false;
              if (l.tax_rate_id) {
                const trRes = await tx.query<{ rate_bps: number; is_input_recoverable: boolean }>(
                  `SELECT rate_bps, is_input_recoverable FROM public.tax_rates WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
                  [aeId, l.tax_rate_id]
                );
                if (!trRes.rows[0]) throw new MizanApiError("VALIDATION_FAILED", "Tax rate not found.");
                taxBps = Number(trRes.rows[0].rate_bps);
                isRec = Boolean(trRes.rows[0].is_input_recoverable);
              }
              const taxAmt = computeTaxMinor(lineGross, taxBps);
              subtotal = safeAdd(subtotal, lineGross);
              taxTotal = safeAdd(taxTotal, taxAmt);
              if (isRec) recTax = safeAdd(recTax, taxAmt);
              else nonRecTax = safeAdd(nonRecTax, taxAmt);

              await tx.query(
                `INSERT INTO public.supplier_invoice_lines (
                   accounting_entity_id, supplier_invoice_id, line_no, line_kind, goods_receipt_line_id,
                   item_id, warehouse_id, uom_id, expense_account_id, description,
                   quantity_scaled, unit_scale, unit_cost_minor, discount_minor, charges_minor,
                   line_gross_minor, tax_rate_id, tax_rate_bps, tax_amount_minor, is_tax_recoverable
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
                [
                  aeId,
                  invoiceId,
                  i + 1,
                  l.line_kind,
                  l.goods_receipt_line_id ?? null,
                  l.item_id ?? null,
                  l.warehouse_id ?? null,
                  l.uom_id ?? null,
                  l.expense_account_id ?? null,
                  l.description,
                  qtyScaled.toString(),
                  l.unit_scale,
                  unitCostMinor.toString(),
                  disc.toString(),
                  chg.toString(),
                  lineGross.toString(),
                  l.tax_rate_id ?? null,
                  taxBps,
                  taxAmt.toString(),
                  isRec,
                ]
              );
            }
          }

          const headerDisc = payload.discount_minor ? parseBigIntMinorString(payload.discount_minor) : BigInt(String(cur["discount_minor"] ?? "0"));
          const headerChg = payload.charges_minor ? parseBigIntMinorString(payload.charges_minor) : BigInt(String(cur["charges_minor"] ?? "0"));
          const grandTotal = safeAdd(safeAdd(safeSubtract(subtotal, headerDisc), headerChg), taxTotal);
          const { normalizedRate, baseAmountMinor } = buildConversionSafeBaseAmount(
            grandTotal,
            nextRate,
            txnScale,
            baseCurr.minorUnitScale
          );

          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.supplier_invoices
             SET supplier_reference = $3,
                 supplier_reference_normalized = $4,
                 supplier_invoice_date = COALESCE($5, supplier_invoice_date),
                 issue_date = COALESCE($6, issue_date),
                 due_date = COALESCE($7, due_date),
                 payment_terms_days = COALESCE($8, payment_terms_days),
                 exchange_rate = $9,
                 subtotal_minor = $10,
                 discount_minor = $11,
                 charges_minor = $12,
                 tax_total_minor = $13,
                 recoverable_tax_minor = $14,
                 non_recoverable_tax_minor = $15,
                 grand_total_minor = $16,
                 base_amount_minor = $17,
                 workflow_status = 'draft',
                 match_status = 'unmatched',
                 match_exceptions_json = '[]'::jsonb,
                 notes = COALESCE($18, notes),
                 version = $19,
                 updated_by_user_id = $20,
                 updated_by_name = $21,
                 updated_at_utc = $22
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              invoiceId,
              nextRef,
              nextRefNorm,
              payload.supplier_invoice_date ?? null,
              payload.issue_date ?? null,
              payload.due_date ?? null,
              payload.payment_terms_days ?? null,
              normalizedRate,
              subtotal.toString(),
              headerDisc.toString(),
              headerChg.toString(),
              taxTotal.toString(),
              recTax.toString(),
              nonRecTax.toString(),
              grandTotal.toString(),
              baseAmountMinor.toString(),
              payload.notes ?? null,
              nextVersion,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: invoiceId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: { id: invoiceId, status: "draft", workflow_status: "draft", grand_total_minor: grandTotal.toString(), version: nextVersion, replayed: false },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, invoiceId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async matchSupplierInvoice({ ctx, invoiceId, commandId, idempotencyKey, requestHash, expectedVersion, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.supplier_invoices WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, invoiceId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier invoice not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale supplier invoice version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Only draft supplier invoices can be matched.", {
              conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
            });
          }

          // Require explicit configured matching tolerances (CON-13: zero hardcoded tolerances)
          const tolRes = await tx.query<{
            qty_tolerance_bps: number;
            price_tolerance_bps: number;
            tax_tolerance_minor: string;
          }>(
            `SELECT qty_tolerance_bps, price_tolerance_bps, tax_tolerance_minor::text
             FROM public.p2p_matching_tolerances
             WHERE accounting_entity_id = $1 LIMIT 1`,
            [aeId]
          );
          const tol = tolRes.rows[0];
          if (!tol) {
            throw new MizanApiError(
              "CONFLICT",
              "P2P matching tolerances are not configured for this accounting entity. Configure matching tolerances before matching invoices.",
              { conflict_reason: "TOLERANCE_CONFIG_MISSING" }
            );
          }

          const linesRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.supplier_invoice_lines
             WHERE accounting_entity_id = $1 AND supplier_invoice_id = $2
             ORDER BY line_no ASC`,
            [aeId, invoiceId]
          );

          const exceptions: Record<string, unknown>[] = [];
          for (const l of linesRes.rows) {
            const lineKind = String(l["line_kind"] ?? "stock");
            const grLineId = (l["goods_receipt_line_id"] as string | null) ?? null;

            if (lineKind === "stock") {
              if (!grLineId) {
                exceptions.push({
                  line_no: Number(l["line_no"]),
                  code: "MISSING_GOODS_RECEIPT_LINK",
                  blocking: true,
                  message: "Stock supplier invoice line must be linked to a posted goods receipt line.",
                });
                continue;
              }
              const grlRes = await tx.query<{
                id: string;
                goods_receipt_id: string;
                gr_status: string;
                gr_party_link_id: string;
                item_id: string;
                accepted_qty_scaled: string;
                unit_cost_minor: string;
                unit_scale: number;
              }>(
                `SELECT grl.id, grl.goods_receipt_id, gr.status AS gr_status, gr.party_link_id AS gr_party_link_id,
                        grl.item_id, grl.accepted_qty_scaled::text, grl.unit_cost_minor::text, grl.unit_scale
                 FROM public.goods_receipt_lines grl
                 JOIN public.goods_receipts gr
                   ON gr.accounting_entity_id = grl.accounting_entity_id AND gr.id = grl.goods_receipt_id
                 WHERE grl.accounting_entity_id = $1 AND grl.id = $2
                 LIMIT 1`,
                [aeId, grLineId]
              );
              const grl = grlRes.rows[0];
              if (!grl || grl.gr_status !== "posted") {
                exceptions.push({
                  line_no: Number(l["line_no"]),
                  code: "GOODS_RECEIPT_NOT_POSTED",
                  blocking: true,
                  message: "Linked goods receipt must be posted before matching.",
                });
                continue;
              }
              if (grl.gr_party_link_id !== String(cur["party_link_id"])) {
                exceptions.push({
                  line_no: Number(l["line_no"]),
                  code: "SUPPLIER_MISMATCH",
                  blocking: true,
                  message: "Goods receipt supplier does not match invoice supplier.",
                });
                continue;
              }

              // Check remaining accepted quantity not yet invoiced on OTHER invoices
              const prevInvRes = await tx.query<{ qty: string }>(
                `SELECT COALESCE(SUM(sil.quantity_scaled), 0)::text AS qty
                 FROM public.supplier_invoice_lines sil
                 JOIN public.supplier_invoices si
                   ON si.accounting_entity_id = sil.accounting_entity_id AND si.id = sil.supplier_invoice_id
                 WHERE sil.accounting_entity_id = $1
                   AND sil.goods_receipt_line_id = $2
                   AND si.id <> $3
                   AND si.reversal_of_id IS NULL
                   AND si.workflow_status <> 'voided'`,
                [aeId, grLineId, invoiceId]
              );
              const alreadyInvoiced = BigInt(prevInvRes.rows[0]?.qty ?? "0");
              const acceptedQty = BigInt(grl.accepted_qty_scaled);
              const remainingAccepted = acceptedQty - alreadyInvoiced;
              const invQty = BigInt(String(l["quantity_scaled"]));

              if (invQty > remainingAccepted) {
                exceptions.push({
                  line_no: Number(l["line_no"]),
                  code: "QTY_EXCEEDS_ACCEPTED_REMAINING",
                  blocking: true,
                  invoiced_qty_scaled: invQty.toString(),
                  remaining_accepted_qty_scaled: remainingAccepted.toString(),
                  message: `Invoiced qty (${invQty.toString()}) exceeds remaining accepted receipt qty (${remainingAccepted.toString()}).`,
                });
              }

              // Check price tolerance in bps
              const grUnitCost = BigInt(grl.unit_cost_minor);
              const invUnitCost = BigInt(String(l["unit_cost_minor"]));
              const diff = invUnitCost >= grUnitCost ? invUnitCost - grUnitCost : grUnitCost - invUnitCost;
              const denom = grUnitCost > 0n ? grUnitCost : 1n;
              const priceVarBps = Number(divideRoundHalfAway(safeMultiply(diff, 10000n), denom));
              if (priceVarBps > Number(tol.price_tolerance_bps)) {
                exceptions.push({
                  line_no: Number(l["line_no"]),
                  code: "PRICE_TOLERANCE_EXCEEDED",
                  blocking: false,
                  receipt_unit_cost_minor: grUnitCost.toString(),
                  invoice_unit_cost_minor: invUnitCost.toString(),
                  variance_bps: priceVarBps,
                  tolerance_bps: Number(tol.price_tolerance_bps),
                  message: `Unit price variance (${priceVarBps} bps) exceeds configured tolerance (${tol.price_tolerance_bps} bps); Maker-Checker approval required.`,
                });
              }
            }

            // Tax calculation variance check
            const expectedTax = computeTaxMinor(BigInt(String(l["line_gross_minor"])), Number(l["tax_rate_bps"] ?? 0));
            const actualTax = BigInt(String(l["tax_amount_minor"] ?? "0"));
            const taxDiff = actualTax >= expectedTax ? actualTax - expectedTax : expectedTax - actualTax;
            if (taxDiff > BigInt(tol.tax_tolerance_minor)) {
              exceptions.push({
                line_no: Number(l["line_no"]),
                code: "TAX_TOLERANCE_EXCEEDED",
                blocking: false,
                expected_tax_minor: expectedTax.toString(),
                actual_tax_minor: actualTax.toString(),
                tolerance_minor: tol.tax_tolerance_minor,
                message: `Tax variance (${taxDiff.toString()}) exceeds configured tolerance (${tol.tax_tolerance_minor}).`,
              });
            }
          }

          const hasExceptions = exceptions.length > 0;
          const nextWorkflow = hasExceptions ? "exception" : "matched";
          const nextMatchStatus = hasExceptions ? "exception_pending_approval" : "matched";
          const nextVersion = Number(cur["version"]) + 1;

          await tx.query(
            `UPDATE public.supplier_invoices
             SET workflow_status = $3, match_status = $4, match_exceptions_json = $5::jsonb,
                 version = $6, updated_by_user_id = $7, updated_by_name = $8, updated_at_utc = $9
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              invoiceId,
              nextWorkflow,
              nextMatchStatus,
              JSON.stringify(exceptions),
              nextVersion,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: invoiceId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              id: invoiceId,
              status: "draft",
              workflow_status: nextWorkflow,
              match_status: nextMatchStatus,
              match_exceptions: exceptions,
              version: nextVersion,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, invoiceId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async approveSupplierInvoice({ ctx, invoiceId, commandId, idempotencyKey, requestHash, expectedVersion, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.supplier_invoices WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, invoiceId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier invoice not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale supplier invoice version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Only draft supplier invoices can be approved.", {
              conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
            });
          }

          const exceptions = Array.isArray(cur["match_exceptions_json"])
            ? (cur["match_exceptions_json"] as Record<string, unknown>[])
            : [];
          const blocking = exceptions.find((e) => e["blocking"] === true);
          if (blocking) {
            throw new MizanApiError(
              "CONFLICT",
              `Cannot approve supplier invoice with blocking match exception: ${String(blocking["code"])}.`,
              { conflict_reason: "BLOCKING_MATCH_EXCEPTION" }
            );
          }

          const tolRes = await tx.query<{ require_maker_checker_above_minor: string }>(
            `SELECT require_maker_checker_above_minor::text FROM public.p2p_matching_tolerances WHERE accounting_entity_id = $1 LIMIT 1`,
            [aeId]
          );
          const threshold = BigInt(tolRes.rows[0]?.require_maker_checker_above_minor ?? "0");
          const isExceptionApproval = String(cur["match_status"]) === "exception_pending_approval";
          const requiresMakerChecker = isExceptionApproval || BigInt(String(cur["grand_total_minor"])) >= threshold;

          if (requiresMakerChecker && String(cur["created_by_user_id"]) === ctx.actor.user_id) {
            throw new MizanApiError(
              "FORBIDDEN",
              "Maker-Checker policy forbids approving your own supplier invoice or match exception.",
              { conflict_reason: "MAKER_CHECKER_SELF_APPROVAL_FORBIDDEN" }
            );
          }

          const nextMatchStatus = isExceptionApproval ? "exception_approved" : String(cur["match_status"]);
          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.supplier_invoices
             SET workflow_status = 'approved',
                 match_status = $3,
                 approved_by_user_id = $4,
                 approved_by_name = $5,
                 approved_at_utc = $6,
                 version = $7,
                 updated_by_user_id = $4,
                 updated_by_name = $5,
                 updated_at_utc = $6
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, invoiceId, nextMatchStatus, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso, nextVersion]
          );

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "approval.approve",
            entityTable: "supplier_invoices",
            entityId: invoiceId,
            documentNumber: String(cur["document_number"]),
            summary: `Approved supplier invoice ${String(cur["document_number"])} (${nextMatchStatus})`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: invoiceId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              id: invoiceId,
              status: "draft",
              workflow_status: "approved",
              match_status: nextMatchStatus,
              version: nextVersion,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, invoiceId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async postSupplierInvoice({ ctx, invoiceId, commandId, idempotencyKey, requestHash, expectedVersion, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.supplier_invoices WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, invoiceId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier invoice not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale supplier invoice version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Supplier invoice is already posted.", { conflict_reason: "ALREADY_POSTED" });
          }

          const matchStatus = String(cur["match_status"] ?? "unmatched");
          if (matchStatus === "exception_pending_approval") {
            throw new MizanApiError(
              "CONFLICT",
              "Supplier invoice has unapproved match exceptions; independent approval is required before posting.",
              { conflict_reason: "MATCH_EXCEPTION_UNAPPROVED" }
            );
          }

          const linesRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.supplier_invoice_lines
             WHERE accounting_entity_id = $1 AND supplier_invoice_id = $2
             ORDER BY line_no ASC`,
            [aeId, invoiceId]
          );
          const hasStockLines = linesRes.rows.some((l) => String(l["line_kind"] ?? "stock") === "stock");
          if (hasStockLines && matchStatus !== "matched" && matchStatus !== "exception_approved") {
            throw new MizanApiError(
              "CONFLICT",
              "Stock supplier invoices must pass Receipt-to-Invoice matching before posting.",
              { conflict_reason: "SUPPLIER_INVOICE_UNMATCHED" }
            );
          }

          const fiscalPeriodId = String(cur["fiscal_period_id"]);
          const issueDate = normalizeDate(cur["issue_date"]);
          await assertOpenFiscalPeriodInTx(tx, aeId, fiscalPeriodId, issueDate);

          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const txnScale = await getCurrencyScaleInTx(tx, aeId, String(cur["currency_code"]));
          const exRate = String(cur["exchange_rate"]);

          const maps = await loadPostingMaps(tx, aeId);
          const apAccId = maps.get("ap_control");
          const grniAccId = maps.get("grni_control");
          const expDefaultAccId = maps.get("purchase_expense") ?? maps.get("purchase_allowance");
          const ppvAccId = maps.get("purchase_price_variance") ?? expDefaultAccId;
          const taxInputAccId = maps.get("tax_input");
          if (!apAccId) {
            throw new MizanApiError("CONFLICT", "Posting map 'ap_control' is required to post supplier invoices.", {
              conflict_reason: "POSTING_MAP_MISSING",
            });
          }
          await resolveAccountChecked(tx, aeId, apAccId, baseCurr.code, "ap_control");

          const docNum = String(cur["document_number"]);
          const grandTotalMinor = BigInt(String(cur["grand_total_minor"]));
          const { baseAmountMinor: grandTotalBase } = buildConversionSafeBaseAmount(
            grandTotalMinor,
            exRate,
            txnScale,
            baseCurr.minorUnitScale
          );

          const postingLines: P2pPostingLineInput[] = [];
          let totalDebitsBase = 0n;

          for (const l of linesRes.rows) {
            const lineKind = String(l["line_kind"] ?? "stock");
            const grLineId = (l["goods_receipt_line_id"] as string | null) ?? null;
            const lineGrossMinor = BigInt(String(l["line_gross_minor"]));
            const { baseAmountMinor: lineGrossBase } = buildConversionSafeBaseAmount(
              lineGrossMinor,
              exRate,
              txnScale,
              baseCurr.minorUnitScale
            );

            if (lineKind === "stock" && grLineId) {
              if (!grniAccId) {
                throw new MizanApiError("CONFLICT", "Posting map 'grni_control' is required for stock-matched supplier invoices.", {
                  conflict_reason: "POSTING_MAP_MISSING",
                });
              }
              await resolveAccountChecked(tx, aeId, grniAccId, baseCurr.code, "grni_control");

              // Lock GR line FOR UPDATE to serialize concurrent invoice postings against the same GR!
              const grlRes = await tx.query<{
                accepted_qty_scaled: string;
                base_unit_cost_minor: string;
                unit_scale: number;
              }>(
                `SELECT accepted_qty_scaled::text, base_unit_cost_minor::text, unit_scale
                 FROM public.goods_receipt_lines
                 WHERE accounting_entity_id = $1 AND id = $2
                 FOR UPDATE`,
                [aeId, grLineId]
              );
              const grl = grlRes.rows[0];
              if (!grl) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Linked goods receipt line not found.");

              const prevInvRes = await tx.query<{ qty: string }>(
                `SELECT COALESCE(SUM(sil.quantity_scaled), 0)::text AS qty
                 FROM public.supplier_invoice_lines sil
                 JOIN public.supplier_invoices si
                   ON si.accounting_entity_id = sil.accounting_entity_id AND si.id = sil.supplier_invoice_id
                 WHERE sil.accounting_entity_id = $1
                   AND sil.goods_receipt_line_id = $2
                   AND si.id <> $3
                   AND si.status = 'posted'
                   AND si.reversal_of_id IS NULL`,
                [aeId, grLineId, invoiceId]
              );
              const alreadyPostedQty = BigInt(prevInvRes.rows[0]?.qty ?? "0");
              const thisQty = BigInt(String(l["quantity_scaled"]));
              if (alreadyPostedQty + thisQty > BigInt(grl.accepted_qty_scaled)) {
                throw new MizanApiError(
                  "CONFLICT",
                  "Concurrent invoice posting rejected: invoiced quantity exceeds remaining accepted receipt quantity.",
                  { conflict_reason: "QTY_EXCEEDS_ACCEPTED_REMAINING" }
                );
              }

              // Clear GRNI at the receipt's accrued base cost; post approved price variance to PPV!
              const grniClearBase = divideRoundHalfAway(
                safeMultiply(thisQty, BigInt(grl.base_unit_cost_minor)),
                pow10BigInt(Number(grl.unit_scale))
              );
              if (grniClearBase > 0n) {
                postingLines.push({
                  accountId: grniAccId,
                  currencyCode: baseCurr.code,
                  amountMinor: grniClearBase,
                  exchangeRate: "1.000000",
                  baseAmountMinor: grniClearBase,
                  memo: `Clear GRNI for ${docNum}`,
                });
                totalDebitsBase = safeAdd(totalDebitsBase, grniClearBase);
              }
              const priceVarBase = safeSubtract(lineGrossBase, grniClearBase);
              if (priceVarBase !== 0n) {
                if (!ppvAccId) {
                  throw new MizanApiError("CONFLICT", "Posting map 'purchase_price_variance' or 'purchase_expense' required for price variance.", {
                    conflict_reason: "POSTING_MAP_MISSING",
                  });
                }
                await resolveAccountChecked(tx, aeId, ppvAccId, baseCurr.code, "purchase_price_variance");
                postingLines.push({
                  accountId: ppvAccId,
                  currencyCode: baseCurr.code,
                  amountMinor: priceVarBase,
                  exchangeRate: "1.000000",
                  baseAmountMinor: priceVarBase,
                  memo: `Approved price variance ${docNum}`,
                });
                totalDebitsBase = safeAdd(totalDebitsBase, priceVarBase);
              }
            } else {
              // Non-stock expense/service/asset line
              const targetAccId = (l["expense_account_id"] as string | null) ?? expDefaultAccId;
              if (!targetAccId) {
                throw new MizanApiError("CONFLICT", "Expense/asset account or 'purchase_expense' posting map required for non-stock line.", {
                  conflict_reason: "POSTING_MAP_MISSING",
                });
              }
              await resolveAccountChecked(tx, aeId, targetAccId, baseCurr.code, "purchase_expense");
              if (lineGrossBase > 0n) {
                postingLines.push({
                  accountId: targetAccId,
                  currencyCode: baseCurr.code,
                  amountMinor: lineGrossBase,
                  exchangeRate: "1.000000",
                  baseAmountMinor: lineGrossBase,
                  memo: `Purchase ${lineKind} ${docNum}`,
                });
                totalDebitsBase = safeAdd(totalDebitsBase, lineGrossBase);
              }
            }

            // Tax handling: Recoverable Input Tax ONLY when explicitly configured recoverable (CON-13)
            const taxAmtMinor = BigInt(String(l["tax_amount_minor"] ?? "0"));
            if (taxAmtMinor > 0n) {
              const { baseAmountMinor: taxBase } = buildConversionSafeBaseAmount(
                taxAmtMinor,
                exRate,
                txnScale,
                baseCurr.minorUnitScale
              );
              if (Boolean(l["is_tax_recoverable"])) {
                if (!taxInputAccId) {
                  throw new MizanApiError("CONFLICT", "Posting map 'tax_input' is required for recoverable input tax.", {
                    conflict_reason: "POSTING_MAP_MISSING",
                  });
                }
                await resolveAccountChecked(tx, aeId, taxInputAccId, baseCurr.code, "tax_input");
                postingLines.push({
                  accountId: taxInputAccId,
                  currencyCode: baseCurr.code,
                  amountMinor: taxBase,
                  exchangeRate: "1.000000",
                  baseAmountMinor: taxBase,
                  memo: `Recoverable input tax ${docNum}`,
                });
                totalDebitsBase = safeAdd(totalDebitsBase, taxBase);
              } else {
                const nonRecAcc = (l["expense_account_id"] as string | null) ?? expDefaultAccId ?? ppvAccId;
                if (!nonRecAcc) {
                  throw new MizanApiError("CONFLICT", "Expense account required for non-recoverable input tax.", {
                    conflict_reason: "POSTING_MAP_MISSING",
                  });
                }
                await resolveAccountChecked(tx, aeId, nonRecAcc, baseCurr.code, "non_recoverable_tax");
                postingLines.push({
                  accountId: nonRecAcc,
                  currencyCode: baseCurr.code,
                  amountMinor: taxBase,
                  exchangeRate: "1.000000",
                  baseAmountMinor: taxBase,
                  memo: `Non-recoverable tax ${docNum}`,
                });
                totalDebitsBase = safeAdd(totalDebitsBase, taxBase);
              }
            }
          }

          // Reconcile any header discount / charges / FX rounding residual to purchase_expense/ppv
          const residual = safeSubtract(grandTotalBase, totalDebitsBase);
          if (residual !== 0n) {
            const adjAcc = expDefaultAccId ?? ppvAccId;
            if (!adjAcc) {
              throw new MizanApiError("CONFLICT", "Posting map 'purchase_expense' required for header charges/discounts.", {
                conflict_reason: "POSTING_MAP_MISSING",
              });
            }
            await resolveAccountChecked(tx, aeId, adjAcc, baseCurr.code, "purchase_expense");
            postingLines.push({
              accountId: adjAcc,
              currencyCode: baseCurr.code,
              amountMinor: residual,
              exchangeRate: "1.000000",
              baseAmountMinor: residual,
              memo: `Header discount/charges/rounding ${docNum}`,
            });
          }

          // Credit AP Control for exact grandTotalBase (matches v_reconciliation_ap bit-for-bit!)
          postingLines.push({
            accountId: apAccId,
            currencyCode: baseCurr.code,
            amountMinor: -grandTotalBase,
            exchangeRate: "1.000000",
            baseAmountMinor: -grandTotalBase,
            memo: `Supplier invoice AP ${docNum}`,
          });

          const je = await insertBalancedJournalEntryInTx(tx, {
            ctx,
            fiscalPeriodId,
            entryDate: issueDate,
            description: `Supplier invoice ${docNum} (ref ${String(cur["supplier_reference"] ?? "")})`,
            idempotencyKey: `${idempotencyKey}:je`,
            requestHash,
            baseCurrencyCode: baseCurr.code,
            lines: postingLines,
            nowUtcIso,
          });

          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.supplier_invoices
             SET status = 'posted', workflow_status = 'posted', journal_entry_id = $3,
                 base_amount_minor = $4, version = $5,
                 updated_by_user_id = $6, updated_by_name = $7, updated_at_utc = $8
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              invoiceId,
              je.journalEntryId,
              grandTotalBase.toString(),
              nextVersion,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          await appendStateEvent(tx, {
            aeId,
            entityTable: "supplier_invoices",
            entityId: invoiceId,
            documentNumber: docNum,
            fromState: String(cur["workflow_status"]),
            toState: "posted",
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
            action: "supplier_invoice.post",
            entityTable: "supplier_invoices",
            entityId: invoiceId,
            documentNumber: docNum,
            summary: `Posted supplier invoice ${docNum} (AP=${grandTotalBase.toString()})`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: invoiceId,
            result_version: nextVersion,
            operation_state: "CLOUD_POSTED" as const,
            data: {
              id: invoiceId,
              document_number: docNum,
              status: "posted",
              workflow_status: "posted",
              journal_entry_id: je.journalEntryId,
              grand_total_minor: grandTotalMinor.toString(),
              base_amount_minor: grandTotalBase.toString(),
              version: nextVersion,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, invoiceId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async disputeOrVoidSupplierInvoice({ ctx, invoiceId, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.supplier_invoices WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, invoiceId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier invoice not found.");

          if (payload.action === "dispute" || payload.action === "resolve_dispute") {
            const dispId = randomUUID();
            const state = payload.action === "dispute" ? "disputed" : "resolved";
            await tx.query(
              `INSERT INTO public.supplier_invoice_disputes (
                 id, accounting_entity_id, supplier_invoice_id, dispute_state, reason,
                 created_by_user_id, created_by_name, created_at_utc
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
              [dispId, aeId, invoiceId, state, payload.reason, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
            const body = {
              ok: true as const,
              command_id: commandId,
              resource_id: dispId,
              result_version: Number(cur["version"]),
              operation_state: "SERVER_ACCEPTED" as const,
              data: { id: invoiceId, dispute_id: dispId, dispute_state: state, replayed: false },
              meta,
            };
            await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, dispId, body, ctx.actor.user_id);
            return { statusCode: 200 as const, body };
          }

          // Void draft supplier invoice (posted invoices must be reversed via independent reversal!)
          if (String(cur["status"]) === "draft") {
            const nextVersion = Number(cur["version"]) + 1;
            await tx.query(
              `UPDATE public.supplier_invoices
               SET workflow_status = 'voided', notes = $3, version = $4,
                   updated_by_user_id = $5, updated_by_name = $6, updated_at_utc = $7
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, invoiceId, payload.reason, nextVersion, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso]
            );
            const body = {
              ok: true as const,
              command_id: commandId,
              resource_id: invoiceId,
              result_version: nextVersion,
              operation_state: "SERVER_ACCEPTED" as const,
              data: { id: invoiceId, status: "draft", workflow_status: "voided", version: nextVersion, replayed: false },
              meta,
            };
            await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, invoiceId, body, ctx.actor.user_id);
            return { statusCode: 200 as const, body };
          }

          throw new MizanApiError(
            "CONFLICT",
            "Posted supplier invoices are immutable and cannot be voided in-place; issue a Purchase Return or Supplier Debit Note.",
            { conflict_reason: "POSTED_DOCUMENT_IMMUTABLE" }
          );
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    // =========================================================================
    // E. PURCHASE RETURNS & SUPPLIER DEBIT NOTES
    // =========================================================================

    async listPurchaseReturns({ ctx }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT pr.*, pl.code AS supplier_code, wpi.display_name AS supplier_name
             FROM public.purchase_returns pr
             JOIN public.accounting_entity_party_links pl
               ON pl.accounting_entity_id = pr.accounting_entity_id AND pl.id = pr.party_link_id
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE pr.accounting_entity_id = $1
             ORDER BY pr.created_at_utc DESC`,
            [aeId]
          );
          const out: Record<string, unknown>[] = [];
          for (const r of res.rows) {
            const linesRes = await tx.query<Record<string, unknown>>(
              `SELECT prl.*, i.sku, i.name AS item_name
               FROM public.purchase_return_lines prl
               JOIN public.items i ON i.accounting_entity_id = prl.accounting_entity_id AND i.id = prl.item_id
               WHERE prl.accounting_entity_id = $1 AND prl.purchase_return_id = $2
               ORDER BY prl.line_no ASC`,
              [aeId, r["id"]]
            );
            out.push({
              id: String(r["id"]),
              document_number: String(r["document_number"]),
              party_link_id: String(r["party_link_id"]),
              supplier_code: String(r["supplier_code"]),
              supplier_name: String(r["supplier_name"]),
              goods_receipt_id: (r["goods_receipt_id"] as string | null) ?? null,
              supplier_invoice_id: (r["supplier_invoice_id"] as string | null) ?? null,
              fiscal_period_id: String(r["fiscal_period_id"]),
              return_date: normalizeDate(r["return_date"]),
              currency_code: String(r["currency_code"]),
              exchange_rate: String(r["exchange_rate"]),
              total_minor: String(r["total_minor"]),
              recoverable_tax_minor: String(r["recoverable_tax_minor"] ?? "0"),
              goods_condition: String(r["goods_condition"] ?? "defective"),
              supplier_note_reference: (r["supplier_note_reference"] as string | null) ?? null,
              reason: String(r["reason"]),
              status: String(r["status"]),
              workflow_status: String(r["workflow_status"] ?? r["status"]),
              journal_entry_id: (r["journal_entry_id"] as string | null) ?? null,
              version: Number(r["version"] ?? 1),
              created_at_utc: normalizeIsoTs(r["created_at_utc"]),
              lines: linesRes.rows.map((l) => ({
                id: String(l["id"]),
                line_no: Number(l["line_no"]),
                goods_receipt_line_id: (l["goods_receipt_line_id"] as string | null) ?? null,
                item_id: String(l["item_id"]),
                sku: String(l["sku"]),
                item_name: String(l["item_name"]),
                warehouse_id: String(l["warehouse_id"]),
                quantity_scaled: String(l["quantity_scaled"]),
                unit_scale: Number(l["unit_scale"]),
                unit_cost_minor: String(l["unit_cost_minor"]),
                line_total_minor: String(l["line_total_minor"]),
                tax_amount_minor: String(l["tax_amount_minor"]),
                is_tax_recoverable: Boolean(l["is_tax_recoverable"]),
                stock_movement_id: (l["stock_movement_id"] as string | null) ?? null,
              })),
            });
          }
          return out;
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async getPurchaseReturn({ ctx, returnId }) {
      const list = await this.listPurchaseReturns({ ctx });
      return list.find((r) => r["id"] === returnId) ?? null;
    },

    async createPurchaseReturn({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          await assertOpenFiscalPeriodInTx(tx, aeId, payload.fiscal_period_id, payload.return_date);
          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const txnScale = await getCurrencyScaleInTx(tx, aeId, payload.currency_code);

          const returnId = randomUUID();
          const seq = await allocateSeq(tx, aeId, ctx.entity.site_code, "PRN");
          const docNum = formatDocumentNumber("PRN", ctx.entity.site_code, seq);

          let grandTotalMinor = 0n;
          let recTaxTotal = 0n;
          let nonRecTaxTotal = 0n;

          const preparedLines: {
            lineNo: number;
            grLineId: string | null;
            siLineId: string | null;
            itemId: string;
            warehouseId: string;
            qtyScaled: bigint;
            unitScale: number;
            unitCostMinor: bigint;
            lineTotalMinor: bigint;
            taxAmountMinor: bigint;
            isTaxRecoverable: boolean;
          }[] = [];

          for (let i = 0; i < payload.lines.length; i++) {
            const l = payload.lines[i]!;
            const qty = BigInt(l.quantity_scaled);
            let unitCost = 0n;
            let unitScale = l.unit_scale;

            if (l.goods_receipt_line_id) {
              const grlRes = await tx.query<{
                accepted_qty_scaled: string;
                unit_cost_minor: string;
                unit_scale: number;
                gr_status: string;
                gr_party_link_id: string;
              }>(
                `SELECT grl.accepted_qty_scaled::text, grl.unit_cost_minor::text, grl.unit_scale,
                        gr.status AS gr_status, gr.party_link_id AS gr_party_link_id
                 FROM public.goods_receipt_lines grl
                 JOIN public.goods_receipts gr
                   ON gr.accounting_entity_id = grl.accounting_entity_id AND gr.id = grl.goods_receipt_id
                 WHERE grl.accounting_entity_id = $1 AND grl.id = $2
                 FOR UPDATE OF grl`,
                [aeId, l.goods_receipt_line_id]
              );
              const grl = grlRes.rows[0];
              if (!grl || grl.gr_status !== "posted") {
                throw new MizanApiError("CONFLICT", "Purchase return requires a posted goods receipt line.", {
                  conflict_reason: "GOODS_RECEIPT_NOT_POSTED",
                });
              }
              if (grl.gr_party_link_id !== payload.party_link_id) {
                throw new MizanApiError("VALIDATION_FAILED", "Goods receipt supplier does not match purchase return supplier.");
              }

              const returnedRes = await tx.query<{ qty: string }>(
                `SELECT COALESCE(SUM(prl.quantity_scaled), 0)::text AS qty
                 FROM public.purchase_return_lines prl
                 JOIN public.purchase_returns pr
                   ON pr.accounting_entity_id = prl.accounting_entity_id AND pr.id = prl.purchase_return_id
                 WHERE prl.accounting_entity_id = $1
                   AND prl.goods_receipt_line_id = $2
                   AND pr.reversal_of_id IS NULL
                   AND pr.workflow_status NOT IN ('rejected', 'cancelled')`,
                [aeId, l.goods_receipt_line_id]
              );
              const alreadyReturned = BigInt(returnedRes.rows[0]?.qty ?? "0");
              const remainingReturnable = BigInt(grl.accepted_qty_scaled) - alreadyReturned;
              if (qty > remainingReturnable) {
                throw new MizanApiError(
                  "CONFLICT",
                  `Return quantity (${qty.toString()}) exceeds remaining accepted receipt quantity (${remainingReturnable.toString()}).`,
                  { conflict_reason: "OVER_RETURN_FORBIDDEN" }
                );
              }
              unitCost = BigInt(grl.unit_cost_minor);
              unitScale = Number(grl.unit_scale);
            } else {
              // Fallback to latest active layer unit cost if unlinked
              const layRes = await tx.query<{ unit_cost_minor: string; unit_scale: number }>(
                `SELECT unit_cost_minor::text, unit_scale
                 FROM public.inventory_fifo_layers
                 WHERE accounting_entity_id = $1 AND warehouse_id = $2 AND item_id = $3 AND remaining_qty_scaled > 0
                 ORDER BY received_at_utc ASC LIMIT 1`,
                [aeId, l.warehouse_id, l.item_id]
              );
              if (!layRes.rows[0]) {
                throw new MizanApiError("CONFLICT", "No stock layers available to return for this item/warehouse.", {
                  conflict_reason: "INSUFFICIENT_STOCK",
                });
              }
              unitCost = BigInt(layRes.rows[0].unit_cost_minor);
              unitScale = Number(layRes.rows[0].unit_scale);
            }

            const lineNet = divideRoundHalfAway(safeMultiply(qty, unitCost), pow10BigInt(unitScale));
            const taxAmt = parseBigIntMinorString(l.tax_amount_minor);
            if (l.is_tax_recoverable) recTaxTotal = safeAdd(recTaxTotal, taxAmt);
            else nonRecTaxTotal = safeAdd(nonRecTaxTotal, taxAmt);
            grandTotalMinor = safeAdd(grandTotalMinor, safeAdd(lineNet, taxAmt));

            preparedLines.push({
              lineNo: i + 1,
              grLineId: l.goods_receipt_line_id ?? null,
              siLineId: l.supplier_invoice_line_id ?? null,
              itemId: l.item_id,
              warehouseId: l.warehouse_id,
              qtyScaled: qty,
              unitScale,
              unitCostMinor: unitCost,
              lineTotalMinor: lineNet,
              taxAmountMinor: taxAmt,
              isTaxRecoverable: l.is_tax_recoverable,
            });
          }

          if (grandTotalMinor <= 0n) {
            throw new MizanApiError("VALIDATION_FAILED", "Purchase return total must be > 0.");
          }
          const { normalizedRate, baseAmountMinor } = buildConversionSafeBaseAmount(
            grandTotalMinor,
            payload.exchange_rate,
            txnScale,
            baseCurr.minorUnitScale
          );

          await tx.query(
            `INSERT INTO public.purchase_returns (
               id, accounting_entity_id, site_id, document_number, goods_receipt_id,
               supplier_invoice_id, party_link_id, fiscal_period_id, return_date,
               currency_code, exchange_rate, total_minor, base_amount_minor,
               recoverable_tax_minor, non_recoverable_tax_minor, goods_condition,
               supplier_note_reference, status, workflow_status, reason,
               idempotency_key, request_hash, version,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'draft','draft',$18,
               $19,$20,1,$21,$22,$23,$24,$25,$26,$27,$28,$29,$26,$27,$29
             )`,
            [
              returnId,
              aeId,
              payload.site_id ?? ctx.entity.site_id,
              docNum,
              payload.goods_receipt_id ?? null,
              payload.supplier_invoice_id ?? null,
              payload.party_link_id,
              payload.fiscal_period_id,
              payload.return_date,
              payload.currency_code,
              normalizedRate,
              grandTotalMinor.toString(),
              baseAmountMinor.toString(),
              recTaxTotal.toString(),
              nonRecTaxTotal.toString(),
              payload.goods_condition,
              payload.supplier_note_reference ?? null,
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
            ]
          );

          for (const pl of preparedLines) {
            await tx.query(
              `INSERT INTO public.purchase_return_lines (
                 accounting_entity_id, purchase_return_id, line_no, goods_receipt_line_id,
                 supplier_invoice_line_id, item_id, warehouse_id, quantity_scaled, unit_scale,
                 unit_cost_minor, line_total_minor, tax_amount_minor, is_tax_recoverable
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
              [
                aeId,
                returnId,
                pl.lineNo,
                pl.grLineId,
                pl.siLineId,
                pl.itemId,
                pl.warehouseId,
                pl.qtyScaled.toString(),
                pl.unitScale,
                pl.unitCostMinor.toString(),
                pl.lineTotalMinor.toString(),
                pl.taxAmountMinor.toString(),
                pl.isTaxRecoverable,
              ]
            );
          }

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: returnId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              id: returnId,
              document_number: docNum,
              status: "draft",
              workflow_status: "draft",
              total_minor: grandTotalMinor.toString(),
              version: 1,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, returnId, responseBody, ctx.actor.user_id);
          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async transitionPurchaseReturn({ ctx, returnId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.purchase_returns WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, returnId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Purchase return not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale purchase return version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Posted purchase returns cannot transition.", {
              conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
            });
          }

          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.purchase_returns
             SET workflow_status = $3,
                 approved_by_user_id = CASE WHEN $3 = 'approved' THEN $4 ELSE approved_by_user_id END,
                 approved_by_name = CASE WHEN $3 = 'approved' THEN $5 ELSE approved_by_name END,
                 approved_at_utc = CASE WHEN $3 = 'approved' THEN $6 ELSE approved_at_utc END,
                 version = $7, updated_by_user_id = $4, updated_by_name = $5, updated_at_utc = $6
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, returnId, payload.target_status, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso, nextVersion]
          );

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: returnId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: { id: returnId, status: "draft", workflow_status: payload.target_status, version: nextVersion, replayed: false },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, returnId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async postPurchaseReturn({ ctx, returnId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.purchase_returns WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, returnId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Purchase return not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale purchase return version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Purchase return is already posted.", { conflict_reason: "ALREADY_POSTED" });
          }
          if (["rejected", "cancelled"].includes(String(cur["workflow_status"]))) {
            throw new MizanApiError("CONFLICT", "Rejected or cancelled purchase return cannot be posted.", {
              conflict_reason: "INVALID_WORKFLOW_STATE",
            });
          }

          const fiscalPeriodId = String(cur["fiscal_period_id"]);
          const returnDate = normalizeDate(cur["return_date"]);
          await assertOpenFiscalPeriodInTx(tx, aeId, fiscalPeriodId, returnDate);

          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const txnScale = await getCurrencyScaleInTx(tx, aeId, String(cur["currency_code"]));
          const exRate = String(cur["exchange_rate"]);

          const maps = await loadPostingMaps(tx, aeId);
          const apAccId = maps.get("ap_control");
          const invAccId = maps.get("inventory_control");
          const taxInputAccId = maps.get("tax_input");
          if (!apAccId || !invAccId) {
            throw new MizanApiError("CONFLICT", "Posting maps 'ap_control' and 'inventory_control' are required for purchase returns.", {
              conflict_reason: "POSTING_MAP_MISSING",
            });
          }
          await resolveAccountChecked(tx, aeId, apAccId, baseCurr.code, "ap_control");
          await resolveAccountChecked(tx, aeId, invAccId, baseCurr.code, "inventory_control");

          const linesRes = await tx.query<{
            id: string;
            goods_receipt_line_id: string | null;
            item_id: string;
            warehouse_id: string;
            quantity_scaled: string;
            unit_scale: number;
            tax_amount_minor: string;
            is_tax_recoverable: boolean;
            valuation_method: "fifo" | "wavg";
          }>(
            `SELECT prl.id, prl.goods_receipt_line_id, prl.item_id, prl.warehouse_id,
                    prl.quantity_scaled::text, prl.unit_scale, prl.tax_amount_minor::text,
                    prl.is_tax_recoverable, i.valuation_method
             FROM public.purchase_return_lines prl
             JOIN public.items i ON i.accounting_entity_id = prl.accounting_entity_id AND i.id = prl.item_id
             WHERE prl.accounting_entity_id = $1 AND prl.purchase_return_id = $2
             ORDER BY prl.line_no ASC
             FOR UPDATE OF prl`,
            [aeId, returnId]
          );

          const docNum = String(cur["document_number"]);
          let totalInvCostBase = 0n;
          let totalRecTaxBase = 0n;

          for (const l of linesRes.rows) {
            const qty = BigInt(l.quantity_scaled);
            let preferredLayerId: string | null = null;

            // Concurrency-safe remaining accepted qty check on goods_receipt_lines
            if (l.goods_receipt_line_id) {
              const grlRes = await tx.query<{ accepted_qty_scaled: string; fifo_layer_id: string | null }>(
                `SELECT accepted_qty_scaled::text, fifo_layer_id
                 FROM public.goods_receipt_lines
                 WHERE accounting_entity_id = $1 AND id = $2
                 FOR UPDATE`,
                [aeId, l.goods_receipt_line_id]
              );
              const grl = grlRes.rows[0];
              if (!grl) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Linked goods receipt line not found.");
              const postedRetRes = await tx.query<{ qty: string }>(
                `SELECT COALESCE(SUM(prl.quantity_scaled), 0)::text AS qty
                 FROM public.purchase_return_lines prl
                 JOIN public.purchase_returns pr
                   ON pr.accounting_entity_id = prl.accounting_entity_id AND pr.id = prl.purchase_return_id
                 WHERE prl.accounting_entity_id = $1
                   AND prl.goods_receipt_line_id = $2
                   AND pr.status = 'posted'
                   AND pr.reversal_of_id IS NULL`,
                [aeId, l.goods_receipt_line_id]
              );
              const alreadyPosted = BigInt(postedRetRes.rows[0]?.qty ?? "0");
              if (alreadyPosted + qty > BigInt(grl.accepted_qty_scaled)) {
                throw new MizanApiError(
                  "CONFLICT",
                  "Purchase return quantity exceeds remaining accepted quantity on source goods receipt.",
                  { conflict_reason: "OVER_RETURN_FORBIDDEN" }
                );
              }
              preferredLayerId = grl.fifo_layer_id;
            }

            const consumed = await consumeInventoryCostLayersInTx(tx, {
              aeId,
              warehouseId: l.warehouse_id,
              itemId: l.item_id,
              valuationMethod: l.valuation_method,
              quantityScaled: qty,
              unitScale: Number(l.unit_scale),
              allowNegativeStock: false,
              preferredLayerId,
              nowUtcIso,
            });

            const movId = randomUUID();
            await tx.query(
              `INSERT INTO public.stock_movements (
                 id, accounting_entity_id, document_number, item_id, warehouse_id, movement_type,
                 quantity_scaled, unit_scale, unit_cost_minor, total_cost_minor, journal_entry_id,
                 created_by_user_id, created_by_name, created_at_utc
               ) VALUES ($1,$2,$3,$4,$5,'return_out',$6,$7,$8,$9,NULL,$10,$11,$12)`,
              [
                movId,
                aeId,
                docNum,
                l.item_id,
                l.warehouse_id,
                (-qty).toString(),
                Number(l.unit_scale),
                consumed.effectiveUnitCostMinor.toString(),
                (-consumed.totalCostMinor).toString(),
                ctx.actor.user_id,
                ctx.actor.display_name,
                nowUtcIso,
              ]
            );
            await syncWarehouseStockDeltaInTx(tx, {
              aeId,
              warehouseId: l.warehouse_id,
              itemId: l.item_id,
              onHandDeltaScaled: -qty,
              reservedDeltaScaled: 0n,
              nowUtcIso,
            });

            await tx.query(
              `UPDATE public.purchase_return_lines
               SET stock_movement_id = $3, unit_cost_minor = $4, line_total_minor = $5
               WHERE accounting_entity_id = $1 AND id = $2`,
              [aeId, l.id, movId, consumed.effectiveUnitCostMinor.toString(), consumed.totalCostMinor.toString()]
            );

            totalInvCostBase = safeAdd(totalInvCostBase, consumed.totalCostMinor);
            const taxAmt = BigInt(l.tax_amount_minor);
            if (taxAmt > 0n && l.is_tax_recoverable) {
              const { baseAmountMinor: taxBase } = buildConversionSafeBaseAmount(taxAmt, exRate, txnScale, baseCurr.minorUnitScale);
              totalRecTaxBase = safeAdd(totalRecTaxBase, taxBase);
            }
          }

          const totalApReductionBase = safeAdd(totalInvCostBase, totalRecTaxBase);
          const postingLines: P2pPostingLineInput[] = [
            {
              accountId: apAccId,
              currencyCode: baseCurr.code,
              amountMinor: totalApReductionBase,
              exchangeRate: "1.000000",
              baseAmountMinor: totalApReductionBase,
              memo: `Purchase return AP reduction ${docNum}`,
            },
            {
              accountId: invAccId,
              currencyCode: baseCurr.code,
              amountMinor: -totalInvCostBase,
              exchangeRate: "1.000000",
              baseAmountMinor: -totalInvCostBase,
              memo: `Purchase return inventory removal ${docNum}`,
            },
          ];

          if (totalRecTaxBase > 0n) {
            if (!taxInputAccId) {
              throw new MizanApiError("CONFLICT", "Posting map 'tax_input' required to reverse recoverable input tax.", {
                conflict_reason: "POSTING_MAP_MISSING",
              });
            }
            await resolveAccountChecked(tx, aeId, taxInputAccId, baseCurr.code, "tax_input");
            postingLines.push({
              accountId: taxInputAccId,
              currencyCode: baseCurr.code,
              amountMinor: -totalRecTaxBase,
              exchangeRate: "1.000000",
              baseAmountMinor: -totalRecTaxBase,
              memo: `Purchase return recoverable tax reversal ${docNum}`,
            });
          }

          const je = await insertBalancedJournalEntryInTx(tx, {
            ctx,
            fiscalPeriodId,
            entryDate: returnDate,
            description: `Purchase return ${docNum}: ${String(cur["reason"])}`,
            idempotencyKey: `${idempotencyKey}:je`,
            requestHash,
            baseCurrencyCode: baseCurr.code,
            lines: postingLines,
            nowUtcIso,
          });

          // Note: keep total_minor aligned in transaction currency if base==txn (or exact base_amount_minor!)
          const nextTotalMinor =
            String(cur["currency_code"]) === baseCurr.code ? totalApReductionBase : BigInt(String(cur["total_minor"]));
          const nextVersion = Number(cur["version"]) + 1;

          await tx.query(
            `UPDATE public.purchase_returns
             SET status = 'posted', workflow_status = 'posted',
                 total_minor = $3, base_amount_minor = $4, journal_entry_id = $5,
                 supplier_note_reference = COALESCE($6, supplier_note_reference),
                 version = $7, updated_by_user_id = $8, updated_by_name = $9, updated_at_utc = $10
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              returnId,
              nextTotalMinor.toString(),
              totalApReductionBase.toString(),
              je.journalEntryId,
              payload.supplier_note_reference ?? null,
              nextVersion,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "purchase_return.post",
            entityTable: "purchase_returns",
            entityId: returnId,
            documentNumber: docNum,
            summary: `Posted purchase return ${docNum} (AP=${totalApReductionBase.toString()}, Inv=${totalInvCostBase.toString()})`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: returnId,
            result_version: nextVersion,
            operation_state: "CLOUD_POSTED" as const,
            data: {
              id: returnId,
              document_number: docNum,
              status: "posted",
              workflow_status: "posted",
              journal_entry_id: je.journalEntryId,
              total_minor: nextTotalMinor.toString(),
              base_amount_minor: totalApReductionBase.toString(),
              version: nextVersion,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, returnId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async listSupplierDebitNotes({ ctx }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const res = await tx.query<Record<string, unknown>>(
            `SELECT dn.*, pl.code AS supplier_code, wpi.display_name AS supplier_name
             FROM public.debit_notes dn
             JOIN public.accounting_entity_party_links pl
               ON pl.accounting_entity_id = dn.accounting_entity_id AND pl.id = dn.party_link_id
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE dn.accounting_entity_id = $1 AND dn.debit_note_kind <> 'financial'
             ORDER BY dn.created_at_utc DESC`,
            [aeId]
          );
          return res.rows.map((r) => ({
            id: String(r["id"]),
            document_number: String(r["document_number"]),
            party_link_id: String(r["party_link_id"]),
            supplier_code: String(r["supplier_code"]),
            supplier_name: String(r["supplier_name"]),
            supplier_invoice_id: (r["supplier_invoice_id"] as string | null) ?? null,
            goods_receipt_id: (r["goods_receipt_id"] as string | null) ?? null,
            purchase_return_id: (r["purchase_return_id"] as string | null) ?? null,
            debit_note_kind: String(r["debit_note_kind"]),
            issue_date: normalizeDate(r["issue_date"]),
            currency_code: String(r["currency_code"]),
            amount_minor: String(r["amount_minor"]),
            tax_minor: String(r["tax_minor"] ?? "0"),
            is_tax_recoverable: Boolean(r["is_tax_recoverable"] ?? false),
            status: String(r["status"]),
            reason: String(r["reason"]),
            journal_entry_id: String(r["journal_entry_id"]),
            created_at_utc: normalizeIsoTs(r["created_at_utc"]),
          }));
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async createSupplierDebitNote({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          if (!payload.supplier_invoice_id && !payload.goods_receipt_id && !payload.purchase_return_id) {
            throw new MizanApiError(
              "VALIDATION_FAILED",
              "Supplier debit note must explicitly link to a supplier invoice, goods receipt, or purchase return."
            );
          }

          await assertOpenFiscalPeriodInTx(tx, aeId, payload.fiscal_period_id, payload.issue_date);
          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const txnScale = await getCurrencyScaleInTx(tx, aeId, payload.currency_code);

          // Single-application guard: if linked to a purchase return that ALREADY posted an AP reduction, block double credit!
          if (payload.purchase_return_id) {
            const prRes = await tx.query<{ status: string; party_link_id: string }>(
              `SELECT status, party_link_id FROM public.purchase_returns
               WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
              [aeId, payload.purchase_return_id]
            );
            const pr = prRes.rows[0];
            if (!pr) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Linked purchase return not found.");
            if (pr.party_link_id !== payload.party_link_id) {
              throw new MizanApiError("VALIDATION_FAILED", "Purchase return supplier does not match debit note supplier.");
            }
            if (pr.status === "posted") {
              throw new MizanApiError(
                "CONFLICT",
                "Linked purchase return already posted its AP reduction and stock removal; creating a second financial debit note would double-reduce AP.",
                { conflict_reason: "DOUBLE_AP_REDUCTION_FORBIDDEN" }
              );
            }
          }

          const amountMinor = parseBigIntMinorString(payload.amount_minor);
          const taxMinor = parseBigIntMinorString(payload.tax_minor);
          if (taxMinor > amountMinor) {
            throw new MizanApiError("VALIDATION_FAILED", "Tax minor cannot exceed total debit note amount.");
          }

          // Guard against over-reducing an invoice's outstanding balance
          if (payload.supplier_invoice_id) {
            const invRes = await tx.query<{
              status: string;
              party_link_id: string;
              grand_total_minor: string;
              returned_minor: string;
              dn_minor: string;
              paid_minor: string;
            }>(
              `SELECT si.status, si.party_link_id, si.grand_total_minor::text,
                      COALESCE((SELECT SUM(total_minor) FROM public.purchase_returns WHERE accounting_entity_id = si.accounting_entity_id AND supplier_invoice_id = si.id AND status = 'posted' AND reversal_of_id IS NULL), 0)::text AS returned_minor,
                      COALESCE((SELECT SUM(amount_minor) FROM public.debit_notes WHERE accounting_entity_id = si.accounting_entity_id AND supplier_invoice_id = si.id AND status = 'posted' AND reversal_of_id IS NULL), 0)::text AS dn_minor,
                      COALESCE((SELECT SUM(allocated_minor) FROM public.supplier_payable_allocations WHERE accounting_entity_id = si.accounting_entity_id AND supplier_invoice_id = si.id), 0)::text AS paid_minor
               FROM public.supplier_invoices si
               WHERE si.accounting_entity_id = $1 AND si.id = $2
               FOR UPDATE OF si`,
              [aeId, payload.supplier_invoice_id]
            );
            const inv = invRes.rows[0];
            if (!inv || inv.status !== "posted") {
              throw new MizanApiError("CONFLICT", "Linked supplier invoice must be posted.", {
                conflict_reason: "INVOICE_NOT_POSTED",
              });
            }
            if (inv.party_link_id !== payload.party_link_id) {
              throw new MizanApiError("VALIDATION_FAILED", "Supplier invoice party does not match debit note supplier.");
            }
            const outstanding =
              BigInt(inv.grand_total_minor) - BigInt(inv.returned_minor) - BigInt(inv.dn_minor) - BigInt(inv.paid_minor);
            if (amountMinor > outstanding) {
              throw new MizanApiError(
                "CONFLICT",
                `Supplier debit note amount (${amountMinor.toString()}) exceeds invoice reducible balance (${outstanding.toString()}).`,
                { conflict_reason: "OVER_REDUCTION_FORBIDDEN" }
              );
            }
          }

          const { normalizedRate, baseAmountMinor } = buildConversionSafeBaseAmount(
            amountMinor,
            payload.exchange_rate,
            txnScale,
            baseCurr.minorUnitScale
          );
          const { baseAmountMinor: taxBaseMinor } = buildConversionSafeBaseAmount(
            taxMinor,
            payload.exchange_rate,
            txnScale,
            baseCurr.minorUnitScale
          );
          const recTaxBase = payload.is_tax_recoverable ? taxBaseMinor : 0n;
          const netAllowanceBase = safeSubtract(baseAmountMinor, recTaxBase);

          const maps = await loadPostingMaps(tx, aeId);
          const apAccId = maps.get("ap_control");
          const allowAccId = maps.get("purchase_allowance") ?? maps.get("purchase_price_variance") ?? maps.get("purchase_expense");
          const taxInputAccId = maps.get("tax_input");
          if (!apAccId || !allowAccId) {
            throw new MizanApiError("CONFLICT", "Posting maps 'ap_control' and 'purchase_allowance' must be configured.", {
              conflict_reason: "POSTING_MAP_MISSING",
            });
          }

          const dnId = randomUUID();
          const seq = await allocateSeq(tx, aeId, ctx.entity.site_code, "SDN");
          const docNum = formatDocumentNumber("SDN", ctx.entity.site_code, seq);

          // ZERO stock movements created for price/tax/variance supplier debit notes!
          const postingLines: P2pPostingLineInput[] = [
            {
              accountId: apAccId,
              currencyCode: baseCurr.code,
              amountMinor: baseAmountMinor,
              exchangeRate: "1.000000",
              baseAmountMinor,
              memo: `Supplier debit note AP reduction ${docNum}`,
            },
          ];
          if (netAllowanceBase > 0n) {
            postingLines.push({
              accountId: allowAccId,
              currencyCode: baseCurr.code,
              amountMinor: -netAllowanceBase,
              exchangeRate: "1.000000",
              baseAmountMinor: -netAllowanceBase,
              memo: `Supplier debit note allowance (${payload.debit_note_kind}) ${docNum}`,
            });
          }
          if (recTaxBase > 0n) {
            if (!taxInputAccId) {
              throw new MizanApiError("CONFLICT", "Posting map 'tax_input' required for recoverable input tax reversal.", {
                conflict_reason: "POSTING_MAP_MISSING",
              });
            }
            postingLines.push({
              accountId: taxInputAccId,
              currencyCode: baseCurr.code,
              amountMinor: -recTaxBase,
              exchangeRate: "1.000000",
              baseAmountMinor: -recTaxBase,
              memo: `Supplier debit note tax reversal ${docNum}`,
            });
          }

          const je = await insertBalancedJournalEntryInTx(tx, {
            ctx,
            fiscalPeriodId: payload.fiscal_period_id,
            entryDate: payload.issue_date,
            description: `Supplier debit note ${docNum} (${payload.debit_note_kind}): ${payload.reason}`,
            idempotencyKey: `${idempotencyKey}:je`,
            requestHash,
            baseCurrencyCode: baseCurr.code,
            lines: postingLines,
            nowUtcIso,
          });

          await tx.query(
            `INSERT INTO public.debit_notes (
               id, accounting_entity_id, site_id, document_number, party_link_id,
               supplier_invoice_id, goods_receipt_id, purchase_return_id, debit_note_kind,
               fiscal_period_id, issue_date, currency_code, exchange_rate,
               amount_minor, base_amount_minor, tax_minor, is_tax_recoverable,
               status, reason, journal_entry_id, idempotency_key, request_hash,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc,
               approved_by_user_id, approved_by_name, approved_at_utc
             ) VALUES (
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'posted',$18,$19,$20,$21,
               $22,$23,$24,$25,$26,$27,$28,$29,$30,$27,$28,$30,$27,$28,$30
             )`,
            [
              dnId,
              aeId,
              payload.site_id ?? ctx.entity.site_id,
              docNum,
              payload.party_link_id,
              payload.supplier_invoice_id ?? null,
              payload.goods_receipt_id ?? null,
              payload.purchase_return_id ?? null,
              payload.debit_note_kind,
              payload.fiscal_period_id,
              payload.issue_date,
              payload.currency_code,
              normalizedRate,
              amountMinor.toString(),
              baseAmountMinor.toString(),
              taxMinor.toString(),
              payload.is_tax_recoverable,
              payload.reason,
              je.journalEntryId,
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

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "purchase_return.post",
            entityTable: "debit_notes",
            entityId: dnId,
            documentNumber: docNum,
            summary: `Posted supplier debit note ${docNum} (${payload.debit_note_kind}, amount=${amountMinor.toString()})`,
            requestId: meta.request_id,
          });

          const attribution = buildServerDocumentAttribution({
            documentNumber: docNum,
            entity: ctx.entity,
            actor: ctx.actor,
            nowUtcIso,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: dnId,
            result_version: 1,
            operation_state: "CLOUD_POSTED" as const,
            attribution,
            data: {
              id: dnId,
              document_number: docNum,
              debit_note_kind: payload.debit_note_kind,
              amount_minor: amountMinor.toString(),
              base_amount_minor: baseAmountMinor.toString(),
              status: "posted",
              journal_entry_id: je.journalEntryId,
              stock_movements_created: 0,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, dnId, responseBody, ctx.actor.user_id);
          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    // =========================================================================
    // F. SUPPLIER PAYMENTS, PAYABLES AGING & PAYABLE ALLOCATIONS
    // =========================================================================

    async listPayments({ ctx, partyLinkId }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const params: unknown[] = [aeId];
          const conds = ["p.accounting_entity_id = $1", "p.reversal_of_id IS NULL"];
          if (partyLinkId) {
            params.push(partyLinkId);
            conds.push(`p.party_link_id = $${params.length}`);
          }
          const res = await tx.query<Record<string, unknown>>(
            `SELECT p.*, pl.code AS supplier_code, wpi.display_name AS supplier_name,
                    COALESCE((
                      SELECT SUM(spa.allocated_minor)
                      FROM public.supplier_payable_allocations spa
                      WHERE spa.accounting_entity_id = p.accounting_entity_id AND spa.payment_id = p.id
                    ), 0)::text AS allocated_minor
             FROM public.payments p
             LEFT JOIN public.accounting_entity_party_links pl
               ON pl.accounting_entity_id = p.accounting_entity_id AND pl.id = p.party_link_id
             LEFT JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE ${conds.join(" AND ")}
             ORDER BY p.created_at_utc DESC`,
            params
          );
          return res.rows.map((r) => {
            const amt = BigInt(String(r["amount_minor"]));
            const alloc = BigInt(String(r["allocated_minor"]));
            return {
              id: String(r["id"]),
              document_number: String(r["document_number"]),
              party_link_id: (r["party_link_id"] as string | null) ?? null,
              supplier_code: (r["supplier_code"] as string | null) ?? null,
              supplier_name: (r["supplier_name"] as string | null) ?? null,
              fiscal_period_id: (r["fiscal_period_id"] as string | null) ?? null,
              payment_date: normalizeDate(r["payment_date"]),
              currency_code: String(r["currency_code"]),
              exchange_rate: String(r["exchange_rate"]),
              amount_minor: amt.toString(),
              allocated_minor: alloc.toString(),
              unallocated_minor: safeSubtract(amt, alloc).toString(),
              payment_method: String(r["payment_method"] ?? "cash"),
              cash_account_id: (r["cash_account_id"] as string | null) ?? null,
              bank_account_id: (r["bank_account_id"] as string | null) ?? null,
              external_reference: (r["external_reference"] as string | null) ?? null,
              provider_confirmation_status: String(r["provider_confirmation_status"] ?? "not_applicable"),
              status: String(r["status"]),
              workflow_status: String(r["workflow_status"] ?? r["status"]),
              journal_entry_id: (r["journal_entry_id"] as string | null) ?? null,
              version: Number(r["version"] ?? 1),
              created_at_utc: normalizeIsoTs(r["created_at_utc"]),
            };
          });
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async getPayment({ ctx, paymentId }) {
      const list = await this.listPayments({ ctx });
      return list.find((p) => p["id"] === paymentId) ?? null;
    },

    async createSupplierPayment({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          await assertOpenFiscalPeriodInTx(tx, aeId, payload.fiscal_period_id, payload.payment_date);
          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const txnScale = await getCurrencyScaleInTx(tx, aeId, payload.currency_code);

          if (!payload.cash_account_id && !payload.bank_account_id) {
            throw new MizanApiError("VALIDATION_FAILED", "Either cash_account_id or bank_account_id must be specified.");
          }
          if (payload.cash_account_id && payload.bank_account_id) {
            throw new MizanApiError("VALIDATION_FAILED", "Specify either cash_account_id or bank_account_id, not both.");
          }

          const supRes = await tx.query<{ id: string; party_kind: string; supplier_status: string }>(
            `SELECT id, party_kind, supplier_status
             FROM public.accounting_entity_party_links
             WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, payload.party_link_id]
          );
          const sup = supRes.rows[0];
          if (!sup || !["supplier", "both"].includes(sup.party_kind)) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier not found in entity.");
          }

          const tolRes = await tx.query<{
            block_payment_on_hold: boolean;
            allow_unallocated_supplier_advance: boolean;
          }>(
            `SELECT block_payment_on_hold, allow_unallocated_supplier_advance
             FROM public.p2p_matching_tolerances WHERE accounting_entity_id = $1 LIMIT 1`,
            [aeId]
          );
          const blockOnHold = tolRes.rows[0]?.block_payment_on_hold ?? true;
          const allowAdvance = tolRes.rows[0]?.allow_unallocated_supplier_advance ?? false;

          if (blockOnHold && ["on_hold", "suspended", "closed"].includes(sup.supplier_status)) {
            throw new MizanApiError(
              "CONFLICT",
              `Payment blocked: supplier status is '${sup.supplier_status}' and policy forbids payments to held/suspended suppliers.`,
              { conflict_reason: "SUPPLIER_ON_HOLD_PAYMENT_BLOCKED" }
            );
          }

          const amountMinor = parseBigIntMinorString(payload.amount_minor);
          if (!allowAdvance) {
            const summary = await computeSupplierOpenSummaryInTx(tx, aeId, payload.party_link_id);
            const unallocRes = await tx.query<{ unalloc: string }>(
              `SELECT COALESCE(SUM(p.amount_minor) - COALESCE(SUM(spa_sum.alloc), 0), 0)::text AS unalloc
               FROM public.payments p
               LEFT JOIN (
                 SELECT payment_id, SUM(allocated_minor) AS alloc
                 FROM public.supplier_payable_allocations
                 WHERE accounting_entity_id = $1
                 GROUP BY payment_id
               ) spa_sum ON spa_sum.payment_id = p.id
               WHERE p.accounting_entity_id = $1
                 AND p.party_link_id = $2
                 AND p.status = 'posted'
                 AND p.reversal_of_id IS NULL`,
              [aeId, payload.party_link_id]
            );
            const existingUnalloc = BigInt(unallocRes.rows[0]?.unalloc ?? "0");
            const remainingPayable = summary.openPayableMinor - existingUnalloc;
            if (amountMinor > remainingPayable) {
              throw new MizanApiError(
                "CONFLICT",
                `Payment amount (${amountMinor.toString()}) exceeds supplier open payable balance (${(remainingPayable > 0n ? remainingPayable : 0n).toString()}) and unallocated advances are disabled.`,
                { conflict_reason: "SUPPLIER_OVERPAYMENT_FORBIDDEN" }
              );
            }
          }

          const { normalizedRate, baseAmountMinor } = buildConversionSafeBaseAmount(
            amountMinor,
            payload.exchange_rate,
            txnScale,
            baseCurr.minorUnitScale
          );

          const payId = randomUUID();
          const seq = await allocateSeq(tx, aeId, ctx.entity.site_code, "PAY");
          const docNum = formatDocumentNumber("PAY", ctx.entity.site_code, seq);

          await tx.query(
            `INSERT INTO public.payments (
               id, accounting_entity_id, site_id, document_number, party_link_id,
               fiscal_period_id, payment_date, currency_code, exchange_rate, amount_minor,
               base_amount_minor, cash_account_id, bank_account_id, payment_method,
               external_reference, provider_confirmation_status, status, workflow_status,
               notes, idempotency_key, request_hash, version,
               entity_name_snapshot, legal_entity_id, legal_entity_name_snapshot,
               site_code_snapshot, site_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, created_at_utc,
               updated_by_user_id, updated_by_name, updated_at_utc
             ) VALUES (
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'draft','draft',
               $17,$18,$19,1,$20,$21,$22,$23,$24,$25,$26,$27,$28,$25,$26,$28
             )`,
            [
              payId,
              aeId,
              payload.site_id ?? ctx.entity.site_id,
              docNum,
              payload.party_link_id,
              payload.fiscal_period_id,
              payload.payment_date,
              payload.currency_code,
              normalizedRate,
              amountMinor.toString(),
              baseAmountMinor.toString(),
              payload.cash_account_id ?? null,
              payload.bank_account_id ?? null,
              payload.payment_method,
              payload.external_reference ?? null,
              payload.provider_confirmation_status,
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
            ]
          );

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: payId,
            result_version: 1,
            operation_state: "SERVER_ACCEPTED" as const,
            data: {
              id: payId,
              document_number: docNum,
              status: "draft",
              workflow_status: "draft",
              amount_minor: amountMinor.toString(),
              provider_confirmation_status: payload.provider_confirmation_status,
              version: 1,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, payId, responseBody, ctx.actor.user_id);
          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async approveSupplierPayment({ ctx, paymentId, commandId, idempotencyKey, requestHash, expectedVersion, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.payments WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, paymentId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier payment not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale supplier payment version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Only draft supplier payments can be approved.", {
              conflict_reason: "POSTED_DOCUMENT_IMMUTABLE",
            });
          }
          if (String(cur["created_by_user_id"]) === ctx.actor.user_id) {
            throw new MizanApiError(
              "FORBIDDEN",
              "Maker-Checker policy forbids approving your own supplier payment.",
              { conflict_reason: "MAKER_CHECKER_SELF_APPROVAL_FORBIDDEN" }
            );
          }

          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.payments
             SET workflow_status = 'approved', approved_by_user_id = $3, approved_by_name = $4,
                 approved_at_utc = $5, version = $6, updated_by_user_id = $3, updated_by_name = $4, updated_at_utc = $5
             WHERE accounting_entity_id = $1 AND id = $2`,
            [aeId, paymentId, ctx.actor.user_id, ctx.actor.display_name, nowUtcIso, nextVersion]
          );

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: paymentId,
            result_version: nextVersion,
            operation_state: "SERVER_ACCEPTED" as const,
            data: { id: paymentId, status: "draft", workflow_status: "approved", version: nextVersion, replayed: false },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, paymentId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async postSupplierPayment({ ctx, paymentId, commandId, idempotencyKey, requestHash, expectedVersion, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          const curRes = await tx.query<Record<string, unknown>>(
            `SELECT * FROM public.payments WHERE accounting_entity_id = $1 AND id = $2 FOR UPDATE`,
            [aeId, paymentId]
          );
          const cur = curRes.rows[0];
          if (!cur) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Supplier payment not found.");
          if (expectedVersion !== undefined && Number(cur["version"]) !== expectedVersion) {
            throw new MizanApiError("CONFLICT", "Stale supplier payment version.", { conflict_reason: "VERSION_CONFLICT" });
          }
          if (String(cur["status"]) !== "draft") {
            throw new MizanApiError("CONFLICT", "Supplier payment is already posted.", { conflict_reason: "ALREADY_POSTED" });
          }

          const providerStatus = payload.provider_confirmation_status ?? String(cur["provider_confirmation_status"] ?? "not_applicable");
          if (providerStatus === "failed") {
            throw new MizanApiError("CONFLICT", "Cannot post a payment whose external bank transfer confirmation failed.", {
              conflict_reason: "EXTERNAL_TRANSFER_FAILED",
            });
          }

          const tolRes = await tx.query<{ require_maker_checker_above_minor: string; block_payment_on_hold: boolean }>(
            `SELECT require_maker_checker_above_minor::text, block_payment_on_hold
             FROM public.p2p_matching_tolerances WHERE accounting_entity_id = $1 LIMIT 1`,
            [aeId]
          );
          const threshold = BigInt(tolRes.rows[0]?.require_maker_checker_above_minor ?? "0");
          const amountMinor = BigInt(String(cur["amount_minor"]));
          if (threshold > 0n && amountMinor >= threshold && !cur["approved_by_user_id"]) {
            throw new MizanApiError(
              "CONFLICT",
              "Supplier payment exceeds Maker-Checker approval threshold and must be independently approved before posting.",
              { conflict_reason: "PAYMENT_APPROVAL_REQUIRED" }
            );
          }

          // Re-verify supplier not placed on hold
          const supRes = await tx.query<{ supplier_status: string }>(
            `SELECT supplier_status FROM public.accounting_entity_party_links
             WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
            [aeId, cur["party_link_id"]]
          );
          if ((tolRes.rows[0]?.block_payment_on_hold ?? true) && supRes.rows[0] && ["on_hold", "suspended", "closed"].includes(supRes.rows[0].supplier_status)) {
            throw new MizanApiError("CONFLICT", "Payment blocked because supplier is on hold or suspended.", {
              conflict_reason: "SUPPLIER_ON_HOLD_PAYMENT_BLOCKED",
            });
          }

          const fiscalPeriodId = String(cur["fiscal_period_id"]);
          const payDate = normalizeDate(cur["payment_date"]);
          await assertOpenFiscalPeriodInTx(tx, aeId, fiscalPeriodId, payDate);

          const baseCurr = await getBaseCurrencyInTx(tx, aeId);
          const txnScale = await getCurrencyScaleInTx(tx, aeId, String(cur["currency_code"]));
          const { baseAmountMinor } = buildConversionSafeBaseAmount(
            amountMinor,
            String(cur["exchange_rate"]),
            txnScale,
            baseCurr.minorUnitScale
          );

          const maps = await loadPostingMaps(tx, aeId);
          const apAccId = maps.get("ap_control");
          if (!apAccId) {
            throw new MizanApiError("CONFLICT", "Posting map 'ap_control' is required to post supplier payments.", {
              conflict_reason: "POSTING_MAP_MISSING",
            });
          }

          let treasuryAccId: string | null = null;
          if (cur["cash_account_id"]) {
            const caRes = await tx.query<{ ledger_account_id: string; is_active: boolean }>(
              `SELECT ledger_account_id, is_active FROM public.cash_accounts
               WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
              [aeId, cur["cash_account_id"]]
            );
            if (!caRes.rows[0] || !caRes.rows[0].is_active) {
              throw new MizanApiError("VALIDATION_FAILED", "Cash account not found or inactive.");
            }
            treasuryAccId = caRes.rows[0].ledger_account_id;
          } else if (cur["bank_account_id"]) {
            const baRes = await tx.query<{ ledger_account_id: string; is_active: boolean }>(
              `SELECT ledger_account_id, is_active FROM public.bank_accounts
               WHERE accounting_entity_id = $1 AND id = $2 LIMIT 1`,
              [aeId, cur["bank_account_id"]]
            );
            if (!baRes.rows[0] || !baRes.rows[0].is_active) {
              throw new MizanApiError("VALIDATION_FAILED", "Bank account not found or inactive.");
            }
            treasuryAccId = baRes.rows[0].ledger_account_id;
          }
          if (!treasuryAccId) {
            throw new MizanApiError("VALIDATION_FAILED", "Payment requires an active cash or bank account.");
          }

          await resolveAccountChecked(tx, aeId, apAccId, baseCurr.code, "ap_control");
          await resolveAccountChecked(tx, aeId, treasuryAccId, baseCurr.code, "treasury_account");

          const docNum = String(cur["document_number"]);
          const je = await insertBalancedJournalEntryInTx(tx, {
            ctx,
            fiscalPeriodId,
            entryDate: payDate,
            description: `Supplier payment ${docNum} (Dr AP Control / Cr Cash-Bank)`,
            idempotencyKey: `${idempotencyKey}:je`,
            requestHash,
            baseCurrencyCode: baseCurr.code,
            lines: [
              {
                accountId: apAccId,
                currencyCode: baseCurr.code,
                amountMinor: baseAmountMinor,
                exchangeRate: "1.000000",
                baseAmountMinor,
                memo: `Supplier payment AP debit ${docNum}`,
              },
              {
                accountId: treasuryAccId,
                currencyCode: baseCurr.code,
                amountMinor: -baseAmountMinor,
                exchangeRate: "1.000000",
                baseAmountMinor: -baseAmountMinor,
                memo: `Supplier payment disbursement ${docNum}`,
              },
            ],
            nowUtcIso,
          });

          // Record voucher_lines atomically while payment is still draft!
          await tx.query(
            `INSERT INTO public.voucher_lines (
               accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
             ) VALUES ($1,'payment',$2,1,$3,$4,$5)`,
            [aeId, paymentId, apAccId, amountMinor.toString(), `Supplier payment ${docNum}`]
          );

          const nextVersion = Number(cur["version"]) + 1;
          await tx.query(
            `UPDATE public.payments
             SET status = 'posted', workflow_status = 'posted',
                 provider_confirmation_status = $3, journal_entry_id = $4, base_amount_minor = $5,
                 version = $6, updated_by_user_id = $7, updated_by_name = $8, updated_at_utc = $9
             WHERE accounting_entity_id = $1 AND id = $2`,
            [
              aeId,
              paymentId,
              providerStatus,
              je.journalEntryId,
              baseAmountMinor.toString(),
              nextVersion,
              ctx.actor.user_id,
              ctx.actor.display_name,
              nowUtcIso,
            ]
          );

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "payment.post",
            entityTable: "payments",
            entityId: paymentId,
            documentNumber: docNum,
            summary: `Posted supplier payment ${docNum} (amount=${baseAmountMinor.toString()})`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: paymentId,
            result_version: nextVersion,
            operation_state: "CLOUD_POSTED" as const,
            data: {
              id: paymentId,
              document_number: docNum,
              status: "posted",
              workflow_status: "posted",
              journal_entry_id: je.journalEntryId,
              amount_minor: amountMinor.toString(),
              base_amount_minor: baseAmountMinor.toString(),
              version: nextVersion,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, paymentId, responseBody, ctx.actor.user_id);
          return { statusCode: 200 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async getPayablesAging({ ctx, asOfDate, partyLinkId }) {
      const aeId = ctx.entity.accounting_entity_id;
      const refDateStr = asOfDate ?? new Date().toISOString().slice(0, 10);
      const refMs = Date.parse(`${refDateStr}T00:00:00Z`);
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const params: unknown[] = [aeId];
          const conds = ["si.accounting_entity_id = $1", "si.status = 'posted'", "si.reversal_of_id IS NULL"];
          if (partyLinkId) {
            params.push(partyLinkId);
            conds.push(`si.party_link_id = $${params.length}`);
          }
          const res = await tx.query<Record<string, unknown>>(
            `SELECT si.id, si.document_number, si.supplier_reference, si.party_link_id,
                    pl.code AS supplier_code, wpi.display_name AS supplier_name,
                    si.issue_date, si.due_date, si.currency_code, si.grand_total_minor::text,
                    COALESCE((SELECT SUM(CASE WHEN pr.reversal_of_id IS NULL THEN pr.total_minor ELSE -pr.total_minor END)
                              FROM public.purchase_returns pr
                              WHERE pr.accounting_entity_id = si.accounting_entity_id AND pr.supplier_invoice_id = si.id AND pr.status = 'posted'), 0)::text AS returned_minor,
                    COALESCE((SELECT SUM(CASE WHEN dn.reversal_of_id IS NULL THEN dn.amount_minor ELSE -dn.amount_minor END)
                              FROM public.debit_notes dn
                              WHERE dn.accounting_entity_id = si.accounting_entity_id AND dn.supplier_invoice_id = si.id AND dn.status = 'posted'), 0)::text AS dn_minor,
                    COALESCE((SELECT SUM(spa.allocated_minor)
                              FROM public.supplier_payable_allocations spa
                              WHERE spa.accounting_entity_id = si.accounting_entity_id AND spa.supplier_invoice_id = si.id), 0)::text AS allocated_minor
             FROM public.supplier_invoices si
             JOIN public.accounting_entity_party_links pl
               ON pl.accounting_entity_id = si.accounting_entity_id AND pl.id = si.party_link_id
             JOIN public.workspace_party_identities wpi ON wpi.id = pl.workspace_party_id
             WHERE ${conds.join(" AND ")}
             ORDER BY si.due_date ASC, si.document_number ASC`,
            params
          );

          let bCurrent = 0n;
          let b1_30 = 0n;
          let b31_60 = 0n;
          let b61_90 = 0n;
          let b90Plus = 0n;
          let totalOpen = 0n;

          const items: Record<string, unknown>[] = [];
          for (const r of res.rows) {
            const outstanding =
              BigInt(String(r["grand_total_minor"])) -
              BigInt(String(r["returned_minor"])) -
              BigInt(String(r["dn_minor"])) -
              BigInt(String(r["allocated_minor"]));
            if (outstanding <= 0n) continue;

            const dueStr = normalizeDate(r["due_date"]);
            const daysPastDue = Math.floor((refMs - Date.parse(`${dueStr}T00:00:00Z`)) / 86_400_000);
            let bucket: string;
            if (daysPastDue <= 0) {
              bucket = "current";
              bCurrent = safeAdd(bCurrent, outstanding);
            } else if (daysPastDue <= 30) {
              bucket = "1_30";
              b1_30 = safeAdd(b1_30, outstanding);
            } else if (daysPastDue <= 60) {
              bucket = "31_60";
              b31_60 = safeAdd(b31_60, outstanding);
            } else if (daysPastDue <= 90) {
              bucket = "61_90";
              b61_90 = safeAdd(b61_90, outstanding);
            } else {
              bucket = "90_plus";
              b90Plus = safeAdd(b90Plus, outstanding);
            }
            totalOpen = safeAdd(totalOpen, outstanding);
            items.push({
              supplier_invoice_id: String(r["id"]),
              document_number: String(r["document_number"]),
              supplier_reference: (r["supplier_reference"] as string | null) ?? null,
              party_link_id: String(r["party_link_id"]),
              supplier_code: String(r["supplier_code"]),
              supplier_name: String(r["supplier_name"]),
              issue_date: normalizeDate(r["issue_date"]),
              due_date: dueStr,
              currency_code: String(r["currency_code"]),
              days_past_due: Math.max(0, daysPastDue),
              aging_bucket: bucket,
              outstanding_minor: outstanding.toString(),
            });
          }

          return {
            accounting_entity_id: aeId,
            as_of_date: refDateStr,
            total_open_payable_minor: totalOpen.toString(),
            buckets: {
              current: bCurrent.toString(),
              days_1_30: b1_30.toString(),
              days_31_60: b31_60.toString(),
              days_61_90: b61_90.toString(),
              days_90_plus: b90Plus.toString(),
            },
            open_items: items,
          };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async listPayableAllocations({ ctx, paymentId, supplierInvoiceId }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const params: unknown[] = [aeId];
          const conds = ["spa.accounting_entity_id = $1"];
          if (paymentId) {
            params.push(paymentId);
            conds.push(`spa.payment_id = $${params.length}`);
          }
          if (supplierInvoiceId) {
            params.push(supplierInvoiceId);
            conds.push(`spa.supplier_invoice_id = $${params.length}`);
          }
          const res = await tx.query<Record<string, unknown>>(
            `SELECT spa.*, si.document_number AS invoice_number, p.document_number AS payment_number
             FROM public.supplier_payable_allocations spa
             JOIN public.supplier_invoices si
               ON si.accounting_entity_id = spa.accounting_entity_id AND si.id = spa.supplier_invoice_id
             JOIN public.payments p
               ON p.accounting_entity_id = spa.accounting_entity_id AND p.id = spa.payment_id
             WHERE ${conds.join(" AND ")}
             ORDER BY spa.created_at_utc DESC`,
            [...params]
          );
          return res.rows.map((r) => ({
            id: String(r["id"]),
            supplier_invoice_id: String(r["supplier_invoice_id"]),
            invoice_number: String(r["invoice_number"]),
            payment_id: String(r["payment_id"]),
            payment_number: String(r["payment_number"]),
            allocated_minor: String(r["allocated_minor"]),
            base_allocated_minor: String(r["base_allocated_minor"]),
            created_at_utc: normalizeIsoTs(r["created_at_utc"]),
          }));
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async previewPayableAllocations({ ctx, payload }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const openRes = await tx.query<{
            id: string;
            document_number: string;
            due_date: unknown;
            grand_total_minor: string;
            returned_minor: string;
            dn_minor: string;
            allocated_minor: string;
          }>(
            `SELECT si.id, si.document_number, si.due_date, si.grand_total_minor::text,
                    COALESCE((SELECT SUM(CASE WHEN pr.reversal_of_id IS NULL THEN pr.total_minor ELSE -pr.total_minor END)
                              FROM public.purchase_returns pr
                              WHERE pr.accounting_entity_id = si.accounting_entity_id AND pr.supplier_invoice_id = si.id AND pr.status = 'posted'), 0)::text AS returned_minor,
                    COALESCE((SELECT SUM(CASE WHEN dn.reversal_of_id IS NULL THEN dn.amount_minor ELSE -dn.amount_minor END)
                              FROM public.debit_notes dn
                              WHERE dn.accounting_entity_id = si.accounting_entity_id AND dn.supplier_invoice_id = si.id AND dn.status = 'posted'), 0)::text AS dn_minor,
                    COALESCE((SELECT SUM(spa.allocated_minor)
                              FROM public.supplier_payable_allocations spa
                              WHERE spa.accounting_entity_id = si.accounting_entity_id AND spa.supplier_invoice_id = si.id), 0)::text AS allocated_minor
             FROM public.supplier_invoices si
             WHERE si.accounting_entity_id = $1
               AND si.party_link_id = $2
               AND si.currency_code = $3
               AND si.status = 'posted'
               AND si.reversal_of_id IS NULL
             ORDER BY si.due_date ASC, si.issue_date ASC, si.id ASC`,
            [aeId, payload.party_link_id, payload.currency_code]
          );

          let remaining = parseBigIntMinorString(payload.amount_minor);
          const suggested: Record<string, unknown>[] = [];
          for (const inv of openRes.rows) {
            if (remaining <= 0n) break;
            const outstanding =
              BigInt(inv.grand_total_minor) - BigInt(inv.returned_minor) - BigInt(inv.dn_minor) - BigInt(inv.allocated_minor);
            if (outstanding <= 0n) continue;
            const alloc = remaining >= outstanding ? outstanding : remaining;
            suggested.push({
              supplier_invoice_id: inv.id,
              document_number: inv.document_number,
              due_date: normalizeDate(inv.due_date),
              outstanding_minor: outstanding.toString(),
              suggested_allocated_minor: alloc.toString(),
            });
            remaining -= alloc;
          }

          return {
            party_link_id: payload.party_link_id,
            currency_code: payload.currency_code,
            strategy: payload.strategy,
            requested_amount_minor: payload.amount_minor,
            total_suggested_minor: safeSubtract(parseBigIntMinorString(payload.amount_minor), remaining).toString(),
            unallocated_remainder_minor: remaining.toString(),
            allocations: suggested,
          };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },

    async applyPayableAllocations({ ctx, commandId, idempotencyKey, requestHash, payload, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      try {
        return await withTenantAppTransaction(runner, aeId, async (tx) => {
          const replay = await lookupIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, ctx.actor.user_id);
          if (replay) return replay;

          // Sort by supplier_invoice_id ascending for deadlock-free multi-invoice allocation!
          const sorted = [...payload.allocations].sort((a, b) =>
            a.supplier_invoice_id.localeCompare(b.supplier_invoice_id)
          );

          const applied: Record<string, unknown>[] = [];
          let totalAllocated = 0n;

          for (const item of sorted) {
            const amt = parseBigIntMinorString(item.allocated_minor);
            const res = await tx.query<{ allocation_id: string; base_allocated_minor: string }>(
              `SELECT allocation_id, base_allocated_minor::text
               FROM public.fn_apply_supplier_payable_allocation($1::uuid, $2::uuid, $3::uuid, $4::bigint, $5::uuid)`,
              [aeId, item.supplier_invoice_id, payload.payment_id, amt.toString(), ctx.actor.user_id]
            );
            const row = res.rows[0]!;
            totalAllocated = safeAdd(totalAllocated, amt);
            applied.push({
              id: row.allocation_id,
              payment_id: payload.payment_id,
              supplier_invoice_id: item.supplier_invoice_id,
              allocated_minor: amt.toString(),
              base_allocated_minor: row.base_allocated_minor,
            });
          }

          await appendAudit(tx, {
            aeId,
            siteId: ctx.entity.site_id,
            actorUserId: ctx.actor.user_id,
            actorName: ctx.actor.display_name,
            actorRole: ctx.actor.role_code,
            action: "allocation.apply",
            entityTable: "supplier_payable_allocations",
            entityId: payload.payment_id,
            documentNumber: payload.payment_id,
            summary: `Applied ${applied.length} payable allocation(s) totaling ${totalAllocated.toString()} (zero duplicate cash posting)`,
            requestId: meta.request_id,
          });

          const responseBody = {
            ok: true as const,
            command_id: commandId,
            resource_id: payload.payment_id,
            result_version: 1,
            operation_state: "CLOUD_POSTED" as const,
            data: {
              payment_id: payload.payment_id,
              total_allocated_minor: totalAllocated.toString(),
              allocations: applied,
              duplicate_cash_posting_created: false,
              replayed: false,
            },
            meta,
          };
          await saveIdempotencyInTx(tx, aeId, idempotencyKey, requestHash, payload.payment_id, responseBody, ctx.actor.user_id);
          return { statusCode: 201 as const, body: responseBody };
        });
      } catch (err) {
        mapP2pPgError(err);
      }
    },
  };
}
