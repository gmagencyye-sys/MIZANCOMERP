import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CreatePosSessionPayloadSchema,
  CreateRentalContractPayloadSchema,
  FULL_60_MODULE_CATALOG,
  V1_1_TO_V2_0_TWENTY_SEVEN_MODULES,
} from "../src/contracts/v2-enterprise-schemas.js";
import { CANONICAL_PERMISSION_SET } from "../src/security/permissions.js";

describe("Phase 2-I & 2-J: Full 60-Module Enterprise Catalog (V1.0 + V1.1 + V1.2 + V2.0)", () => {
  it("covers all 60 unique module codes M01..M60 with zero gaps and zero duplicates", () => {
    assert.equal(V1_1_TO_V2_0_TWENTY_SEVEN_MODULES.length, 27);
    assert.equal(FULL_60_MODULE_CATALOG.length, 60);

    const codeSet = new Set(FULL_60_MODULE_CATALOG.map((m) => m.code));
    assert.equal(codeSet.size, 60);

    for (let i = 1; i <= 60; i++) {
      const code = `M${String(i).padStart(2, "0")}`;
      assert.ok(codeSet.has(code), `Missing canonical module code ${code}`);
    }

    const byWave = {
      "V1.0": FULL_60_MODULE_CATALOG.filter((m) => m.releaseWave === "V1.0").length,
      "V1.1": FULL_60_MODULE_CATALOG.filter((m) => m.releaseWave === "V1.1").length,
      "V1.2": FULL_60_MODULE_CATALOG.filter((m) => m.releaseWave === "V1.2").length,
      "V2.0": FULL_60_MODULE_CATALOG.filter((m) => m.releaseWave === "V2.0").length,
    };
    assert.deepEqual(byWave, { "V1.0": 33, "V1.1": 8, "V1.2": 9, "V2.0": 10 });
  });

  it("maps every single module's requiredReadPermission to a valid canonical 187-permission key", () => {
    for (const mod of FULL_60_MODULE_CATALOG) {
      assert.ok(
        CANONICAL_PERMISSION_SET.has(mod.requiredReadPermission),
        `Module ${mod.code} references unknown permission '${mod.requiredReadPermission}'`
      );
    }
  });

  it("validates strict BigInt minor-unit POS session and Rental Contract Zod schemas", () => {
    const posOk = CreatePosSessionPayloadSchema.safeParse({
      cash_account_id: "11111111-1111-4111-8111-111111111111",
      session_code: "POS-HQ-001",
      currency_code: "USD",
      opening_float_minor: "50000",
    });
    assert.equal(posOk.success, true);

    const posFloatRejected = CreatePosSessionPayloadSchema.safeParse({
      cash_account_id: "11111111-1111-4111-8111-111111111111",
      session_code: "POS-HQ-002",
      currency_code: "USD",
      opening_float_minor: "500.00",
    });
    assert.equal(posFloatRejected.success, false);

    const rentalOk = CreateRentalContractPayloadSchema.safeParse({
      rental_asset_id: "11111111-1111-4111-8111-111111111111",
      party_link_id: "22222222-2222-4222-8222-222222222222",
      contract_number: "RENT-2026-001",
      start_date: "2026-01-01",
      end_date: "2026-12-31",
      currency_code: "USD",
      periodic_rent_minor: "150000",
      security_deposit_minor: "300000",
    });
    assert.equal(rentalOk.success, true);
  });
});
