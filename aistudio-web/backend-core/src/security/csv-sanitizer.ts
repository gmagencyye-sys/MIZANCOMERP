/**
 * MIZAN ERP — CSV Formula Injection Neutralizer (RFC 4180 Compliant)
 *
 * Prevents spreadsheet formula execution (DDE / Excel / LibreOffice / Google Sheets)
 * by neutralizing any cell starting with `=`, `+`, `-`, `@`, `\t`, or `\r`
 * (including after leading ASCII/Unicode whitespace).
 */

const FORMULA_TRIGGER_REGEX = /^[\s\uFEFF]*[=+\-@\t\r]/;

export function sanitizeCsvCell(raw: unknown): string {
  if (raw === null || raw === undefined) {
    return "";
  }
  const str = typeof raw === "bigint" ? raw.toString() : String(raw);
  const neutralized = FORMULA_TRIGGER_REGEX.test(str) ? `'${str}` : str;
  const escaped = neutralized.replace(/"/g, '""');
  const needsQuotes =
    escaped.includes(",") ||
    escaped.includes('"') ||
    escaped.includes("\n") ||
    escaped.includes("\r");
  return needsQuotes ? `"${escaped}"` : escaped;
}

export function buildSafeCsv(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[]
): string {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(",");
  const dataLines = rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(","));
  return [headerLine, ...dataLines].join("\r\n");
}
