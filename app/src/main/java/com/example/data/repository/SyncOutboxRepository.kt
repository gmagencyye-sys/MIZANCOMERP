package com.example.data.repository

import com.example.data.cloud.CloudSyncRepository
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.SyncOutboxEntity
import com.example.domain.money.LedgerConstraintException
import com.example.domain.security.MizanPermission
import kotlinx.coroutines.flow.Flow
import java.time.Instant
import java.util.UUID

enum class SyncBadgeStatus {
    LOCAL_ONLY,
    DEMO_ISOLATED,
    SYNCED,
    PENDING,
    SYNCING,
    ERROR
}

data class SyncBadgeSummary(
    val status: SyncBadgeStatus,
    val pendingCount: Int = 0,
    val failedCount: Int = 0,
    val lastSyncedAtIso: String? = null,
    val lastMessage: String? = null
)

/**
 * Pure JVM-testable state machine determining the live TopAppBar sync badge status.
 */
object SyncBadgeStateMachine {
    fun resolve(
        isDemo: Boolean,
        isCloudSignedIn: Boolean,
        hasCloudWorkspace: Boolean,
        isSyncing: Boolean,
        pendingCount: Int,
        failedCount: Int,
        lastSyncedAtIso: String? = null,
        lastMessage: String? = null
    ): SyncBadgeSummary {
        val status = when {
            isDemo -> SyncBadgeStatus.DEMO_ISOLATED
            !isCloudSignedIn && !hasCloudWorkspace -> SyncBadgeStatus.LOCAL_ONLY
            isSyncing -> SyncBadgeStatus.SYNCING
            failedCount > 0 -> SyncBadgeStatus.ERROR
            pendingCount > 0 -> SyncBadgeStatus.PENDING
            else -> SyncBadgeStatus.SYNCED
        }
        return SyncBadgeSummary(
            status = status,
            pendingCount = pendingCount.coerceAtLeast(0),
            failedCount = failedCount.coerceAtLeast(0),
            lastSyncedAtIso = lastSyncedAtIso,
            lastMessage = lastMessage
        )
    }
}

/**
 * Sync Outbox repository (Room v8) hardened under ADR-023 / CON-10 & CON-11:
 * - Strictly separates Standalone Local Mode (`cloudWorkspaceId.isNullOrBlank()`, `LOCAL_COMMITTED`)
 *   from Cloud-Linked Mode (`CLOUD_POSTED`). Standalone ledgers never silently enqueue or flush to cloud.
 * - Requires a non-blank `idempotencyKey` and canonical SHA-256 `requestHash` on every outbox row.
 * - Never writes financial records to Firestore (fails closed until the unified REST / PostgreSQL backend is active).
 */
class SyncOutboxRepository(
    private val db: MizanDatabase,
    private val cloudSyncProvider: () -> CloudSyncRepository
) {
    private val outboxDao = db.syncOutboxV8Dao()
    private val ledgerDao = db.ledgerDao()
    private val commercialDao = db.commercialDao()
    private val growthDao = db.growthDao()

    companion object {
        const val OUTBOX_REQUEST_HASH_REQUIRED_CODE = "OUTBOX_REQUEST_HASH_REQUIRED"
        const val STANDALONE_LOCAL_ISOLATED_CODE = "STANDALONE_LOCAL_LEDGER_ISOLATED"

        fun computeCanonicalRequestHash(vararg parts: String): String {
            val canonical = parts.joinToString(separator = "|") { it.trim() }
            val digest = java.security.MessageDigest.getInstance("SHA-256")
                .digest(canonical.toByteArray(Charsets.UTF_8))
            return digest.joinToString(separator = "") { b -> "%02x".format(b) }
        }
    }

    fun observeOutbox(companyId: String): Flow<List<SyncOutboxEntity>> =
        outboxDao.observeOutbox(companyId)

    fun observePendingCount(companyId: String): Flow<Int> =
        outboxDao.observePendingCount(companyId)

    fun observeFailedCount(companyId: String): Flow<Int> =
        outboxDao.observeFailedCount(companyId)

    suspend fun enqueueMutation(
        companyId: String,
        entityType: String,
        entityId: String,
        displayRef: String,
        idempotencyKey: String,
        requestHash: String
    ) {
        val cleanCompanyId = companyId.trim()
        val cleanIdemKey = idempotencyKey.trim()
        val cleanRequestHash = requestHash.trim()
        require(cleanCompanyId.isNotEmpty()) { "companyId is required for outbox enqueue." }
        require(cleanIdemKey.isNotEmpty()) {
            "$OUTBOX_REQUEST_HASH_REQUIRED_CODE: idempotencyKey must be non-blank."
        }
        require(cleanRequestHash.isNotEmpty()) {
            "$OUTBOX_REQUEST_HASH_REQUIRED_CODE: canonical SHA-256 requestHash must be non-blank (CON-11)."
        }

        // Strict Standalone Local Mode separation (CON-11): do not enqueue standalone books for cloud sync
        val company = ledgerDao.getCompanyById(cleanCompanyId)
        if (company != null && (company.isDemo || company.cloudWorkspaceId.isNullOrBlank())) {
            return
        }

        val now = Instant.now().toString()
        outboxDao.insertIgnore(
            SyncOutboxEntity(
                id = "out-${UUID.randomUUID().toString().take(12)}",
                companyId = cleanCompanyId,
                entityType = entityType.trim(),
                entityId = entityId.trim(),
                displayRef = displayRef,
                idempotencyKey = cleanIdemKey,
                requestHash = cleanRequestHash,
                status = "pending",
                retryCount = 0,
                lastError = "",
                createdAt = now,
                updatedAt = now
            )
        )
    }

    /**
     * Scans local records for a Cloud-Linked company and queues unsynced records with canonical
     * non-blank SHA-256 request hashes.
     * Strictly skips Demo companies AND Standalone Local Mode companies (`cloudWorkspaceId.isNullOrBlank()`).
     */
    suspend fun reconcileLocalOutbox(companyId: String): Int {
        val company = ledgerDao.getCompanyById(companyId) ?: return 0
        if (company.isDemo || company.cloudWorkspaceId.isNullOrBlank()) return 0

        val now = Instant.now().toString()
        val toInsert = mutableListOf<SyncOutboxEntity>()

        val trackedEntries = outboxDao.getTrackedEntityIds(companyId, "journal_entry").toHashSet()
        ledgerDao.getJournalEntries(companyId).forEach { e ->
            if (e.id !in trackedEntries) {
                val idemKey = e.idempotencyKey.trim().ifBlank { "je:${e.id}" }
                val hash = e.requestHash.trim().ifBlank {
                    computeCanonicalRequestHash("journal_entry", companyId, e.id, e.entryNumber.toString(), e.entryDate, e.description)
                }
                toInsert += SyncOutboxEntity(
                    id = "out-je-${e.id.take(12)}-${UUID.randomUUID().toString().take(4)}",
                    companyId = companyId,
                    entityType = "journal_entry",
                    entityId = e.id,
                    displayRef = "#${e.entryNumber} ${e.description.take(28)}",
                    idempotencyKey = idemKey,
                    requestHash = hash,
                    status = "pending",
                    createdAt = e.createdAt,
                    updatedAt = now
                )
            }
        }

        val trackedInvoices = outboxDao.getTrackedEntityIds(companyId, "invoice").toHashSet()
        commercialDao.getInvoices(companyId).forEach { inv ->
            if (inv.status != "draft" && inv.id !in trackedInvoices) {
                val idemKey = inv.idempotencyKey.trim().ifBlank { "inv:${inv.id}" }
                val hash = inv.requestHash.trim().ifBlank {
                    computeCanonicalRequestHash("invoice", companyId, inv.id, inv.invoiceType, inv.invoiceNumber, inv.totalMinor.toString(), inv.currencyCode)
                }
                toInsert += SyncOutboxEntity(
                    id = "out-inv-${inv.id.take(12)}-${UUID.randomUUID().toString().take(4)}",
                    companyId = companyId,
                    entityType = "invoice",
                    entityId = inv.id,
                    displayRef = inv.invoiceNumber,
                    idempotencyKey = idemKey,
                    requestHash = hash,
                    status = "pending",
                    createdAt = inv.createdAt,
                    updatedAt = now
                )
            }
        }

        val trackedVouchers = outboxDao.getTrackedEntityIds(companyId, "voucher").toHashSet()
        commercialDao.getVouchers(companyId).forEach { v ->
            if (v.id !in trackedVouchers) {
                val idemKey = v.idempotencyKey.trim().ifBlank { "vch:${v.id}" }
                val hash = v.requestHash.trim().ifBlank {
                    computeCanonicalRequestHash("voucher", companyId, v.id, v.voucherType, v.voucherNumber, v.amountMinor.toString(), v.currencyCode)
                }
                toInsert += SyncOutboxEntity(
                    id = "out-vch-${v.id.take(12)}-${UUID.randomUUID().toString().take(4)}",
                    companyId = companyId,
                    entityType = "voucher",
                    entityId = v.id,
                    displayRef = v.voucherNumber,
                    idempotencyKey = idemKey,
                    requestHash = hash,
                    status = "pending",
                    createdAt = v.createdAt,
                    updatedAt = now
                )
            }
        }

        val trackedBranches = outboxDao.getTrackedEntityIds(companyId, "branch").toHashSet()
        growthDao.getBranches(companyId).forEach { b ->
            if (b.id !in trackedBranches) {
                val hash = computeCanonicalRequestHash(
                    "branch",
                    companyId,
                    b.id,
                    b.code,
                    b.nameAr,
                    b.nameEn,
                    b.isMain.toString(),
                    b.isActive.toString()
                )
                toInsert += SyncOutboxEntity(
                    id = "out-br-${b.id.take(12)}-${UUID.randomUUID().toString().take(4)}",
                    companyId = companyId,
                    entityType = "branch",
                    entityId = b.id,
                    displayRef = "${b.code} — ${b.nameAr}",
                    idempotencyKey = "br:${b.id}",
                    requestHash = hash,
                    status = "pending",
                    createdAt = b.createdAt,
                    updatedAt = now
                )
            }
        }

        if (toInsert.isNotEmpty()) {
            outboxDao.insertAllIgnore(toInsert)
        }
        return toInsert.size
    }

    suspend fun flushNow(companyId: String, actorUserId: String): Result<String> {
        try {
            ActorAuthorizationGuard.requireActiveMember(db, companyId, actorUserId)
        } catch (ex: LedgerConstraintException) {
            return Result.failure(ex)
        }
        val company = ledgerDao.getCompanyById(companyId)
            ?: return Result.failure(IllegalStateException("لم يتم العثور على المنشأة النشطة"))
        if (company.isDemo) {
            return Result.failure(IllegalStateException("المنشأة التجريبية معزولة ولا تُرفع للسحابة"))
        }
        if (company.cloudWorkspaceId.isNullOrBlank()) {
            return Result.failure(
                IllegalStateException(
                    "$STANDALONE_LOCAL_ISOLATED_CODE: الدفتر المحلي المستقل (LOCAL_COMMITTED) معزول عن السحابة ولا يُدمج تلقائياً (ADR-023 / CON-11)."
                )
            )
        }

        reconcileLocalOutbox(companyId)
        val now = Instant.now().toString()
        outboxDao.resetFailedToPending(companyId, now)

        val syncResult = try {
            cloudSyncProvider().syncLocalCompanyToCloud(company)
        } catch (ex: kotlinx.coroutines.CancellationException) {
            throw ex
        } catch (ex: Exception) {
            Result.failure(ex)
        }

        return syncResult.fold(
            onSuccess = { summary ->
                val doneAt = Instant.now().toString()
                outboxDao.markAllActionableSynced(companyId, doneAt)
                Result.success(
                    "تمت المزامنة السحابية: ${summary.uploadedEntriesCount} قيد، " +
                        "${summary.uploadedInvoicesCount} فاتورة، ${summary.uploadedVouchersCount} سند، ${summary.uploadedBranchesCount} فرع"
                )
            },
            onFailure = { ex ->
                val failAt = Instant.now().toString()
                val errMsg = ex.localizedMessage ?: "تعذّرت المزامنة — العمليات محفوظة محلياً"
                outboxDao.markPendingFailed(companyId, errMsg.take(200), failAt)
                Result.failure(ex)
            }
        )
    }

    suspend fun retryFailed(companyId: String, actorUserId: String): Result<String> =
        flushNow(companyId, actorUserId)

    suspend fun clearSyncedHistory(companyId: String, actorUserId: String) {
        ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.SETTINGS_MANAGE
        )
        outboxDao.purgeSynced(companyId)
    }
}
