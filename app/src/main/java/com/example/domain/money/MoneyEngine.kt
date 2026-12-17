package com.example.domain.money

import java.math.BigInteger
import java.security.MessageDigest

/**
 * Thrown when an integer minor-unit monetary operation exceeds signed 64-bit BIGINT bounds.
 */
class MoneyOverflowException(message: String) : IllegalStateException(message)

/**
 * Thrown when a strict accounting, currency, fiscal period, or commercial constraint is violated.
 */
class LedgerConstraintException(
    val code: String,
    override val message: String
) : IllegalArgumentException(message)

/**
 * Pure integer monetary math engine (zero Float/Double usage).
 *
 * - All monetary amounts are stored as signed 64-bit Long minor units:
 *   Debit > 0, Credit < 0, Zero forbidden on postings.
 * - Direct-Quote exchange rates follow NUMERIC(18, 6): Base Major / Foreign Major.
 * - Intermediate calculations use BigInteger with symmetric half-away-from-zero rounding.
 * - Quantities use integer scaling by 100 (1.00 unit = 100L).
 * - Tax rates use integer basis points (5.00% = 500, 15.00% = 1500).
 */
object MoneyEngine {
    private val MIN_LONG = BigInteger.valueOf(Long.MIN_VALUE)
    private val MAX_LONG = BigInteger.valueOf(Long.MAX_VALUE)
    private val RATE_SCALE = BigInteger.TEN.pow(6) // 1,000,000
    private val BPS_DIVISOR = BigInteger.valueOf(10_000L)
    private val QTY_SCALE = BigInteger.valueOf(100L)
    private val RATE_REGEX = Regex("^\\d{1,12}(\\.\\d{1,6})?$")
    private val DECIMAL_REGEX = Regex("^-?\\d+(\\.\\d+)?$")

    fun assertLongRange(value: BigInteger): Long {
        if (value < MIN_LONG || value > MAX_LONG) {
            throw MoneyOverflowException(
                "Monetary value exceeds 64-bit BIGINT range (-2^63..2^63-1): $value"
            )
        }
        return value.longValueExact()
    }

    fun safeAdd(a: Long, b: Long): Long =
        assertLongRange(BigInteger.valueOf(a).add(BigInteger.valueOf(b)))

    fun safeNegate(value: Long): Long {
        if (value == Long.MIN_VALUE) {
            throw MoneyOverflowException("Cannot negate Long.MIN_VALUE without overflow")
        }
        return -value
    }

    /**
     * Validates and normalizes a positive Direct-Quote exchange rate string into NUMERIC(18, 6).
     */
    fun normalizeExchangeRate(raw: String): String {
        val trimmed = raw.trim()
        if (!RATE_REGEX.matches(trimmed)) {
            throw LedgerConstraintException(
                "22P02",
                "Invalid exchange rate '$raw'. Expected positive NUMERIC(18, 6)."
            )
        }
        val parts = trimmed.split('.')
        val whole = parts[0].trimStart('0').ifEmpty { "0" }
        val frac = (parts.getOrNull(1) ?: "").padEnd(6, '0').take(6)
        val scaled = BigInteger(whole + frac)
        if (scaled <= BigInteger.ZERO) {
            throw LedgerConstraintException("23514", "Exchange rate must be strictly greater than 0.")
        }
        return "$whole.$frac"
    }

    /**
     * Parses a user-entered decimal string (e.g. "1500.50") into exact Long minor units
     * without touching Float or Double.
     */
    fun parseMajorToMinor(raw: String, minorUnitScale: Int): Long {
        require(minorUnitScale in 0..6) { "minorUnitScale must be in 0..6" }
        val cleaned = raw.trim()
            .replace(",", "")
            .replace("٬", "")
            .replace("٫", ".")
            .replaceArabicDigits()
        if (cleaned.isEmpty() || !DECIMAL_REGEX.matches(cleaned)) {
            throw LedgerConstraintException("22P02", "Invalid monetary amount: '$raw'")
        }
        val isNegative = cleaned.startsWith("-")
        val unsigned = if (isNegative) cleaned.substring(1) else cleaned
        val parts = unsigned.split('.')
        val wholeStr = parts[0].ifEmpty { "0" }
        val fracStr = parts.getOrNull(1) ?: ""
        if (fracStr.length > minorUnitScale) {
            throw LedgerConstraintException(
                "22P02",
                "Amount '$raw' exceeds currency precision ($minorUnitScale decimals)."
            )
        }
        val paddedFrac = fracStr.padEnd(minorUnitScale, '0')
        val combined = BigInteger(wholeStr + paddedFrac)
        val signed = if (isNegative) combined.negate() else combined
        return assertLongRange(signed)
    }

    /**
     * Parses a decimal quantity string (up to 2 decimal places) into qtyScaled (100L = 1.00).
     */
    fun parseQtyToScaled(raw: String): Long = parseMajorToMinor(raw, 2)

    /**
     * Symmetric half-away-from-zero integer division: ROUND(numerator / denominator).
     */
    fun divideRoundHalfAwayFromZero(numerator: BigInteger, denominator: BigInteger): BigInteger {
        require(denominator > BigInteger.ZERO) { "Denominator must be strictly positive" }
        val isNegative = numerator < BigInteger.ZERO
        val absNum = numerator.abs()
        val (quotient, remainder) = absNum.divideAndRemainder(denominator)
        val doubledRem = remainder.shiftLeft(1)
        val roundedAbs = if (doubledRem >= denominator) quotient.add(BigInteger.ONE) else quotient
        return if (isNegative) roundedAbs.negate() else roundedAbs
    }

    /**
     * Converts minor units of a foreign currency to minor units of the base currency using
     * Direct Quote (Base Major / Foreign Major) and scale adjustment 10^(baseScale - currencyScale).
     */
    fun convertMinorToBase(
        amountMinor: Long,
        exchangeRate: String,
        currencyScale: Int,
        baseScale: Int
    ): Long {
        val normalized = normalizeExchangeRate(exchangeRate)
        if (currencyScale == baseScale && normalized == "1.000000") {
            return amountMinor
        }
        val rateScaled = BigInteger(normalized.replace(".", ""))
        val amountBig = BigInteger.valueOf(amountMinor)
        val scaleDiff = baseScale - currencyScale
        val numerator: BigInteger
        val denominator: BigInteger
        if (scaleDiff >= 0) {
            numerator = amountBig.multiply(rateScaled).multiply(BigInteger.TEN.pow(scaleDiff))
            denominator = RATE_SCALE
        } else {
            numerator = amountBig.multiply(rateScaled)
            denominator = RATE_SCALE.multiply(BigInteger.TEN.pow(-scaleDiff))
        }
        return assertLongRange(divideRoundHalfAwayFromZero(numerator, denominator))
    }

    /**
     * Computes line subtotal = ROUND((qtyScaled * unitPriceMinor) / 100) using BigInteger.
     */
    fun computeLineGrossMinor(qtyScaled: Long, unitPriceMinor: Long): Long {
        val numerator = BigInteger.valueOf(qtyScaled).multiply(BigInteger.valueOf(unitPriceMinor))
        return assertLongRange(divideRoundHalfAwayFromZero(numerator, QTY_SCALE))
    }

    /**
     * Computes tax minor units = ROUND((taxableMinor * rateBps) / 10000) using BigInteger.
     */
    fun computeTaxMinor(taxableMinor: Long, rateBps: Int): Long {
        if (rateBps <= 0 || taxableMinor == 0L) return 0L
        val numerator = BigInteger.valueOf(taxableMinor).multiply(BigInteger.valueOf(rateBps.toLong()))
        return assertLongRange(divideRoundHalfAwayFromZero(numerator, BPS_DIVISOR))
    }

    /**
     * Computes weighted average unit cost = ROUND(totalValueMinor * 100 / totalQtyScaled).
     */
    fun computeWeightedAvgUnitCost(totalValueMinor: Long, totalQtyScaled: Long): Long {
        if (totalQtyScaled <= 0L) return 0L
        val numerator = BigInteger.valueOf(totalValueMinor).multiply(QTY_SCALE)
        return assertLongRange(divideRoundHalfAwayFromZero(numerator, BigInteger.valueOf(totalQtyScaled)))
    }

    /**
     * Formats integer minor units with thousand grouping and display scale truncation/rounding
     * without any floating-point conversion.
     */
    fun formatMinor(
        amountMinor: Long,
        minorUnitScale: Int = 2,
        displayScale: Int = minorUnitScale,
        currencyCode: String? = null,
        showPlusSign: Boolean = false
    ): String {
        val safeMinorScale = minorUnitScale.coerceIn(0, 6)
        val safeDisplayScale = displayScale.coerceIn(0, safeMinorScale)
        val isNeg = amountMinor < 0L
        val absBig = BigInteger.valueOf(amountMinor).abs()
        val adjusted = if (safeDisplayScale < safeMinorScale) {
            divideRoundHalfAwayFromZero(absBig, BigInteger.TEN.pow(safeMinorScale - safeDisplayScale))
        } else {
            absBig
        }
        val divisor = BigInteger.TEN.pow(safeDisplayScale)
        val major = adjusted.divide(divisor).toString()
        val groupedMajor = groupThousands(major)
        val formattedNumber = if (safeDisplayScale == 0) {
            groupedMajor
        } else {
            val frac = adjusted.remainder(divisor).toString().padStart(safeDisplayScale, '0')
            "$groupedMajor.$frac"
        }
        val signPrefix = when {
            isNeg -> "-"
            showPlusSign && amountMinor > 0L -> "+"
            else -> ""
        }
        return if (currencyCode.isNullOrBlank()) {
            "$signPrefix$formattedNumber"
        } else {
            "$signPrefix$formattedNumber $currencyCode"
        }
    }

    fun formatQtyScaled(qtyScaled: Long): String = formatMinor(qtyScaled, minorUnitScale = 2, displayScale = 2)

    fun formatBps(rateBps: Int): String = "${formatMinor(rateBps.toLong(), 2, 2)}%"

    /**
     * Computes deterministic SHA-256 hex digest for idempotency request_hash verification.
     */
    fun sha256Hex(canonicalPayload: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(canonicalPayload.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    data class CanonicalPostingLine(
        val accountId: String,
        val currencyCode: String,
        val amountMinor: Long,
        val exchangeRate: String,
        val baseAmountMinor: Long,
        val memo: String
    )

    data class ValidatedPostingLine(
        val accountId: String,
        val currencyCode: String,
        val amountMinor: Long,
        val exchangeRate: String,
        val baseAmountMinor: Long,
        val isFxPosition: Boolean
    )

    /**
     * Computes a deterministic 64-char lowercase SHA-256 hex digest of a journal entry payload
     * with order-normalized (sorted) posting lines so duplicate idempotency keys with reordered
     * lines are cleanly recognized as safe identical replays rather than payload conflicts.
     */
    fun computeCanonicalRequestHash(
        companyId: String,
        fiscalPeriodId: String,
        entryDate: String,
        description: String,
        reversalOfId: String?,
        lines: List<CanonicalPostingLine>
    ): String {
        val sortedLineTokens = lines.map { l ->
            "${l.accountId}:${l.currencyCode}:${l.amountMinor}:${l.exchangeRate}:${l.baseAmountMinor}:${l.memo.trim()}"
        }.sorted()

        val canonicalPayload = buildString {
            append(companyId).append('|')
            append(fiscalPeriodId).append('|')
            append(entryDate).append('|')
            append(description.trim()).append('|')
            append(reversalOfId ?: "").append('|')
            sortedLineTokens.forEach { token ->
                append(token).append(';')
            }
        }
        return sha256Hex(canonicalPayload)
    }

    /**
     * Pure integer double-entry and multi-currency fx_position invariant validator.
     * Shared by LedgerRepository and JVM unit tests so production rules are directly verified.
     */
    fun validateDoubleEntryPostings(
        baseCurrencyCode: String,
        lines: List<ValidatedPostingLine>
    ) {
        if (lines.size < 2) {
            throw LedgerConstraintException("23514", "Double-entry journal requires at least 2 posting lines.")
        }

        data class FxCurrencyStats(
            var fxLines: Int = 0,
            var nonFxLines: Int = 0,
            var fxNetMinor: Long = 0L,
            var fxNetBase: Long = 0L,
            var totalCurrencyBaseNet: Long = 0L
        )

        val currencySums = linkedMapOf<String, Long>()
        val fxStatsByCurrency = linkedMapOf<String, FxCurrencyStats>()
        var totalBaseSum = 0L
        var fxPositionLineCount = 0
        var fxPositionBaseSum = 0L
        val fxPositionCurrencies = linkedSetOf<String>()

        lines.forEachIndexed { idx, line ->
            if (line.amountMinor == 0L) {
                throw LedgerConstraintException("23514", "Line ${idx + 1}: amount cannot be zero.")
            }
            if ((line.amountMinor > 0L && line.baseAmountMinor <= 0L) ||
                (line.amountMinor < 0L && line.baseAmountMinor >= 0L)
            ) {
                throw LedgerConstraintException(
                    "23514",
                    "Line ${idx + 1}: converted base amount must keep the same debit/credit sign."
                )
            }

            val stats = fxStatsByCurrency.getOrPut(line.currencyCode) { FxCurrencyStats() }
            if (line.isFxPosition) {
                fxPositionLineCount++
                fxPositionBaseSum = safeAdd(fxPositionBaseSum, line.baseAmountMinor)
                fxPositionCurrencies.add(line.currencyCode)
                stats.fxLines++
                stats.fxNetMinor = safeAdd(stats.fxNetMinor, line.amountMinor)
                stats.fxNetBase = safeAdd(stats.fxNetBase, line.baseAmountMinor)
            } else {
                stats.nonFxLines++
            }
            stats.totalCurrencyBaseNet = safeAdd(stats.totalCurrencyBaseNet, line.baseAmountMinor)

            currencySums[line.currencyCode] = safeAdd(
                currencySums[line.currencyCode] ?: 0L,
                line.amountMinor
            )
            totalBaseSum = safeAdd(totalBaseSum, line.baseAmountMinor)
        }

        currencySums.forEach { (curCode, netMinor) ->
            if (netMinor != 0L) {
                throw LedgerConstraintException(
                    "23514",
                    "Unbalanced entry in $curCode: net difference = $netMinor minor units (must be 0)."
                )
            }
        }
        if (totalBaseSum != 0L) {
            throw LedgerConstraintException(
                "23514",
                "Unbalanced entry in base currency $baseCurrencyCode: net difference = $totalBaseSum minor units."
            )
        }

        if (fxPositionLineCount > 0) {
            if (fxPositionCurrencies.size < 2) {
                throw LedgerConstraintException(
                    "23514",
                    "FX position accounts require at least 2 distinct currencies."
                )
            }
            fxStatsByCurrency.forEach { (curCode, stats) ->
                if (stats.fxLines > 0) {
                    if (stats.nonFxLines == 0 ||
                        stats.fxNetMinor == 0L ||
                        stats.fxNetBase == 0L ||
                        stats.totalCurrencyBaseNet != 0L
                    ) {
                        throw LedgerConstraintException(
                            "23514",
                            "FX position clearing rule violated for $curCode: non-FX counterparty and exact base offset required."
                        )
                    }
                }
            }
            if (fxPositionBaseSum != 0L) {
                throw LedgerConstraintException(
                    "23514",
                    "FX position accounts do not clear to zero in base currency ($baseCurrencyCode)."
                )
            }
        }
    }

    /**
     * Computes a deterministic SHA-256 fingerprint for commercial documents (invoices/vouchers)
     * with order-independent sorted line tokens so idempotency retries match while tampered
     * payloads trigger an IDEMPOTENCY_CONFLICT.
     */
    fun computeCanonicalCommercialHash(
        documentKind: String,
        companyId: String,
        headerFields: List<String>,
        lineTokens: List<String> = emptyList()
    ): String {
        val canonical = buildString {
            append(documentKind.trim().lowercase())
            append('|')
            append(companyId.trim())
            headerFields.forEach { field ->
                append('|')
                append(field.trim())
            }
            lineTokens.sorted().forEach { token ->
                append("\nL:")
                append(token)
            }
        }
        val digest = MessageDigest.getInstance("SHA-256").digest(canonical.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun groupThousands(digits: String): String {
        val sb = StringBuilder()
        var count = 0
        for (i in digits.length - 1 downTo 0) {
            if (count > 0 && count % 3 == 0) sb.append(',')
            sb.append(digits[i])
            count++
        }
        return sb.reverse().toString()
    }

    private fun String.replaceArabicDigits(): String = this
        .replace('٠', '0').replace('١', '1').replace('٢', '2')
        .replace('٣', '3').replace('٤', '4').replace('٥', '5')
        .replace('٦', '6').replace('٧', '7').replace('٨', '8')
        .replace('٩', '9')
}
