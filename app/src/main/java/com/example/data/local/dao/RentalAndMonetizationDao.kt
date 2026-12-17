package com.example.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Update
import com.example.data.local.entity.LocalLicenseStateEntity
import com.example.data.local.entity.PendingFeedbackEntity
import com.example.data.local.entity.QuotaUsageCounterEntity
import com.example.data.local.entity.RentalAssetEntity
import com.example.data.local.entity.RentalContractEntity
import com.example.data.local.entity.RentalInstallmentEntity
import com.example.data.local.entity.RentalMaintenanceLogEntity
import kotlinx.coroutines.flow.Flow

/**
 * SQL-aggregated per-asset profitability & capital recovery metrics (pure Long minor units).
 */
data class AssetProfitabilitySqlRow(
    val assetId: String,
    val assetNameAr: String,
    val assetType: String,
    val uniqueIdentifier: String,
    val currencyCode: String,
    val status: String,
    val purchaseCostMinor: Long,
    val bookValueMinor: Long,
    val collectedRentMinor: Long,
    val maintenanceCostMinor: Long,
    val activeContractsCount: Int
) {
    val netProfitMinor: Long
        get() = collectedRentMinor - maintenanceCostMinor

    /**
     * Capital recovery percentage in basis points (10000 = 100.00%) using pure integer BigInteger math.
     */
    val capitalRecoveryBps: Long
        get() {
            if (purchaseCostMinor <= 0L) return 0L
            return (java.math.BigInteger.valueOf(netProfitMinor)
                .multiply(java.math.BigInteger.valueOf(10_000L))
                .divide(java.math.BigInteger.valueOf(purchaseCostMinor)))
                .toLong()
        }
}

@Dao
interface RentalAndMonetizationDao {

    // --- Rental Assets ---
    @Query("SELECT * FROM rental_assets WHERE companyId = :companyId AND isActive = 1 ORDER BY createdAt DESC")
    fun observeRentalAssets(companyId: String): Flow<List<RentalAssetEntity>>

    @Query("SELECT * FROM rental_assets WHERE companyId = :companyId AND isActive = 1 ORDER BY createdAt DESC")
    suspend fun getRentalAssets(companyId: String): List<RentalAssetEntity>

    @Query("SELECT * FROM rental_assets WHERE id = :assetId LIMIT 1")
    suspend fun getRentalAssetById(assetId: String): RentalAssetEntity?

    @Query("SELECT COUNT(*) FROM rental_assets WHERE companyId = :companyId AND isActive = 1")
    suspend fun countActiveRentalAssets(companyId: String): Int

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertRentalAsset(asset: RentalAssetEntity)

    @Update
    suspend fun updateRentalAsset(asset: RentalAssetEntity)

    // --- Rental Contracts ---
    @Query("SELECT * FROM rental_contracts WHERE companyId = :companyId ORDER BY createdAt DESC")
    fun observeRentalContracts(companyId: String): Flow<List<RentalContractEntity>>

    @Query("SELECT * FROM rental_contracts WHERE companyId = :companyId ORDER BY createdAt DESC")
    suspend fun getRentalContracts(companyId: String): List<RentalContractEntity>

    @Query("SELECT * FROM rental_contracts WHERE id = :contractId LIMIT 1")
    suspend fun getRentalContractById(contractId: String): RentalContractEntity?

    @Query("SELECT COUNT(*) FROM rental_contracts WHERE companyId = :companyId AND status = 'active'")
    suspend fun countActiveRentalContracts(companyId: String): Int

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertRentalContract(contract: RentalContractEntity)

    @Update
    suspend fun updateRentalContract(contract: RentalContractEntity)

    // --- Rental Installments ---
    @Query("SELECT * FROM rental_installments WHERE companyId = :companyId ORDER BY dueDate ASC, sequenceNo ASC")
    fun observeRentalInstallments(companyId: String): Flow<List<RentalInstallmentEntity>>

    @Query("SELECT * FROM rental_installments WHERE contractId = :contractId ORDER BY sequenceNo ASC")
    suspend fun getInstallmentsForContract(contractId: String): List<RentalInstallmentEntity>

    @Query("SELECT * FROM rental_installments WHERE id = :installmentId LIMIT 1")
    suspend fun getRentalInstallmentById(installmentId: String): RentalInstallmentEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertRentalInstallments(items: List<RentalInstallmentEntity>)

    @Update
    suspend fun updateRentalInstallment(item: RentalInstallmentEntity)

    // --- Rental Maintenance & Operating Costs ---
    @Query("SELECT * FROM rental_maintenance_logs WHERE companyId = :companyId ORDER BY expenseDate DESC, createdAt DESC")
    fun observeMaintenanceLogs(companyId: String): Flow<List<RentalMaintenanceLogEntity>>

    @Query("SELECT * FROM rental_maintenance_logs WHERE companyId = :companyId ORDER BY expenseDate DESC")
    suspend fun getMaintenanceLogs(companyId: String): List<RentalMaintenanceLogEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertMaintenanceLog(log: RentalMaintenanceLogEntity)

    // --- SQL Per-Asset Profitability & Ledger Balance Guard ---
    @Query(
        """
        SELECT
            a.id AS assetId,
            a.nameAr AS assetNameAr,
            a.assetType AS assetType,
            a.uniqueIdentifier AS uniqueIdentifier,
            a.currencyCode AS currencyCode,
            a.status AS status,
            a.purchaseCostMinor AS purchaseCostMinor,
            a.bookValueMinor AS bookValueMinor,
            COALESCE((SELECT SUM(c.paidAmountMinor) FROM rental_contracts c WHERE c.companyId = a.companyId AND c.assetId = a.id), 0) AS collectedRentMinor,
            COALESCE((SELECT SUM(m.costMinor) FROM rental_maintenance_logs m WHERE m.companyId = a.companyId AND m.assetId = a.id), 0) AS maintenanceCostMinor,
            COALESCE((SELECT COUNT(*) FROM rental_contracts c WHERE c.companyId = a.companyId AND c.assetId = a.id AND c.status = 'active'), 0) AS activeContractsCount
        FROM rental_assets a
        WHERE a.companyId = :companyId AND a.isActive = 1
        ORDER BY collectedRentMinor DESC, a.createdAt DESC
        """
    )
    fun observeAssetProfitability(companyId: String): Flow<List<AssetProfitabilitySqlRow>>

    /**
     * Verifies net debit balance of account 1250 (or any asset account) directly from posted ledger postings
     * before ownership-transfer derecognition so account 1250 can never turn negative.
     */
    @Query(
        """
        SELECT COALESCE(SUM(p.amountMinor), 0)
        FROM postings p
        WHERE p.companyId = :companyId AND p.accountId = :accountId
        """
    )
    suspend fun getAccountNetBalanceMinor(companyId: String, accountId: String): Long

    // --- Freemium Quota Usage Counters ---
    @Query("SELECT * FROM quota_usage_counters WHERE companyId = :companyId AND periodKey = :periodKey LIMIT 1")
    fun observeQuotaCounter(companyId: String, periodKey: String): Flow<QuotaUsageCounterEntity?>

    @Query("SELECT * FROM quota_usage_counters WHERE companyId = :companyId AND periodKey = :periodKey LIMIT 1")
    suspend fun getQuotaCounter(companyId: String, periodKey: String): QuotaUsageCounterEntity?

    @Query("SELECT COALESCE(SUM(aiScansUsed), 0) FROM quota_usage_counters WHERE companyId = :companyId")
    suspend fun getTotalAiScansUsed(companyId: String): Int

    @Query("SELECT MIN(firstMonthStartedAt) FROM quota_usage_counters WHERE companyId = :companyId")
    suspend fun getEarliestMonthKey(companyId: String): String?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertQuotaCounter(counter: QuotaUsageCounterEntity)

    // --- Local License State (ECDSA / Cloud Subscription) ---
    @Query("SELECT * FROM local_license_state WHERE id = 'active_license' LIMIT 1")
    fun observeLicenseState(): Flow<LocalLicenseStateEntity?>

    @Query("SELECT * FROM local_license_state WHERE id = 'active_license' LIMIT 1")
    suspend fun getLicenseState(): LocalLicenseStateEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertLicenseState(state: LocalLicenseStateEntity)

    // --- Support & Beta Feedback Queue ---
    @Query("SELECT * FROM pending_feedback_queue ORDER BY createdAt DESC")
    fun observeFeedbackHistory(): Flow<List<PendingFeedbackEntity>>

    @Query("SELECT * FROM pending_feedback_queue WHERE synced = 0 ORDER BY createdAt ASC")
    suspend fun getUnsyncedFeedback(): List<PendingFeedbackEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertFeedback(item: PendingFeedbackEntity)

    @Query("UPDATE pending_feedback_queue SET synced = 1, deliveryChannel = :channel WHERE id = :id")
    suspend fun markFeedbackSynced(id: String, channel: String)
}
