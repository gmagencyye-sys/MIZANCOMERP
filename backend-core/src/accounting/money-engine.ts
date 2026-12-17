/**
 * MIZAN ERP — Pure BigInt Monetary & Accounting Math Engine (MoneyEngineTS)
 *
 * Authoritative specification sources:
 * - MIZAN MASTER SPECIFICATION v1.0.1 — 05-ACCOUNTING-ENGINE.md §12.2 (Owner Ratified 2026-12-07)
 * - docs/v2_migration/GOLDEN_ACCOUNTING_VECTORS_22.json (ADR-023)
 * - Mirror parity with Android Kotlin MoneyEngine.kt
 *
 * STRICT INVARIANTS:
 * 1. ZERO floating-point (`Number` / IEEE 754 float / double) used for monetary amounts,
 *    FX rates, taxes, or scaled quantities.
 * 2. All monetary amounts are signed 64-bit BIGINT minor units (`-2^63 .. 2^63 - 1`),
 *    serialized across REST/JSON strictly as decimal integer strings.
 * 3. Exchange rates are strictly positive NUMERIC(18,6) direct quotes:
 *    `Base Major / Foreign Major` (never zero, never negative, never scientific notation).
 * 4. Rounding mode is strictly symmetric `HALF_AWAY_FROM_ZERO`.
 * 5. Double-entry postings require >= 2 non-zero lines, same-sign base conversion,
 *    per-currency sum === 0n, base sum === 0n, and strict multi-currency FX position clearing.
 */

export const MIN_INT64 = -9223372036854775808n;
export const MAX_INT64 = 9223372036854775807n;

const RATE_SCALE = 1_000_000n;
const BPS_DIVISOR = 10_000n;
const RATE_REGEX = /^\d{1,12}(\.\d{1,6})?$/;
const STRICT_INT64_REGEX = /^-?\d+$/;
const STRICT_DECIMAL_REGEX = /^-?\d+(\.\d+)?$/;

export class MoneyOverflowError extends Error {
  readonly code = "MONEY_OVERFLOW" as const;
  constructor(message: string) {
    super(message);
    this.name = "MoneyOverflowError";
  }
}

export class AccountingConstraintError extends Error {
  readonly sqlState: string;
  readonly apiCode: "VALIDATION_FAILED" | "CONFLICT" | "PERIOD_CLOSED";

  constructor(
    sqlState: string,
    message: string,
    apiCode: "VALIDATION_FAILED" | "CONFLICT" | "PERIOD_CLOSED" = "VALIDATION_FAILED"
  ) {
    super(message);
    this.name = "AccountingConstraintError";
    this.sqlState = sqlState;
    this.apiCode = apiCode;
  }
}

export interface ValidatedPostingLine {
  readonly accountId: string;
  readonly currencyCode: string;
  readonly amountMinor: bigint;
  readonly exchangeRate: string;
  readonly baseAmountMinor: bigint;
  readonly isFxPosition: boolean;
}

export interface GoldenVectorLeg {
  readonly account: string;
  readonly amountMinor: string;
}

export interface GoldenVectorFxSpec {
  readonly foreignCurrencyCode: string;
  readonly foreignMinorUnitScale: number;
  readonly baseCurrencyCode: string;
  readonly baseMinorUnitScale: number;
  readonly exchangeRateType: string;
  readonly quoteDirection: string;
  readonly foreignAmountMinor: string;
  readonly settlementRate?: string;
  readonly settlementBaseAmountMinor?: string;
  readonly historicalRate?: string;
  readonly historicalCarryingBaseAmountMinor?: string;
  readonly realizedGainBaseAmountMinor?: string;
  readonly previousRate?: string;
  readonly previousBaseAmountMinor?: string;
  readonly currentRate?: string;
  readonly currentBaseAmountMinor?: string;
  readonly revaluationDeltaBaseMinor?: string;
  readonly roundingMode: string;
}

export interface GoldenAccountingVector {
  readonly id: string;
  readonly cycle: string;
  readonly postingMapId: string;
  readonly moduleId: number | null;
  readonly currencyCode: string;
  readonly fxRate: string;
  readonly debits: readonly GoldenVectorLeg[];
  readonly credits: readonly GoldenVectorLeg[];
  readonly reversal: {
    readonly debits: readonly GoldenVectorLeg[];
    readonly credits: readonly GoldenVectorLeg[];
  };
  readonly fx?: GoldenVectorFxSpec;
}

export function assertInt64Range(value: bigint): bigint {
  if (value < MIN_INT64 || value > MAX_INT64) {
    throw new MoneyOverflowError(
      `Monetary value exceeds signed 64-bit BIGINT range (-2^63..2^63-1): ${value.toString()}`
    );
  }
  return value;
}

/**
 * Strictly parses a decimal integer string (e.g. "12000", "-500") into a 64-bit BIGINT.
 * Explicitly rejects JS `number` (floating-point risk), decimal points, scientific notation,
 * leading `+`, or embedded whitespace.
 */
export function parseBigIntMinorString(raw: unknown, fieldName = "amount_minor"): bigint {
  if (typeof raw !== "string") {
    throw new AccountingConstraintError(
      "22P02",
      `${fieldName} must be a canonical integer string (JS Number/float is prohibited).`,
      "VALIDATION_FAILED"
    );
  }
  if (!STRICT_INT64_REGEX.test(raw)) {
    throw new AccountingConstraintError(
      "22P02",
      `${fieldName} contains invalid integer syntax '${raw}' (floats, scientific notation, and whitespace are rejected).`,
      "VALIDATION_FAILED"
    );
  }
  return assertInt64Range(BigInt(raw));
}

export function safeAdd(a: bigint, b: bigint): bigint {
  return assertInt64Range(a + b);
}

export function safeSubtract(a: bigint, b: bigint): bigint {
  return assertInt64Range(a - b);
}

export function safeNegate(value: bigint): bigint {
  if (value === MIN_INT64) {
    throw new MoneyOverflowError("Cannot negate signed 64-bit MIN_INT64 without overflow.");
  }
  return -value;
}

function pow10BigInt(exponent: number): bigint {
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 18) {
    throw new AccountingConstraintError(
      "22P02",
      `Unsupported decimal exponent: ${String(exponent)}`,
      "VALIDATION_FAILED"
    );
  }
  return 10n ** BigInt(exponent);
}

/**
 * Validates and normalizes a positive Direct-Quote exchange rate string into NUMERIC(18,6).
 * Direct Quote = Base Major / Foreign Major.
 */
export function normalizeExchangeRate(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AccountingConstraintError(
      "22P02",
      "Exchange rate must be a NUMERIC(18,6) string (JS Number/float is prohibited).",
      "VALIDATION_FAILED"
    );
  }
  const trimmed = raw.trim();
  if (!RATE_REGEX.test(trimmed)) {
    throw new AccountingConstraintError(
      "22P02",
      `Invalid exchange rate '${raw}'. Expected positive NUMERIC(18,6).`,
      "VALIDATION_FAILED"
    );
  }
  const [rawWhole = "0", rawFrac = ""] = trimmed.split(".");
  const whole = rawWhole.replace(/^0+/, "") || "0";
  const frac = rawFrac.padEnd(6, "0").slice(0, 6);
  const scaled = BigInt(`${whole}${frac}`);
  if (scaled <= 0n) {
    throw new AccountingConstraintError(
      "23514",
      "Exchange rate must be strictly greater than 0.",
      "VALIDATION_FAILED"
    );
  }
  return `${whole}.${frac}`;
}

/**
 * Symmetric HALF_AWAY_FROM_ZERO integer division: ROUND(numerator / denominator).
 * Matches 05-ACCOUNTING-ENGINE.md §12.2 and Kotlin MoneyEngine.divideRoundHalfAwayFromZero.
 */
export function divideRoundHalfAwayFromZero(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new AccountingConstraintError(
      "22012",
      "Denominator must be strictly positive.",
      "VALIDATION_FAILED"
    );
  }
  const isNegative = numerator < 0n;
  const absNum = isNegative ? -numerator : numerator;
  const quotient = absNum / denominator;
  const remainder = absNum % denominator;
  const roundedAbs = remainder * 2n >= denominator ? quotient + 1n : quotient;
  return isNegative ? -roundedAbs : roundedAbs;
}

/**
 * Parses a decimal string (e.g. "1500.50") into exact BIGINT minor units for a currency scale (0..6).
 */
export function parseMajorToMinor(raw: unknown, minorUnitScale: number): bigint {
  if (!Number.isInteger(minorUnitScale) || minorUnitScale < 0 || minorUnitScale > 6) {
    throw new AccountingConstraintError(
      "22P02",
      `minorUnitScale must be an integer in 0..6, got ${String(minorUnitScale)}.`,
      "VALIDATION_FAILED"
    );
  }
  if (typeof raw !== "string") {
    throw new AccountingConstraintError(
      "22P02",
      "Monetary major amount must be provided as a string.",
      "VALIDATION_FAILED"
    );
  }
  const cleaned = raw.trim();
  if (cleaned.length === 0 || !STRICT_DECIMAL_REGEX.test(cleaned)) {
    throw new AccountingConstraintError("22P02", `Invalid monetary amount '${raw}'.`, "VALIDATION_FAILED");
  }
  const isNegative = cleaned.startsWith("-");
  const unsigned = isNegative ? cleaned.slice(1) : cleaned;
  const [wholePart = "0", fracPart = ""] = unsigned.split(".");
  if (fracPart.length > minorUnitScale) {
    throw new AccountingConstraintError(
      "22P02",
      `Amount '${raw}' exceeds currency minor_unit_scale (${minorUnitScale}).`,
      "VALIDATION_FAILED"
    );
  }
  const combined = BigInt(`${wholePart}${fracPart.padEnd(minorUnitScale, "0")}`);
  return assertInt64Range(isNegative ? -combined : combined);
}

/**
 * Converts minor units of a foreign currency to minor units of the base currency using
 * Direct Quote (Base Major / Foreign Major) and scale factor 10^(baseScale - currencyScale).
 */
export function convertMinorToBase(
  amountMinor: bigint,
  exchangeRate: string,
  currencyScale: number,
  baseScale: number
): bigint {
  if (!Number.isInteger(currencyScale) || currencyScale < 0 || currencyScale > 6) {
    throw new AccountingConstraintError("22P02", `Invalid currencyScale: ${currencyScale}`);
  }
  if (!Number.isInteger(baseScale) || baseScale < 0 || baseScale > 6) {
    throw new AccountingConstraintError("22P02", `Invalid baseScale: ${baseScale}`);
  }
  assertInt64Range(amountMinor);
  const normalized = normalizeExchangeRate(exchangeRate);
  if (currencyScale === baseScale && normalized === "1.000000") {
    return amountMinor;
  }
  const rateScaled = BigInt(normalized.replace(".", ""));
  const scaleDiff = baseScale - currencyScale;
  let numerator: bigint;
  let denominator: bigint;
  if (scaleDiff >= 0) {
    numerator = amountMinor * rateScaled * pow10BigInt(scaleDiff);
    denominator = RATE_SCALE;
  } else {
    numerator = amountMinor * rateScaled;
    denominator = RATE_SCALE * pow10BigInt(-scaleDiff);
  }
  return assertInt64Range(divideRoundHalfAwayFromZero(numerator, denominator));
}

/**
 * Computes line gross minor units using configurable unit_scale (default 2 => divisor 100,
 * supporting up to 6 decimals per MIZAN_MASTER_SPEC_V2_0_UNIFIED).
 */
export function computeLineGrossMinor(
  quantityScaled: bigint,
  unitPriceMinor: bigint,
  unitScale = 2
): bigint {
  if (!Number.isInteger(unitScale) || unitScale < 0 || unitScale > 6) {
    throw new AccountingConstraintError("22P02", `unitScale must be in 0..6, got ${unitScale}`);
  }
  assertInt64Range(quantityScaled);
  assertInt64Range(unitPriceMinor);
  const scaleDivisor = pow10BigInt(unitScale);
  return assertInt64Range(divideRoundHalfAwayFromZero(quantityScaled * unitPriceMinor, scaleDivisor));
}

/**
 * Computes tax minor units = ROUND((taxableMinor * rateBps) / 10000) HALF_AWAY_FROM_ZERO.
 */
export function computeTaxMinor(taxableMinor: bigint, rateBps: number): bigint {
  if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps > 100_000) {
    throw new AccountingConstraintError("22P02", `Invalid tax rateBps: ${rateBps}`);
  }
  assertInt64Range(taxableMinor);
  if (rateBps === 0 || taxableMinor === 0n) return 0n;
  return assertInt64Range(divideRoundHalfAwayFromZero(taxableMinor * BigInt(rateBps), BPS_DIVISOR));
}

/**
 * Computes weighted average unit cost = ROUND((totalValueMinor * 10^unitScale) / totalQtyScaled).
 */
export function computeWeightedAvgUnitCost(
  totalValueMinor: bigint,
  totalQtyScaled: bigint,
  unitScale = 2
): bigint {
  assertInt64Range(totalValueMinor);
  assertInt64Range(totalQtyScaled);
  if (totalQtyScaled <= 0n) return 0n;
  const scaleMultiplier = pow10BigInt(unitScale);
  return assertInt64Range(divideRoundHalfAwayFromZero(totalValueMinor * scaleMultiplier, totalQtyScaled));
}

interface FxCurrencyStats {
  fxLines: number;
  nonFxLines: number;
  fxNetMinor: bigint;
  fxNetBase: bigint;
  totalCurrencyBaseNet: bigint;
}

/**
 * Enforces MIZAN strict double-entry balance and multi-currency FX position clearing invariants.
 */
export function validateDoubleEntryPostings(
  baseCurrencyCode: string,
  lines: readonly ValidatedPostingLine[]
): void {
  if (lines.length < 2) {
    throw new AccountingConstraintError(
      "23514",
      "Double-entry journal requires at least 2 posting lines.",
      "VALIDATION_FAILED"
    );
  }

  const currencySums = new Map<string, bigint>();
  const fxStatsByCurrency = new Map<string, FxCurrencyStats>();
  let totalBaseSum = 0n;
  let fxPositionLineCount = 0;
  let fxPositionBaseSum = 0n;
  const fxPositionCurrencies = new Set<string>();

  lines.forEach((line, index) => {
    assertInt64Range(line.amountMinor);
    assertInt64Range(line.baseAmountMinor);
    normalizeExchangeRate(line.exchangeRate);

    if (line.amountMinor === 0n || line.baseAmountMinor === 0n) {
      throw new AccountingConstraintError(
        "23514",
        `Line ${index + 1}: posting amount and base amount cannot be zero.`,
        "VALIDATION_FAILED"
      );
    }
    if (
      (line.amountMinor > 0n && line.baseAmountMinor <= 0n) ||
      (line.amountMinor < 0n && line.baseAmountMinor >= 0n)
    ) {
      throw new AccountingConstraintError(
        "23514",
        `Line ${index + 1}: converted base amount must keep the same debit/credit sign.`,
        "VALIDATION_FAILED"
      );
    }

    let stats = fxStatsByCurrency.get(line.currencyCode);
    if (!stats) {
      stats = {
        fxLines: 0,
        nonFxLines: 0,
        fxNetMinor: 0n,
        fxNetBase: 0n,
        totalCurrencyBaseNet: 0n,
      };
      fxStatsByCurrency.set(line.currencyCode, stats);
    }

    if (line.isFxPosition) {
      fxPositionLineCount += 1;
      fxPositionBaseSum = safeAdd(fxPositionBaseSum, line.baseAmountMinor);
      fxPositionCurrencies.add(line.currencyCode);
      stats.fxLines += 1;
      stats.fxNetMinor = safeAdd(stats.fxNetMinor, line.amountMinor);
      stats.fxNetBase = safeAdd(stats.fxNetBase, line.baseAmountMinor);
    } else {
      stats.nonFxLines += 1;
    }
    stats.totalCurrencyBaseNet = safeAdd(stats.totalCurrencyBaseNet, line.baseAmountMinor);

    currencySums.set(
      line.currencyCode,
      safeAdd(currencySums.get(line.currencyCode) ?? 0n, line.amountMinor)
    );
    totalBaseSum = safeAdd(totalBaseSum, line.baseAmountMinor);
  });

  for (const [currencyCode, netMinor] of currencySums.entries()) {
    if (netMinor !== 0n) {
      throw new AccountingConstraintError(
        "23514",
        `Unbalanced entry in ${currencyCode}: net difference = ${netMinor.toString()} minor units (must be 0).`,
        "VALIDATION_FAILED"
      );
    }
  }

  if (totalBaseSum !== 0n) {
    throw new AccountingConstraintError(
      "23514",
      `Unbalanced entry in base currency ${baseCurrencyCode}: net difference = ${totalBaseSum.toString()} minor units.`,
      "VALIDATION_FAILED"
    );
  }

  if (fxPositionLineCount > 0) {
    if (fxPositionCurrencies.size < 2) {
      throw new AccountingConstraintError(
        "23514",
        "FX position accounts require at least 2 distinct currencies.",
        "VALIDATION_FAILED"
      );
    }
    for (const [currencyCode, stats] of fxStatsByCurrency.entries()) {
      if (stats.fxLines > 0) {
        if (
          stats.nonFxLines === 0 ||
          stats.fxNetMinor === 0n ||
          stats.fxNetBase === 0n ||
          stats.totalCurrencyBaseNet !== 0n
        ) {
          throw new AccountingConstraintError(
            "23514",
            `FX position clearing rule violated for ${currencyCode}: non-FX counterparty and exact base offset required.`,
            "VALIDATION_FAILED"
          );
        }
      }
    }
    if (fxPositionBaseSum !== 0n) {
      throw new AccountingConstraintError(
        "23514",
        `FX position accounts do not clear to zero in base currency (${baseCurrencyCode}).`,
        "VALIDATION_FAILED"
      );
    }
  }
}

/**
 * Produces an exact sign-inverted mirror of original posting lines preserving historical rates.
 */
export function buildExactReversalLines(
  originalLines: readonly ValidatedPostingLine[]
): ValidatedPostingLine[] {
  return originalLines.map((line) => ({
    ...line,
    amountMinor: safeNegate(line.amountMinor),
    baseAmountMinor: safeNegate(line.baseAmountMinor),
  }));
}

/**
 * Verifies a Golden Accounting Vector from GOLDEN_ACCOUNTING_VECTORS_22.json:
 * - Original debits === credits (BigInt)
 * - Reversal debits === credits (BigInt) and exact mirror of original legs
 * - Net combined sum (original + reversal) === 0n per account
 * - Optional FX realized / unrealized conversion math matches HALF_AWAY_FROM_ZERO exactly
 */
export function verifyGoldenVector(vector: GoldenAccountingVector): {
  readonly id: string;
  readonly debitSum: bigint;
  readonly creditSum: bigint;
  readonly reversalDebitSum: bigint;
  readonly reversalCreditSum: bigint;
} {
  const normalizedFx = normalizeExchangeRate(vector.fxRate);

  const originalLines: ValidatedPostingLine[] = [
    ...vector.debits.map((leg) => {
      const amt = parseBigIntMinorString(leg.amountMinor, `${vector.id}.debit.${leg.account}`);
      if (amt <= 0n) {
        throw new AccountingConstraintError("23514", `${vector.id}: debit leg must be > 0`);
      }
      return {
        accountId: leg.account,
        currencyCode: vector.currencyCode,
        amountMinor: amt,
        exchangeRate: normalizedFx,
        baseAmountMinor: amt,
        isFxPosition: false,
      };
    }),
    ...vector.credits.map((leg) => {
      const amt = parseBigIntMinorString(leg.amountMinor, `${vector.id}.credit.${leg.account}`);
      if (amt <= 0n) {
        throw new AccountingConstraintError("23514", `${vector.id}: credit leg must be > 0`);
      }
      const signed = safeNegate(amt);
      return {
        accountId: leg.account,
        currencyCode: vector.currencyCode,
        amountMinor: signed,
        exchangeRate: normalizedFx,
        baseAmountMinor: signed,
        isFxPosition: false,
      };
    }),
  ];

  validateDoubleEntryPostings(vector.currencyCode, originalLines);

  const reversalLines: ValidatedPostingLine[] = [
    ...vector.reversal.debits.map((leg) => {
      const amt = parseBigIntMinorString(leg.amountMinor, `${vector.id}.rev.debit.${leg.account}`);
      return {
        accountId: leg.account,
        currencyCode: vector.currencyCode,
        amountMinor: amt,
        exchangeRate: normalizedFx,
        baseAmountMinor: amt,
        isFxPosition: false,
      };
    }),
    ...vector.reversal.credits.map((leg) => {
      const amt = parseBigIntMinorString(leg.amountMinor, `${vector.id}.rev.credit.${leg.account}`);
      const signed = safeNegate(amt);
      return {
        accountId: leg.account,
        currencyCode: vector.currencyCode,
        amountMinor: signed,
        exchangeRate: normalizedFx,
        baseAmountMinor: signed,
        isFxPosition: false,
      };
    }),
  ];

  validateDoubleEntryPostings(vector.currencyCode, reversalLines);

  // Verify exact mirror equivalence between computed reversal and declared reversal
  const expectedMirrorSigs = buildExactReversalLines(originalLines)
    .map((l) => `${l.accountId}|${l.amountMinor.toString()}`)
    .sort();
  const actualReversalSigs = reversalLines
    .map((l) => `${l.accountId}|${l.amountMinor.toString()}`)
    .sort();
  if (
    expectedMirrorSigs.length !== actualReversalSigs.length ||
    expectedMirrorSigs.some((sig, idx) => sig !== actualReversalSigs[idx])
  ) {
    throw new AccountingConstraintError(
      "23514",
      `${vector.id}: reversal legs do not exactly mirror original postings.`
    );
  }

  // Verify net combined effect per account === 0n
  const combinedNetByAccount = new Map<string, bigint>();
  for (const line of [...originalLines, ...reversalLines]) {
    combinedNetByAccount.set(
      line.accountId,
      safeAdd(combinedNetByAccount.get(line.accountId) ?? 0n, line.amountMinor)
    );
  }
  for (const [acc, net] of combinedNetByAccount.entries()) {
    if (net !== 0n) {
      throw new AccountingConstraintError(
        "23514",
        `${vector.id}: combined original+reversal net for '${acc}' must be 0, got ${net.toString()}`
      );
    }
  }

  // Verify FX sub-contract if present (FX-REALIZED / FX-UNREALIZED)
  if (vector.fx) {
    const fx = vector.fx;
    const foreignMinor = parseBigIntMinorString(fx.foreignAmountMinor, `${vector.id}.fx.foreignAmountMinor`);
    if (fx.settlementRate && fx.settlementBaseAmountMinor && fx.historicalRate && fx.historicalCarryingBaseAmountMinor) {
      const settlementBase = convertMinorToBase(
        foreignMinor,
        fx.settlementRate,
        fx.foreignMinorUnitScale,
        fx.baseMinorUnitScale
      );
      const expectedSettlement = parseBigIntMinorString(fx.settlementBaseAmountMinor);
      if (settlementBase !== expectedSettlement) {
        throw new AccountingConstraintError(
          "23514",
          `${vector.id}: FX settlement mismatch: expected ${expectedSettlement}, got ${settlementBase}`
        );
      }
      const carryingBase = convertMinorToBase(
        foreignMinor,
        fx.historicalRate,
        fx.foreignMinorUnitScale,
        fx.baseMinorUnitScale
      );
      const expectedCarrying = parseBigIntMinorString(fx.historicalCarryingBaseAmountMinor);
      if (carryingBase !== expectedCarrying) {
        throw new AccountingConstraintError(
          "23514",
          `${vector.id}: FX carrying mismatch: expected ${expectedCarrying}, got ${carryingBase}`
        );
      }
      if (fx.realizedGainBaseAmountMinor) {
        const gain = safeSubtract(settlementBase, carryingBase);
        const expectedGain = parseBigIntMinorString(fx.realizedGainBaseAmountMinor);
        if (gain !== expectedGain) {
          throw new AccountingConstraintError(
            "23514",
            `${vector.id}: FX realized gain mismatch: expected ${expectedGain}, got ${gain}`
          );
        }
      }
    }
    if (fx.previousRate && fx.previousBaseAmountMinor && fx.currentRate && fx.currentBaseAmountMinor) {
      const prevBase = convertMinorToBase(
        foreignMinor,
        fx.previousRate,
        fx.foreignMinorUnitScale,
        fx.baseMinorUnitScale
      );
      const currBase = convertMinorToBase(
        foreignMinor,
        fx.currentRate,
        fx.foreignMinorUnitScale,
        fx.baseMinorUnitScale
      );
      if (prevBase !== parseBigIntMinorString(fx.previousBaseAmountMinor)) {
        throw new AccountingConstraintError("23514", `${vector.id}: FX previous base mismatch`);
      }
      if (currBase !== parseBigIntMinorString(fx.currentBaseAmountMinor)) {
        throw new AccountingConstraintError("23514", `${vector.id}: FX current base mismatch`);
      }
      if (fx.revaluationDeltaBaseMinor) {
        const delta = safeSubtract(currBase, prevBase);
        if (delta !== parseBigIntMinorString(fx.revaluationDeltaBaseMinor)) {
          throw new AccountingConstraintError("23514", `${vector.id}: FX revaluation delta mismatch`);
        }
      }
    }
  }

  const debitSum = vector.debits.reduce((acc, l) => safeAdd(acc, parseBigIntMinorString(l.amountMinor)), 0n);
  const creditSum = vector.credits.reduce((acc, l) => safeAdd(acc, parseBigIntMinorString(l.amountMinor)), 0n);
  const reversalDebitSum = vector.reversal.debits.reduce(
    (acc, l) => safeAdd(acc, parseBigIntMinorString(l.amountMinor)),
    0n
  );
  const reversalCreditSum = vector.reversal.credits.reduce(
    (acc, l) => safeAdd(acc, parseBigIntMinorString(l.amountMinor)),
    0n
  );

  return {
    id: vector.id,
    debitSum,
    creditSum,
    reversalDebitSum,
    reversalCreditSum,
  };
}
