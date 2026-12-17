package com.example.domain.export

/**
 * Prevents CSV / XLSX Formula Injection (DDE / Spreadsheet Command Injection)
 * on both export (CSV / OpenXML `.xlsx`) and import staging.
 *
 * Neutralizes any string whose first character or first non-whitespace character
 * is a spreadsheet formula trigger (`=`, `+`, `-`, `@`, `\t`, `\r`).
 */
object SpreadsheetSanitizer {

    private val FORMULA_TRIGGER_CHARS = setOf('=', '+', '-', '@', '\t', '\r')
    private val INTERNATIONAL_PHONE_REGEX = Regex("^\\+[0-9\\s\\-()]{6,20}$")

    /**
     * Returns true if [raw] could be interpreted as a spreadsheet formula or control-character
     * trigger (including payloads obfuscated with leading spaces/tabs/newlines).
     */
    fun isFormulaInjectionCandidate(raw: String): Boolean {
        if (raw.isEmpty()) return false
        val firstChar = raw[0]
        if (firstChar == '\t' || firstChar == '\r' || firstChar == '\n') return true
        val firstNonWs = raw.firstOrNull { !it.isWhitespace() } ?: return false
        return firstNonWs in FORMULA_TRIGGER_CHARS
    }

    /**
     * Neutralizes a text cell before writing to CSV or `.xlsx` by prefixing a single quote (`'`)
     * whenever the string starts with (or leads after whitespace into) `=`, `+`, `-`, `@`, `\t`, or `\r`.
     */
    fun sanitizeForSpreadsheet(raw: String): String {
        if (raw.isEmpty()) return ""
        val cleanedControls = raw.replace('\r', ' ').replace('\n', ' ')
        return if (isFormulaInjectionCandidate(raw) || isFormulaInjectionCandidate(cleanedControls)) {
            if (cleanedControls.startsWith("'")) cleanedControls else "'$cleanedControls"
        } else {
            cleanedControls
        }
    }

    /**
     * Neutralizes a text value parsed from an external CSV / `.xlsx` import file before staging/saving.
     * Legitimate international phone numbers (e.g. `+967 777 123 456`) are preserved when
     * [allowInternationalPhone] is true, while formula payloads are neutralized.
     */
    fun sanitizeImportedText(raw: String, allowInternationalPhone: Boolean = false): String {
        val trimmed = raw.trim().replace('\r', ' ').replace('\n', ' ').replace('\t', ' ')
        if (trimmed.isEmpty()) return ""
        if (allowInternationalPhone && INTERNATIONAL_PHONE_REGEX.matches(trimmed)) {
            return trimmed
        }
        return if (isFormulaInjectionCandidate(trimmed)) {
            if (trimmed.startsWith("'")) trimmed else "'$trimmed"
        } else {
            trimmed
        }
    }

    /**
     * Formats and RFC-4180-quotes a CSV text cell after applying formula-injection sanitization.
     */
    fun formatSafeCsvCell(raw: String): String {
        val safe = sanitizeForSpreadsheet(raw)
        val escaped = safe.replace("\"", "\"\"")
        return "\"$escaped\""
    }
}
