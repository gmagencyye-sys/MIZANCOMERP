package com.example.data.local.entity

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey
import kotlinx.serialization.Serializable

/**
 * Rentable asset card supporting vehicles, real estate, motorcycles, equipment, or custom assets.
 * Financial cost and book value are strictly Long minor units (zero Float/Double).
 */
@Serializable
@Entity(
    tableName = "rental_assets",
    indices = [
        Index(value = ["companyId", "status"]),
        Index(value = ["companyId", "uniqueIdentifier"])
    ]
)
data class RentalAssetEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val branchId: String? = null,
    val assetType: String, // vehicle | real_estate | motorcycle | equipment | custom
    val nameAr: String,
    val nameEn: String,
    val uniqueIdentifier: String, // Plate, chassis, apt/meter no, or serial
    val currencyCode: String,
    val purchaseCostMinor: Long,
    val bookValueMinor: Long,
    val isCapitalizedInLedger: Boolean = false,
    val linkedFixedAssetId: String? = null,
    val status: String, // available | rented | maintenance | owned_transferred | defaulted
    val insuranceExpiry: String = "",
    val licenseExpiry: String = "",
    val notes: String = "",
    val isActive: Boolean = true,
    val createdAt: String
)

/**
 * Operating Rental or Lease-to-Own (Hire Purchase) contract with Tenant, Guarantor,
 * Security Deposit liability tracking, and pure Long integer totals.
 */
@Serializable
@Entity(
    tableName = "rental_contracts",
    indices = [
        Index(value = ["companyId", "status"]),
        Index(value = ["companyId", "assetId"]),
        Index(value = ["companyId", "contractNumber"], unique = true)
    ]
)
data class RentalContractEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val branchId: String? = null,
    val assetId: String,
    val tenantPartyId: String,
    val contractNumber: String,
    val contractType: String, // operating | lease_to_own
    val billingCycle: String, // hourly | daily | weekly | monthly | yearly
    val autoRenew: Boolean = false,
    val currencyCode: String,
    val rateOrTotalMinor: Long,
    val downPaymentMinor: Long = 0L,
    val balloonPaymentMinor: Long = 0L,
    val securityDepositMinor: Long = 0L,
    val depositRefundedMinor: Long = 0L,
    val depositForfeitedMinor: Long = 0L,
    val extraFeesMinor: Long = 0L,
    val installmentCount: Int = 1,
    val paidAmountMinor: Long = 0L,
    val startDate: String,
    val endDate: String,
    val guarantorName: String = "",
    val guarantorNationalId: String = "",
    val guarantorPhone: String = "",
    val status: String, // active | completed | owned_transferred | terminated | defaulted
    val notes: String = "",
    val createdAt: String
)

/**
 * Individual due installment / rent cycle linked directly to a rental contract and posted voucher/entry.
 */
@Serializable
@Entity(
    tableName = "rental_installments",
    indices = [
        Index(value = ["companyId", "contractId"]),
        Index(value = ["companyId", "status", "dueDate"])
    ]
)
data class RentalInstallmentEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val contractId: String,
    val sequenceNo: Int,
    val dueDate: String,
    val amountMinor: Long,
    val extraFeeMinor: Long = 0L,
    val paidMinor: Long = 0L,
    val status: String, // pending | partially_paid | paid | overdue | waived
    val voucherId: String? = null,
    val journalEntryId: String? = null,
    val paidAt: String? = null
)

/**
 * Per-asset maintenance, spare parts, insurance, and licensing cost record posted to ledger account 5250.
 */
@Serializable
@Entity(
    tableName = "rental_maintenance_logs",
    indices = [
        Index(value = ["companyId", "assetId"])
    ]
)
data class RentalMaintenanceLogEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val branchId: String? = null,
    val assetId: String,
    val category: String, // maintenance | spare_parts | insurance | license | other
    val description: String,
    val costMinor: Long,
    val currencyCode: String,
    val expenseDate: String,
    val journalEntryId: String? = null,
    val createdAt: String
)

/**
 * Freemium monthly quota tracker persisted locally in Room (and mirrored to Firestore when signed in).
 */
@Serializable
@Entity(
    tableName = "quota_usage_counters",
    indices = [Index(value = ["companyId", "periodKey"], unique = true)]
)
data class QuotaUsageCounterEntity(
    @PrimaryKey val id: String, // "$companyId:$periodKey"
    val companyId: String,
    val periodKey: String, // YYYY-MM
    val opsUsed: Int = 0,
    val pdfUsed: Int = 0,
    val aiScansUsed: Int = 0,
    val aiAdvisorUsed: Int = 0,
    val bonusOpsFromAds: Int = 0,
    val bonusPdfFromAds: Int = 0,
    val bonusCatalogFromAds: Int = 0,
    val bonusRentalContractsFromAds: Int = 0,
    val firstMonthStartedAt: String, // YYYY-MM
    val updatedAt: String
)

/**
 * Verified local subscription/license state (ECDSA P-256 offline code or Firestore cloud entitlement).
 * Included inside .mizanbak v3 backups so offline paid subscriptions survive uninstall/reinstall automatically.
 */
@Serializable
@Entity(tableName = "local_license_state")
data class LocalLicenseStateEntity(
    @PrimaryKey val id: String = "active_license",
    val deviceAccountId: String,
    val planTier: String = "free", // free | pro_monthly | pro_yearly | fleet
    val expiryDateIso: String = "",
    val signedActivationCode: String = "",
    val verifiedAt: String = "",
    val source: String = "free" // free | ecdsa_offline | firestore_cloud
)

/**
 * Local feedback log & offline sync queue for Support / Beta Feedback.
 */
@Serializable
@Entity(tableName = "pending_feedback_queue")
data class PendingFeedbackEntity(
    @PrimaryKey val id: String,
    val category: String, // bug | feature | accounting | subscription
    val message: String,
    val appVersion: String,
    val uiMode: String,
    val screenName: String,
    val deliveryChannel: String, // firestore | whatsapp_handoff | email_handoff | queued_offline
    val createdAt: String,
    val synced: Boolean = false
)
