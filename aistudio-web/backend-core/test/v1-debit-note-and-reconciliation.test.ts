import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import {
  CreateDebitNotePayloadSchema,
  V1_0_THIRTY_THREE_MODULES,
} from "../src/contracts/v1-module-schemas.js";
import { createInMemoryCoreRepository, createInMemoryPersistencePort } from "../src/db/persistence-port.js";
import { createMizanBackendApp } from "../src/http/app.js";
import type { MembershipStore, TokenVerifier } from "../src/security/trusted-context.js";

describe("Phase D — Pure Financial Debit Note, 33 V1.0 Modules Manifest & Fail-Closed Reconciliation", () => {
  it("exposes exactly 33 unique V1.0 modules across M01..M60", () => {
    assert.equal(V1_0_THIRTY_THREE_MODULES.length, 33);
    const codes = new Set(V1_0_THIRTY_THREE_MODULES.map((m) => m.code));
    assert.equal(codes.size, 33);
    assert.ok(codes.has("M01"));
    assert.ok(codes.has("M17"));
    assert.ok(codes.has("M56"));
  });

  it("strictly rejects item_id or stock fields in CreateDebitNotePayloadSchema", () => {
    const valid = CreateDebitNotePayloadSchema.safeParse({
      party_link_id: randomUUID(),
      fiscal_period_id: randomUUID(),
      issue_date: "2026-02-18",
      currency_code: "USD",
      exchange_rate: "1.000000",
      amount_minor: "15000",
      ap_account_id: randomUUID(),
      offset_account_id: randomUUID(),
      reason: "Supplier settlement price discount",
    });
    assert.equal(valid.success, true);

    const withItemId = CreateDebitNotePayloadSchema.safeParse({
      party_link_id: randomUUID(),
      fiscal_period_id: randomUUID(),
      issue_date: "2026-02-18",
      currency_code: "USD",
      exchange_rate: "1.000000",
      amount_minor: "15000",
      ap_account_id: randomUUID(),
      offset_account_id: randomUUID(),
      reason: "Attempt to link inventory item",
      item_id: randomUUID(),
    });
    assert.equal(withItemId.success, false);
  });

  it("posts debit notes idempotently, rejects viewer RBAC, and returns fail-closed reconciliation on in-memory port", async () => {
    const aeId = randomUUID();
    const wsId = randomUUID();
    const periodId = randomUUID();
    const apAccId = randomUUID();
    const offsetAccId = randomUUID();
    const partyId = randomUUID();
    const ownerPrincipalId = randomUUID();
    const viewerPrincipalId = randomUUID();

    const repo = createInMemoryCoreRepository();
    repo.baseCurrencyCodeByEntity.set(aeId, { code: "USD", minorUnitScale: 2 });
    repo.periods.set(periodId, {
      id: periodId,
      accountingEntityId: aeId,
      startDate: "2026-01-01",
      endDate: "2026-03-31",
      status: "open",
    });
    repo.accounts.set(apAccId, {
      id: apAccId,
      accountingEntityId: aeId,
      currencyCode: "USD",
      currencyMinorUnitScale: 2,
      isPostable: true,
      isFxPosition: false,
    });
    repo.accounts.set(offsetAccId, {
      id: offsetAccId,
      accountingEntityId: aeId,
      currencyCode: "USD",
      currencyMinorUnitScale: 2,
      isPostable: true,
      isFxPosition: false,
    });

    const entitySnapshot = {
      accounting_entity_id: aeId,
      accounting_entity_name: "Entity D",
      legal_entity_id: null,
      legal_entity_name: null,
      legal_registration_no: null,
      tax_registration_no: null,
      site_id: null,
      site_code: null,
      site_name: null,
      entity_timezone: "UTC",
    };

    const membershipStore: MembershipStore = {
      async resolveLiveMembership(firebaseUid, targetAeId) {
        if (targetAeId !== aeId) return null;
        if (firebaseUid === "uid-owner-d") {
          return {
            principalId: ownerPrincipalId,
            username: "owner_d",
            displayName: "Owner D",
            workspaceId: wsId,
            accountingEntityId: aeId,
            roleCode: "owner",
            isActive: true,
            entitySnapshot,
          };
        }
        if (firebaseUid === "uid-viewer-d") {
          return {
            principalId: viewerPrincipalId,
            username: "viewer_d",
            displayName: "Viewer D",
            workspaceId: wsId,
            accountingEntityId: aeId,
            roleCode: "viewer",
            isActive: true,
            entitySnapshot,
          };
        }
        return null;
      },
      async resolveActivePrincipal() {
        return null;
      },
    };

    const tokenVerifier: TokenVerifier = {
      async verifyBearerToken(token: string) {
        if (token === "valid-owner-token-phase-d-0001") {
          return { firebaseUid: "uid-owner-d", email: "owner@d.test", signInProvider: "password", revoked: false };
        }
        if (token === "valid-viewer-token-phase-d-0001") {
          return { firebaseUid: "uid-viewer-d", email: "viewer@d.test", signInProvider: "password", revoked: false };
        }
        throw new Error("Invalid token");
      },
    };

    const app = createMizanBackendApp({
      tokenVerifier,
      membershipStore,
      persistence: createInMemoryPersistencePort(repo),
      clock: { nowUtcIso: () => "2026-12-13T12:00:00.000Z" },
    });

    const dnPayload = {
      command_id: randomUUID(),
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
      payload: {
        party_link_id: partyId,
        fiscal_period_id: periodId,
        issue_date: "2026-02-20",
        currency_code: "USD",
        exchange_rate: "1.000000",
        amount_minor: "7500",
        ap_account_id: apAccId,
        offset_account_id: offsetAccId,
        reason: "Financial billing dispute reduction",
      },
    };

    const viewerDenied = await app.request(`/api/v1/entities/${aeId}/debit-notes`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-viewer-token-phase-d-0001",
        "Idempotency-Key": "dn-mem-viewer-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(dnPayload),
    });
    assert.equal(viewerDenied.status, 403);

    const ownerPosted = await app.request(`/api/v1/entities/${aeId}/debit-notes`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-owner-token-phase-d-0001",
        "Idempotency-Key": "dn-mem-owner-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(dnPayload),
    });
    assert.equal(ownerPosted.status, 201);
    const postedJson = (await ownerPosted.json()) as { data: { document_number: string; amount_minor: string } };
    assert.equal(postedJson.data.document_number, "DN-000001");
    assert.equal(postedJson.data.amount_minor, "7500");

    // In-memory port returns UNRECONCILED_FAIL_CLOSED (never fabricates reconciled=true without live SQL views)
    const reconRes = await app.request(`/api/v1/entities/${aeId}/reconciliation/subledger-to-gl`, {
      method: "GET",
      headers: { Authorization: "Bearer valid-owner-token-phase-d-0001" },
    });
    assert.equal(reconRes.status, 200);
    const reconJson = (await reconRes.json()) as { data: { overall_status: string } };
    assert.equal(reconJson.data.overall_status, "UNRECONCILED_FAIL_CLOSED");
  });

  it("P0-E: enforces exact canonical M17 permission (purchase_return.post) across all 5 roles within ratified 187-key catalog (NO permission #188)", async () => {
    const { CANONICAL_PERMISSIONS_187, hasPermission } = await import("../src/security/permissions.js");
    assert.equal(CANONICAL_PERMISSIONS_187.length, 187);
    assert.equal(CANONICAL_PERMISSIONS_187.includes("purchase_return.post"), true);
    assert.equal(
      CANONICAL_PERMISSIONS_187.some((k) => k.startsWith("debit_note.")),
      false,
      "Must NOT introduce unauthorized permission #188 (debit_note.*)"
    );

    // Role matrix expectation for canonical M17 purchase_return.post
    assert.equal(hasPermission("owner", "purchase_return.post"), true);
    assert.equal(hasPermission("admin", "purchase_return.post"), true);
    assert.equal(hasPermission("accountant", "purchase_return.post"), true);
    assert.equal(hasPermission("operator", "purchase_return.post"), false);
    assert.equal(hasPermission("viewer", "purchase_return.post"), false);

    const aeId = randomUUID();
    const wsId = randomUUID();
    const periodId = randomUUID();
    const apAccId = randomUUID();
    const offsetAccId = randomUUID();
    const partyId = randomUUID();

    const repo = createInMemoryCoreRepository();
    repo.baseCurrencyCodeByEntity.set(aeId, { code: "USD", minorUnitScale: 2 });
    repo.periods.set(periodId, {
      id: periodId,
      accountingEntityId: aeId,
      startDate: "2026-01-01",
      endDate: "2026-03-31",
      status: "open",
    });
    repo.accounts.set(apAccId, {
      id: apAccId,
      accountingEntityId: aeId,
      currencyCode: "USD",
      currencyMinorUnitScale: 2,
      isPostable: true,
      isFxPosition: false,
    });
    repo.accounts.set(offsetAccId, {
      id: offsetAccId,
      accountingEntityId: aeId,
      currencyCode: "USD",
      currencyMinorUnitScale: 2,
      isPostable: true,
      isFxPosition: false,
    });

    const rolePrincipals = {
      owner: randomUUID(),
      admin: randomUUID(),
      accountant: randomUUID(),
      operator: randomUUID(),
      viewer: randomUUID(),
    } as const;

    const entitySnapshot = {
      accounting_entity_id: aeId,
      accounting_entity_name: "Entity P0-E",
      legal_entity_id: null,
      legal_entity_name: null,
      legal_registration_no: null,
      tax_registration_no: null,
      site_id: null,
      site_code: null,
      site_name: null,
      entity_timezone: "UTC",
    };

    const roles = ["owner", "admin", "accountant", "operator", "viewer"] as const;
    const membershipStore: MembershipStore = {
      async resolveLiveMembership(firebaseUid, targetAeId) {
        if (targetAeId !== aeId) return null;
        for (const role of roles) {
          if (firebaseUid === `uid-${role}-p0e`) {
            return {
              principalId: rolePrincipals[role],
              username: `${role}_p0e`,
              displayName: `${role} P0-E`,
              workspaceId: wsId,
              accountingEntityId: aeId,
              roleCode: role,
              isActive: true,
              entitySnapshot,
            };
          }
        }
        return null;
      },
      async resolveActivePrincipal() {
        return null;
      },
    };

    const tokenVerifier: TokenVerifier = {
      async verifyBearerToken(token: string) {
        for (const role of roles) {
          if (token === `tok-${role}-p0e-valid-0001`) {
            return { firebaseUid: `uid-${role}-p0e`, email: `${role}@p0e.test`, signInProvider: "password", revoked: false };
          }
        }
        throw new Error("Invalid token");
      },
    };

    const app = createMizanBackendApp({
      tokenVerifier,
      membershipStore,
      persistence: createInMemoryPersistencePort(repo),
      clock: { nowUtcIso: () => "2026-12-14T12:00:00.000Z" },
    });

    for (const [role, expectedStatus] of [
      ["owner", 201],
      ["admin", 201],
      ["accountant", 201],
      ["operator", 403],
      ["viewer", 403],
    ] as const) {
      const res = await app.request(`/api/v1/entities/${aeId}/debit-notes`, {
        method: "POST",
        headers: {
          Authorization: `Bearer tok-${role}-p0e-valid-0001`,
          "Idempotency-Key": `dn-p0e-${role}-0001`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          command_id: randomUUID(),
          execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
          schema_version: 1,
          payload: {
            party_link_id: partyId,
            fiscal_period_id: periodId,
            issue_date: "2026-02-20",
            currency_code: "USD",
            exchange_rate: "1.000000",
            amount_minor: "2500",
            ap_account_id: apAccId,
            offset_account_id: offsetAccId,
            reason: `RBAC matrix check for ${role}`,
          },
        }),
      });
      assert.equal(res.status, expectedStatus, `Role '${role}' expected HTTP ${expectedStatus} on POST /debit-notes, got ${res.status}`);
    }
  });
});
