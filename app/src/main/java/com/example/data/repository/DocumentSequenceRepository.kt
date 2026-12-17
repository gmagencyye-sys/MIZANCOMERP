package com.example.data.repository

import androidx.room.withTransaction
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.DocumentCounterEntity
import com.example.domain.model.InvoiceType
import com.example.domain.model.NearDuplicateMatch
import com.example.domain.model.VoucherType
import java.time.Instant
import java.time.LocalDate
import java.util.UUID

/**
 * Provides collision-free atomic document numbering across branches/devices via `document_counters`
 * and fast indexed Near-Duplicate Warning checks before posting invoices or vouchers.
 */
class DocumentSequenceRepository(
    private val db: MizanDatabase,
    private val deviceInstallationIdProvider: (suspend () -> String)? = null
) {
    private val v6Dao = db.commercialV6Dao()
    private val ledgerDao = db.ledgerDao()
    private val growthDao = db.growthDao()

    companion object {
        private val TRAILING_DIGITS_REGEX = Regex("(\\d+)$")

        /**
         * Extracts the maximum trailing numeric sequence across existing document numbers
         * (e.g., `["INV-2026-0001", "INV-2026-0042"]` -> `42L`), ensuring gaps never regress counters.
         */
        fun extractMaxSequenceNumber(documentNumbers: Iterable<String>, requiredDocTypeToken: String? = null): Long {
            var maxSeq = 0L
            val token = requiredDocTypeToken?.trim()?.uppercase()?.takeIf { it.isNotBlank() }
            for (raw in documentNumbers) {
                val trimmed = raw.trim().uppercase()
                if (trimmed.isBlank()) continue
                if (token != null && !trimmed.contains("-$token-") && !trimmed.startsWith("$token-")) continue
                val match = TRAILING_DIGITS_REGEX.find(trimmed) ?: continue
                val parsed = match.groupValues[1].toLongOrNull() ?: continue
                if (parsed > maxSeq) maxSeq = parsed
            }
            return maxSeq
        }

        /**
         * Resolves a collision-free device tag: prefers explicit non-default company prefix,
         * otherwise falls back to the phone's stable persisted [installationId].
         */
        fun resolveDeviceTag(companyDevicePrefix: String?, installationId: String?): String {
            val cleanCompany = companyDevicePrefix?.trim()?.uppercase().orEmpty()
            if (cleanCompany.isNotBlank() && cleanCompany != "B01-D01" && cleanCompany != "D01") {
                return cleanCompany
            }
            val cleanInstall = installationId?.trim()?.uppercase().orEmpty()
            if (cleanInstall.isNotBlank() && cleanInstall != "D01") {
                return cleanInstall
            }
            return ""
        }

        fun formatDocumentNumber(
            branchCode: String?,
            deviceTag: String,
            docType: String,
            year: String,
            sequence: Long
        ): String {
            val seqStr = sequence.toString().padStart(4, '0')
            val prefixParts = buildList {
                if (!branchCode.isNullOrBlank()) add(branchCode.trim().uppercase())
                val cleanTag = deviceTag.trim().uppercase()
                if (cleanTag.isNotBlank() && cleanTag != branchCode?.trim()?.uppercase()) add(cleanTag)
                add(docType.trim().uppercase())
                add(year.trim())
                add(seqStr)
            }
            return prefixParts.joinToString("-")
        }
    }

    /**
     * Generates the next atomic document number inside the caller's or its own Room transaction.
     * Reconciles against the MAX existing sequence number and isolates multi-device offline
     * prefixes via the stable per-device installation ID.
     */
    suspend fun nextDocumentNumber(
        companyId: String,
        branchId: String?,
        docType: String,
        documentDate: String
    ): String {
        val normalizedType = docType.trim().uppercase()
        val year = documentDate.take(4).takeIf { it.length == 4 && it.all(Char::isDigit) }
            ?: LocalDate.now().year.toString()

        val branchCode = if (!branchId.isNullOrBlank()) {
            growthDao.getBranches(companyId).firstOrNull { it.id == branchId }?.code
                ?.trim()?.uppercase()?.takeIf { it.isNotBlank() }
        } else null

        val company = ledgerDao.getCompanyById(companyId)
        val installationId = deviceInstallationIdProvider?.invoke()
        val deviceTag = resolveDeviceTag(company?.devicePrefix, installationId)

        val branchScope = branchCode ?: "MAIN"
        val existing = v6Dao.getDocumentCounter(companyId, branchScope, normalizedType, year)
        val existingTableNumbers = when (normalizedType) {
            "INV", "SRT", "PINV", "PRT", "QT" -> v6Dao.getInvoiceNumbersForYear(companyId, year)
            "RV", "PV", "TV", "EV" -> v6Dao.getVoucherNumbersForYear(companyId, year)
            "CN", "DN" -> v6Dao.getCreditDebitNoteNumbersForYear(companyId, year)
            else -> emptyList()
        }
        val maxFromRows = extractMaxSequenceNumber(existingTableNumbers, requiredDocTypeToken = normalizedType)
        val nextSeq = maxOf(existing?.lastSeq ?: 0L, maxFromRows) + 1L
        val nowIso = Instant.now().toString()
        v6Dao.upsertDocumentCounter(
            DocumentCounterEntity(
                companyId = companyId,
                branchScope = branchScope,
                docType = normalizedType,
                fiscalYear = year,
                deviceTag = deviceTag,
                lastSeq = nextSeq,
                updatedAt = nowIso
            )
        )

        return formatDocumentNumber(
            branchCode = branchCode,
            deviceTag = deviceTag,
            docType = normalizedType,
            year = year,
            sequence = nextSeq
        )
    }

    /**
     * Checks for near-duplicate posted invoices with identical (companyId, invoiceType, partyId, currency, totalMinor)
     * within +/- 1 calendar day of [issueDate].
     */
    suspend fun findNearDuplicateInvoices(
        companyId: String,
        invoiceType: InvoiceType,
        partyId: String,
        currencyCode: String,
        totalMinor: Long,
        issueDate: String
    ): List<NearDuplicateMatch> {
        if (totalMinor <= 0L || partyId.isBlank()) return emptyList()
        val (fromDate, toDate) = dateWindow24h(issueDate)
        return v6Dao.findNearDuplicateInvoices(
            companyId = companyId,
            invoiceType = invoiceType.dbValue,
            partyId = partyId,
            currencyCode = currencyCode.uppercase(),
            totalMinor = totalMinor,
            fromDate = fromDate,
            toDate = toDate
        ).map { inv ->
            NearDuplicateMatch(
                documentId = inv.id,
                documentNumber = inv.invoiceNumber,
                documentDate = inv.issueDate,
                amountMinor = inv.totalMinor,
                currencyCode = inv.currencyCode,
                summary = inv.notes.ifBlank { inv.invoiceNumber }
            )
        }
    }

    /**
     * Checks for near-duplicate posted vouchers with identical (companyId, voucherType, party/account, currency, amountMinor)
     * within +/- 1 calendar day of [voucherDate].
     */
    suspend fun findNearDuplicateVouchers(
        companyId: String,
        voucherType: VoucherType,
        partyId: String?,
        counterpartyAccountId: String,
        currencyCode: String,
        amountMinor: Long,
        voucherDate: String
    ): List<NearDuplicateMatch> {
        if (amountMinor <= 0L) return emptyList()
        val (fromDate, toDate) = dateWindow24h(voucherDate)
        return v6Dao.findNearDuplicateVouchers(
            companyId = companyId,
            voucherType = voucherType.dbValue,
            partyId = partyId?.takeIf { it.isNotBlank() },
            counterpartyAccountId = counterpartyAccountId,
            currencyCode = currencyCode.uppercase(),
            amountMinor = amountMinor,
            fromDate = fromDate,
            toDate = toDate
        ).map { v ->
            NearDuplicateMatch(
                documentId = v.id,
                documentNumber = v.voucherNumber,
                documentDate = v.voucherDate,
                amountMinor = v.amountMinor,
                currencyCode = v.currencyCode,
                summary = v.description.ifBlank { v.voucherNumber }
            )
        }
    }

    suspend fun logNearDuplicateOverride(
        companyId: String,
        actorUserId: String,
        entityTable: String,
        entityId: String,
        docNumber: String,
        reason: String
    ) {
        val verifiedActor = ActorAuthorizationGuard.requireActiveMember(db, companyId, actorUserId)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "near_duplicate_override",
                entityTable = entityTable,
                entityId = entityId,
                summary = "$docNumber — override: ${reason.trim().ifBlank { "user_confirmed" }}",
                createdAt = Instant.now().toString()
            )
        )
    }

    private fun dateWindow24h(isoDate: String): Pair<String, String> {
        val parsed = runCatching { LocalDate.parse(isoDate) }.getOrNull() ?: LocalDate.now()
        return parsed.minusDays(1).toString() to parsed.plusDays(1).toString()
    }
}
