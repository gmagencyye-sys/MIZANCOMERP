/**
 * MIZAN ERP — Formula-Injection-Safe CSV Serializer (M58 / OWASP CWE-1236)
 *
 * Neutralizes spreadsheet formula triggers (=, +, -, @, TAB, CR) while preserving
 * UTF-8 BOM for clean Arabic rendering in Excel / LibreOffice Calc.
 */

const LEADING_HIDDEN_OR_WS_REGEX =
  /^[\s\u0000-\u001F\u007F-\u009F\u00A0\u1680\u180E\u2000-\u200F\u2028-\u202F\u205F\u2060-\u206F\uFEFF]+/;
const FORMULA_FIRST_CHAR_REGEX = /^[=+\-@\t\r]/;
const STRICT_NEGATIVE_NUMBER_REGEX = /^-\d+(?:\.\d+)?$/;

export const CSV_UTF8_BOM = "\uFEFF";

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

export function buildSafeCsv(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[]
): string {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(",");
  const bodyLines = rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(","));
  return `${CSV_UTF8_BOM}${[headerLine, ...bodyLines].join("\r\n")}\r\n`;
}

export function triggerCsvDownload(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
