package com.example

import com.example.data.local.MizanDatabase
import com.example.data.local.entity.InventoryItemEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.JournalEntryEntity
import com.example.data.local.entity.PartyEntity
import com.example.data.local.entity.PostingEntity
import com.example.data.local.entity.StockMovementEntity
import com.example.data.local.entity.TreasuryAccountEntity
import com.example.data.local.entity.VoucherEntity
import com.example.data.repository.SyncBadgeStateMachine
import com.example.data.repository.SyncBadgeStatus
import com.example.domain.money.QuickCurrencyExchangeEngine
import com.example.domain.reports.DailyMovementCategory
import com.example.domain.reports.DailyMovementsAggregator
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class MegaSprint3SyncExchangeReviewTest {

    @Test
    fun roomV8SchemaHas63TablesIncludingSyncOutboxAndPreservesAllV7Tables() {
        val schemaDir = listOf(
            File("schemas/com.example.data.local.MizanDatabase"),
            File("app/schemas/com.example.data.local.MizanDatabase")
        ).firstOrNull { it.exists() }
        assertNotNull("Room schemas directory must exist", schemaDir)

        val v8File = File(schemaDir!!, "8.json")
        assertTrue("Room v8 schema 8.json must exist", v8File.exists())

        val v8Root = Json.parseToJsonElement(v8File.readText()).jsonObject["database"]!!.jsonObject
        assertEquals(8, v8Root["version"]!!.jsonPrimitive.content.toInt())

        val v8Entities = v8Root["entities"]!!.jsonArray
        val v8TableNames = v8Entities.map { it.jsonObject["tableName"]!!.jsonPrimitive.content }.toSet()
        assertEquals("Room v8 must have exactly 63 tables", 63, v8TableNames.size)
        assertTrue("sync_outbox table must exist in v8", "sync_outbox" in v8TableNames)

        // Verify all v7 tables are preserved without dropping any
        val v7File = File(schemaDir, "7.json")
        if (v7File.exists()) {
            val v7Root = Json.parseToJsonElement(v7File.readText()).jsonObject["database"]!!.jsonObject
            val v7TableNames = v7Root["entities"]!!.jsonArray
                .map { it.jsonObject["tableName"]!!.jsonPrimitive.content }.toSet()
            assertEquals("v7 schema must have 62 tables", 62, v7TableNames.size)
            assertTrue("v8 must preserve every v7 table", v8TableNames.containsAll(v7TableNames))
            assertEquals(setOf("sync_outbox"), v8TableNames - v7TableNames)
        }

        // Verify sync_outbox indices
        val outboxEntity = v8Entities.first {
            it.jsonObject["tableName"]!!.jsonPrimitive.content == "sync_outbox"
        }.jsonObject
        val outboxIndexNames = outboxEntity["indices"]!!.jsonArray
            .map { it.jsonObject["name"]!!.jsonPrimitive.content }.toSet()
        assertTrue("idx_sync_outbox_company_status required", "idx_sync_outbox_company_status" in outboxIndexNames)
        assertTrue("idx_sync_outbox_entity required", "idx_sync_outbox_entity" in outboxIndexNames)

        // Verify MIGRATION_7_8 bounds
        assertEquals(7, MizanDatabase.MIGRATION_7_8.startVersion)
        assertEquals(8, MizanDatabase.MIGRATION_7_8.endVersion)
    }

    @Test
    fun quickCurrencyExchangeEngineComputesExactIntegerQuotesAcross0_2_3DecimalCurrencies() {
        // 1) USD (scale 2, 1 USD = 530 YER) -> YER (scale 0, base YER scale 0, 1 YER = 1 YER)
        val usdToYer = QuickCurrencyExchangeEngine.computeExchangeQuote(
            sourceCurrencyCode = "USD",
            sourceScale = 2,
            sourceAmountMinor = 10_000L, // $100.00
            sourceRateToBase = "530.000000",
            targetCurrencyCode = "YER",
            targetScale = 0,
            targetRateToBase = "1.000000",
            baseScale = 0,
            feeMinor = 0L
        )
        assertEquals(53_000L, usdToYer.sourceBaseMinor)
        assertEquals(53_000L, usdToYer.targetAmountMinor)
        assertEquals(53_000L, usdToYer.targetBaseMinor)
        assertEquals(0L, usdToYer.fxGainLossBaseMinor)
        assertEquals(
            "530.000000",
            QuickCurrencyExchangeEngine.computeCrossRateDisplay("530.000000", "1.000000")
        )

        // 2) KWD (scale 3, 1 KWD = 3.25 USD) -> USD (scale 2, base USD scale 2) with 1.000 KWD fee
        val kwdToUsd = QuickCurrencyExchangeEngine.computeExchangeQuote(
            sourceCurrencyCode = "KWD",
            sourceScale = 3,
            sourceAmountMinor = 10_000L, // 10.000 KWD exchanged
            sourceRateToBase = "3.250000",
            targetCurrencyCode = "USD",
            targetScale = 2,
            targetRateToBase = "1.000000",
            baseScale = 2,
            feeMinor = 1_000L // + 1.000 KWD fee -> net outflow 11.000 KWD
        )
        assertEquals(11_000L, kwdToUsd.netSourceOutflowMinor)
        assertEquals(3_250L, kwdToUsd.targetAmountMinor) // 10 * 3.25 = $32.50
        assertEquals(0L, kwdToUsd.fxGainLossBaseMinor)

        // 3) Custom negotiated target amount produces exact FX spread in base minor units
        val negotiated = QuickCurrencyExchangeEngine.computeExchangeQuote(
            sourceCurrencyCode = "USD",
            sourceScale = 2,
            sourceAmountMinor = 10_000L, // $100.00
            sourceRateToBase = "3.750000", // base SAR (scale 2)
            targetCurrencyCode = "SAR",
            targetScale = 2,
            targetRateToBase = "1.000000",
            baseScale = 2,
            feeMinor = 0L,
            customTargetAmountMinor = 37_800L // 378.00 SAR instead of 375.00 SAR (+3.00 SAR FX gain)
        )
        assertEquals(37_500L, negotiated.sourceBaseMinor)
        assertEquals(37_800L, negotiated.targetAmountMinor)
        assertEquals(300L, negotiated.fxGainLossBaseMinor) // +3.00 SAR gain
    }

    @Test(expected = IllegalArgumentException::class)
    fun quickCurrencyExchangeRejectsNegativeFee() {
        QuickCurrencyExchangeEngine.computeExchangeQuote(
            sourceCurrencyCode = "USD",
            sourceScale = 2,
            sourceAmountMinor = 5_000L,
            sourceRateToBase = "3.750000",
            targetCurrencyCode = "SAR",
            targetScale = 2,
            targetRateToBase = "1.000000",
            baseScale = 2,
            feeMinor = -100L
        )
    }

    @Test
    fun syncBadgeStateMachineResolvesAllSixStatesDeterministically() {
        assertEquals(
            SyncBadgeStatus.DEMO_ISOLATED,
            SyncBadgeStateMachine.resolve(true, true, true, true, 5, 2).status
        )
        assertEquals(
            SyncBadgeStatus.LOCAL_ONLY,
            SyncBadgeStateMachine.resolve(false, false, false, false, 3, 0).status
        )
        assertEquals(
            SyncBadgeStatus.SYNCING,
            SyncBadgeStateMachine.resolve(false, true, true, true, 3, 1).status
        )
        assertEquals(
            SyncBadgeStatus.ERROR,
            SyncBadgeStateMachine.resolve(false, true, true, false, 3, 2).status
        )
        assertEquals(
            SyncBadgeStatus.PENDING,
            SyncBadgeStateMachine.resolve(false, true, true, false, 4, 0).status
        )
        assertEquals(
            SyncBadgeStatus.SYNCED,
            SyncBadgeStateMachine.resolve(false, true, true, false, 0, 0).status
        )
    }

    @Test
    fun dailyMovementsAggregatorFiltersByDateCategorySearchAndComputesExactIntegerKpis() {
        val party = PartyEntity(
            id = "p1", companyId = "c1", partyType = "customer", code = "C01",
            nameAr = "عميل الأفق", nameEn = "Horizon Client", taxNumber = "", phone = "",
            email = "", address = "", currencyCode = "YER", creditLimitMinor = 0L,
            ledgerAccountId = "acc-ar"
        )
        val cashbox = TreasuryAccountEntity(
            id = "t1", companyId = "c1", accountKind = "cashbox", nameAr = "الصندوق الرئيسي",
            nameEn = "Main Cash", bankNameAr = "", ibanOrAccountNo = "CASH-01",
            currencyCode = "YER", ledgerAccountId = "acc-cash"
        )
        val item = InventoryItemEntity(
            id = "i1", companyId = "c1", sku = "SKU-1", barcode = "12345", nameAr = "سكر أبيض",
            nameEn = "Sugar", categoryAr = "مواد", unitAr = "كيس", valuationMethod = "weighted_avg",
            currencyCode = "YER", salePriceMinor = 5000L, weightedAvgCostMinor = 4000L,
            qtyOnHandScaled = 1000L, reorderLevelScaled = 200L,
            inventoryAccountId = "acc-inv", cogsAccountId = "acc-cogs", revenueAccountId = "acc-rev"
        )

        val invoices = listOf(
            InvoiceEntity(
                id = "inv1", companyId = "c1", invoiceType = "sales", invoiceNumber = "SI-001",
                partyId = "p1", fiscalPeriodId = "fp1", issueDate = "2026-12-10", dueDate = "2026-12-10",
                currencyCode = "YER", exchangeRate = "1.000000", paymentMethod = "cash",
                subtotalMinor = 10_000L, discountMinor = 0L, taxMinor = 0L, totalMinor = 10_000L,
                paidMinor = 10_000L, status = "paid", journalEntryId = "je1",
                idempotencyKey = "k-inv1", notes = "مبيعات نقدية", createdAt = "2026-12-10T10:00:00Z"
            ),
            InvoiceEntity(
                id = "inv2", companyId = "c1", invoiceType = "purchase", invoiceNumber = "PI-001",
                partyId = "p1", fiscalPeriodId = "fp1", issueDate = "2026-12-09", dueDate = "2026-12-09",
                currencyCode = "YER", exchangeRate = "1.000000", paymentMethod = "credit",
                subtotalMinor = 6_000L, discountMinor = 0L, taxMinor = 0L, totalMinor = 6_000L,
                paidMinor = 0L, status = "posted", journalEntryId = "je2",
                idempotencyKey = "k-inv2", notes = "مشتريات أمس", createdAt = "2026-12-09T09:00:00Z"
            )
        )
        val vouchers = listOf(
            VoucherEntity(
                id = "v1", companyId = "c1", voucherType = "receipt", voucherNumber = "RC-001",
                voucherDate = "2026-12-10", fiscalPeriodId = "fp1", treasuryAccountId = "t1",
                targetTreasuryAccountId = null, counterpartyAccountId = "acc-ar", partyId = "p1",
                currencyCode = "YER", exchangeRate = "1.000000", amountMinor = 15_000L,
                description = "تحصيل دفعة", journalEntryId = "je1", idempotencyKey = "k-v1",
                createdAt = "2026-12-10T11:00:00Z"
            ),
            VoucherEntity(
                id = "v2", companyId = "c1", voucherType = "expense", voucherNumber = "EX-001",
                voucherDate = "2026-12-10", fiscalPeriodId = "fp1", treasuryAccountId = "t1",
                targetTreasuryAccountId = null, counterpartyAccountId = "acc-exp", partyId = null,
                currencyCode = "YER", exchangeRate = "1.000000", amountMinor = 4_000L,
                description = "كهرباء", journalEntryId = "je1", idempotencyKey = "k-v2",
                createdAt = "2026-12-10T12:00:00Z"
            )
        )
        val entries = listOf(
            JournalEntryEntity(
                id = "je1", companyId = "c1", fiscalPeriodId = "fp1", entryNumber = 1L,
                entryDate = "2026-12-10", description = "قيد يومي", idempotencyKey = "k-je1",
                requestHash = "h1", postedTxid = 1001L, createdBy = "u1",
                createdAt = "2026-12-10T10:05:00Z"
            )
        )
        val postings = listOf(
            PostingEntity("p1", "c1", "je1", "acc-cash", 1, "YER", 10_000L, "1.000000", 10_000L, "د"),
            PostingEntity("p2", "c1", "je1", "acc-rev", 2, "YER", -10_000L, "1.000000", -10_000L, "م")
        )
        val stock = listOf(
            StockMovementEntity(
                id = "sm1", companyId = "c1", itemId = "i1", warehouseId = "w1",
                targetWarehouseId = null, movementType = "sale_out", movementDate = "2026-12-10",
                qtyDeltaScaled = -200L, unitCostMinor = 4_000L, totalCostMinor = 8_000L,
                referenceNo = "SI-001", journalEntryId = "je1", idempotencyKey = "k-sm1",
                createdAt = "2026-12-10T10:01:00Z"
            )
        )

        // Today-only window (2026-12-10) excludes yesterday's purchase PI-001
        val today = DailyMovementsAggregator.aggregate(
            fromDate = "2026-12-10",
            toDate = "2026-12-10",
            category = DailyMovementCategory.ALL,
            searchQuery = "",
            baseCurrencyCode = "YER",
            baseCurrencyScale = 0,
            currencyScales = mapOf("YER" to 0),
            invoices = invoices,
            vouchers = vouchers,
            journalEntries = entries,
            postings = postings,
            stockMovements = stock,
            parties = listOf(party),
            treasuries = listOf(cashbox),
            items = listOf(item)
        )
        assertEquals(5, today.totalCount) // 1 invoice + 2 vouchers + 1 entry + 1 stock
        assertEquals(10_000L, today.salesBaseMinor)
        assertEquals(0L, today.purchasesBaseMinor)
        assertEquals(15_000L, today.receiptsBaseMinor)
        assertEquals(4_000L, today.paymentsBaseMinor)
        assertEquals(11_000L, today.netCashFlowBaseMinor)
        assertFalse(today.rows.any { it.referenceNumber == "PI-001" })

        // Category + search filter
        val onlyExpenseSearch = DailyMovementsAggregator.aggregate(
            fromDate = null,
            toDate = null,
            category = DailyMovementCategory.VOUCHERS,
            searchQuery = "كهرباء",
            baseCurrencyCode = "YER",
            baseCurrencyScale = 0,
            currencyScales = mapOf("YER" to 0),
            invoices = invoices,
            vouchers = vouchers,
            journalEntries = entries,
            postings = postings,
            stockMovements = stock,
            parties = listOf(party),
            treasuries = listOf(cashbox),
            items = listOf(item)
        )
        assertEquals(1, onlyExpenseSearch.rows.size)
        assertEquals("EX-001", onlyExpenseSearch.rows.first().referenceNumber)
    }
}
