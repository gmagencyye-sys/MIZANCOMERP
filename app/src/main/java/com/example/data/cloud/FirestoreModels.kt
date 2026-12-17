package com.example.data.cloud

import androidx.annotation.Keep
import com.google.firebase.Timestamp
import com.google.firebase.firestore.DocumentId
import com.google.firebase.firestore.IgnoreExtraProperties
import com.google.firebase.firestore.ServerTimestamp

@Keep
@IgnoreExtraProperties
data class CloudUserProfile(
    @DocumentId val id: String = "",
    val uid: String = "",
    val displayName: String = "",
    val email: String = "",
    val activeWorkspaceId: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@Keep
@IgnoreExtraProperties
data class CloudWorkspace(
    @DocumentId val id: String = "",
    val ownerUid: String = "",
    val companyLocalId: String = "",
    val legalNameAr: String = "",
    val legalNameEn: String = "",
    val baseCurrencyCode: String = "",
    val baseCurrencyMinorUnitScale: Int = 2,
    val businessSize: String = "shop",
    val enabledModulesCsv: String = "",
    val country: String = "",
    val taxNumber: String = "",
    val memberUids: List<String> = emptyList(),
    val lastJoinedInviteCode: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@Keep
@IgnoreExtraProperties
data class CloudWorkspaceMember(
    @DocumentId val id: String = "",
    val workspaceId: String = "",
    val uid: String = "",
    val displayNameAr: String = "",
    val email: String = "",
    val role: String = "operator", // owner | admin | accountant | operator | viewer
    val branchId: String = "",
    val active: Boolean = true,
    val inviteCode: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@Keep
@IgnoreExtraProperties
data class CloudPostingLine(
    val lineNo: Int = 1,
    val accountId: String = "",
    val currencyCode: String = "",
    val amountMinor: Long = 0L,
    val exchangeRate: String = "1.000000",
    val baseAmountMinor: Long = 0L,
    val memo: String = ""
)

/**
 * Append-only cloud mirror of a posted double-entry journal entry with embedded balanced lines.
 * Protected by Firestore rules: allow update, delete: if false;
 */
@Keep
@IgnoreExtraProperties
data class CloudJournalEntry(
    @DocumentId val id: String = "",
    val workspaceId: String = "",
    val companyId: String = "",
    val entryNumber: Long = 0L,
    val displayNumber: String = "",
    val entryDate: String = "",
    val description: String = "",
    val idempotencyKey: String = "",
    val requestHash: String = "",
    val reversalOfId: String = "",
    val branchId: String = "",
    val createdByUid: String = "",
    val lines: List<CloudPostingLine> = emptyList(),
    @ServerTimestamp val createdAt: Timestamp? = null
)

@Keep
@IgnoreExtraProperties
data class CloudInvoice(
    @DocumentId val id: String = "",
    val workspaceId: String = "",
    val companyId: String = "",
    val invoiceType: String = "sales",
    val invoiceNumber: String = "",
    val partyId: String = "",
    val issueDate: String = "",
    val dueDate: String = "",
    val currencyCode: String = "",
    val subtotalMinor: Long = 0L,
    val taxMinor: Long = 0L,
    val totalMinor: Long = 0L,
    val paidMinor: Long = 0L,
    val status: String = "posted",
    val branchId: String = "",
    val idempotencyKey: String = "",
    val requestHash: String = "",
    val createdByUid: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@Keep
@IgnoreExtraProperties
data class CloudBranch(
    @DocumentId val id: String = "",
    val workspaceId: String = "",
    val companyId: String = "",
    val code: String = "B01",
    val nameAr: String = "",
    val nameEn: String = "",
    val city: String = "",
    val phone: String = "",
    val managerName: String = "",
    val mainBranch: Boolean = false,
    val active: Boolean = true,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@Keep
@IgnoreExtraProperties
data class CloudInviteCode(
    @DocumentId val id: String = "",
    val inviteCode: String = "",
    val workspaceId: String = "",
    val companyLocalId: String = "",
    val companyNameAr: String = "",
    val baseCurrencyCode: String = "",
    val baseCurrencyMinorUnitScale: Int = 2,
    val country: String = "",
    val employeeNameAr: String = "",
    val role: String = "operator",
    val branchId: String = "",
    val ownerUid: String = "",
    val status: String = "active", // active | claimed | revoked
    val claimedByUid: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)
