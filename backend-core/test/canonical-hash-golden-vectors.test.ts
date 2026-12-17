import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  computeCanonicalRequestHash,
  REQUEST_HASH_VERSION,
  serializeCanonicalJson,
  verifyOptionalClientRequestHash,
} from "../src/contracts/canonical-hash.js";
import {
  createInMemoryCoreRepository,
  createInMemoryPersistencePort,
} from "../src/db/persistence-port.js";
import { createMizanBackendApp } from "../src/http/app.js";
import type { MembershipStore, TokenVerifier } from "../src/security/trusted-context.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const goldenPath = resolve(__dirname, "fixtures/canonical-request-hash-golden-vectors.json");

interface GoldenVector {
  readonly id: string;
  readonly description: string;
  readonly method: string;
  readonly path: string;
  readonly accounting_entity_id: string;
  readonly expected_version: number | null;
  readonly payload: unknown;
  readonly expected_canonical_json: string;
  readonly expected_sha256: string;
}

describe("P1 Canonical requestHash v1 — Shared Golden Vectors, CORS & Server Verification", () => {
  const fixture = JSON.parse(readFileSync(goldenPath, "utf8")) as {
    readonly version: number;
    readonly vectors: readonly GoldenVector[];
  };

  it("matches all 6 shared cross-client Golden Vectors bit-for-bit", () => {
    assert.equal(fixture.version, 1);
    assert.equal(fixture.vectors.length, 6);

    const hashesById = new Map<string, string>();
    for (const v of fixture.vectors) {
      const canonicalJson = serializeCanonicalJson({
        v: REQUEST_HASH_VERSION,
        method: v.method.toUpperCase(),
        path: v.path,
        accounting_entity_id: v.accounting_entity_id,
        expected_version: v.expected_version ?? null,
        payload: v.payload,
      });
      const computed = computeCanonicalRequestHash({
        method: v.method,
        path: v.path,
        accountingEntityId: v.accounting_entity_id,
        payload: v.payload,
        ...(v.expected_version !== null ? { expectedVersion: v.expected_version } : {}),
      });
      assert.equal(canonicalJson, v.expected_canonical_json, `Canonical JSON mismatch on ${v.id}`);
      assert.equal(computed.requestHash, v.expected_sha256, `SHA-256 mismatch on ${v.id}`);
      hashesById.set(v.id, computed.requestHash);
    }

    // Array order MUST produce distinct hashes
    assert.notEqual(hashesById.get("V03_array_order_ab"), hashesById.get("V04_array_order_ba_differs"));
    // Cross-entity MUST produce distinct hashes
    assert.notEqual(hashesById.get("V02_unicode_nfc_arabic_and_latin"), hashesById.get("V06_different_entity_same_payload"));

    // Key-order permutation invariance on V01
    const v1 = fixture.vectors[0]!;
    const v1Payload = v1.payload as Record<string, unknown>;
    const reorderedPayload = {
      party_id: v1Payload["party_id"],
      lines: v1Payload["lines"],
      issue_date: v1Payload["issue_date"],
      fiscal_period_id: v1Payload["fiscal_period_id"],
      exchange_rate: v1Payload["exchange_rate"],
      due_date: v1Payload["due_date"],
      currency_code: v1Payload["currency_code"],
    };
    const reordered = computeCanonicalRequestHash({
      method: v1.method,
      path: v1.path,
      accountingEntityId: v1.accounting_entity_id,
      payload: reorderedPayload,
    });
    assert.equal(reordered.requestHash, v1.expected_sha256);

    // Unicode NFD vs NFC equivalence on V02
    const v2 = fixture.vectors[1]!;
    const v2NfcPayload = {
      notes: "R\u00e9sum\u00e9",
      display_name: "Caf\u00e9 \u0622\u0644\u0629 \u0627\u0644\u0645\u064a\u0632\u0627\u0646",
      code: "CUST-001",
    };
    const nfcComputed = computeCanonicalRequestHash({
      method: v2.method,
      path: v2.path,
      accountingEntityId: v2.accounting_entity_id,
      payload: v2NfcPayload,
    });
    assert.equal(nfcComputed.requestHash, v2.expected_sha256);
  });

  it("rejects floating-point numbers on monetary/FX fields fail-closed", () => {
    assert.throws(
      () =>
        computeCanonicalRequestHash({
          method: "POST",
          path: "/api/v1/entities/11111111-1111-4111-8111-111111111111/cash-receipts",
          accountingEntityId: "11111111-1111-4111-8111-111111111111",
          payload: { amount_minor: 100.5 },
        }),
      /Floating-point or JS Number value is prohibited/
    );
  });

  it("enforces X-Request-Hash verification and CORS allowlist header", async () => {
    const aeId = "11111111-1111-4111-8111-111111111111";
    const periodId = "33333333-3333-4333-8333-333333333333";
    const repo = createInMemoryCoreRepository();
    repo.baseCurrencyCodeByEntity.set(aeId, { code: "SAR", minorUnitScale: 2 });
    repo.periods.set(periodId, {
      id: periodId,
      accountingEntityId: aeId,
      status: "open",
      startDate: "2026-01-01",
      endDate: "2026-12-31",
    });

    const tokenVerifier: TokenVerifier = {
      async verifyBearerToken(token) {
        if (token !== "valid-owner-tok") throw new Error("bad token");
        return { firebaseUid: "uid-1", email: "owner@mizan.test", signInProvider: "password" };
      },
    };
    const membershipStore: MembershipStore = {
      async resolveActivePrincipal() {
        return { principalId: randomUUID(), username: "owner", displayName: "Owner", isActive: true };
      },
      async resolveLiveMembership() {
        return {
          principalId: randomUUID(),
          username: "owner",
          displayName: "Owner",
          workspaceId: randomUUID(),
          accountingEntityId: aeId,
          roleCode: "owner",
          isActive: true,
          entitySnapshot: {
            accounting_entity_id: aeId,
            accounting_entity_name: "Test Entity",
            legal_entity_id: null,
            legal_entity_name: null,
            legal_registration_no: null,
            tax_registration_no: null,
            site_id: null,
            site_code: null,
            site_name: null,
            entity_timezone: "UTC",
          },
        };
      },
    };

    const app = createMizanBackendApp({
      tokenVerifier,
      membershipStore,
      persistence: createInMemoryPersistencePort(repo),
      allowedOrigins: ["https://erp.mizan.example"],
    });

    // CORS preflight MUST include X-Request-Hash
    const corsRes = await app.request(`/api/v1/entities/${aeId}/sales-invoices`, {
      method: "OPTIONS",
      headers: { Origin: "https://erp.mizan.example" },
    });
    assert.equal(corsRes.status, 204);
    const allowHeaders = corsRes.headers.get("Access-Control-Allow-Headers") ?? "";
    assert.ok(allowHeaders.includes("X-Request-Hash"), `Expected X-Request-Hash in CORS headers, got: ${allowHeaders}`);

    // Direct helper verification
    assert.throws(
      () => verifyOptionalClientRequestHash("a".repeat(64), "b".repeat(64)),
      /does not match server-computed canonical request hash/
    );

    const payload = {
      party_id: "44444444-4444-4444-8444-444444444444",
      fiscal_period_id: periodId,
      issue_date: "2026-03-01",
      due_date: "2026-03-31",
      currency_code: "SAR",
      exchange_rate: "1.000000",
      lines: [
        {
          description: "Solar Inverter 5kW",
          quantity_scaled: "250",
          unit_scale: 2,
          unit_price_minor: "120000",
          tax_rate_bps: 1500,
        },
      ],
    };

    // Wrong X-Request-Hash -> 422 VALIDATION_FAILED
    const badHashRes = await app.request(`/api/v1/entities/${aeId}/sales-invoices`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-owner-tok",
        "Content-Type": "application/json",
        "Idempotency-Key": "hash-check-0001",
        "X-Request-Hash": "0".repeat(64),
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
        schema_version: 1,
        payload,
      }),
    });
    assert.equal(badHashRes.status, 422);

    // Exact golden hash from vec_01 -> 201 Created (draft)
    const v1Hash = fixture.vectors[0]!.expected_sha256;
    const goodHashRes = await app.request(`/api/v1/entities/${aeId}/sales-invoices`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-owner-tok",
        "Content-Type": "application/json",
        "Idempotency-Key": "hash-check-0002",
        "X-Request-Hash": v1Hash,
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
        schema_version: 1,
        payload,
      }),
    });
    assert.equal(goodHashRes.status, 201);
    const created = (await goodHashRes.json()) as { data: { status: string } };
    assert.equal(created.data.status, "draft");
  });
});
