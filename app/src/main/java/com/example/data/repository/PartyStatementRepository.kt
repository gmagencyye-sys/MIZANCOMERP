package com.example.data.repository

import androidx.room.withTransaction
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.PartyEntity
import com.example.domain.model.PartyStatementEntry
import com.example.domain.model.PartyStatementReport
import com.example.domain.model.PartyType
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.MoneyEngine
import com.example.domain.security.MizanPermission
import java.time.Instant
import java.util.UUID

/**
 * Detailed Party Subledger Statement with Payment Allocations, Advance Credits,
 * Open Invoice Balance Summary, and Party Governance (Price Tier, Credit Limit, Archive).
 */
class PartyStatementRepository(
    private val db: MizanDatabase
) {
    private val ledgerDao = db.ledgerDao()
    private val commercialDao = db.commercialDao()
    private val v6Dao = db.commercialV6Dao()

    suspend fun buildPartyStatement(
        companyId: String,
        partyId: String,
        fromDate: String? = null,
        toDate: String? = null
    ): PartyStatementReport {
        val party = commercialDao.getPartyById(companyId, partyId)
            ?: throw LedgerConstraintException("23503", "Party not found.")
        val company = ledgerDao.getCompanyById(companyId)
            ?: throw LedgerConstraintException("23503", "Company not found.")
        val currencyCode = party.currencyCode.ifBlank { company.baseCurrencyCode }
        val currency = ledgerDao.getCurrency(companyId, currencyCode)
        val scale = currency?.minorUnitScale ?: 2
        val displayScale = currency?.displayScale ?: scale
        val isCustomer = party.partyType != "supplier"

        val invoices = v6Dao.getPostedInvoicesForParty(companyId, partyId)
            .filter { it.invoiceType != "quote" && it.currencyCode == currencyCode }
        val vouchers = v6Dao.getVouchersForParty(companyId, partyId)
            .filter { it.currencyCode == currencyCode }
        val notes = v6Dao.getPostedNotesForParty(companyId, partyId)
            .filter { it.currencyCode == currencyCode }
        val allocations = v6Dao.getAllocationsForParty(companyId, partyId)
            .filter { it.currencyCode == currencyCode }

        val invoiceMap = invoices.associateBy { it.id }
        val allocsByVoucher = allocations.filter { it.voucherId != null }.groupBy { it.voucherId!! }
        val allocsByInvoice = allocations.filter { it.invoiceId != null }.groupBy { it.invoiceId!! }

        data class RawEvent(
            val date: String,
            val sortKey: String,
            val docType: String,
            val docNumber: String,
            val description: String,
            val debitMinor: Long,
            val creditMinor: Long,
            val allocationSummary: String
        )

        val events = mutableListOf<RawEvent>()
        var totalInvoiced = 0L
        var totalCollectedOrPaid = 0L
        var totalReturnsAndNotes = 0L

        for (inv in invoices) {
            val isReturn = inv.invoiceType.endsWith("_return")
            val isSaleSide = inv.invoiceType == "sales" || inv.invoiceType == "sales_return"
            if (isReturn) {
                totalReturnsAndNotes = MoneyEngine.safeAdd(totalReturnsAndNotes, inv.totalMinor)
            } else {
                totalInvoiced = MoneyEngine.safeAdd(totalInvoiced, inv.totalMinor)
            }
            val debit = when {
                isSaleSide && !isReturn -> inv.totalMinor
                !isSaleSide && isReturn -> inv.totalMinor
                else -> 0L
            }
            val credit = when {
                isSaleSide && isReturn -> inv.totalMinor
                !isSaleSide && !isReturn -> inv.totalMinor
                else -> 0L
            }
            val invAllocs = allocsByInvoice[inv.id].orEmpty()
            val allocSummary = buildString {
                if (inv.paidMinor > 0L) {
                    append("مسدّد: ${MoneyEngine.formatMinor(inv.paidMinor, scale, displayScale)}")
                }
                val rem = MoneyEngine.safeAdd(inv.totalMinor, MoneyEngine.safeNegate(inv.paidMinor)).coerceAtLeast(0L)
                if (rem > 0L && !isReturn) {
                    if (isNotEmpty()) append(" | ")
                    append("متبقي: ${MoneyEngine.formatMinor(rem, scale, displayScale)}")
                }
                if (inv.advanceCreditMinor > 0L) {
                    if (isNotEmpty()) append(" | ")
                    append("دفعة مقدمة: ${MoneyEngine.formatMinor(inv.advanceCreditMinor, scale, displayScale)}")
                }
                if (invAllocs.size > 1) {
                    if (isNotEmpty()) append(" | ")
                    append("${invAllocs.size} تخصيصات")
                }
            }
            events += RawEvent(
                date = inv.issueDate,
                sortKey = "${inv.issueDate}_1_${inv.createdAt}",
                docType = if (isReturn) "return" else "invoice",
                docNumber = inv.invoiceNumber,
                description = inv.notes.ifBlank {
                    when (inv.invoiceType) {
                        "sales" -> "فاتورة مبيعات"
                        "purchase" -> "فاتورة مشتريات"
                        "sales_return" -> "مرتجع مبيعات"
                        "purchase_return" -> "مرتجع مشتريات"
                        else -> inv.invoiceType
                    }
                },
                debitMinor = debit,
                creditMinor = credit,
                allocationSummary = allocSummary
            )
            if (inv.paidMinor > 0L) {
                val immediatePaid = invAllocs
                    .filter { it.voucherId == null && !it.isAdvance && it.paymentMethod != "credit" }
                    .fold(0L) { acc, a -> MoneyEngine.safeAdd(acc, a.amountMinor) }
                val effectiveImmediate = if (immediatePaid > 0L) {
                    immediatePaid
                } else if (invAllocs.isEmpty() && inv.paymentMethod != "credit") {
                    inv.paidMinor
                } else {
                    0L
                }
                if (effectiveImmediate > 0L) {
                    totalCollectedOrPaid = MoneyEngine.safeAdd(totalCollectedOrPaid, effectiveImmediate)
                    events += RawEvent(
                        date = inv.issueDate,
                        sortKey = "${inv.issueDate}_2_${inv.createdAt}",
                        docType = "voucher",
                        docNumber = "${inv.invoiceNumber}-PAY",
                        description = "سداد مباشر مع الفاتورة (${inv.paymentMethod})",
                        debitMinor = if (isSaleSide) 0L else effectiveImmediate,
                        creditMinor = if (isSaleSide) effectiveImmediate else 0L,
                        allocationSummary = "مخصص للفاتورة ${inv.invoiceNumber}"
                    )
                }
            }
            if (inv.advanceCreditMinor > 0L) {
                totalCollectedOrPaid = MoneyEngine.safeAdd(totalCollectedOrPaid, inv.advanceCreditMinor)
                events += RawEvent(
                    date = inv.issueDate,
                    sortKey = "${inv.issueDate}_3_${inv.createdAt}",
                    docType = "advance",
                    docNumber = "${inv.invoiceNumber}-ADV",
                    description = "رصيد دفعة مقدمة ناتج عن زيادة السداد",
                    debitMinor = if (isSaleSide) 0L else inv.advanceCreditMinor,
                    creditMinor = if (isSaleSide) inv.advanceCreditMinor else 0L,
                    allocationSummary = "رصيد دائن مقدم على الحساب"
                )
            }
        }

        for (v in vouchers) {
            val isReceipt = v.voucherType == "receipt"
            totalCollectedOrPaid = MoneyEngine.safeAdd(totalCollectedOrPaid, v.amountMinor)
            val vAllocs = allocsByVoucher[v.id].orEmpty()
            val allocText = if (vAllocs.isNotEmpty()) {
                vAllocs.joinToString(" • ") { a ->
                    val invNum = a.invoiceId?.let { invoiceMap[it]?.invoiceNumber ?: it } ?: "دفعة مقدمة"
                    "$invNum (${MoneyEngine.formatMinor(a.amountMinor, scale, displayScale)})"
                }
            } else {
                v.allocationMode
            }
            events += RawEvent(
                date = v.voucherDate,
                sortKey = "${v.voucherDate}_4_${v.createdAt}",
                docType = if (v.advanceMinor > 0L && vAllocs.all { it.isAdvance }) "advance" else "voucher",
                docNumber = v.voucherNumber,
                description = v.description.ifBlank { if (isReceipt) "سند قبض" else "سند صرف" },
                debitMinor = if (isReceipt) 0L else v.amountMinor,
                creditMinor = if (isReceipt) v.amountMinor else 0L,
                allocationSummary = allocText
            )
        }

        for (n in notes) {
            val isCreditNote = n.noteType == "credit_note"
            totalReturnsAndNotes = MoneyEngine.safeAdd(totalReturnsAndNotes, n.totalMinor)
            val debit = when {
                isCustomer && !isCreditNote -> n.totalMinor
                !isCustomer && isCreditNote -> n.totalMinor
                else -> 0L
            }
            val credit = when {
                isCustomer && isCreditNote -> n.totalMinor
                !isCustomer && !isCreditNote -> n.totalMinor
                else -> 0L
            }
            events += RawEvent(
                date = n.issueDate,
                sortKey = "${n.issueDate}_5_${n.createdAt}",
                docType = n.noteType,
                docNumber = n.noteNumber,
                description = n.reason,
                debitMinor = debit,
                creditMinor = credit,
                allocationSummary = n.originalInvoiceId?.let { invoiceMap[it]?.invoiceNumber } ?: ""
            )
        }

        val sorted = events.sortedBy { it.sortKey }
        var runningBalance = 0L
        val entries = mutableListOf<PartyStatementEntry>()

        for (ev in sorted) {
            val delta = MoneyEngine.safeAdd(ev.debitMinor, MoneyEngine.safeNegate(ev.creditMinor))
            if (!fromDate.isNullOrBlank() && ev.date < fromDate) {
                runningBalance = MoneyEngine.safeAdd(runningBalance, delta)
                continue
            }
            if (!toDate.isNullOrBlank() && ev.date > toDate) {
                continue
            }
            runningBalance = MoneyEngine.safeAdd(runningBalance, delta)
            entries += PartyStatementEntry(
                date = ev.date,
                docType = ev.docType,
                docNumber = ev.docNumber,
                description = ev.description,
                currencyCode = currencyCode,
                debitMinor = ev.debitMinor,
                creditMinor = ev.creditMinor,
                runningBalanceMinor = runningBalance,
                allocationSummary = ev.allocationSummary
            )
        }

        val totalAdvances = allocations
            .filter { it.isAdvance || it.paymentMethod == "advance_credit" }
            .fold(0L) { acc, a -> MoneyEngine.safeAdd(acc, a.amountMinor) }

        val openInvoicesBalance = invoices
            .filter { !it.invoiceType.endsWith("_return") }
            .fold(0L) { acc, inv ->
                val rem = MoneyEngine.safeAdd(inv.totalMinor, MoneyEngine.safeNegate(inv.paidMinor)).coerceAtLeast(0L)
                MoneyEngine.safeAdd(acc, rem)
            }

        return PartyStatementReport(
            partyId = party.id,
            partyNameAr = party.nameAr,
            partyNameEn = party.nameEn,
            partyType = PartyType.fromDb(party.partyType),
            currencyCode = currencyCode,
            creditLimitMinor = party.creditLimitMinor,
            totalInvoicedMinor = totalInvoiced,
            totalCollectedOrPaidMinor = totalCollectedOrPaid,
            totalReturnsAndNotesMinor = totalReturnsAndNotes,
            openInvoicesBalanceMinor = openInvoicesBalance,
            advanceCreditBalanceMinor = totalAdvances,
            closingBalanceMinor = runningBalance,
            entries = entries
        )
    }

    suspend fun updatePartyGovernance(
        companyId: String,
        partyId: String,
        priceTierCode: String,
        creditLimitMinor: Long,
        isArchived: Boolean,
        actorUserId: String
    ): PartyEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAnyPermission(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permissions = setOf(MizanPermission.COMMERCIAL_INVOICE, MizanPermission.LEDGER_POST)
        )
        val party = commercialDao.getPartyById(companyId, partyId)
            ?: throw LedgerConstraintException("23503", "Party not found.")
        if (creditLimitMinor < 0L) {
            throw LedgerConstraintException("23514", "Credit limit cannot be negative.")
        }
        val updated = party.copy(
            priceTierCode = priceTierCode.trim().lowercase().ifBlank { "retail" },
            creditLimitMinor = creditLimitMinor,
            isArchived = isArchived
        )
        v6Dao.updateParty(updated)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "update_party_governance",
                entityTable = "parties",
                entityId = updated.id,
                summary = "${updated.code}: tier=${updated.priceTierCode}, credit=${updated.creditLimitMinor}, archived=${updated.isArchived}",
                createdAt = Instant.now().toString()
            )
        )
        updated
    }
}
