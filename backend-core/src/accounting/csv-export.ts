/**
 * MIZAN ERP — Server-Side Formula-Injection-Safe CSV Serializer (M58 / OWASP CWE-1236)
 *
 * - Prepends UTF-8 BOM (`\uFEFF`) for clean Arabic/UTF-8 rendering in spreadsheet tools.
 * - Neutralizes formula triggers (`=`, `+`, `-`, `@`, `\t`, `\r`) even when preceded by
 *   whitespace or invisible/control Unicode characters (`\u200B`, `\uFEFF`, `\u00A0`, RTL marks, etc.).
 * - Preserves strict negative numeric literals like `-123.45` (without `'` prefix) while
 *   neutralizing formula payloads such as `-1+1`, `-1*2`, `-SUM(A1)`, ` =1+1`, `\u200B=1+1`.
 */

const LEADING_HIDDEN_OR_WS_REGEX =
  /^[\s\u0000-\u001F\u007F-\u009F\u00A0\u1680\u180E\u2000-\u200F\u2028-\u202F\u205F\u2060-\u206F\uFEFF]+/;
const FORMULA_FIRST_CHAR_REGEX = /^[=+\-@\t\r]/;
const STRICT_NEGATIVE_NUMBER_REGEX = /^-\d+(?:\.\d+)?$/;

export function isStrictNegativeNumericLiteral(raw: string): boolean {
  return STRICT_NEGATIVE_NUMBER_REGEX.test(raw);
}

export function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  if (raw.length === 0) {
    return '""';
  }
  if (isStrictNegativeNumericLiteral(raw)) {
    return `"${raw}"`;
  }
  const trimmedLeading = raw.replace(LEADING_HIDDEN_OR_WS_REGEX, "");
  const isFormulaRisk =
    FORMULA_FIRST_CHAR_REGEX.test(raw) || FORMULA_FIRST_CHAR_REGEX.test(trimmedLeading);
  const neutralized = isFormulaRisk ? `'${raw}` : raw;
  const escaped = neutralized.replace(/"/g, '""');
  return `"${escaped}"`;
}

export const CSV_UTF8_BOM = "\uFEFF";

export function buildSafeCsv(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[]
): string {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(",");
  const bodyLines = rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(","));
  return `${CSV_UTF8_BOM}${[headerLine, ...bodyLines].join("\r\n")}\r\n`;
}
