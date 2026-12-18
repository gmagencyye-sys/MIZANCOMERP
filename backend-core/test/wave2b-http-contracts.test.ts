import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { createMizanBackendApp } from "../src/http/app.js";
import {
  createInMemoryCoreRepository,
  createInMemoryPersistencePort,
} from "../src/db/persistence-port.js";
import type {
  ActivePrincipalRecord,
  LiveMembershipRecord,
  MembershipStore,
  TokenVerifier,
} from "../src/security/trusted-context.js";
import { CANONICAL_PERMISSIONS_187, hasPermission } from "../src/security/permissions.js";

describe("Wave 2B — Barcodes, Batches, FEFO Preview & M51 Notifications Center HTTP Suite", () => {
  const workspaceId = randomUUID();
  const aeAlphaId = randomUUID();
  const legalEntityId = randomUUID();
  const siteId = randomUUID();

  const ownerPrincipalId = randomUUID();
  const operatorPrincipalId = randomUUID();
  const viewerPrincipalId = randomUUID();

  const entityAlphaSnapshot = {
    accounting_entity_id: aeAlphaId,
    accounting_entity_name: "Alpha Retail Enterprise",
    legal_entity_id: legalEntityId,
    legal_entity_name: "Alpha Retail LLC",
    legal_registration_no: "CR-2026-B1",
    tax_registration_no: "VAT-300099",
    site_id: siteId,
    site_code: "HQ",
    site_name: "Main Distribution Center",
    entity_timezone: "Asia/Riyadh",
  };

  const tokenMap = new Map<
    string,
    { firebaseUid: string; email: string; signInProvider: string }
  >([
    ["tok-owner-alpha-long", { firebaseUid: "fb-owner-w2b", email: "owner@alpha.test", signInProvider: "password" }],
    ["tok-operator-alpha-long", { firebaseUid: "fb-op-w2b", email: "op@alpha.test", signInProvider: "password" }],
    ["tok-viewer-alpha-long", { firebaseUid: "fb-viewer-w2b", email: "viewer@alpha.test", signInProvider: "password" }],
  ]);

  const tokenVerifier: TokenVerifier = {
    async verifyBearerToken(token: string) {
      const claims = tokenMap.get(token);
      if (!claims) throw new Error("invalid token");
      return claims;
    },
  };

  const memberships: LiveMembershipRecord[] = [
    {
      principalId: ownerPrincipalId,
      username: "owner.w2b",
      displayName: "Owner W2B",
      accountingEntityId: aeAlphaId,
      workspaceId,
      roleCode: "owner",
      isActive: true,
      entitySnapshot: entityAlphaSnapshot,
    },
    {
      principalId: operatorPrincipalId,
      username: "operator.w2b",
      displayName: "Operator W2B",
      accountingEntityId: aeAlphaId,
      workspaceId,
      roleCode: "operator",
      isActive: true,
      entitySnapshot: entityAlphaSnapshot,
    },
    {
      principalId: viewerPrincipalId,
      username: "viewer.w2b",
      displayName: "Viewer W2B",
      accountingEntityId: aeAlphaId,
      workspaceId,
      roleCode: "viewer",
      isActive: true,
      entitySnapshot: entityAlphaSnapshot,
    },
  ];

  const membershipStore: MembershipStore = {
    async resolveLiveMembership(firebaseUid: string, accountingEntityId: string): Promise<LiveMembershipRecord | null> {
      const expectedPrincipalId =
        firebaseUid === "fb-owner-w2b"
          ? ownerPrincipalId
          : firebaseUid === "fb-op-w2b"
          ? operatorPrincipalId
          : viewerPrincipalId;
      const mem = memberships.find(
        (m) => m.principalId === expectedPrincipalId && m.accountingEntityId === accountingEntityId
      );
      return mem ?? null;
    },
    async resolveActivePrincipal(firebaseUid: string): Promise<ActivePrincipalRecord | null> {
      const expectedPrincipalId =
        firebaseUid === "fb-owner-w2b"
          ? ownerPrincipalId
          : firebaseUid === "fb-op-w2b"
          ? operatorPrincipalId
          : viewerPrincipalId;
      const mem = memberships.find((m) => m.principalId === expectedPrincipalId);
      if (!mem) return null;
      return {
        principalId: mem.principalId,
        username: mem.username,
        displayName: mem.displayName,
        isActive: true,
      };
    },
  };

  const repo = createInMemoryCoreRepository();
  const persistence = createInMemoryPersistencePort(repo);
  const app = createMizanBackendApp({
    tokenVerifier,
    membershipStore,
    persistence,
    clock: { nowUtcIso: () => "2026-06-01T10:00:00.000Z" },
  });

  const testItemId = randomUUID();
  const testWarehouseId = randomUUID();

  it("verifies permissions catalog has 187 items and verifies item.barcode.manage and warehouse permissions", () => {
    assert.equal(CANONICAL_PERMISSIONS_187.length, 187);
    assert.equal(hasPermission("owner", "item.barcode.manage"), true);
    assert.equal(hasPermission("admin", "item.barcode.manage"), true);
    assert.equal(hasPermission("operator", "item.barcode.manage"), false);
    assert.equal(hasPermission("viewer", "item.barcode.manage"), false);

    assert.equal(hasPermission("owner", "stock_adjustment.create"), true);
    assert.equal(hasPermission("operator", "stock_adjustment.create"), false);
    assert.equal(hasPermission("viewer", "stock_adjustment.create"), false);
  });

  it("1. registers packaging barcode with conversion multiplier and looks up barcode", async () => {
    // Owner registers carton barcode with multiplier = 12
    const regRes = await app.request(`/api/v1/entities/${aeAlphaId}/items/${testItemId}/barcodes`, {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-bc-00000001",
      },
      body: JSON.stringify({
        barcode: "6281001234567",
        package_name: "Carton of 12",
        conversion_numerator: 12,
        conversion_denominator: 1,
        unit_price_minor: "12000",
        unit_cost_minor: "9000",
        is_active: true,
      }),
    });
    assert.equal(regRes.status, 201);
    const regJson = (await regRes.json()) as { ok: boolean; data: { barcode: string; conversion_numerator: string | number; conversion_denominator: string | number } };
    assert.equal(regJson.ok, true);
    assert.equal(regJson.data.barcode, "6281001234567");
    assert.equal(String(regJson.data.conversion_numerator), "12");
    assert.equal(String(regJson.data.conversion_denominator), "1");

    // Fast-lane barcode lookup
    const lookupRes = await app.request(`/api/v1/entities/${aeAlphaId}/items/by-barcode/6281001234567`, {
      method: "GET",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
      },
    });
    assert.equal(lookupRes.status, 200);
    const lookupJson = (await lookupRes.json()) as { ok: boolean; data: { barcode: { barcode: string; package_name: string } } };
    assert.equal(lookupJson.ok, true);
    assert.equal(lookupJson.data.barcode.barcode, "6281001234567");
    assert.equal(lookupJson.data.barcode.package_name, "Carton of 12");
  });

  it("2. enforces zero floats in barcode registration", async () => {
    const floatRes = await app.request(`/api/v1/entities/${aeAlphaId}/items/${testItemId}/barcodes`, {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-bc-float-01",
      },
      body: JSON.stringify({
        barcode: "6281009999999",
        package_name: "Float Multiplier",
        conversion_numerator: 12.5, // Invalid float
        conversion_denominator: 1,
      }),
    });
    assert.equal(floatRes.status, 422);
    const floatJson = (await floatRes.json()) as { ok: boolean; error: { code: string } };
    assert.equal(floatJson.ok, false);
    assert.equal(floatJson.error.code, "VALIDATION_FAILED");
  });

  it("3. creates batch/lot with provenance & production_date, enforces expiry >= production_date, and updates batch status", async () => {
    // Reject expiry_date < production_date -> 422
    const invalidDateRes = await app.request(`/api/v1/entities/${aeAlphaId}/batches`, {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-batch-bad-date-01",
      },
      body: JSON.stringify({
        item_id: testItemId,
        warehouse_id: testWarehouseId,
        lot_number: "LOT-BAD-DATES",
        quantity_on_hand_scaled: "1000",
        production_date: "2026-06-01",
        received_date: "2026-06-02",
        expiry_date: "2026-05-01",
      }),
    });
    assert.equal(invalidDateRes.status, 422);

    const supplierId = randomUUID();
    const sourceDocId = randomUUID();

    // Create Batch A (expires 2026-07-01)
    const createResA = await app.request(`/api/v1/entities/${aeAlphaId}/batches`, {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-batch-00000001",
      },
      body: JSON.stringify({
        item_id: testItemId,
        warehouse_id: testWarehouseId,
        lot_number: "LOT-2026-A",
        quantity_on_hand_scaled: "5000",
        unit_scale: 2,
        production_date: "2026-04-20",
        received_date: "2026-05-01",
        expiry_date: "2026-07-01",
        supplier_party_id: supplierId,
        source_document_type: "GOODS_RECEIPT",
        source_document_id: sourceDocId,
      }),
    });
    assert.equal(createResA.status, 201);
    const batchA = ((await createResA.json()) as {
      data: { id: string; lot_number: string; status: string; production_date: string | null; supplier_party_id: string | null };
    }).data;
    assert.equal(batchA.lot_number, "LOT-2026-A");
    assert.equal(batchA.status, "ACTIVE");
    assert.equal(batchA.production_date, "2026-04-20");
    assert.equal(batchA.supplier_party_id, supplierId);

    // Create Batch B (expires earlier: 2026-06-15)
    const createResB = await app.request(`/api/v1/entities/${aeAlphaId}/batches`, {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-batch-00000002",
      },
      body: JSON.stringify({
        item_id: testItemId,
        warehouse_id: testWarehouseId,
        lot_number: "LOT-2026-B",
        quantity_on_hand_scaled: "3000",
        unit_scale: 2,
        received_date: "2026-05-01",
        expiry_date: "2026-06-15",
      }),
    });
    assert.equal(createResB.status, 201);

    // List batches for item
    const listRes = await app.request(`/api/v1/entities/${aeAlphaId}/batches?item_id=${testItemId}`, {
      method: "GET",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
      },
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { ok: boolean; data: unknown[] };
    assert.equal(listJson.ok, true);
    assert.equal(listJson.data.length >= 2, true);

    // Update batch status to QUARANTINED
    const patchRes = await app.request(`/api/v1/entities/${aeAlphaId}/batches/${batchA.id}`, {
      method: "PATCH",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: "QUARANTINED",
      }),
    });
    assert.equal(patchRes.status, 200);
    const patched = ((await patchRes.json()) as { data: { status: string } }).data;
    assert.equal(patched.status, "QUARANTINED");

    // Reset status back to ACTIVE for FEFO test
    await app.request(`/api/v1/entities/${aeAlphaId}/batches/${batchA.id}`, {
      method: "PATCH",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: "ACTIVE",
      }),
    });
  });

  it("4. performs FEFO Allocation Preview in strict First-Expired, First-Out order", async () => {
    // Request allocation of 4000 units.
    // Batch B (expires 2026-06-15, qty=3000) should be allocated first, then Batch A (expires 2026-07-01, qty=1000).
    const fefoRes = await app.request(`/api/v1/entities/${aeAlphaId}/batches/fefo-allocate-preview`, {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        item_id: testItemId,
        warehouse_id: testWarehouseId,
        requested_quantity_scaled: "4000",
      }),
    });
    assert.equal(fefoRes.status, 200);
    const fefoJson = (await fefoRes.json()) as {
      ok: boolean;
      data: {
        allocated_quantity_scaled: string;
        remaining_unallocated_scaled: string;
        allocations: { lot_number: string; allocated_quantity_scaled: string }[];
      };
    };
    assert.equal(fefoJson.ok, true);
    assert.equal(fefoJson.data.allocated_quantity_scaled, "4000");
    assert.equal(fefoJson.data.remaining_unallocated_scaled, "0");
    assert.equal(fefoJson.data.allocations.length, 2);
    // Batch B should be first
    assert.equal(fefoJson.data.allocations[0]?.lot_number, "LOT-2026-B");
    assert.equal(fefoJson.data.allocations[0]?.allocated_quantity_scaled, "3000");
    // Batch A should fulfill remaining 1000
    assert.equal(fefoJson.data.allocations[1]?.lot_number, "LOT-2026-A");
    assert.equal(fefoJson.data.allocations[1]?.allocated_quantity_scaled, "1000");
  });

  it("5. manages user notification preferences (all 13 categories, SECURITY_ALERT lock, fail-closed channels) and evaluates live alerts", async () => {
    // Get default preferences
    const getPrefsRes = await app.request("/api/v1/me/notification-preferences", {
      method: "GET",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
      },
    });
    assert.equal(getPrefsRes.status, 200);
    const prefs = ((await getPrefsRes.json()) as {
      data: { global_enabled: boolean; expiry_alerts_enabled: boolean; categories: Record<string, boolean> };
    }).data;
    assert.equal(prefs.global_enabled, true);
    assert.equal(prefs.expiry_alerts_enabled, true);
    assert.equal(prefs.categories["SECURITY_ALERT"], true);
    assert.equal(prefs.categories["RECONCILIATION_ALERT"], true);

    // Reject attempt to disable SECURITY_ALERT or in_app -> 422
    const disableSecRes = await app.request("/api/v1/me/notification-preferences", {
      method: "PUT",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        categories: { SECURITY_ALERT: false },
      }),
    });
    assert.equal(disableSecRes.status, 422);

    // Update partial preferences + lead_days + entity scope
    const putPrefsRes = await app.request("/api/v1/me/notification-preferences", {
      method: "PUT",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        accounting_entity_id: aeAlphaId,
        global_enabled: true,
        expiry_alerts_enabled: true,
        expiry_lead_days: 45,
        lead_days: [60, 30, 14, 7, 1],
        reminder_time_local: "08:30",
        timezone: "Asia/Riyadh",
        categories: {
          BATCH_EXPIRING: true,
          BATCH_EXPIRED: true,
          STOCK_LOW: true,
          INSTALLMENT_DUE: true,
          AR_INVOICE_OVERDUE: true,
          AP_BILL_DUE: true,
          APPROVAL_PENDING: true,
          TEAM_INVITATION: true,
          TEAM_ROLE_CHANGED: true,
          FISCAL_PERIOD_CLOSING: true,
          RECONCILIATION_ALERT: true,
          SECURITY_ALERT: true,
          SYSTEM_BACKUP: true,
        },
        channels: {
          in_app: true,
          email: false,
          sms: false,
          browser_push: false,
        },
      }),
    });
    assert.equal(putPrefsRes.status, 200);
    const updatedPrefs = ((await putPrefsRes.json()) as {
      data: { accounting_entity_id: string | null; expiry_lead_days: number; lead_days: number[] };
    }).data;
    assert.equal(updatedPrefs.accounting_entity_id, aeAlphaId);
    assert.equal(updatedPrefs.expiry_lead_days, 45);
    assert.deepEqual(updatedPrefs.lead_days, [60, 30, 14, 7, 1]);

    // Evaluate live alerts
    const evalRes = await app.request(`/api/v1/entities/${aeAlphaId}/notifications/evaluate-alerts`, {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ channel_dispatch: "all_configured" }),
    });
    assert.equal(evalRes.status, 200);
    const evalJson = (await evalRes.json()) as {
      ok: boolean;
      data: {
        alerts_generated_count: number;
        channel_results: Record<string, { status: string }>;
      };
    };
    assert.equal(evalJson.ok, true);
    assert.equal(typeof evalJson.data.alerts_generated_count, "number");
    assert.equal(evalJson.data.channel_results["email"]?.status, "PROVIDER_NOT_CONFIGURED");
    assert.equal(evalJson.data.channel_results["sms"]?.status, "PROVIDER_NOT_CONFIGURED");
    assert.equal(evalJson.data.channel_results["browser_push"]?.status, "PROVIDER_NOT_CONFIGURED");

    // List notifications
    const notifsRes = await app.request("/api/v1/me/notifications?status=unread", {
      method: "GET",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
      },
    });
    assert.equal(notifsRes.status, 200);
    const notifs = ((await notifsRes.json()) as { data: unknown[] }).data;
    assert.ok(Array.isArray(notifs));

    // Mark all read
    const markAllRes = await app.request("/api/v1/me/notifications/read-all", {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
      },
    });
    assert.equal(markAllRes.status, 200);
  });

  it("6. strictly enforces RBAC: operator/viewer cannot manage barcodes and viewer cannot create batches", async () => {
    // Operator tries to register barcode -> 403 Forbidden (requires item.barcode.manage)
    const opBcRes = await app.request(`/api/v1/entities/${aeAlphaId}/items/${testItemId}/barcodes`, {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-operator-alpha-long",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-bc-op-00000001",
      },
      body: JSON.stringify({
        barcode: "6289999999998",
        package_name: "Operator Pack",
      }),
    });
    assert.equal(opBcRes.status, 403);

    // Viewer tries to register barcode -> 403 Forbidden (requires item.barcode.manage)
    const viewerBcRes = await app.request(`/api/v1/entities/${aeAlphaId}/items/${testItemId}/barcodes`, {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-viewer-alpha-long",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-bc-viewer-0001",
      },
      body: JSON.stringify({
        barcode: "6289999999999",
        package_name: "Illegal Pack",
      }),
    });
    assert.equal(viewerBcRes.status, 403);

    // Viewer tries to create batch -> 403 Forbidden (requires warehouse.read)
    const viewerBatchRes = await app.request(`/api/v1/entities/${aeAlphaId}/batches`, {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-viewer-alpha-long",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-batch-viewer-01",
      },
      body: JSON.stringify({
        item_id: testItemId,
        warehouse_id: testWarehouseId,
        lot_number: "LOT-ILLEGAL",
        quantity_on_hand_scaled: "100",
        received_date: "2026-06-01",
      }),
    });
    assert.equal(viewerBatchRes.status, 403);
  });

  it("7. enforces FEFO policies (ALLOW / WARN / BLOCK) across both expired and near-expiry batches with zero GL side-effects", async () => {
    const policies = ["ALLOW", "WARN", "BLOCK"] as const;
    for (const policy of policies) {
      // Near-expiry case: item has batch expiring 2026-06-15 (within 30d of 2026-06-01)
      const nearItemId = randomUUID();
      repo.itemExpiryPolicies?.set(nearItemId, policy);
      await app.request(`/api/v1/entities/${aeAlphaId}/batches`, {
        method: "POST",
        headers: {
          Authorization: "Bearer tok-owner-alpha-long",
          "Content-Type": "application/json",
          "Idempotency-Key": `idem-fefo-near-${policy}`,
        },
        body: JSON.stringify({
          item_id: nearItemId,
          warehouse_id: testWarehouseId,
          lot_number: `LOT-NEAR-${policy}`,
          quantity_on_hand_scaled: "1000",
          received_date: "2026-05-01",
          expiry_date: "2026-06-15",
        }),
      });

      const nearRes = await app.request(`/api/v1/entities/${aeAlphaId}/batches/fefo-allocate-preview`, {
        method: "POST",
        headers: {
          Authorization: "Bearer tok-owner-alpha-long",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          item_id: nearItemId,
          warehouse_id: testWarehouseId,
          requested_quantity_scaled: "500",
          as_of_date: "2026-06-01",
        }),
      });
      assert.equal(nearRes.status, 200);
      const nearData = (await nearRes.json()) as {
        data: {
          expiry_policy: string;
          blocked: boolean;
          has_expired_batches: boolean;
          has_near_expiry_batches: boolean;
          allocated_quantity_scaled: string;
          allocations: { is_expired: boolean; is_expiring_soon: boolean; warning: string | null }[];
        };
      };
      assert.equal(nearData.data.expiry_policy, policy);
      assert.equal(nearData.data.blocked, false, `${policy} + near-expiry must warn without blocking`);
      assert.equal(nearData.data.has_expired_batches, false);
      assert.equal(nearData.data.has_near_expiry_batches, true);
      assert.equal(nearData.data.allocated_quantity_scaled, "500");
      assert.equal(nearData.data.allocations[0]?.is_expiring_soon, true);
      assert.ok(nearData.data.allocations[0]?.warning?.includes("near expiry"));

      // Expired case: batch expired 2026-05-15 (< as_of 2026-06-01)
      const expItemId = randomUUID();
      repo.itemExpiryPolicies?.set(expItemId, policy);
      await app.request(`/api/v1/entities/${aeAlphaId}/batches`, {
        method: "POST",
        headers: {
          Authorization: "Bearer tok-owner-alpha-long",
          "Content-Type": "application/json",
          "Idempotency-Key": `idem-fefo-exp-${policy}`,
        },
        body: JSON.stringify({
          item_id: expItemId,
          warehouse_id: testWarehouseId,
          lot_number: `LOT-EXP-${policy}`,
          quantity_on_hand_scaled: "1000",
          received_date: "2026-01-01",
          expiry_date: "2026-05-15",
        }),
      });

      const expRes = await app.request(`/api/v1/entities/${aeAlphaId}/batches/fefo-allocate-preview`, {
        method: "POST",
        headers: {
          Authorization: "Bearer tok-owner-alpha-long",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          item_id: expItemId,
          warehouse_id: testWarehouseId,
          requested_quantity_scaled: "500",
          as_of_date: "2026-06-01",
        }),
      });
      assert.equal(expRes.status, 200);
      const expData = (await expRes.json()) as {
        data: {
          expiry_policy: string;
          blocked: boolean;
          has_expired_batches: boolean;
          allocated_quantity_scaled: string;
          allocations: { is_expired: boolean; warning: string | null }[];
        };
      };
      assert.equal(expData.data.expiry_policy, policy);
      assert.equal(expData.data.has_expired_batches, true);
      assert.equal(expData.data.blocked, policy === "BLOCK", `${policy} + expired blocked flag mismatch`);
      assert.equal(expData.data.allocated_quantity_scaled, "500");
      assert.equal(expData.data.allocations[0]?.is_expired, true);
      assert.ok(expData.data.allocations[0]?.warning?.includes("expired on"));
    }

    assert.equal(repo.journalEntries.size, 0, "FEFO preview must NEVER create financial journal entries");
  });

  it("8. proves global_enabled=false (global & entity) suppresses elective alerts while SECURITY_ALERT remains unconditionally active", async () => {
    // Reject disabling SECURITY_ALERT or in_app alongside global_enabled=false -> 422
    const combinedBypass1 = await app.request("/api/v1/me/notification-preferences", {
      method: "PUT",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        global_enabled: false,
        categories: { SECURITY_ALERT: false },
      }),
    });
    assert.equal(combinedBypass1.status, 422);

    const combinedBypass2 = await app.request("/api/v1/me/notification-preferences", {
      method: "PUT",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        global_enabled: false,
        channels: { in_app: false },
      }),
    });
    assert.equal(combinedBypass2.status, 422);

    // Disable global_enabled at both global & entity scopes
    const disableGlobalRes = await app.request("/api/v1/me/notification-preferences", {
      method: "PUT",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        accounting_entity_id: null,
        global_enabled: false,
      }),
    });
    assert.equal(disableGlobalRes.status, 200);

    const disableEntityRes = await app.request("/api/v1/me/notification-preferences", {
      method: "PUT",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        accounting_entity_id: aeAlphaId,
        global_enabled: false,
      }),
    });
    assert.equal(disableEntityRes.status, 200);
    const updated = (await disableEntityRes.json()) as {
      data: { global_enabled: boolean; categories: Record<string, boolean>; channels: Record<string, boolean> };
    };
    assert.equal(updated.data.global_enabled, false);
    assert.equal(updated.data.categories["SECURITY_ALERT"], true);
    assert.equal(updated.data.channels["in_app"], true);

    // Inject a genuine security audit event while global_enabled=false
    const secAuditId = randomUUID();
    repo.securityAuditEvents?.push({
      id: secAuditId,
      accountingEntityId: aeAlphaId,
      action: "UNAUTHORIZED_ACCESS",
      summary: "Blocked unauthorized cross-entity attempt from suspicious session.",
      createdAtUtc: "2026-06-01T10:05:00.000Z",
    });

    // Evaluate alerts: elective batch alerts MUST be skipped, while SECURITY_ALERT MUST be generated
    const evalRes = await app.request(`/api/v1/entities/${aeAlphaId}/notifications/evaluate-alerts`, {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-owner-alpha-long",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ as_of_date: "2026-06-01", channel_dispatch: "in_app_only" }),
    });
    assert.equal(evalRes.status, 200);
    const evalData = (await evalRes.json()) as {
      data: {
        alerts_generated_count: number;
        alerts: { category: string; severity: string }[];
        channel_results: Record<string, { status: string }>;
      };
    };
    assert.equal(evalData.data.alerts_generated_count, 1);
    assert.equal(evalData.data.alerts[0]?.category, "SECURITY_ALERT");
    assert.equal(evalData.data.alerts[0]?.severity, "CRITICAL");
    assert.equal(evalData.data.channel_results["in_app"]?.status, "DELIVERED");
  });
});
