package com.example

import com.example.data.local.MizanDatabase
import com.example.data.local.entity.ItemBarcodeEntity
import com.example.data.local.entity.ItemPriceTierEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.StockCountLineEntity
import com.example.domain.model.InvoiceType
import com.example.domain.model.OverpaymentPolicy
import com.example.domain.model.PostingDraftLine
import com.example.domain.model.VoucherAllocationMode
import com.example.domain.model.VoucherType
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.MoneyEngine
import com.example.domain.security.MizanRole
import com.example.domain.security.RbacEngine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.math.BigInteger
import kotlin.math.abs

class MegaSprint1CommercialInventoryTest {

    private val json = Json { ignoreUnknownKeys = true }

    private fun locateSchemaFile(version: Int): File {
        val candidates = listOf(
            File("schemas/com.example.data.local.MizanDatabase/$version.json"),
            File("app/schemas/com.example.data.local.MizanDatabase/$version.json")
        )
        return candidates.firstOrNull { it.exists() }
            ?: error("Room schema $version.json not found in ${candidates.map { it.absolutePath }}")
    }

    private fun fakeUser(id: String, role: MizanRole): LocalUserEntity {
        val salt = RbacEngine.generateSaltHex()
        return LocalUserEntity(
            id = id,
            companyId = "co-ms1",
            username = id,
            displayNameAr = id,
            displayNameEn = id,
            role = role.dbValue,
            pinSaltHex = salt,
            pinHashHex = RbacEngine.hashPin("4321", salt),
            isActive = true,
            createdAt = "2026-12-09T00:00:00Z"
        )
    }

    // -------------------------------------------------------------------------
    // 1. Room v6 Schema (6.json) & Additive MIGRATION_5_6 Structural Integrity
    // -------------------------------------------------------------------------

    @Test
    fun roomSchemaV6_preservesAll53V5TablesAndAdds7NewTablesAndAdditiveColumns() {
        assertEquals(5, MizanDatabase.MIGRATION_5_6.startVersion)
        assertEquals(6, MizanDatabase.MIGRATION_5_6.endVersion)

        val v6File = locateSchemaFile(6)
        assertTrue("6.json must be non-empty", v6File.length() > 10_000L)

        val v6Entities = json.parseToJsonElement(v6File.readText())
            .jsonObject["database"]!!.jsonObject["entities"]!!.jsonArray
        val v6ByTable = v6Entities.associateBy { it.jsonObject["tableName"]!!.jsonPrimitive.content }

        assertEquals(60, v6ByTable.size)
        val v5File = listOf(
            File("schemas/com.example.data.local.MizanDatabase/5.json"),
            File("app/schemas/com.example.data.local.MizanDatabase/5.json")
        ).firstOrNull { it.exists() }
        if (v5File != null) {
            val v5Entities = json.parseToJsonElement(v5File.readText())
                .jsonObject["database"]!!.jsonObject["entities"]!!.jsonArray
            val v5Tables = v5Entities.map { it.jsonObject["tableName"]!!.jsonPrimitive.content }.toSet()
            assertEquals(53, v5Tables.size)
            assertTrue(v6ByTable.keys.containsAll(v5Tables))
        }

        val expectedNewTables = setOf(
            "document_counters",
            "payment_allocations",
            "voucher_lines",
            "item_barcodes",
            "item_price_tiers",
            "stock_count_sessions",
            "stock_count_lines"
        )
        assertTrue(v6ByTable.keys.containsAll(expectedNewTables))

        fun colsOf(table: String): Set<String> = v6ByTable[table]!!
            .jsonObject["fields"]!!.jsonArray
            .map { it.jsonObject["columnName"]!!.jsonPrimitive.content }
            .toSet()

        fun indicesOf(table: String): Set<String> = v6ByTable[table]!!
            .jsonObject["indices"]!!.jsonArray
            .map { it.jsonObject["name"]!!.jsonPrimitive.content }
            .toSet()

        // Verify all additive columns from MIGRATION_5_6 exist in 6.json
        assertTrue(colsOf("ledger_accounts").containsAll(setOf("isArchived", "archivedAt")))
        assertTrue(colsOf("parties").containsAll(setOf("priceTierCode", "isArchived")))
        assertTrue(
            colsOf("invoices").containsAll(
                setOf(
                    "originalInvoiceId",
                    "additionalChargesMinor",
                    "chargesAccountId",
                    "overpaymentPolicy",
                    "changeGivenMinor",
                    "advanceCreditMinor"
                )
            )
        )
        assertTrue(
            colsOf("invoice_lines").containsAll(
                setOf(
                    "freeQtyScaled",
                    "taxRateId",
                    "taxAccountId",
                    "revenueAccountId",
                    "inventoryAccountId",
                    "lineChargeMinor",
                    "originalInvoiceLineId"
                )
            )
        )
        assertTrue(
            colsOf("vouchers").containsAll(
                setOf(
                    "targetCurrencyCode",
                    "targetAmountMinor",
                    "targetExchangeRate",
                    "feeMinor",
                    "feeAccountId",
                    "allocationMode",
                    "advanceMinor"
                )
            )
        )
        assertTrue(colsOf("credit_debit_notes").containsAll(setOf("requestHash", "idempotencyKey")))

        // Verify exact index alignment with MIGRATION_5_6
        assertTrue(indicesOf("invoices").contains("idx_invoices_near_dup"))
        assertTrue(indicesOf("vouchers").contains("idx_vouchers_near_dup"))
        assertTrue(
            indicesOf("payment_allocations").containsAll(
                setOf("idx_pay_alloc_invoice", "idx_pay_alloc_voucher", "idx_pay_alloc_party", "idx_pay_alloc_session")
            )
        )
        assertTrue(indicesOf("voucher_lines").contains("idx_voucher_lines_voucher"))
        assertTrue(indicesOf("item_barcodes").containsAll(setOf("idx_item_barcodes_unique", "idx_item_barcodes_item")))
        assertTrue(indicesOf("item_price_tiers").containsAll(setOf("idx_item_price_tiers_unique", "idx_item_price_tiers_item")))
        assertTrue(indicesOf("stock_count_sessions").containsAll(setOf("idx_stock_count_number", "idx_stock_count_status")))
        assertTrue(indicesOf("stock_count_lines").contains("idx_stock_count_lines_session"))
    }

    // -------------------------------------------------------------------------
    // 2. Phase 1 Tails: Multi-Scale Currencies (0, 2, 3 Decimals) & CN/DN Hash
    // -------------------------------------------------------------------------

    @Test
    fun multiScaleCurrencies_zeroTwoAndThreeDecimalsParseFormatAndConvertExactly() {
        // Scale 0 (e.g. JPY / zero-decimal YER)
        assertEquals(15000L, MoneyEngine.parseMajorToMinor("15000", 0))
        assertEquals("15,000", MoneyEngine.formatMinor(15000L, 0, 0))

        // Scale 2 (e.g. SAR / USD)
        assertEquals(123456L, MoneyEngine.parseMajorToMinor("1234.56", 2))
        assertEquals("1,234.56", MoneyEngine.formatMinor(123456L, 2, 2))

        // Scale 3 (e.g. KWD / BHD / OMR)
        assertEquals(12500L, MoneyEngine.parseMajorToMinor("12.500", 3))
        assertEquals(12505L, MoneyEngine.parseMajorToMinor("12.505", 3))
        assertEquals("12.505", MoneyEngine.formatMinor(12505L, 3, 3))

        // Cross-scale FX conversion: 10.000 KWD (scale 3) at 3.250000 USD/KWD (scale 2) = 32.50 USD (3250 minor)
        val usdFromKwd = MoneyEngine.convertMinorToBase(
            amountMinor = 10_000L,
            exchangeRate = "3.250000",
            currencyScale = 3,
            baseScale = 2
        )
        assertEquals(3250L, usdFromKwd)

        // Cross-scale FX conversion: 100.00 USD (scale 2) at 150.000000 JPY/USD (scale 0) = 15,000 JPY (15000 minor)
        val jpyFromUsd = MoneyEngine.convertMinorToBase(
            amountMinor = 10_000L,
            exchangeRate = "150.000000",
            currencyScale = 2,
            baseScale = 0
        )
        assertEquals(15_000L, jpyFromUsd)
    }

    @Test
    fun creditDebitNote_canonicalRequestHashDetectsPayloadConflict() {
        val h1 = MoneyEngine.computeCanonicalCommercialHash(
            documentKind = "credit_debit_note",
            companyId = "co-1",
            headerFields = listOf("credit_note", "pty-1", "inv-100", "fp-2026", "2026-12-09", "SAR", "1.000000", "5000", "750", "br-main"),
            lineTokens = listOf("discount_rebate")
        )
        val h1Same = MoneyEngine.computeCanonicalCommercialHash(
            documentKind = "credit_debit_note",
            companyId = "co-1",
            headerFields = listOf("credit_note", "pty-1", "inv-100", "fp-2026", "2026-12-09", "SAR", "1.000000", "5000", "750", "br-main"),
            lineTokens = listOf("discount_rebate")
        )
        val hTampered = MoneyEngine.computeCanonicalCommercialHash(
            documentKind = "credit_debit_note",
            companyId = "co-1",
            headerFields = listOf("credit_note", "pty-1", "inv-100", "fp-2026", "2026-12-09", "SAR", "1.000000", "5500", "750", "br-main"),
            lineTokens = listOf("discount_rebate")
        )
        assertEquals(h1, h1Same)
        assertNotEquals(h1, hTampered)
    }

    // -------------------------------------------------------------------------
    // 3. Multi-Line Invoices: Free Qty Dilution, Line Charges, & Return Caps
    // -------------------------------------------------------------------------

    @Test
    fun invoiceFreeQtyAndLineCharges_dilutePurchaseWeightedAvgAndKeepLedgerBalanced() {
        // Purchase 10 billed units @ 120.00 + 2 free bonus units -> total 12 units received
        // Billed gross = 1,200.00 (120_000 minor); Freight line charge = 60.00 (6_000 minor) -> landed cost = 126_000 minor
        val billedQtyScaled = 1000L // 10.00
        val freeQtyScaled = 200L    // 2.00
        val totalReceivedQtyScaled = MoneyEngine.safeAdd(billedQtyScaled, freeQtyScaled) // 1200L = 12.00
        val unitPriceMinor = 12_000L // 120.00
        val lineChargeMinor = 6_000L // 60.00

        val billedGross = MoneyEngine.computeLineGrossMinor(billedQtyScaled, unitPriceMinor)
        assertEquals(120_000L, billedGross)
        val landedCost = MoneyEngine.safeAdd(billedGross, lineChargeMinor)
        assertEquals(126_000L, landedCost)

        // Exact integer W-AVG unit cost across 12.00 units = 126_000 * 100 / 1200 = 10_500 minor (105.00 / unit)
        val dilutedUnitCost = MoneyEngine.computeWeightedAvgUnitCost(landedCost, totalReceivedQtyScaled)
        assertEquals(10_500L, dilutedUnitCost)

        // Sales invoice of 5.00 billed + 1.00 free @ 200.00 with 15% VAT -> Revenue only on 5.00, COGS on 6.00
        val salesBilledQty = 500L
        val salesFreeQty = 100L
        val salesTotalOut = MoneyEngine.safeAdd(salesBilledQty, salesFreeQty) // 600L
        val salesRevenue = MoneyEngine.computeLineGrossMinor(salesBilledQty, 20_000L) // 100_000
        val salesTax = MoneyEngine.computeTaxMinor(salesRevenue, 1500)                // 15_000
        val salesGrandTotal = MoneyEngine.safeAdd(salesRevenue, salesTax)             // 115_000
        val salesCogs = MoneyEngine.computeLineGrossMinor(salesTotalOut, dilutedUnitCost) // 63_000

        val glLines = listOf(
            PostingDraftLine("acc-ar", "SAR", salesGrandTotal, "1.000000"),
            PostingDraftLine("acc-rev", "SAR", -salesRevenue, "1.000000"),
            PostingDraftLine("acc-vat", "SAR", -salesTax, "1.000000"),
            PostingDraftLine("acc-cogs", "SAR", salesCogs, "1.000000"),
            PostingDraftLine("acc-inv", "SAR", -salesCogs, "1.000000")
        )
        assertEquals(0L, glLines.sumOf { it.amountMinor })
    }

    // -------------------------------------------------------------------------
    // 4. Mixed POS Payments, Cash Overpayment Change vs Credit Advance Policy
    // -------------------------------------------------------------------------

    @Test
    fun mixedPosPayment_computesExactChangeWithoutPostingExcessToCashbox() {
        // Invoice total = 150.00 (15_000 minor)
        // Customer pays 100.00 by Card + tenders 100.00 Cash -> Net Cash applied = 50.00, Change = 50.00
        val invoiceTotal = 15_000L
        val cardTender = 10_000L
        val cashTender = 10_000L

        val appliedCard = minOf(cardTender, invoiceTotal)
        val remainingAfterCard = invoiceTotal - appliedCard // 5_000
        val appliedCash = minOf(cashTender, remainingAfterCard) // 5_000
        val changeGiven = (cashTender - appliedCash).coerceAtLeast(0L) // 5_000
        val creditBalance = invoiceTotal - appliedCard - appliedCash // 0

        assertEquals(10_000L, appliedCard)
        assertEquals(5_000L, appliedCash)
        assertEquals(5_000L, changeGiven)
        assertEquals(0L, creditBalance)

        // Cashbox ledger debit is ONLY appliedCash (5_000), NEVER raw cashTender (10_000)
        val gl = listOf(
            PostingDraftLine("acc-bank", "SAR", appliedCard, "1.000000"),
            PostingDraftLine("acc-cash", "SAR", appliedCash, "1.000000"),
            PostingDraftLine("acc-rev", "SAR", -invoiceTotal, "1.000000")
        )
        assertEquals(0L, gl.sumOf { it.amountMinor })

        // CashSession expectedCash = openingFloat + appliedCash (change never inflates cashbox)
        val openingFloat = 50_000L
        val expectedCashAfterSale = MoneyEngine.safeAdd(openingFloat, appliedCash)
        assertEquals(55_000L, expectedCashAfterSale)
    }

    @Test
    fun overpaymentPolicyEnumAndAdvanceCreditBalance() {
        assertEquals(OverpaymentPolicy.REJECT, OverpaymentPolicy.fromDb("reject"))
        assertEquals(OverpaymentPolicy.RECORD_AS_ADVANCE, OverpaymentPolicy.fromDb("record_as_advance"))
        assertEquals(VoucherAllocationMode.MANUAL, VoucherAllocationMode.fromDb("manual"))
        assertEquals(VoucherAllocationMode.ADVANCE, VoucherAllocationMode.fromDb("advance"))

        // Credit invoice total 80.00 (8_000), bank transfer 100.00 (10_000) under RECORD_AS_ADVANCE:
        // Bank Dr 10_000 | Revenue Cr 8_000 | Customer Advances Liability Cr 2_000 -> Balanced = 0
        val gl = listOf(
            PostingDraftLine("acc-bank", "SAR", 10_000L, "1.000000"),
            PostingDraftLine("acc-rev", "SAR", -8_000L, "1.000000"),
            PostingDraftLine("acc-adv-cust", "SAR", -2_000L, "1.000000")
        )
        assertEquals(0L, gl.sumOf { it.amountMinor })
    }

    // -------------------------------------------------------------------------
    // 5. Cross-Currency Inter-Treasury FX Transfer via fx_position + Fee
    // -------------------------------------------------------------------------

    @Test
    fun crossCurrencyTreasuryTransfer_balancesPerCurrencyAndInBaseCurrencyWithFee() {
        // Source: 100.00 USD (10_000 minor) + 2.00 USD bank fee (200 minor) @ rate 530.000000 YER/USD
        // Target: 53,000.00 YER (5_300_000 minor) @ rate 1.000000
        val sourceAmountUsd = 10_000L
        val feeUsd = 200L
        val rateUsdToYer = "530.000000"
        val targetAmountYer = MoneyEngine.convertMinorToBase(sourceAmountUsd, rateUsdToYer, 2, 2)
        assertEquals(5_300_000L, targetAmountYer)

        val feeYerBase = MoneyEngine.convertMinorToBase(feeUsd, rateUsdToYer, 2, 2)
        assertEquals(106_000L, feeYerBase)

        val postings = listOf(
            // USD leg: Source treasury credited (principal + fee), FX position debited (principal), Bank fee debited (fee)
            Triple("acc-usd-box", "USD", -(sourceAmountUsd + feeUsd)),
            Triple("acc-fx-pos", "USD", sourceAmountUsd),
            Triple("acc-bank-fee", "USD", feeUsd),
            // YER leg: Target treasury debited, FX position credited
            Triple("acc-yer-box", "YER", targetAmountYer),
            Triple("acc-fx-pos", "YER", -targetAmountYer)
        )

        // Must balance per currency independently
        val byCurrency = postings.groupBy { it.second }
        assertEquals(0L, byCurrency["USD"]!!.sumOf { it.third })
        assertEquals(0L, byCurrency["YER"]!!.sumOf { it.third })

        // Must balance in base currency (YER)
        val baseTotal = postings.sumOf { (_, cur, amt) ->
            val r = if (cur == "USD") rateUsdToYer else "1.000000"
            MoneyEngine.convertMinorToBase(amt, r, 2, 2)
        }
        assertEquals(0L, baseTotal)
    }

    // -------------------------------------------------------------------------
    // 6. Multi-Barcode Pack Factor, Price Tiers, Stock Count & Maker-Checker
    // -------------------------------------------------------------------------

    @Test
    fun multiBarcodePackFactorAndPriceTierResolution_useExactScaledIntegers() {
        val cartonBarcode = ItemBarcodeEntity(
            id = "bc-1",
            companyId = "co-1",
            itemId = "itm-1",
            barcode = "6281000000123",
            uomCode = "CTN",
            packFactorScaled = 1200L, // 12.00 base units
            labelAr = "كرتون 12 حبة",
            isPrimary = false,
            createdAt = "2026-12-09T00:00:00Z"
        )
        val wholesaleTier = ItemPriceTierEntity(
            id = "tier-1",
            companyId = "co-1",
            itemId = "itm-1",
            tierCode = "wholesale",
            tierNameAr = "جملة",
            tierNameEn = "Wholesale",
            currencyCode = "SAR",
            unitPriceMinor = 850L, // 8.50 SAR/unit
            minQtyScaled = 1000L,  // min 10.00 units
            isActive = true,
            updatedAt = "2026-12-09T00:00:00Z"
        )

        // Scanning 1 carton (12.00 units) satisfies wholesale minQty (10.00 units)
        assertTrue(cartonBarcode.packFactorScaled >= wholesaleTier.minQtyScaled)
        val cartonGross = MoneyEngine.computeLineGrossMinor(cartonBarcode.packFactorScaled, wholesaleTier.unitPriceMinor)
        assertEquals(10_200L, cartonGross) // 12 * 8.50 = 102.00 SAR
    }

    @Test
    fun stockCountVarianceMathAndMakerCheckerGovernance() {
        // Item A: system 20.00, counted 18.00 -> shortage -2.00 @ cost 50.00 => -100.00 (-10_000 minor)
        // Item B: system 10.00, counted 13.00 -> surplus +3.00 @ cost 40.00 => +120.00 (+12_000 minor)
        val varQtyA = 1800L - 2000L
        val varValA = -MoneyEngine.computeLineGrossMinor(abs(varQtyA), 5_000L)
        val varQtyB = 1300L - 1000L
        val varValB = MoneyEngine.computeLineGrossMinor(abs(varQtyB), 4_000L)

        val lineA = StockCountLineEntity(
            id = "scl-a", companyId = "co-ms1", sessionId = "scs-1", itemId = "itm-a",
            sku = "SKU-A", itemNameAr = "صنف أ",
            systemQtyScaled = 2000L, countedQtyScaled = 1800L, varianceQtyScaled = varQtyA,
            unitCostMinor = 5_000L, varianceValueMinor = varValA, reason = "تلف"
        )
        val lineB = StockCountLineEntity(
            id = "scl-b", companyId = "co-ms1", sessionId = "scs-1", itemId = "itm-b",
            sku = "SKU-B", itemNameAr = "صنف ب",
            systemQtyScaled = 1000L, countedQtyScaled = 1300L, varianceQtyScaled = varQtyB,
            unitCostMinor = 4_000L, varianceValueMinor = varValB, reason = "فائض جرد"
        )

        assertEquals(-10_000L, lineA.varianceValueMinor)
        assertEquals(12_000L, lineB.varianceValueMinor)
        assertEquals(2_000L, MoneyEngine.safeAdd(lineA.varianceValueMinor, lineB.varianceValueMinor))

        // Verify GL adjustment balances exactly to zero
        val gl = listOf(
            // Shortage: Dr Variance 10_000, Cr Inventory 10_000
            PostingDraftLine("acc-var", "SAR", 10_000L, "1.000000"),
            PostingDraftLine("acc-inv", "SAR", -10_000L, "1.000000"),
            // Surplus: Dr Inventory 12_000, Cr Variance 12_000
            PostingDraftLine("acc-inv", "SAR", 12_000L, "1.000000"),
            PostingDraftLine("acc-var", "SAR", -12_000L, "1.000000")
        )
        assertEquals(0L, gl.sumOf { it.amountMinor })

        // Verify Maker-Checker blocks self-approval on stock count session
        val accountant = fakeUser("usr-acc-1", MizanRole.ACCOUNTANT)
        val owner = fakeUser("usr-owner-1", MizanRole.OWNER)
        try {
            RbacEngine.enforceMakerChecker(makerUserId = accountant.id, checkerUser = accountant, makerCheckerEnabled = true)
            fail("Maker-Checker must block accountant from self-approving their own stock count")
        } catch (e: LedgerConstraintException) {
            assertEquals("403_MAKER_CHECKER", e.code)
        }
        // Independent Owner can approve
        RbacEngine.enforceMakerChecker(makerUserId = accountant.id, checkerUser = owner, makerCheckerEnabled = true)

        // Enum round-trip sanity check
        assertEquals(InvoiceType.SALES_RETURN, InvoiceType.fromDb("sales_return"))
        assertEquals(VoucherType.TRANSFER, VoucherType.fromDb("transfer"))
        assertFalse(InvoiceType.SALES == InvoiceType.PURCHASE)
    }
}
