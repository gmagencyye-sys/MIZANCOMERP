/**
 * MIZAN ERP — Pure BigInt Monetary Utilities & Strict Financial Input Validators
 *
 * Invariants:
 *  - ZERO IEEE-754 floating-point arithmetic (no parseFloat / Number() for amounts).
 *  - All monetary amounts represented as exact integer minor units (BigInt / base-10 string).
 *  - Pure Financial Debit Note strictly forbids any `item_id` key.
 */

const DECIMAL_INPUT_REGEX = /^\s*([+-])?(\d+)(?:\.(\d+))?\s*$/;
const INTEGER_MINOR_REGEX = /^-?\d+$/;
const POSITIVE_MINOR_REGEX = /^[1-9]\d*$/;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseMajorToMinorBigInt(input: string, scale: number): bigint {
  if (!Number.isInteger(scale) || scale < 0 || scale > 6) {
    throw new Error(`INVALID_CURRENCY_SCALE: expected integer 0..6, got ${scale}`);
  }
  const match = DECIMAL_INPUT_REGEX.exec(input);
  if (!match) {
    throw new Error(`INVALID_DECIMAL_AMOUNT: "${input}" is not a valid decimal string`);
  }
  const sign = match[1] === "-" ? -1n : 1n;
  const wholePart = match[2];
  const fracPart = match[3] ?? "";

  if (fracPart.length > scale) {
    throw new Error(
      `PRECISION_EXCEEDED: "${input}" has ${fracPart.length} fractional digits, exceeding currency scale ${scale}`
    );
  }
  const paddedFrac = fracPart.padEnd(scale, "0");
  const combined = BigInt(`${wholePart}${paddedFrac}`);
  return combined * sign;
}

export function formatMinorBigInt(
  minorInput: bigint | string,
  scale: number,
  currencyCode?: string
): string {
  if (!Number.isInteger(scale) || scale < 0 || scale > 6) {
    throw new Error(`INVALID_CURRENCY_SCALE: expected integer 0..6, got ${scale}`);
  }
  const value = typeof minorInput === "bigint" ? minorInput : parseMinorStringStrict(minorInput);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const digits = abs.toString().padStart(scale + 1, "0");

  let formatted: string;
  if (scale === 0) {
    formatted = groupThousands(digits);
  } else {
    const whole = digits.slice(0, digits.length - scale);
    const frac = digits.slice(digits.length - scale);
    formatted = `${groupThousands(whole)}.${frac}`;
  }

  const signed = negative ? `-${formatted}` : formatted;
  return currencyCode ? `${signed} ${currencyCode}` : signed;
}

export function parseMinorStringStrict(minorStr: string): bigint {
  const trimmed = minorStr.trim();
  if (!INTEGER_MINOR_REGEX.test(trimmed)) {
    throw new Error(`INVALID_MINOR_UNIT_STRING: "${minorStr}" must be an integer string (no floats)`);
  }
  return BigInt(trimmed);
}

function groupThousands(intDigits: string): string {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export interface DraftJournalLine {
  readonly account_id: string;
  readonly debit_minor: string;
  readonly credit_minor: string;
  readonly description?: string;
}

export interface JournalBalanceSummary {
  readonly totalDebitMinor: bigint;
  readonly totalCreditMinor: bigint;
  readonly differenceMinor: bigint;
  readonly isBalanced: boolean;
  readonly errors: readonly string[];
}

export function validateBalancedJournalLines(lines: readonly DraftJournalLine[]): JournalBalanceSummary {
  const errors: string[] = [];
  if (lines.length < 2) {
    errors.push("JOURNAL_MIN_TWO_LINES");
  }

  let totalDebit = 0n;
  let totalCredit = 0n;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!UUID_REGEX.test(line.account_id.trim())) {
      errors.push(`LINE_${i + 1}_INVALID_ACCOUNT_UUID`);
    }
    let debit = 0n;
    let credit = 0n;
    try {
      debit = parseMinorStringStrict(line.debit_minor || "0");
    } catch {
      errors.push(`LINE_${i + 1}_INVALID_DEBIT_MINOR`);
    }
    try {
      credit = parseMinorStringStrict(line.credit_minor || "0");
    } catch {
      errors.push(`LINE_${i + 1}_INVALID_CREDIT_MINOR`);
    }

    if (debit < 0n || credit < 0n) {
      errors.push(`LINE_${i + 1}_NEGATIVE_AMOUNT`);
    }
    if (debit > 0n && credit > 0n) {
      errors.push(`LINE_${i + 1}_BOTH_DEBIT_AND_CREDIT`);
    }
    if (debit === 0n && credit === 0n) {
      errors.push(`LINE_${i + 1}_ZERO_AMOUNT`);
    }

    totalDebit += debit;
    totalCredit += credit;
  }

  const diff = totalDebit - totalCredit;
  if (totalDebit === 0n || totalCredit === 0n) {
    errors.push("JOURNAL_TOTAL_ZERO");
  }
  if (diff !== 0n) {
    errors.push("JOURNAL_UNBALANCED");
  }

  return {
    totalDebitMinor: totalDebit,
    totalCreditMinor: totalCredit,
    differenceMinor: diff,
    isBalanced: errors.length === 0 && diff === 0n && totalDebit > 0n,
    errors,
  };
}

export interface PureFinancialDebitNoteInput {
  readonly party_link_id: string;
  readonly supplier_invoice_id?: string;
  readonly fiscal_period_id: string;
  readonly site_id?: string;
  readonly issue_date: string;
  readonly currency_code: string;
  readonly exchange_rate: string;
  readonly amount_minor: string;
  readonly ap_account_id: string;
  readonly offset_account_id: string;
  readonly reason: string;
}

export function validatePureFinancialDebitNotePayload(
  raw: Record<string, unknown>
): { ok: true; payload: PureFinancialDebitNoteInput } | { ok: false; errors: readonly string[] } {
  const errors: string[] = [];

  // Hard invariant: Debit Note is strictly PURE FINANCIAL (no inventory item_id allowed!)
  if ("item_id" in raw || "warehouse_id" in raw || "quantity" in raw) {
    errors.push("DEBIT_NOTE_PURE_FINANCIAL_ONLY_NO_ITEM_ID");
  }

  const requiredUuids = [
    "party_link_id",
    "fiscal_period_id",
    "ap_account_id",
    "offset_account_id",
  ] as const;

  for (const field of requiredUuids) {
    const val = raw[field];
    if (typeof val !== "string" || !UUID_REGEX.test(val.trim())) {
      errors.push(`INVALID_${field.toUpperCase()}`);
    }
  }

  if (
    raw.supplier_invoice_id !== undefined &&
    raw.supplier_invoice_id !== "" &&
    (typeof raw.supplier_invoice_id !== "string" || !UUID_REGEX.test(raw.supplier_invoice_id.trim()))
  ) {
    errors.push("INVALID_SUPPLIER_INVOICE_ID");
  }

  if (typeof raw.amount_minor !== "string" || !POSITIVE_MINOR_REGEX.test(raw.amount_minor.trim())) {
    errors.push("AMOUNT_MINOR_MUST_BE_POSITIVE_INTEGER_STRING");
  }

  if (typeof raw.currency_code !== "string" || !/^[A-Z]{3}$/.test(raw.currency_code.trim())) {
    errors.push("INVALID_CURRENCY_CODE");
  }

  if (
    typeof raw.exchange_rate !== "string" ||
    !/^(?:[1-9]\d*(?:\.\d{1,6})?|0\.\d*[1-9]\d*)$/.test(raw.exchange_rate.trim())
  ) {
    errors.push("INVALID_EXCHANGE_RATE");
  }

  if (typeof raw.issue_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.issue_date.trim())) {
    errors.push("INVALID_ISSUE_DATE");
  }

  if (typeof raw.reason !== "string" || raw.reason.trim().length < 3 || raw.reason.trim().length > 500) {
    errors.push("INVALID_REASON_LENGTH");
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const payload: PureFinancialDebitNoteInput = {
    party_link_id: String(raw.party_link_id).trim(),
    ...(raw.supplier_invoice_id && String(raw.supplier_invoice_id).trim() !== ""
      ? { supplier_invoice_id: String(raw.supplier_invoice_id).trim() }
      : {}),
    fiscal_period_id: String(raw.fiscal_period_id).trim(),
    ...(raw.site_id && String(raw.site_id).trim() !== ""
      ? { site_id: String(raw.site_id).trim() }
      : {}),
    issue_date: String(raw.issue_date).trim(),
    currency_code: String(raw.currency_code).trim(),
    exchange_rate: String(raw.exchange_rate).trim(),
    amount_minor: String(raw.amount_minor).trim(),
    ap_account_id: String(raw.ap_account_id).trim(),
    offset_account_id: String(raw.offset_account_id).trim(),
    reason: String(raw.reason).trim(),
  };

  return { ok: true, payload };
}
