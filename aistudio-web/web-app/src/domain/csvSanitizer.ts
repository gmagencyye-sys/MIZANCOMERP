/**
 * MIZAN ERP — Formula-Injection-Safe CSV Serializer (M58 / OWASP CWE-1236)
 *
 * Neutralizes spreadsheet formula triggers (=, +, -, @, TAB, CR) while preserving
 * UTF-8 BOM for clean Arabic rendering in Excel / LibreOffice Calc.
 */

const FORMULA_TRIGGER_REGEX = /^[\t\r ]*[=+\-@\t\r]/;

export function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const neutralized = FORMULA_TRIGGER_REGEX.test(raw) ? `'${raw}` : raw;
  const escaped = neutralized.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function buildSafeCsv(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[]
): string {
  const bom = "\uFEFF";
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(",");
  const bodyLines = rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(","));
  return `${bom}${[headerLine, ...bodyLines].join("\r\n")}\r\n`;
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
