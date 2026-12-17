import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import {
  createInMemoryCoreRepository,
  createMizanBackendApp,
} from "../src/http/app.js";
import {
  assertAiNeverAutoPosts,
  sanitizeForServerAi,
} from "../src/security/ai-privacy-sanitizer.js";
import { buildSafeCsv, sanitizeCsvCell } from "../src/security/csv-sanitizer.js";
import {
  CANONICAL_PERMISSIONS_187,
  hasPermission,
  projectSensitiveFields,
} from "../src/security/permissions.js";
import type {
  LiveMembershipRecord,
  MembershipStore,
  TokenVerifier,
} from "../src/security/trusted-context.js";

function createTestHarness() {
  const workspaceId = randomUUID();
  const aeAlphaId = randomUUID();
  const aeBetaId = randomUUID();
  const legalEntityId = randomUUID();
  const siteId = randomUUID();

  const ownerPrincipalId = randomUUID();
  const operatorPrincipalId = randomUUID();
  const viewerPrincipalId = randomUUID();
  const betaOwnerPrincipalId = randomUUID();

  const entityAlphaSnapshot = {
    accounting_entity_id: aeAlphaId,
    accounting_entity_name: "Alpha ERP Entity",
    legal_entity_id: legalEntityId,
    legal_entity_name: "Alpha Trading LLC",
    legal_registration_no: "CR-2026-01",
    tax_registration_no: "VAT-30001",
    site_id: siteId,
    site_code: "HQ",
    site_name: "Main Branch",
    entity_timezone: "Asia/Riyadh",
  };

  const tokenMap = new Map<
    string,
    { firebaseUid: string; email: string; signInProvider: string; revoked?: boolean }
  >([
    ["tok-owner-alpha-valid", { firebaseUid: "fb-owner-a", email: "owner@alpha.test", signInProvider: "google.com" }],
    ["tok-operator-alpha-valid", { firebaseUid: "fb-op-a", email: "op@alpha.test", signInProvider: "google.com" }],
    ["tok-viewer-alpha-valid", { firebaseUid: "fb-view-a", email: "view@alpha.test", signInProvider: "google.com" }],
    ["tok-owner-beta-valid", { firebaseUid: "fb-owner-b", email: "owner@beta.test", signInProvider: "google.com" }],
    ["tok-anonymous-attack", { firebaseUid: "fb-anon", email: "", signInProvider: "anonymous" }],
    ["tok-revoked-session", { firebaseUid: "fb-owner-a", email: "owner@alpha.test", signInProvider: "google.com", revoked: true }],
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
      username: "ahmed.owner",
      displayName: "Ahmed Owner",
      accountingEntityId: aeAlphaId,
      workspaceId,
      roleCode: "owner",
      isActive: true,
      entitySnapshot: entityAlphaSnapshot,
    },
    {
      principalId: operatorPrincipalId,
      username: "sara.operator",
      displayName: "Sara Operator",
      accountingEntityId: aeAlphaId,
      workspaceId,
      roleCode: "operator",
      isActive: true,
      entitySnapshot: entityAlphaSnapshot,
    },
    {
      principalId: viewerPrincipalId,
      username: "omar.viewer",
      displayName: "Omar Viewer",
      accountingEntityId: aeAlphaId,
      workspaceId,
      roleCode: "viewer",
      isActive: true,
      entitySnapshot: entityAlphaSnapshot,
    },
    {
      principalId: betaOwnerPrincipalId,
      username: "beta.owner",
      displayName: "Beta Owner",
      accountingEntityId: aeBetaId,
      workspaceId: randomUUID(),
      roleCode: "owner",
      isActive: true,
      entitySnapshot: {
        ...entityAlphaSnapshot,
        accounting_entity_id: aeBetaId,
        accounting_entity_name: "Beta Entity",
      },
    },
  ];

  const membershipStore: MembershipStore = {
    async resolveLiveMembership(firebaseUid: string, aeId: string) {
      const uidToPrincipal: Record<string, string> = {
        "fb-owner-a": ownerPrincipalId,
        "fb-op-a": operatorPrincipalId,
        "fb-view-a": viewerPrincipalId,
        "fb-owner-b": betaOwnerPrincipalId,
      };
      const pid = uidToPrincipal[firebaseUid];
      if (!pid) return null;
      return memberships.find((m) => m.principalId === pid && m.accountingEntityId === aeId) ?? null;
    },
  };

  const repo = createInMemoryCoreRepository();
  repo.baseCurrencyCodeByEntity.set(aeAlphaId, { code: "SAR", minorUnitScale: 2 });

  const openPeriodId = randomUUID();
  const closedPeriodId = randomUUID();
  repo.periods.set(openPeriodId, {
    id: openPeriodId,
    accountingEntityId: aeAlphaId,
    status: "open",
    startDate: "2026-01-01",
    endDate: "2026-12-31",
  });
  repo.periods.set(closedPeriodId, {
    id: closedPeriodId,
    accountingEntityId: aeAlphaId,
    status: "closed",
    startDate: "2025-01-01",
    endDate: "2025-12-31",
  });

  const cashAccId = randomUUID();
  const revAccId = randomUUID();
  repo.accounts.set(cashAccId, {
    id: cashAccId,
    accountingEntityId: aeAlphaId,
    currencyCode: "SAR",
    currencyMinorUnitScale: 2,
    isPostable: true,
    isFxPosition: false,
  });
  repo.accounts.set(revAccId, {
    id: revAccId,
    accountingEntityId: aeAlphaId,
    currencyCode: "SAR",
    currencyMinorUnitScale: 2,
    isPostable: true,
    isFxPosition: false,
  });

  const fixedClock = { nowUtcIso: () => "2026-12-13T12:34:56.000Z" };
  const app = createMizanBackendApp({
    tokenVerifier,
    membershipStore,
    repo,
    clock: fixedClock,
    allowedOrigins: ["https://mizan.example.com"],
  });

  return { app, aeAlphaId, aeBetaId, openPeriodId, closedPeriodId, cashAccId, revAccId, ownerPrincipalId, operatorPrincipalId };
}

describe("Security Guards, 187-RBAC, CSV Sanitizer, AI Privacy & Hono API Integration", () => {
  it("enforces exactly 187 canonical RBAC permissions with Deny-by-Default and sensitive field projection", () => {
    assert.equal(CANONICAL_PERMISSIONS_187.length, 187);
    assert.equal(hasPermission("owner", "journal_entry.post"), true);
    assert.equal(hasPermission("viewer", "journal_entry.post"), false);
    assert.equal(hasPermission("owner", "unknown.permission.key"), false);

    const rawInvoice = {
      id: "inv-1",
      grand_total_minor: "11500",
      total_cost_minor: "6000",
      gross_margin_minor: "4000",
    };
    const forOperator = projectSensitiveFields("operator", rawInvoice);
    assert.equal("total_cost_minor" in forOperator, false);
    assert.equal("gross_margin_minor" in forOperator, false);
    assert.equal(forOperator["grand_total_minor"], "11500");

    const forOwner = projectSensitiveFields("owner", rawInvoice);
    assert.equal(forOwner["total_cost_minor"], "6000");
    assert.equal(forOwner["gross_margin_minor"], "4000");
  });

  it("neutralizes CSV Formula Injection payloads and strips PII/secrets in AiPrivacySanitizer", () => {
    assert.equal(sanitizeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
    assert.equal(sanitizeCsvCell("+SUM(A1:A2)"), "'+SUM(A1:A2)");
    assert.equal(sanitizeCsvCell("-2+3"), "'-2+3");
    assert.equal(sanitizeCsvCell("@HYPERLINK(\"http://evil\")"), "\"'@HYPERLINK(\"\"http://evil\"\")\"");
    assert.equal(sanitizeCsvCell("   =1+1"), "'   =1+1");
    const csv = buildSafeCsv(["Name", "Formula"], [["Safe", "=1+1"]]);
    assert.ok(csv.includes("Safe,'=1+1"));

    const sanitized = sanitizeForServerAi(
      "Contact john@company.com phone +966501234567 IBAN SA0380000000608010167519 tax 300012345600003 Bearer secretToken12345"
    );
    assert.ok(!sanitized.sanitizedText.includes("john@company.com"));
    assert.ok(!sanitized.sanitizedText.includes("SA0380000000608010167519"));
    assert.ok(!sanitized.sanitizedText.includes("secretToken12345"));
    assert.ok(sanitized.redactionCount >= 4);

    assert.throws(() => assertAiNeverAutoPosts({ auto_post: true }));
  });

  it("enforces auth, anonymous/revoked rejection, tenant isolation, and AUD-04 Append-Only exchange_rates over Hono", async () => {
    const { app, aeAlphaId } = createTestHarness();
    const url = `/api/v1/entities/${aeAlphaId}/exchange-rates`;
    const body = {
      command_id: randomUUID(),
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
      payload: {
        from_currency: "USD",
        to_currency: "SAR",
        effective_date: "2026-12-13",
        rate: "3.75",
        source: "manual",
      },
    };

    // 1. Missing token -> 401
    const rUnauth = await app.request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "fx-idem-0001" },
      body: JSON.stringify(body),
    });
    assert.equal(rUnauth.status, 401);

    // 2. Anonymous token -> 401
    const rAnon = await app.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-anonymous-attack",
        "Idempotency-Key": "fx-idem-0001",
      },
      body: JSON.stringify(body),
    });
    assert.equal(rAnon.status, 401);

    // 3. Revoked token -> 401
    const rRevoked = await app.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-revoked-session",
        "Idempotency-Key": "fx-idem-0001",
      },
      body: JSON.stringify(body),
    });
    assert.equal(rRevoked.status, 401);

    // 4. Cross-tenant actor (Beta Owner accessing Alpha) -> 404 NOT_FOUND_OR_FORBIDDEN
    const rCross = await app.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-owner-beta-valid",
        "Idempotency-Key": "fx-idem-0001",
      },
      body: JSON.stringify(body),
    });
    assert.equal(rCross.status, 404);

    // 5. Unauthorized Viewer -> 403 FORBIDDEN
    const rViewer = await app.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-viewer-alpha-valid",
        "Idempotency-Key": "fx-idem-0001",
      },
      body: JSON.stringify(body),
    });
    assert.equal(rViewer.status, 403);

    // 6. Authorized Owner appends revision 1 -> 201 + Server Attribution
    const rRev1 = await app.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-owner-alpha-valid",
        "Idempotency-Key": "fx-idem-0001",
      },
      body: JSON.stringify(body),
    });
    assert.equal(rRev1.status, 201);
    const rev1Json = (await rRev1.json()) as { data: { id: string; revision: number; rate: string; supersedes_id: string | null }; attribution: { document_number: string; created_by: { username: string }; created_at_utc: string } };
    assert.equal(rev1Json.data.revision, 1);
    assert.equal(rev1Json.data.rate, "3.750000");
    assert.equal(rev1Json.data.supersedes_id, null);
    assert.equal(rev1Json.attribution.created_by.username, "ahmed.owner");
    assert.equal(rev1Json.attribution.created_at_utc, "2026-12-13T12:34:56.000Z");
    assert.ok(rev1Json.attribution.document_number.startsWith("FXR-HQ-"));

    // 7. Correction appends revision 2 linked via supersedes_id
    const rRev2 = await app.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-owner-alpha-valid",
        "Idempotency-Key": "fx-idem-0002",
      },
      body: JSON.stringify({
        ...body,
        command_id: randomUUID(),
        payload: { ...body.payload, rate: "3.755", source: "correction" },
      }),
    });
    assert.equal(rRev2.status, 201);
    const rev2Json = (await rRev2.json()) as { data: { revision: number; supersedes_id: string } };
    assert.equal(rev2Json.data.revision, 2);
    assert.equal(rev2Json.data.supersedes_id, rev1Json.data.id);

    // 8. PUT / PATCH / DELETE on exchange_rates -> 409 APPEND_ONLY_VIOLATION
    for (const method of ["PUT", "PATCH", "DELETE"] as const) {
      const rMut = await app.request(`${url}/${rev1Json.data.id}`, {
        method,
        headers: { Authorization: "Bearer tok-owner-alpha-valid" },
      });
      assert.equal(rMut.status, 409, `${method} on exchange_rates must return 409 CONFLICT`);
    }
  });

  it("enforces journal posting, replay, IDEMPOTENCY_CONFLICT, PERIOD_CLOSED (409), TD-06 draft block, double-reversal block, and attribution anti-spoofing", async () => {
    const { app, aeAlphaId, openPeriodId, closedPeriodId, cashAccId, revAccId } = createTestHarness();
    const url = `/api/v1/entities/${aeAlphaId}/journal-entries`;

    const validJeBody = {
      command_id: randomUUID(),
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
      payload: {
        fiscal_period_id: openPeriodId,
        entry_date: "2026-12-13",
        description: "Cash sale entry",
        lines: [
          { account_id: cashAccId, currency_code: "SAR", amount_minor: "10000", exchange_rate: "1.000000", memo: "Cash in" },
          { account_id: revAccId, currency_code: "SAR", amount_minor: "-10000", exchange_rate: "1.000000", memo: "Sales" },
        ],
      },
    };

    // 1. Spoofing created_by_user_id or created_at_utc -> 422 VALIDATION_FAILED
    const rSpoof = await app.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-owner-alpha-valid",
        "Idempotency-Key": "je-spoof-0001",
      },
      body: JSON.stringify({
        ...validJeBody,
        payload: { ...validJeBody.payload, created_at_utc: "2020-01-01T00:00:00Z" },
      }),
    });
    assert.equal(rSpoof.status, 422);

    // 2. TD-06: Offline local draft CANNOT auto-post to /journal-entries -> 409 CONFLICT
    const rDraftBlock = await app.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-owner-alpha-valid",
        "Idempotency-Key": "je-draft-0001",
      },
      body: JSON.stringify({ ...validJeBody, execution_mode: "CLOUD_LINKED_LOCAL_DRAFT" }),
    });
    assert.equal(rDraftBlock.status, 409);

    // 3. Closed fiscal period -> 409 PERIOD_CLOSED (NEVER 422)
    const rClosed = await app.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-owner-alpha-valid",
        "Idempotency-Key": "je-closed-0001",
      },
      body: JSON.stringify({
        ...validJeBody,
        payload: { ...validJeBody.payload, fiscal_period_id: closedPeriodId, entry_date: "2025-06-01" },
      }),
    });
    assert.equal(rClosed.status, 409);
    const closedErr = (await rClosed.json()) as { error: { code: string } };
    assert.equal(closedErr.error.code, "PERIOD_CLOSED");

    // 4. Valid post -> 201 CLOUD_POSTED
    const rPost = await app.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-owner-alpha-valid",
        "Idempotency-Key": "je-post-0001",
      },
      body: JSON.stringify(validJeBody),
    });
    assert.equal(rPost.status, 201);
    const posted = (await rPost.json()) as { resource_id: string; operation_state: string; data: { document_number: string; replayed: boolean } };
    assert.equal(posted.operation_state, "CLOUD_POSTED");
    assert.equal(posted.data.replayed, false);

    // 5. Exact idempotent replay -> 200 replayed: true
    const rReplay = await app.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-owner-alpha-valid",
        "Idempotency-Key": "je-post-0001",
      },
      body: JSON.stringify(validJeBody),
    });
    assert.equal(rReplay.status, 200);
    const replayed = (await rReplay.json()) as { resource_id: string; data: { replayed: boolean } };
    assert.equal(replayed.resource_id, posted.resource_id);
    assert.equal(replayed.data.replayed, true);

    // 6. Same Idempotency-Key with modified payload -> 409 IDEMPOTENCY_CONFLICT
    const rConflict = await app.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-owner-alpha-valid",
        "Idempotency-Key": "je-post-0001",
      },
      body: JSON.stringify({
        ...validJeBody,
        payload: { ...validJeBody.payload, description: "Tampered payload" },
      }),
    });
    assert.equal(rConflict.status, 409);
    const conflictErr = (await rConflict.json()) as { error: { code: string } };
    assert.equal(conflictErr.error.code, "IDEMPOTENCY_CONFLICT");

    // 7. Reversal succeeds once, second reversal rejected 409
    const revUrl = `/api/v1/entities/${aeAlphaId}/journal-entries/${posted.resource_id}/reverse`;
    const rRev1 = await app.request(revUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-owner-alpha-valid",
        "Idempotency-Key": "je-rev-0001",
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
        schema_version: 1,
        payload: { fiscal_period_id: openPeriodId, reversal_date: "2026-12-13", reason: "Customer cancelled" },
      }),
    });
    assert.equal(rRev1.status, 201);

    const rRev2 = await app.request(revUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-owner-alpha-valid",
        "Idempotency-Key": "je-rev-0002",
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
        schema_version: 1,
        payload: { fiscal_period_id: openPeriodId, reversal_date: "2026-12-13", reason: "Second reversal attempt" },
      }),
    });
    assert.equal(rRev2.status, 409);

    // 8. Operator creates sales invoice -> cost & margin projected (hidden) + mandatory server attribution present
    const invUrl = `/api/v1/entities/${aeAlphaId}/sales-invoices`;
    const rInv = await app.request(invUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-operator-alpha-valid",
        "Idempotency-Key": "sinv-0001",
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
        schema_version: 1,
        payload: {
          party_id: randomUUID(),
          fiscal_period_id: openPeriodId,
          issue_date: "2026-12-13",
          due_date: "2026-12-20",
          currency_code: "SAR",
          exchange_rate: "1.000000",
          lines: [
            {
              description: "Consulting Package",
              quantity_scaled: "200",
              unit_scale: 2,
              unit_price_minor: "5000",
              unit_cost_minor: "3000",
              tax_rate_bps: 1500,
            },
          ],
        },
      }),
    });
    assert.equal(rInv.status, 201);
    const invJson = (await rInv.json()) as {
      data: Record<string, unknown>;
      attribution: { document_number: string; created_by: { username: string; role_code: string }; entity: { accounting_entity_name: string; site_code: string } };
    };
    assert.equal(invJson.data["subtotal_minor"], "10000");
    assert.equal(invJson.data["tax_total_minor"], "1500");
    assert.equal(invJson.data["grand_total_minor"], "11500");
    assert.equal("total_cost_minor" in invJson.data, false, "Operator must NOT see cost");
    assert.equal("gross_margin_minor" in invJson.data, false, "Operator must NOT see margin");
    assert.equal(invJson.attribution.created_by.username, "sara.operator");
    assert.equal(invJson.attribution.created_by.role_code, "operator");
    assert.equal(invJson.attribution.entity.accounting_entity_name, "Alpha ERP Entity");
    assert.equal(invJson.attribution.entity.site_code, "HQ");
  });

  it("SEC-04: enforces RBAC, field projection, and per-actor isolation on idempotency replay (GET /idempotency/:key and command POST)", async () => {
    const { app, aeAlphaId, openPeriodId, cashAccId, revAccId } = createTestHarness();

    const jeIdemKey = "sec04-je-owner-01";
    const jeBody = {
      command_id: randomUUID(),
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
      payload: {
        fiscal_period_id: openPeriodId,
        entry_date: "2026-12-13",
        description: "Owner JE for SEC-04",
        lines: [
          { account_id: cashAccId, currency_code: "SAR", amount_minor: "5000", exchange_rate: "1.000000", memo: "Dr" },
          { account_id: revAccId, currency_code: "SAR", amount_minor: "-5000", exchange_rate: "1.000000", memo: "Cr" },
        ],
      },
    };

    const rCreateJe = await app.request(`/api/v1/entities/${aeAlphaId}/journal-entries`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok-owner-alpha-valid", "Idempotency-Key": jeIdemKey },
      body: JSON.stringify(jeBody),
    });
    assert.equal(rCreateJe.status, 201);

    // Same actor can query GET /idempotency/:key -> 200
    const rOwnerGet = await app.request(`/api/v1/entities/${aeAlphaId}/idempotency/${jeIdemKey}`, {
      method: "GET",
      headers: { Authorization: "Bearer tok-owner-alpha-valid" },
    });
    assert.equal(rOwnerGet.status, 200);

    // Different actor in the SAME entity (operator) attempting GET /idempotency/:key -> 403 FORBIDDEN
    const rOpGet = await app.request(`/api/v1/entities/${aeAlphaId}/idempotency/${jeIdemKey}`, {
      method: "GET",
      headers: { Authorization: "Bearer tok-operator-alpha-valid" },
    });
    assert.equal(rOpGet.status, 403);

    // Different actor in the SAME entity (operator) attempting POST with owner's Idempotency-Key -> 403 FORBIDDEN
    const rOpPost = await app.request(`/api/v1/entities/${aeAlphaId}/journal-entries`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok-operator-alpha-valid", "Idempotency-Key": jeIdemKey },
      body: JSON.stringify(jeBody),
    });
    assert.equal(rOpPost.status, 403);

    // Operator creates a sales invoice -> Operator recovers own key with projected fields (no cost/margin), Owner cannot read Operator's key (403)
    const invIdemKey = "sec04-sinv-op-01";
    const invBody = {
      command_id: randomUUID(),
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
      payload: {
        party_id: randomUUID(),
        fiscal_period_id: openPeriodId,
        issue_date: "2026-12-13",
        due_date: "2026-12-20",
        currency_code: "SAR",
        exchange_rate: "1.000000",
        lines: [
          {
            description: "Operator Package",
            quantity_scaled: "100",
            unit_scale: 2,
            unit_price_minor: "5000",
            unit_cost_minor: "3000",
            tax_rate_bps: 1500,
          },
        ],
      },
    };
    const rOpInv = await app.request(`/api/v1/entities/${aeAlphaId}/sales-invoices`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok-operator-alpha-valid", "Idempotency-Key": invIdemKey },
      body: JSON.stringify(invBody),
    });
    assert.equal(rOpInv.status, 201);

    const rOpInvGet = await app.request(`/api/v1/entities/${aeAlphaId}/idempotency/${invIdemKey}`, {
      method: "GET",
      headers: { Authorization: "Bearer tok-operator-alpha-valid" },
    });
    assert.equal(rOpInvGet.status, 200);
    const opInvJson = (await rOpInvGet.json()) as { record: { data: Record<string, unknown> } };
    assert.equal("total_cost_minor" in opInvJson.record.data, false);
    assert.equal("gross_margin_minor" in opInvJson.record.data, false);
    assert.equal(opInvJson.record.data["grand_total_minor"], "5750");

    const rOwnerCrossActorGet = await app.request(`/api/v1/entities/${aeAlphaId}/idempotency/${invIdemKey}`, {
      method: "GET",
      headers: { Authorization: "Bearer tok-owner-alpha-valid" },
    });
    assert.equal(rOwnerCrossActorGet.status, 403);
  });
});
