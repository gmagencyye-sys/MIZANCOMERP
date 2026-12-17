package com.example.domain.reports

import com.example.data.local.entity.InventoryItemEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.JournalEntryEntity
import com.example.data.local.entity.PartyEntity
import com.example.data.local.entity.PostingEntity
import com.example.data.local.entity.StockMovementEntity
import com.example.data.local.entity.TreasuryAccountEntity
import com.example.data.local.entity.VoucherEntity
import com.example.domain.money.MoneyEngine

enum class DailyMovementCategory {
    ALL,
    INVOICES,
    VOUCHERS,
    LEDGER,
    INVENTORY
}

enum class DailyDatePreset {
    TODAY,
    YESTERDAY,
    LAST_7_DAYS,
    ALL
}

data class DailyMovementRow(
    val id: String,
    val category: DailyMovementCategory,
    val date: String,
    val createdAt: String,
    val referenceNumber: String,
    val titleAr: String,
    val titleEn: String,
    val subtitleAr: String,
    val subtitleEn: String,
    val amountMinor: Long,
    val baseAmountMinor: Long,
    val currencyCode: String,
    val statusBadgeAr: String,
    val statusBadgeEn: String,
    val isInflow: Boolean? = null,
    val linkedJournalEntryId: String? = null
)

data class DailyMovementsSummary(
    val rows: List<DailyMovementRow>,
    val totalCount: Int,
    val invoiceCount: Int,
    val voucherCount: Int,
    val ledgerCount: Int,
    val inventoryCount: Int,
    val salesBaseMinor: Long,
    val purchasesBaseMinor: Long,
    val receiptsBaseMinor: Long,
    val paymentsBaseMinor: Long,
    val netCashFlowBaseMinor: Long
)

/**
 * Pure JVM-testable aggregator combining invoices, vouchers, journal entries, and stock movements
 * into a unified chronological daily audit feed with exact Long base-currency KPI totals.
 */
object DailyMovementsAggregator {

    fun aggregate(
        fromDate: String?,
        toDate: String?,
        category: DailyMovementCategory,
        searchQuery: String,
        baseCurrencyCode: String,
        baseCurrencyScale: Int,
        currencyScales: Map<String, Int>,
        invoices: List<InvoiceEntity>,
        vouchers: List<VoucherEntity>,
        journalEntries: List<JournalEntryEntity>,
        postings: List<PostingEntity>,
        stockMovements: List<StockMovementEntity>,
        parties: List<PartyEntity>,
        treasuries: List<TreasuryAccountEntity>,
        items: List<InventoryItemEntity>
    ): DailyMovementsSummary {
        val partyById = parties.associateBy { it.id }
        val treasuryById = treasuries.associateBy { it.id }
        val itemById = items.associateBy { it.id }
        val postingsByEntryId = postings.groupBy { it.journalEntryId }
        val query = searchQuery.trim().lowercase()

        fun inDateWindow(date: String): Boolean {
            if (fromDate != null && date < fromDate) return false
            if (toDate != null && date > toDate) return false
            return true
        }

        fun toBaseMinor(amountMinor: Long, currencyCode: String, exchangeRate: String): Long {
            if (currencyCode == baseCurrencyCode) return amountMinor
            val srcScale = currencyScales[currencyCode] ?: 2
            return runCatching {
                MoneyEngine.convertMinorToBase(
                    amountMinor = amountMinor,
                    exchangeRate = exchangeRate,
                    currencyScale = srcScale,
                    baseScale = baseCurrencyScale
                )
            }.getOrDefault(amountMinor)
        }

        val allRows = mutableListOf<DailyMovementRow>()
        var salesBaseMinor = 0L
        var purchasesBaseMinor = 0L
        var receiptsBaseMinor = 0L
        var paymentsBaseMinor = 0L
        var invoiceCount = 0
        var voucherCount = 0
        var ledgerCount = 0
        var inventoryCount = 0

        invoices.asSequence()
            .filter { inDateWindow(it.issueDate) }
            .forEach { inv ->
                val party = partyById[inv.partyId]
                val baseAmt = toBaseMinor(inv.totalMinor, inv.currencyCode, inv.exchangeRate)
                val (typeAr, typeEn, isInflow) = when (inv.invoiceType) {
                    "sales" -> Triple("فاتورة مبيعات", "Sales Invoice", true)
                    "sales_return" -> Triple("مرتجع مبيعات", "Sales Return", false)
                    "purchase" -> Triple("فاتورة مشتريات", "Purchase Invoice", false)
                    "purchase_return" -> Triple("مرتجع مشتريات", "Purchase Return", true)
                    else -> Triple("فاتورة", "Invoice", null)
                }
                if (inv.status != "draft" && inv.status != "void") {
                    when (inv.invoiceType) {
                        "sales" -> salesBaseMinor = MoneyEngine.safeAdd(salesBaseMinor, baseAmt)
                        "sales_return" -> salesBaseMinor = MoneyEngine.safeAdd(salesBaseMinor, -baseAmt)
                        "purchase" -> purchasesBaseMinor = MoneyEngine.safeAdd(purchasesBaseMinor, baseAmt)
                        "purchase_return" -> purchasesBaseMinor = MoneyEngine.safeAdd(purchasesBaseMinor, -baseAmt)
                    }
                }
                invoiceCount++
                allRows += DailyMovementRow(
                    id = "inv:${inv.id}",
                    category = DailyMovementCategory.INVOICES,
                    date = inv.issueDate,
                    createdAt = inv.createdAt,
                    referenceNumber = inv.invoiceNumber,
                    titleAr = "$typeAr — ${party?.nameAr ?: "طرف تجاري"}",
                    titleEn = "$typeEn — ${party?.nameEn ?: "Party"}",
                    subtitleAr = inv.notes.ifBlank { "طريقة الدفع: ${inv.paymentMethod}" },
                    subtitleEn = inv.notes.ifBlank { "Payment: ${inv.paymentMethod}" },
                    amountMinor = inv.totalMinor,
                    baseAmountMinor = baseAmt,
                    currencyCode = inv.currencyCode,
                    statusBadgeAr = invoiceStatusAr(inv.status),
                    statusBadgeEn = inv.status,
                    isInflow = isInflow,
                    linkedJournalEntryId = inv.journalEntryId
                )
            }

        vouchers.asSequence()
            .filter { inDateWindow(it.voucherDate) }
            .forEach { v ->
                val srcTr = treasuryById[v.treasuryAccountId]
                val dstTr = v.targetTreasuryAccountId?.let { treasuryById[it] }
                val party = v.partyId?.let { partyById[it] }
                val baseAmt = toBaseMinor(v.amountMinor, v.currencyCode, v.exchangeRate)
                val (typeAr, typeEn, isInflow) = when (v.voucherType) {
                    "receipt" -> Triple("سند قبض", "Receipt Voucher", true)
                    "payment" -> Triple("سند صرف", "Payment Voucher", false)
                    "expense" -> Triple("سند مصروف", "Expense Voucher", false)
                    "transfer" -> Triple(
                        if (!v.targetCurrencyCode.isNullOrBlank() && v.targetCurrencyCode != v.currencyCode) {
                            "صرف عملات"
                        } else {
                            "تحويل خزينة"
                        },
                        if (!v.targetCurrencyCode.isNullOrBlank() && v.targetCurrencyCode != v.currencyCode) {
                            "FX Exchange"
                        } else {
                            "Treasury Transfer"
                        },
                        null
                    )
                    else -> Triple("سند مالي", "Voucher", null)
                }
                when (v.voucherType) {
                    "receipt" -> receiptsBaseMinor = MoneyEngine.safeAdd(receiptsBaseMinor, baseAmt)
                    "payment", "expense" -> paymentsBaseMinor = MoneyEngine.safeAdd(paymentsBaseMinor, baseAmt)
                }
                voucherCount++
                val subAr = buildString {
                    append(srcTr?.nameAr ?: "الخزينة")
                    if (dstTr != null) append(" ← ${dstTr.nameAr}")
                    if (party != null) append(" • ${party.nameAr}")
                    if (v.description.isNotBlank()) append(" • ${v.description}")
                }
                val subEn = buildString {
                    append(srcTr?.nameEn ?: "Treasury")
                    if (dstTr != null) append(" -> ${dstTr.nameEn}")
                    if (party != null) append(" • ${party.nameEn}")
                    if (v.description.isNotBlank()) append(" • ${v.description}")
                }
                allRows += DailyMovementRow(
                    id = "vch:${v.id}",
                    category = DailyMovementCategory.VOUCHERS,
                    date = v.voucherDate,
                    createdAt = v.createdAt,
                    referenceNumber = v.voucherNumber,
                    titleAr = typeAr,
                    titleEn = typeEn,
                    subtitleAr = subAr,
                    subtitleEn = subEn,
                    amountMinor = v.amountMinor,
                    baseAmountMinor = baseAmt,
                    currencyCode = v.currencyCode,
                    statusBadgeAr = if (v.reconciled) "مطابق" else "مرحّل",
                    statusBadgeEn = if (v.reconciled) "Reconciled" else "Posted",
                    isInflow = isInflow,
                    linkedJournalEntryId = v.journalEntryId
                )
            }

        journalEntries.asSequence()
            .filter { inDateWindow(it.entryDate) }
            .forEach { je ->
                val jePostings = postingsByEntryId[je.id].orEmpty()
                val debitTotalBase = jePostings
                    .filter { it.baseAmountMinor > 0L }
                    .fold(0L) { acc, p -> MoneyEngine.safeAdd(acc, p.baseAmountMinor) }
                ledgerCount++
                val displayRef = je.displayNumber?.takeIf { it.isNotBlank() } ?: "JE-${je.entryNumber}"
                allRows += DailyMovementRow(
                    id = "je:${je.id}",
                    category = DailyMovementCategory.LEDGER,
                    date = je.entryDate,
                    createdAt = je.createdAt,
                    referenceNumber = displayRef,
                    titleAr = if (je.reversalOfId != null) "قيد عكسي" else "قيد محاسبي",
                    titleEn = if (je.reversalOfId != null) "Reversal Entry" else "Journal Entry",
                    subtitleAr = "${je.description} (${jePostings.size} سطور)",
                    subtitleEn = "${je.description} (${jePostings.size} lines)",
                    amountMinor = debitTotalBase,
                    baseAmountMinor = debitTotalBase,
                    currencyCode = baseCurrencyCode,
                    statusBadgeAr = if (je.reversalOfId != null) "عكسي" else "متوازن",
                    statusBadgeEn = if (je.reversalOfId != null) "Reversal" else "Balanced",
                    isInflow = null,
                    linkedJournalEntryId = je.id
                )
            }

        stockMovements.asSequence()
            .filter { inDateWindow(it.movementDate) }
            .forEach { sm ->
                val item = itemById[sm.itemId]
                val qtyFormatted = MoneyEngine.formatQtyScaled(kotlin.math.abs(sm.qtyDeltaScaled))
                val isIn = sm.qtyDeltaScaled > 0L
                val dirAr = if (isIn) "وارد مخزني" else "صادر مخزني"
                val dirEn = if (isIn) "Stock In" else "Stock Out"
                inventoryCount++
                allRows += DailyMovementRow(
                    id = "sm:${sm.id}",
                    category = DailyMovementCategory.INVENTORY,
                    date = sm.movementDate,
                    createdAt = sm.createdAt,
                    referenceNumber = sm.referenceNo.ifBlank { sm.movementType },
                    titleAr = "$dirAr — ${item?.nameAr ?: "صنف"}",
                    titleEn = "$dirEn — ${item?.nameEn ?: "Item"}",
                    subtitleAr = "الكمية: $qtyFormatted ${item?.unitAr ?: ""} • النوع: ${sm.movementType}",
                    subtitleEn = "Qty: $qtyFormatted • Type: ${sm.movementType}",
                    amountMinor = sm.totalCostMinor,
                    baseAmountMinor = sm.totalCostMinor,
                    currencyCode = item?.currencyCode ?: baseCurrencyCode,
                    statusBadgeAr = if (isIn) "+$qtyFormatted" else "-$qtyFormatted",
                    statusBadgeEn = if (isIn) "+$qtyFormatted" else "-$qtyFormatted",
                    isInflow = isIn,
                    linkedJournalEntryId = sm.journalEntryId
                )
            }

        val filtered = allRows
            .asSequence()
            .filter { row -> category == DailyMovementCategory.ALL || row.category == category }
            .filter { row ->
                query.isEmpty() ||
                    row.referenceNumber.lowercase().contains(query) ||
                    row.titleAr.lowercase().contains(query) ||
                    row.titleEn.lowercase().contains(query) ||
                    row.subtitleAr.lowercase().contains(query) ||
                    row.subtitleEn.lowercase().contains(query) ||
                    row.currencyCode.lowercase().contains(query)
            }
            .sortedWith(compareByDescending<DailyMovementRow> { it.date }.thenByDescending { it.createdAt })
            .toList()

        return DailyMovementsSummary(
            rows = filtered,
            totalCount = allRows.size,
            invoiceCount = invoiceCount,
            voucherCount = voucherCount,
            ledgerCount = ledgerCount,
            inventoryCount = inventoryCount,
            salesBaseMinor = salesBaseMinor,
            purchasesBaseMinor = purchasesBaseMinor,
            receiptsBaseMinor = receiptsBaseMinor,
            paymentsBaseMinor = paymentsBaseMinor,
            netCashFlowBaseMinor = MoneyEngine.safeAdd(receiptsBaseMinor, -paymentsBaseMinor)
        )
    }

    private fun invoiceStatusAr(status: String): String = when (status) {
        "draft" -> "مسودة"
        "posted" -> "مرحّلة"
        "partially_paid" -> "مدفوعة جزئياً"
        "paid" -> "مسدّدة"
        "void" -> "ملغاة"
        else -> status
    }
}
