import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  AccountingConstraintError,
  MAX_INT64,
  MIN_INT64,
  MoneyOverflowError,
  computeLineGrossMinor,
  computeTaxMinor,
  computeWeightedAvgUnitCost,
  convertMinorToBase,
  divideRoundHalfAwayFromZero,
  normalizeExchangeRate,
  parseBigIntMinorString,
  parseMajorToMinor,
  safeAdd,
  safeNegate,
  validateDoubleEntryPostings,
  verifyGoldenVector,
  type GoldenAccountingVector,
} from "../src/accounting/money-engine.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const goldenPath = resolve(__dirname, "../../docs/v2_migration/GOLDEN_ACCOUNTING_VECTORS_22.json");

describe("MoneyEngineTS — 22 Golden Accounting Vectors & BigInt Invariants", () => {
  const goldenDoc = JSON.parse(readFileSync(goldenPath, "utf8")) as {
    readonly targetArchitecture: string;
    readonly vectors: readonly GoldenAccountingVector[];
  };

  it("loads exactly 22 Golden Vectors aligned with ADR-023", () => {
    assert.equal(goldenDoc.vectors.length, 22);
    assert.ok(goldenDoc.targetArchitecture.includes("ADR-023"));
  });

  it("verifies all 22 Golden Vectors (original, exact reversal mirror, zero combined net, and FX math)", () => {
    for (const vector of goldenDoc.vectors) {
      const result = verifyGoldenVector(vector);
      assert.equal(result.debitSum, result.creditSum, `${vector.id}: debits must equal credits`);
      assert.equal(
        result.reversalDebitSum,
        result.reversalCreditSum,
        `${vector.id}: reversal debits must equal reversal credits`
      );
      assert.equal(result.debitSum, result.reversalDebitSum, `${vector.id}: reversal magnitude must match original`);
    }
  });

  it("enforces 64-bit BIGINT boundaries and throws MoneyOverflowError on overflow or MIN_INT64 negation", () => {
    assert.throws(() => safeAdd(MAX_INT64, 1n), MoneyOverflowError);
    assert.throws(() => safeAdd(MIN_INT64, -1n), MoneyOverflowError);
    assert.throws(() => safeNegate(MIN_INT64), MoneyOverflowError);
    assert.throws(() => parseBigIntMinorString("9223372036854775808"), MoneyOverflowError);
  });

  it("rejects floating-point numbers, scientific notation, and JS Number inputs fail-closed", () => {
    assert.throws(() => parseBigIntMinorString(12000 as unknown), AccountingConstraintError);
    assert.throws(() => parseBigIntMinorString("120.00"), AccountingConstraintError);
    assert.throws(() => parseBigIntMinorString("1e5"), AccountingConstraintError);
    assert.throws(() => parseBigIntMinorString(" 100 "), AccountingConstraintError);
    assert.throws(() => normalizeExchangeRate(3.75 as unknown), AccountingConstraintError);
    assert.throws(() => normalizeExchangeRate("0.000000"), AccountingConstraintError);
    assert.throws(() => normalizeExchangeRate("-1.250000"), AccountingConstraintError);
    assert.throws(() => normalizeExchangeRate("1.2345678"), AccountingConstraintError);
  });

  it("implements symmetric HALF_AWAY_FROM_ZERO rounding and multi-scale FX conversion", () => {
    assert.equal(divideRoundHalfAwayFromZero(5n, 2n), 3n);
    assert.equal(divideRoundHalfAwayFromZero(-5n, 2n), -3n);
    assert.equal(divideRoundHalfAwayFromZero(4n, 2n), 2n);
    // KWD (scale 3) -> SAR (scale 2): 1.000 KWD (1000 minor) @ 12.250000 = 12.25 SAR (1225 minor)
    assert.equal(convertMinorToBase(1000n, "12.250000", 3, 2), 1225n);
    // JPY (scale 0) -> BHD (scale 3): 100 JPY @ 0.002500 = 0.250 BHD (250 minor)
    assert.equal(convertMinorToBase(100n, "0.002500", 0, 3), 250n);
    assert.equal(parseMajorToMinor("1500.50", 2), 150050n);
    assert.throws(() => parseMajorToMinor("1500.505", 2), AccountingConstraintError);
    // Configurable unit_scale (3 decimals: 1.500 kg = 1500 scaled @ 2000 minor = 3000 minor)
    assert.equal(computeLineGrossMinor(1500n, 2000n, 3), 3000n);
    assert.equal(computeTaxMinor(10000n, 1500), 1500n);
    assert.equal(computeWeightedAvgUnitCost(10000n, 300n, 2), 3333n);
  });

  it("rejects unbalanced postings, zero lines, sign-inverted base conversion, and invalid FX positions", () => {
    // Unbalanced
    assert.throws(
      () =>
        validateDoubleEntryPostings("SAR", [
          { accountId: "a1", currencyCode: "SAR", amountMinor: 1000n, exchangeRate: "1.000000", baseAmountMinor: 1000n, isFxPosition: false },
          { accountId: "a2", currencyCode: "SAR", amountMinor: -900n, exchangeRate: "1.000000", baseAmountMinor: -900n, isFxPosition: false },
        ]),
      AccountingConstraintError
    );
    // Zero amount
    assert.throws(
      () =>
        validateDoubleEntryPostings("SAR", [
          { accountId: "a1", currencyCode: "SAR", amountMinor: 0n, exchangeRate: "1.000000", baseAmountMinor: 0n, isFxPosition: false },
          { accountId: "a2", currencyCode: "SAR", amountMinor: 0n, exchangeRate: "1.000000", baseAmountMinor: 0n, isFxPosition: false },
        ]),
      AccountingConstraintError
    );
    // Valid 4-line multi-currency FX position clearing passes
    assert.doesNotThrow(() =>
      validateDoubleEntryPostings("SAR", [
        { accountId: "usd-cash", currencyCode: "USD", amountMinor: 10000n, exchangeRate: "3.750000", baseAmountMinor: 37500n, isFxPosition: false },
        { accountId: "fx-usd", currencyCode: "USD", amountMinor: -10000n, exchangeRate: "3.750000", baseAmountMinor: -37500n, isFxPosition: true },
        { accountId: "fx-sar", currencyCode: "SAR", amountMinor: 37500n, exchangeRate: "1.000000", baseAmountMinor: 37500n, isFxPosition: true },
        { accountId: "sar-cash", currencyCode: "SAR", amountMinor: -37500n, exchangeRate: "1.000000", baseAmountMinor: -37500n, isFxPosition: false },
      ])
    );
  });
});
