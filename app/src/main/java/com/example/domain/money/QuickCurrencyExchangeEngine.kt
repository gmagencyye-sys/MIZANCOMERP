package com.example.domain.money

import java.math.BigInteger

data class CurrencyExchangeQuote(
    val sourceCurrencyCode: String,
    val sourceScale: Int,
    val sourceAmountMinor: Long,
    val sourceRateToBase: String,
    val sourceBaseMinor: Long,
    val targetCurrencyCode: String,
    val targetScale: Int,
    val targetAmountMinor: Long,
    val targetRateToBase: String,
    val targetBaseMinor: Long,
    val feeMinor: Long,
    val netSourceOutflowMinor: Long,
    val fxGainLossBaseMinor: Long
)

/**
 * Pure integer multi-currency exchange calculator (ZERO Float/Double).
 *
 * Uses direct-quote fixed-point 6-decimal exchange rates (`Base Major / Foreign Major`)
 * and `BigInteger` intermediate math with symmetric half-away-from-zero rounding to support
 * any pair of 0-, 2-, and 3-decimal currencies (e.g., YER, SAR, USD, AED, KWD, BHD).
 */
object QuickCurrencyExchangeEngine {

    private val RATE_SCALE_BI = BigInteger.valueOf(1_000_000L)

    /**
     * Given a source amount in [sourceCurrencyCode] and both currencies' direct-quote rates to base,
     * computes the exact converted target minor amount such that `targetBaseMinor ≈ sourceBaseMinor`.
     *
     * Formula (all integer):
     *   sourceBaseMinor = convertForeignToBaseMinor(sourceAmountMinor, sourceScale, sourceRateToBase, baseScale)
     *   targetMajor_scaled = (sourceBaseMinor / 10^baseScale) / (targetRateMicros / 10^6)
     *   targetMinor = roundHalfAwayFromZero(
     *       sourceBaseMinor * 10^targetScale * 10^6,
     *       10^baseScale * targetRateMicros
     *   )
     */
    fun computeExchangeQuote(
        sourceCurrencyCode: String,
        sourceScale: Int,
        sourceAmountMinor: Long,
        sourceRateToBase: String,
        targetCurrencyCode: String,
        targetScale: Int,
        targetRateToBase: String,
        baseScale: Int,
        feeMinor: Long = 0L,
        customTargetAmountMinor: Long? = null
    ): CurrencyExchangeQuote {
        if (sourceAmountMinor <= 0L) {
            throw LedgerConstraintException("22003", "المبلغ المحوّل يجب أن يكون أكبر من صفر")
        }
        if (feeMinor < 0L) {
            throw LedgerConstraintException("22003", "العمولة لا يمكن أن تكون سالبة")
        }

        val normSourceRate = MoneyEngine.normalizeExchangeRate(sourceRateToBase)
        val normTargetRate = MoneyEngine.normalizeExchangeRate(targetRateToBase)

        val sourceBaseMinor = MoneyEngine.convertMinorToBase(
            amountMinor = sourceAmountMinor,
            exchangeRate = normSourceRate,
            currencyScale = sourceScale,
            baseScale = baseScale
        )

        val targetAmountMinor = if (customTargetAmountMinor != null) {
            if (customTargetAmountMinor <= 0L) {
                throw LedgerConstraintException("22003", "المبلغ المستلم يجب أن يكون أكبر من صفر")
            }
            customTargetAmountMinor
        } else if (sourceCurrencyCode.equals(targetCurrencyCode, ignoreCase = true)) {
            sourceAmountMinor
        } else {
            val targetRateMicros = parseRateToMicros(normTargetRate)
            val numerator = BigInteger.valueOf(sourceBaseMinor)
                .multiply(pow10(targetScale))
                .multiply(RATE_SCALE_BI)
            val denominator = pow10(baseScale).multiply(targetRateMicros)
            val rounded = divideHalfAwayFromZero(numerator, denominator)
            MoneyEngine.assertLongRange(rounded)
        }

        val targetBaseMinor = MoneyEngine.convertMinorToBase(
            amountMinor = targetAmountMinor,
            exchangeRate = normTargetRate,
            currencyScale = targetScale,
            baseScale = baseScale
        )

        val fxGainLossBase = MoneyEngine.safeAdd(targetBaseMinor, MoneyEngine.safeNegate(sourceBaseMinor))
        val netOutflow = MoneyEngine.safeAdd(sourceAmountMinor, feeMinor)

        return CurrencyExchangeQuote(
            sourceCurrencyCode = sourceCurrencyCode,
            sourceScale = sourceScale,
            sourceAmountMinor = sourceAmountMinor,
            sourceRateToBase = normSourceRate,
            sourceBaseMinor = sourceBaseMinor,
            targetCurrencyCode = targetCurrencyCode,
            targetScale = targetScale,
            targetAmountMinor = targetAmountMinor,
            targetRateToBase = normTargetRate,
            targetBaseMinor = targetBaseMinor,
            feeMinor = feeMinor,
            netSourceOutflowMinor = netOutflow,
            fxGainLossBaseMinor = fxGainLossBase
        )
    }

    /**
     * Computes an exact cross-rate display string (`1 Source Major = X Target Major`)
     * with 6 decimal places using pure BigInteger math (zero Float/Double).
     */
    fun computeCrossRateDisplay(sourceRateToBase: String, targetRateToBase: String): String {
        val srcMicros = parseRateToMicros(sourceRateToBase)
        val tgtMicros = parseRateToMicros(targetRateToBase)
        val crossMicros = divideHalfAwayFromZero(srcMicros.multiply(RATE_SCALE_BI), tgtMicros)
        val whole = crossMicros.divide(RATE_SCALE_BI)
        val frac = crossMicros.remainder(RATE_SCALE_BI).abs().toString().padStart(6, '0')
        return "$whole.$frac"
    }

    private fun parseRateToMicros(rawRate: String): BigInteger =
        BigInteger(MoneyEngine.normalizeExchangeRate(rawRate).replace(".", ""))

    private fun pow10(exp: Int): BigInteger = BigInteger.TEN.pow(exp.coerceIn(0, 8))

    private fun divideHalfAwayFromZero(num: BigInteger, den: BigInteger): BigInteger {
        require(den > BigInteger.ZERO) { "Denominator must be positive" }
        val sign = num.signum()
        if (sign == 0) return BigInteger.ZERO
        val absNum = num.abs()
        val (q, r) = absNum.divideAndRemainder(den)
        val roundedAbs = if (r.shiftLeft(1) >= den) q.add(BigInteger.ONE) else q
        return if (sign < 0) roundedAbs.negate() else roundedAbs
    }
}
