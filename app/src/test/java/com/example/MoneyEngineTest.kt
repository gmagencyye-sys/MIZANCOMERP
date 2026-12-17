package com.example

import com.example.data.local.entity.CurrencyEntity
import com.example.data.local.entity.JournalEntryEntity
import com.example.data.local.entity.LedgerAccountEntity
import com.example.data.local.entity.PostingEntity
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.MoneyEngine
import com.example.domain.money.MoneyOverflowException
import com.example.domain.reports.ReportCalculator
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.math.BigInteger

class MoneyEngineTest {

    @Test
    fun parsesAndFormatsMinorUnitsWithoutFloatingPoint() {
        val a = MoneyEngine.parseMajorToMinor("0.10", 2)
        val b = MoneyEngine.parseMajorToMinor("0.20", 2)
        assertEquals(30L, MoneyEngine.safeAdd(a, b))
        assertEquals("0.30", MoneyEngine.formatMinor(MoneyEngine.safeAdd(a, b), 2, 2))

        val huge = MoneyEngine.parseMajorToMinor("95000000000.75", 2)
        assertEquals(9_500_000_000_075L, huge)
        assertEquals("95,000,000,000.75", MoneyEngine.formatMinor(huge, 2, 2))

        val minor = MoneyEngine.parseMajorToMinor("25,000,000.50", 2)
        assertEquals(2_500_000_050L, minor)
        assertEquals("25,000,000.50 YER", MoneyEngine.formatMinor(minor, 2, 2, "YER"))
        assertEquals("25,000,001 YER", MoneyEngine.formatMinor(minor, 2, 0, "YER"))
    }

    @Test
    fun formatsNegativeNumbersWithSymmetricHalfAwayFromZeroDisplayRounding() {
        assertEquals("5,350.75", MoneyEngine.formatMinor(535_075L, 2, 2))
        assertEquals("5,351", MoneyEngine.formatMinor(535_075L, 2, 0))
        assertEquals("-5,351", MoneyEngine.formatMinor(-535_050L, 2, 0))
        assertEquals("-5,350", MoneyEngine.formatMinor(-535_049L, 2, 0))
    }

    @Test
    fun rejectsExcessPrecisionNegativeAndOverScaledExchangeRates() {
        assertThrows(LedgerConstraintException::class.java) {
            MoneyEngine.parseMajorToMinor("100.123", 2)
        }
        assertThrows(LedgerConstraintException::class.java) {
            MoneyEngine.normalizeExchangeRate("0")
        }
        assertThrows(LedgerConstraintException::class.java) {
            MoneyEngine.normalizeExchangeRate("0.000000")
        }
        assertThrows(LedgerConstraintException::class.java) {
            MoneyEngine.normalizeExchangeRate("-535.00")
        }
        assertThrows(LedgerConstraintException::class.java) {
            MoneyEngine.normalizeExchangeRate("1.1234567")
        }
        assertEquals("535.250000", MoneyEngine.normalizeExchangeRate("535.25"))
    }

    @Test
    fun convertsDirectQuoteFxAcrossDifferentMinorUnitScales() {
        // Same scale (2 -> 2): $1,250.50 * 535.125000 = 669,173.8125 -> 66917381 minor
        assertEquals(66_917_381L, MoneyEngine.convertMinorToBase(125_050L, "535.125000", 2, 2))
        assertEquals(-66_917_381L, MoneyEngine.convertMinorToBase(-125_050L, "535.125000", 2, 2))

        // Different scales (USD scale=2 -> YER scale=0): $10.00 (1000 minor) * 535.000000 = 5350 YER
        assertEquals(5_350L, MoneyEngine.convertMinorToBase(1_000L, "535.000000", 2, 0))
        assertEquals(-5_350L, MoneyEngine.convertMinorToBase(-1_000L, "535.000000", 2, 0))

        // Different scales (YER scale=0 -> USD scale=2): 5350 YER * 0.001869 USD/YER = 9.99915 -> 1000 cents
        assertEquals(1_000L, MoneyEngine.convertMinorToBase(5_350L, "0.001869", 0, 2))

        // 3-decimal currency (scale=3 -> scale=2): 1.500 (1500 minor) * 10.000000 = 15.00 (1500 minor)
        assertEquals(1_500L, MoneyEngine.convertMinorToBase(1_500L, "10.000000", 3, 2))
    }

    @Test
    fun rejectsOverflowInBigIntRangeAndFxConversion() {
        assertThrows(MoneyOverflowException::class.java) {
            MoneyEngine.assertLongRange(BigInteger.valueOf(Long.MAX_VALUE).add(BigInteger.ONE))
        }
        assertThrows(MoneyOverflowException::class.java) {
            MoneyEngine.convertMinorToBase(Long.MAX_VALUE, "2.000000", 2, 2)
        }
        assertThrows(MoneyOverflowException::class.java) {
            MoneyEngine.safeNegate(Long.MIN_VALUE)
        }
    }

    @Test
    fun computesIntegerBasisPointTaxesAccurately() {
        assertEquals(500_000L, MoneyEngine.computeTaxMinor(10_000_000L, 500))
        assertEquals(1_500L, MoneyEngine.computeTaxMinor(10_000L, 1500))
    }

    @Test
    fun canonicalRequestHashIsOrderIndependentForIdempotentReplays() {
        val lineA = MoneyEngine.CanonicalPostingLine("acc-1010", "YER", 500_000L, "1.000000", 500_000L, "Debit")
        val lineB = MoneyEngine.CanonicalPostingLine("acc-4010", "YER", -500_000L, "1.000000", -500_000L, "Credit")

        val hashOrder1 = MoneyEngine.computeCanonicalRequestHash(
            companyId = "co-1",
            fiscalPeriodId = "fp-2026",
            entryDate = "2026-11-25",
            description = "قيد مبيعات",
            reversalOfId = null,
            lines = listOf(lineA, lineB)
        )
        val hashOrder2 = MoneyEngine.computeCanonicalRequestHash(
            companyId = "co-1",
            fiscalPeriodId = "fp-2026",
            entryDate = "2026-11-25",
            description = "  قيد مبيعات  ",
            reversalOfId = null,
            lines = listOf(lineB, lineA)
        )
        val hashDifferentAmount = MoneyEngine.computeCanonicalRequestHash(
            companyId = "co-1",
            fiscalPeriodId = "fp-2026",
            entryDate = "2026-11-25",
            description = "قيد مبيعات",
            reversalOfId = null,
            lines = listOf(lineA.copy(amountMinor = 500_001L, baseAmountMinor = 500_001L), lineB)
        )

        assertEquals(hashOrder1, hashOrder2)
        assertNotEquals(hashOrder1, hashDifferentAmount)
    }

    @Test
    fun acceptsValidThreeCurrencyFxSwapAndRejectsAllInvalidFxPositionCases() {
        // Valid 3-currency swap: buy 100 USD (53,500 YER) + 100 SAR (14,250 YER) for 67,750 YER
        val validThreeCurSwap = listOf(
            MoneyEngine.ValidatedPostingLine("acc-1030", "USD", 10_000L, "535.000000", 5_350_000L, false),
            MoneyEngine.ValidatedPostingLine("acc-9030", "USD", -10_000L, "535.000000", -5_350_000L, true),
            MoneyEngine.ValidatedPostingLine("acc-1020", "SAR", 10_000L, "142.500000", 1_425_000L, false),
            MoneyEngine.ValidatedPostingLine("acc-9020", "SAR", -10_000L, "142.500000", -1_425_000L, true),
            MoneyEngine.ValidatedPostingLine("acc-9010", "YER", 6_775_000L, "1.000000", 6_775_000L, true),
            MoneyEngine.ValidatedPostingLine("acc-1010", "YER", -6_775_000L, "1.000000", -6_775_000L, false)
        )
        MoneyEngine.validateDoubleEntryPostings("YER", validThreeCurSwap)

        // Exact sign-inverted reversal of 3-currency swap also passes
        val reversedThreeCur = validThreeCurSwap.map {
            it.copy(
                amountMinor = MoneyEngine.safeNegate(it.amountMinor),
                baseAmountMinor = MoneyEngine.safeNegate(it.baseAmountMinor)
            )
        }
        MoneyEngine.validateDoubleEntryPostings("YER", reversedThreeCur)

        // Invalid Case A: single-currency fx_position usage
        assertThrows(LedgerConstraintException::class.java) {
            MoneyEngine.validateDoubleEntryPostings(
                "YER",
                listOf(
                    MoneyEngine.ValidatedPostingLine("acc-9010", "YER", 100_000L, "1.000000", 100_000L, true),
                    MoneyEngine.ValidatedPostingLine("acc-1010", "YER", -100_000L, "1.000000", -100_000L, false)
                )
            )
        }

        // Invalid Case B: one-sided fx_position base imbalance (two FX currencies both credited)
        assertThrows(LedgerConstraintException::class.java) {
            MoneyEngine.validateDoubleEntryPostings(
                "YER",
                listOf(
                    MoneyEngine.ValidatedPostingLine("acc-1030", "USD", 10_000L, "535.000000", 5_350_000L, false),
                    MoneyEngine.ValidatedPostingLine("acc-9030", "USD", -10_000L, "535.000000", -5_350_000L, true),
                    MoneyEngine.ValidatedPostingLine("acc-1020", "SAR", 10_000L, "142.500000", 1_425_000L, false),
                    MoneyEngine.ValidatedPostingLine("acc-9020", "SAR", -10_000L, "142.500000", -1_425_000L, true)
                )
            )
        }

        // Invalid Case C: FX-only wash lines with ZERO non-fx counterparty
        assertThrows(LedgerConstraintException::class.java) {
            MoneyEngine.validateDoubleEntryPostings(
                "YER",
                listOf(
                    MoneyEngine.ValidatedPostingLine("acc-9030", "USD", 10_000L, "535.000000", 5_350_000L, true),
                    MoneyEngine.ValidatedPostingLine("acc-9030", "USD", -10_000L, "535.000000", -5_350_000L, true),
                    MoneyEngine.ValidatedPostingLine("acc-9010", "YER", 5_350_000L, "1.000000", 5_350_000L, true),
                    MoneyEngine.ValidatedPostingLine("acc-9010", "YER", -5_350_000L, "1.000000", -5_350_000L, true)
                )
            )
        }

        // Invalid Case D: zero-net fx_position wash alongside balanced non-fx lines
        assertThrows(LedgerConstraintException::class.java) {
            MoneyEngine.validateDoubleEntryPostings(
                "YER",
                listOf(
                    MoneyEngine.ValidatedPostingLine("acc-2010", "SAR", 10_000L, "142.500000", 1_425_000L, false),
                    MoneyEngine.ValidatedPostingLine("acc-1020", "SAR", -10_000L, "142.500000", -1_425_000L, false),
                    MoneyEngine.ValidatedPostingLine("acc-9020", "SAR", 5_000L, "142.500000", 712_500L, true),
                    MoneyEngine.ValidatedPostingLine("acc-9020", "SAR", -5_000L, "142.500000", -712_500L, true),
                    MoneyEngine.ValidatedPostingLine("acc-1010", "YER", 10_000L, "1.000000", 10_000L, false),
                    MoneyEngine.ValidatedPostingLine("acc-4010", "YER", -10_000L, "1.000000", -10_000L, false),
                    MoneyEngine.ValidatedPostingLine("acc-9010", "YER", 5_000L, "1.000000", 5_000L, true),
                    MoneyEngine.ValidatedPostingLine("acc-9010", "YER", -5_000L, "1.000000", -5_000L, true)
                )
            )
        }

        // Invalid Case E: mismatched exchange rate between non-fx and fx legs inside a participating currency
        assertThrows(LedgerConstraintException::class.java) {
            MoneyEngine.validateDoubleEntryPostings(
                "YER",
                listOf(
                    MoneyEngine.ValidatedPostingLine("acc-1030", "USD", 10_000L, "535.000000", 5_350_000L, false),
                    MoneyEngine.ValidatedPostingLine("acc-9030", "USD", -10_000L, "540.000000", -5_400_000L, true),
                    MoneyEngine.ValidatedPostingLine("acc-1020", "SAR", 10_000L, "145.000000", 1_450_000L, false),
                    MoneyEngine.ValidatedPostingLine("acc-9020", "SAR", -10_000L, "140.000000", -1_400_000L, true),
                    MoneyEngine.ValidatedPostingLine("acc-9010", "YER", 6_800_000L, "1.000000", 6_800_000L, true),
                    MoneyEngine.ValidatedPostingLine("acc-1010", "YER", -6_800_000L, "1.000000", -6_800_000L, false)
                )
            )
        }
    }

    @Test
    fun computesOpeningBalancePriorToFromDateInTrialBalanceAndAccountStatement() {
        val yer = CurrencyEntity("co-1", "YER", "ريال يمني", "Yemeni Rial", "ر.ي", 2, 0, true)
        val cash = LedgerAccountEntity("acc-cash", "co-1", "1010", "الصندوق", "Cash", "asset", "debit", "YER", false)
        val cap = LedgerAccountEntity("acc-cap", "co-1", "3010", "رأس المال", "Capital", "equity", "credit", "YER", false)
        val rev = LedgerAccountEntity("acc-rev", "co-1", "4010", "المبيعات", "Sales", "revenue", "credit", "YER", false)

        val je1 = JournalEntryEntity("je-1", "co-1", "fp-1", 1L, "2026-01-10", "Opening Capital", "k1", "h1", 1L, null, "u1", "2026-01-10T00:00:00Z")
        val je2 = JournalEntryEntity("je-2", "co-1", "fp-1", 2L, "2026-02-05", "Feb Sale", "k2", "h2", 2L, null, "u1", "2026-02-05T00:00:00Z")
        val je3 = JournalEntryEntity("je-3", "co-1", "fp-1", 3L, "2026-03-01", "Mar Sale", "k3", "h3", 3L, null, "u1", "2026-03-01T00:00:00Z")

        val postings = listOf(
            PostingEntity("p1", "co-1", "je-1", "acc-cash", 1, "YER", 100_000L, "1.000000", 100_000L, ""),
            PostingEntity("p2", "co-1", "je-1", "acc-cap", 2, "YER", -100_000L, "1.000000", -100_000L, ""),
            PostingEntity("p3", "co-1", "je-2", "acc-cash", 1, "YER", 50_000L, "1.000000", 50_000L, ""),
            PostingEntity("p4", "co-1", "je-2", "acc-rev", 2, "YER", -50_000L, "1.000000", -50_000L, ""),
            PostingEntity("p5", "co-1", "je-3", "acc-cash", 1, "YER", 25_000L, "1.000000", 25_000L, ""),
            PostingEntity("p6", "co-1", "je-3", "acc-rev", 2, "YER", -25_000L, "1.000000", -25_000L, "")
        )

        val tbFeb = ReportCalculator.computeTrialBalanceWithPeriod(
            accounts = listOf(cash, cap, rev),
            currencies = listOf(yer),
            entries = listOf(je1, je2, je3),
            postings = postings,
            fromDate = "2026-02-01",
            toDate = "2026-02-28"
        )
        val cashTb = tbFeb.first { it.accountId == "acc-cash" }
        assertEquals(100_000L, cashTb.openingBalanceMinor)
        assertEquals(50_000L, cashTb.totalDebitMinor)
        assertEquals(0L, cashTb.totalCreditMinor)
        assertEquals(150_000L, cashTb.netBalanceMinor)

        val stmtFeb = ReportCalculator.computeAccountStatementWithOpening(
            accountId = "acc-cash",
            entries = listOf(je1, je2, je3),
            postings = postings,
            fromDate = "2026-02-01",
            toDate = "2026-02-28"
        )
        assertEquals(100_000L, stmtFeb.openingBalanceMinor)
        assertEquals(1, stmtFeb.lines.size)
        assertEquals(150_000L, stmtFeb.lines.first().runningBalanceMinor)
        assertEquals(150_000L, stmtFeb.closingBalanceMinor)
    }
}
