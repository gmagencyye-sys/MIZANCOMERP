package com.example

import com.example.domain.ai.AiFinancialSnapshotFormatter
import com.example.domain.ai.AiInvoiceParser
import com.example.domain.ai.FinancialAdvisorContext
import com.example.domain.money.MoneyEngine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AiFeaturesTest {

    @Test
    fun parsesStructuredInvoiceJsonToExactLongMinorUnits() {
        val rawJson = """
            {
              "supplierName": "شركة الخليج للتوريدات",
              "invoiceDate": "2026-11-18",
              "currencyCode": "sar",
              "subtotalDecimal": "1,250.50",
              "taxDecimal": "187.58",
              "totalDecimal": "1,438.08",
              "notes": "توريد بضاعة مستودع رئيسي",
              "items": [
                { "description": "كرتون مياه", "quantity": "10", "unitPriceDecimal": "25.05" },
                { "description": "زيت طبخ", "quantity": "5", "unitPriceDecimal": "200.00" }
              ]
            }
        """.trimIndent()

        val parsed = AiInvoiceParser.parseStructuredInvoice(
            rawJson = rawJson,
            defaultCurrencyCode = "YER",
            minorUnitScale = 2
        )

        assertEquals("شركة الخليج للتوريدات", parsed.supplierName)
        assertEquals("2026-11-18", parsed.invoiceDate)
        assertEquals("SAR", parsed.currencyCode)
        assertEquals(125_050L, parsed.subtotalMinor)
        assertEquals(18_758L, parsed.taxMinor)
        assertEquals(143_808L, parsed.totalMinor)
        assertEquals(2, parsed.items.size)
        assertEquals(2_505L, parsed.items[0].unitPriceMinor)
        assertEquals(20_000L, parsed.items[1].unitPriceMinor)

        // Verify posting 1.00 unit (qtyScaled = 100L) preserves exact scanned total (no 10x bug)
        assertEquals(143_808L, MoneyEngine.computeLineGrossMinor(100L, parsed.totalMinor))
    }

    @Test
    fun handlesArabicIndicNumeralsInvalidDateAndEmptyItemsGracefully() {
        val rawJson = """
            {
              "supplierName": "",
              "invoiceDate": "invalid-date",
              "currencyCode": "",
              "subtotalDecimal": "٠",
              "taxDecimal": "٠",
              "totalDecimal": "٥٣٬٥٠٠",
              "notes": "إيصال كهرباء",
              "items": []
            }
        """.trimIndent()

        val parsed = AiInvoiceParser.parseStructuredInvoice(
            rawJson = rawJson,
            defaultCurrencyCode = "YER",
            minorUnitScale = 0,
            fallbackDate = "2026-12-09"
        )

        assertEquals("مورد غير محدد", parsed.supplierName)
        assertEquals("2026-12-09", parsed.invoiceDate)
        assertEquals("YER", parsed.currencyCode)
        assertEquals(53_500L, parsed.totalMinor)
        assertEquals(53_500L, parsed.subtotalMinor)
        assertEquals(1, parsed.items.size)
        assertEquals("إيصال كهرباء", parsed.items.first().description)
        assertEquals(53_500L, parsed.items.first().unitPriceMinor)
    }

    @Test
    fun formatsFinancialAdvisorSnapshotWithoutFloatingPoint() {
        val ctx = FinancialAdvisorContext(
            companyName = "متجر النور للتجارة",
            baseCurrencyCode = "SAR",
            minorUnitScale = 2,
            displayScale = 2,
            totalRevenueBaseMinor = 15_000_050L,
            totalExpenseBaseMinor = 9_500_025L,
            netIncomeBaseMinor = 5_500_025L,
            totalAssetsBaseMinor = 42_000_000L,
            totalLiabilitiesBaseMinor = 12_000_000L,
            endingCashBaseMinor = 8_750_000L,
            unpaidReceivablesMinor = 3_250_000L,
            unpaidPayablesMinor = 1_100_000L,
            lowStockCount = 4,
            openInvoicesCount = 7,
            postedEntriesCount = 42,
            rentalOverdueCount = 2,
            rentalExpiringCount = 1,
            isArabic = true
        )

        val summary = AiFinancialSnapshotFormatter.buildContextSummary(ctx)
        assertTrue(summary.contains("متجر النور للتجارة"))
        assertTrue(summary.contains("150,000.50 SAR"))
        assertTrue(summary.contains("95,000.25 SAR"))
        assertTrue(summary.contains("55,000.25 SAR"))
        assertTrue(summary.contains("87,500.00 SAR"))
        assertTrue(summary.contains("Low Stock Alerts: 4"))
        assertTrue(summary.contains("Rental Overdue Installments: 2"))
        assertTrue(summary.contains("Arabic"))
    }
}
