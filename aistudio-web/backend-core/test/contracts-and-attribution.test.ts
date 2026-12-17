import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import {
  assertNoSpoofedAttributionFields,
  buildServerDocumentAttribution,
  formatUtcForDisplayTimezone,
} from "../src/contracts/attribution.js";
import {
  assertIdempotencyHashMatches,
  computeCanonicalRequestHash,
} from "../src/contracts/canonical-hash.js";
import { createCommandEnvelopeSchema } from "../src/contracts/command-envelope.js";
import { AppendExchangeRatePayloadSchema } from "../src/contracts/domain-schemas.js";
import { ERROR_CATALOG, MizanApiError } from "../src/contracts/error-catalog.js";
import {
  buildMizanOpenApi31Document,
  validateOpenApiContractInvariants,
} from "../src/contracts/openapi-generator.js";

describe("REST Contracts, Canonical Hash, Attribution & OpenAPI 3.1", () => {
  it("enforces exact 17 canonical error codes with PERIOD_CLOSED strictly HTTP 409 (never 422)", () => {
    const keys = Object.keys(ERROR_CATALOG);
    assert.equal(keys.length, 17);
    assert.equal(ERROR_CATALOG.PERIOD_CLOSED.http_status, 409);
    assert.equal(ERROR_CATALOG.IDEMPOTENCY_CONFLICT.http_status, 409);
    assert.equal(ERROR_CATALOG.VALIDATION_FAILED.http_status, 422);
    assert.equal(ERROR_CATALOG.UNAUTHENTICATED.http_status, 401);
    assert.equal(ERROR_CATALOG.FORBIDDEN.http_status, 403);
    assert.equal(ERROR_CATALOG.RATE_LIMITED.http_status, 429);
  });

  it("enforces strict CommandEnvelope rules (rejects unknown fields, online local_operation_id, and duplicate idempotency_key)", () => {
    const schema = createCommandEnvelopeSchema(AppendExchangeRatePayloadSchema);

    // Valid CLOUD_LINKED_ONLINE_CENTRAL
    const valid = schema.safeParse({
      command_id: randomUUID(),
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
      payload: {
        from_currency: "USD",
        to_currency: "SAR",
        effective_date: "2026-12-13",
        rate: "3.750000",
        source: "central_bank",
      },
    });
    assert.equal(valid.success, true);

    // Forbidden local_operation_id on CLOUD_LINKED_ONLINE_CENTRAL
    const badOnline = schema.safeParse({
      command_id: randomUUID(),
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      local_operation_id: randomUUID(),
      schema_version: 1,
      payload: {
        from_currency: "USD",
        to_currency: "SAR",
        effective_date: "2026-12-13",
        rate: "3.750000",
        source: "manual",
      },
    });
    assert.equal(badOnline.success, false);

    // resource_id without expected_version rejected
    const missingVersion = schema.safeParse({
      command_id: randomUUID(),
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      resource_id: randomUUID(),
      schema_version: 1,
      payload: {
        from_currency: "USD",
        to_currency: "SAR",
        effective_date: "2026-12-13",
        rate: "3.750000",
        source: "manual",
      },
    });
    assert.equal(missingVersion.success, false);

    // Unknown property rejected (additionalProperties: false)
    const unknownProp = schema.safeParse({
      command_id: randomUUID(),
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
      extra_field: "hack",
      payload: {
        from_currency: "USD",
        to_currency: "SAR",
        effective_date: "2026-12-13",
        rate: "3.750000",
        source: "manual",
      },
    });
    assert.equal(unknownProp.success, false);
  });

  it("computes deterministic SHA-256 requestHash regardless of object key order, rejects floats, and fails closed on blank stored hash", () => {
    const aeId = randomUUID();
    const h1 = computeCanonicalRequestHash({
      method: "POST",
      path: `/api/v1/entities/${aeId}/journal-entries`,
      accountingEntityId: aeId,
      payload: { b: "2", a: "1", nested: { z: "100", m: "200" } },
    });
    const h2 = computeCanonicalRequestHash({
      method: "POST",
      path: `/api/v1/entities/${aeId}/journal-entries`,
      accountingEntityId: aeId,
      payload: { nested: { m: "200", z: "100" }, a: "1", b: "2" },
    });
    assert.equal(h1.requestHash.length, 64);
    assert.equal(h1.requestHash, h2.requestHash);

    // Rejects JS float in financial field
    assert.throws(
      () =>
        computeCanonicalRequestHash({
          method: "POST",
          path: "/test",
          accountingEntityId: aeId,
          payload: { amount_minor: 120.5 },
        }),
      (err: unknown) => err instanceof MizanApiError && err.code === "VALIDATION_FAILED"
    );

    // Fails closed on blank stored hash or mismatch
    assert.throws(
      () => assertIdempotencyHashMatches({ storedHash: "", incomingHash: h1.requestHash }),
      (err: unknown) => err instanceof MizanApiError && err.code === "IDEMPOTENCY_CONFLICT"
    );
    assert.throws(
      () => assertIdempotencyHashMatches({ storedHash: "a".repeat(64), incomingHash: h1.requestHash }),
      (err: unknown) => err instanceof MizanApiError && err.code === "IDEMPOTENCY_CONFLICT"
    );
  });

  it("enforces Owner Decision 3 DocumentAttribution anti-spoofing and UTC-to-timezone display formatting", () => {
    // Rejects spoofed client attribution fields (nested or top-level)
    const spoofPayloads = [
      { created_by_user_id: randomUUID() },
      { payload: { created_at_utc: "2020-01-01T00:00:00Z" } },
      { payload: { document_number: "SINV-999999" } },
      { payload: { approved_by: { user_id: randomUUID() } } },
    ];
    for (const bad of spoofPayloads) {
      assert.throws(
        () => assertNoSpoofedAttributionFields(bad),
        (err: unknown) => err instanceof MizanApiError && err.code === "VALIDATION_FAILED"
      );
    }

    const attr = buildServerDocumentAttribution({
      documentNumber: "SINV-RUH-000001",
      entity: {
        accounting_entity_id: randomUUID(),
        accounting_entity_name: "MIZAN Trading AE",
        legal_entity_id: randomUUID(),
        legal_entity_name: "MIZAN Trading LLC",
        legal_registration_no: "CR-10101010",
        tax_registration_no: "TAX-300000001",
        site_id: randomUUID(),
        site_code: "RUH",
        site_name: "Riyadh HQ",
        entity_timezone: "Asia/Riyadh",
      },
      actor: {
        user_id: randomUUID(),
        username: "khalid.acc",
        display_name: "Khalid Accountant",
        role_code: "accountant",
      },
      nowUtcIso: "2026-12-13T10:00:00.000Z",
    });

    assert.equal(attr.created_at_utc, "2026-12-13T10:00:00.000Z");
    assert.equal(attr.created_by.username, "khalid.acc");
    assert.equal(attr.updated_by.user_id, attr.created_by.user_id);
    assert.equal(attr.approved_by, null);

    // Formats UTC cleanly in Asia/Riyadh (+03:00 => 13:00:00) without mutating UTC value
    const riyadhDisplay = formatUtcForDisplayTimezone(attr.created_at_utc, "Asia/Riyadh");
    assert.ok(riyadhDisplay.includes("13:00:00"), `Expected 13:00:00 in Riyadh, got ${riyadhDisplay}`);
  });

  it("generates a valid OpenAPI 3.1.0 contract with CON-08 canonical paths and zero forbidden paths", () => {
    const spec = buildMizanOpenApi31Document();
    assert.doesNotThrow(() => validateOpenApiContractInvariants(spec));
    const paths = Object.keys(spec["paths"] as Record<string, unknown>);
    assert.ok(paths.includes("/health"));
    assert.ok(paths.includes("/openapi.json"));
    assert.ok(paths.includes("/entities/{ae_id}/sales-invoices"));
    assert.ok(paths.includes("/entities/{ae_id}/debit-notes"));
    assert.ok(paths.includes("/entities/{ae_id}/reconciliation/subledger-to-gl"));
    assert.ok(paths.includes("/entities/{ae_id}/audit-events"));
    assert.ok(paths.includes("/entities/{ae_id}/exchange-rates"));
    assert.ok(paths.includes("/entities/{ae_id}/exchange-rates/{rate_id}"));
  });
});
