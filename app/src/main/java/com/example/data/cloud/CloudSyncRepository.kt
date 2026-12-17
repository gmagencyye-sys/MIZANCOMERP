package com.example.data.cloud

import android.content.Context
import com.example.R
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.PendingFeedbackEntity
import com.example.data.local.entity.WorkspaceInviteEntity
import com.example.data.repository.CompanyProvisioningRepository
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.SetOptions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.tasks.await
import java.util.UUID

data class CloudUpgradeSummary(
    val workspaceId: String,
    val uploadedEntriesCount: Int,
    val uploadedInvoicesCount: Int,
    val uploadedBranchesCount: Int,
    val uploadedVouchersCount: Int = 0
)

data class ClaimedInviteResult(
    val workspaceId: String,
    val localCompanyId: String,
    val role: String,
    val companyNameAr: String
)

/**
 * Cloud multi-phone sync & team invitation repository backed by the provisioned
 * enterprise Firestore database (R.string.firestore_database_id).
 */
class CloudSyncRepository(
    private val db: FirebaseFirestore,
    private val localDb: MizanDatabase,
    private val provisioningRepo: CompanyProvisioningRepository,
    private val auth: FirebaseAuth = FirebaseAuth.getInstance()
) {
    constructor(
        context: Context,
        localDb: MizanDatabase,
        provisioningRepo: CompanyProvisioningRepository
    ) : this(
        db = FirebaseFirestore.getInstance(
            context.applicationContext.getString(R.string.firestore_database_id)
        ),
        localDb = localDb,
        provisioningRepo = provisioningRepo
    )

    private fun requireUserId(): String =
        auth.currentUser?.uid
            ?: throw IllegalStateException("يجب تسجيل الدخول بحساب جوجل قبل المزامنة السحابية")

    suspend fun upsertCurrentUserProfile(activeWorkspaceId: String = ""): Result<Unit> {
        val currentUser = auth.currentUser
        val uid = currentUser?.uid ?: return Result.failure(IllegalStateException("غير مسجل الدخول"))
        val path = "users/$uid"
        return try {
            val userRef = db.collection("users").document(uid)
            val exists = userRef.get().await().exists()
            val payload = mutableMapOf<String, Any>(
                "uid" to uid,
                "displayName" to (currentUser.displayName?.takeIf { it.isNotBlank() } ?: "مستخدم ميزان"),
                "email" to (currentUser.email ?: ""),
                "activeWorkspaceId" to activeWorkspaceId,
                "updatedAt" to FieldValue.serverTimestamp()
            )
            if (!exists) {
                payload["createdAt"] = FieldValue.serverTimestamp()
            }
            userRef.set(payload, SetOptions.merge()).await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, path)
            Result.failure(e)
        }
    }

    companion object {
        const val FIRESTORE_FINANCIAL_PROHIBITED_CODE = "FIRESTORE_FINANCIAL_LEDGER_PROHIBITED"

        fun firestoreFinancialProhibitedError(): IllegalStateException = IllegalStateException(
            "$FIRESTORE_FINANCIAL_PROHIBITED_CODE: يُمنع استخدام Firestore كدفتر مالي أو لمزامنة القيود والفواتير والسندات والعضويات (ADR-023 / CON-10). " +
                "تتم المزامنة السحابية حصراً عبر خادم MIZAN REST / PostgreSQL الموحّد."
        )
    }

    /**
     * Decommissioned under ADR-023 / CON-10: Firestore MUST NOT store or serve financial workspaces.
     * Emits an empty list safely until the unified REST / PostgreSQL workspace endpoint is connected.
     */
    fun observeUserWorkspaces(userId: String): Flow<List<CloudWorkspace>> = flow {
        require(userId.isNotBlank()) { "Authenticated UID required" }
        emit(emptyList())
    }

    /**
     * Decommissioned under ADR-023 / CON-10: Workspace membership authority lives exclusively in
     * PostgreSQL behind the unified REST backend, never in Firestore.
     */
    fun observeWorkspaceMembers(workspaceId: String): Flow<List<CloudWorkspaceMember>> = flow {
        require(workspaceId.isNotBlank()) { "Workspace ID required" }
        emit(emptyList())
    }

    /**
     * Decommissioned under ADR-023 / CON-10 & CON-11:
     * Writing local journal entries, invoices, vouchers, or branches to Firestore is strictly prohibited.
     * Fails closed without modifying any local Room records or touching Firestore.
     */
    suspend fun syncLocalCompanyToCloud(company: CompanyEntity): Result<CloudUpgradeSummary> {
        return Result.failure(firestoreFinancialProhibitedError())
    }

    /**
     * Decommissioned under ADR-023 / CON-10:
     * Workspace invitations and role grants must be issued via the unified REST / PostgreSQL backend.
     */
    suspend fun createEmployeeInvite(
        company: CompanyEntity,
        employeeNameAr: String,
        role: String,
        branchId: String?
    ): Result<WorkspaceInviteEntity> {
        return Result.failure(firestoreFinancialProhibitedError())
    }

    /**
     * Decommissioned under ADR-023 / CON-10:
     * Invite claiming and role membership binding must execute atomically on PostgreSQL via REST.
     */
    suspend fun claimEmployeeInvite(rawCode: String): Result<ClaimedInviteResult> {
        return Result.failure(firestoreFinancialProhibitedError())
    }

    /**
     * Decommissioned under ADR-023 / CON-10:
     * Invite revocation must execute on the unified REST / PostgreSQL backend.
     */
    suspend fun revokeEmployeeInvite(inviteId: String, inviteCode: String): Result<Unit> {
        return Result.failure(firestoreFinancialProhibitedError())
    }

    /**
     * Decommissioned under ADR-023 / CON-10:
     * Role and membership mutations are enforced server-side in PostgreSQL (CON-04 / CON-10).
     */
    suspend fun updateCloudMemberStatusAndRole(
        workspaceId: String,
        memberUid: String,
        newRole: String,
        active: Boolean,
        branchId: String = ""
    ): Result<Unit> {
        return Result.failure(firestoreFinancialProhibitedError())
    }

    /**
     * Reads the workspace's cloud subscription document (read-only for clients per firestore.rules).
     */
    suspend fun fetchWorkspaceSubscription(workspaceId: String): Result<Pair<String, String>?> {
        if (workspaceId.isBlank() || auth.currentUser == null) return Result.success(null)
        val path = "workspaces/$workspaceId/subscription/current"
        return try {
            val doc = db.collection("workspaces").document(workspaceId)
                .collection("subscription").document("current")
                .get().await()
            if (!doc.exists()) {
                Result.success(null)
            } else {
                val tier = doc.getString("planTier") ?: "free"
                val expiry = doc.getString("expiryDateIso") ?: ""
                Result.success(tier to expiry)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Mirrors monthly Freemium quota usage counter to Firestore for multi-device consistency.
     */
    suspend fun mirrorQuotaCounterToCloud(
        workspaceId: String,
        periodKey: String,
        opsUsed: Int,
        pdfUsed: Int,
        aiScansUsed: Int,
        aiAdvisorUsed: Int = 0,
        bonusOpsFromAds: Int,
        bonusPdfFromAds: Int,
        bonusCatalogFromAds: Int,
        bonusRentalContractsFromAds: Int
    ): Result<Unit> {
        if (workspaceId.isBlank() || auth.currentUser == null) return Result.success(Unit)
        return try {
            val payload = mapOf(
                "periodKey" to periodKey,
                "opsUsed" to opsUsed,
                "pdfUsed" to pdfUsed,
                "aiScansUsed" to aiScansUsed,
                "aiAdvisorUsed" to aiAdvisorUsed,
                "bonusOpsFromAds" to bonusOpsFromAds,
                "bonusPdfFromAds" to bonusPdfFromAds,
                "bonusCatalogFromAds" to bonusCatalogFromAds,
                "bonusRentalContractsFromAds" to bonusRentalContractsFromAds,
                "updatedAt" to FieldValue.serverTimestamp()
            )
            db.collection("workspaces").document(workspaceId)
                .collection("quotaUsage").document(periodKey)
                .set(payload, SetOptions.merge()).await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Submits a beta feedback / suggestion report to Firestore beta_feedback (Google-signed-in users ONLY).
     * Never calls signInAnonymously().
     */
    suspend fun submitBetaFeedbackToCloud(
        category: String,
        message: String,
        appVersion: String,
        uiMode: String,
        screenName: String
    ): Result<String> {
        val currentUser = auth.currentUser
            ?: return Result.failure(IllegalStateException("LOCAL_ONLY_NO_FIREBASE_AUTH"))
        val docId = "fb_${UUID.randomUUID().toString().take(12)}"
        val path = "beta_feedback/$docId"
        return try {
            val payload = mapOf(
                "uid" to currentUser.uid,
                "category" to category,
                "message" to message.take(2000),
                "appVersion" to appVersion,
                "uiMode" to uiMode,
                "screenName" to screenName,
                "createdAt" to FieldValue.serverTimestamp()
            )
            db.collection("beta_feedback").document(docId).set(payload).await()
            Result.success(docId)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, path)
            Result.failure(e)
        }
    }

    /**
     * Persists a local beta feedback record in Room via the repository boundary (AUD-06).
     */
    suspend fun saveLocalFeedback(entry: PendingFeedbackEntity): PendingFeedbackEntity {
        localDb.rentalAndMonetizationDao().upsertFeedback(entry)
        return entry
    }

    fun observeLocalFeedbackHistory(): Flow<List<PendingFeedbackEntity>> =
        localDb.rentalAndMonetizationDao().observeFeedbackHistory()

    /**
     * Decommissioned under ADR-023 / CON-10:
     * Cloud workspace financial recovery must pull exclusively from PostgreSQL via the unified REST API,
     * never from Firestore. Fails closed until the REST sync backend is connected.
     */
    suspend fun restoreCloudWorkspacesAfterReinstall(): Result<Pair<String, String>?> {
        return Result.failure(firestoreFinancialProhibitedError())
    }
}
