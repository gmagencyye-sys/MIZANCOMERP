package com.example.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Update
import com.example.data.local.entity.BranchEntity
import com.example.data.local.entity.InstallmentItemEntity
import com.example.data.local.entity.InstallmentPlanEntity
import com.example.data.local.entity.LocalAccountEntity
import com.example.data.local.entity.RecurringInvoiceTemplateEntity
import com.example.data.local.entity.WorkspaceInviteEntity
import kotlinx.coroutines.flow.Flow

data class BranchProfitabilitySqlRow(
    val branchId: String,
    val branchCode: String,
    val branchNameAr: String,
    val branchNameEn: String,
    val salesMinor: Long,
    val purchasesMinor: Long,
    val expensesMinor: Long,
    val invoiceCount: Int
)

@Dao
interface GrowthDao {
    // --- Local Offline Account ---
    @Query("SELECT * FROM local_accounts LIMIT 1")
    fun observeLocalAccount(): Flow<LocalAccountEntity?>

    @Query("SELECT * FROM local_accounts LIMIT 1")
    suspend fun getLocalAccount(): LocalAccountEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertLocalAccount(account: LocalAccountEntity)

    // --- Branches ---
    @Query("SELECT * FROM branches WHERE companyId = :companyId AND isActive = 1 ORDER BY isMain DESC, code ASC")
    fun observeBranches(companyId: String): Flow<List<BranchEntity>>

    @Query("SELECT * FROM branches WHERE companyId = :companyId ORDER BY isMain DESC, code ASC")
    suspend fun getBranches(companyId: String): List<BranchEntity>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertBranch(branch: BranchEntity)

    @Update
    suspend fun updateBranch(branch: BranchEntity)

    @Query(
        """
        SELECT
            b.id AS branchId,
            b.code AS branchCode,
            b.nameAr AS branchNameAr,
            b.nameEn AS branchNameEn,
            COALESCE((SELECT SUM(i.totalMinor) FROM invoices i WHERE i.companyId = b.companyId AND i.branchId = b.id AND i.invoiceType = 'sales' AND i.status != 'void'), 0) AS salesMinor,
            COALESCE((SELECT SUM(i.totalMinor) FROM invoices i WHERE i.companyId = b.companyId AND i.branchId = b.id AND i.invoiceType = 'purchase' AND i.status != 'void'), 0) AS purchasesMinor,
            COALESCE((SELECT SUM(v.amountMinor) FROM vouchers v WHERE v.companyId = b.companyId AND v.branchId = b.id AND v.voucherType = 'expense'), 0) AS expensesMinor,
            COALESCE((SELECT COUNT(*) FROM invoices i WHERE i.companyId = b.companyId AND i.branchId = b.id AND i.status != 'void'), 0) AS invoiceCount
        FROM branches b
        WHERE b.companyId = :companyId AND b.isActive = 1
        ORDER BY b.isMain DESC, salesMinor DESC
        """
    )
    fun observeBranchProfitability(companyId: String): Flow<List<BranchProfitabilitySqlRow>>

    // --- Recurring Invoices ---
    @Query("SELECT * FROM recurring_invoice_templates WHERE companyId = :companyId ORDER BY isActive DESC, nextRunDate ASC")
    fun observeRecurringTemplates(companyId: String): Flow<List<RecurringInvoiceTemplateEntity>>

    @Query("SELECT * FROM recurring_invoice_templates WHERE companyId = :companyId")
    suspend fun getRecurringTemplates(companyId: String): List<RecurringInvoiceTemplateEntity>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertRecurringTemplate(template: RecurringInvoiceTemplateEntity)

    @Update
    suspend fun updateRecurringTemplate(template: RecurringInvoiceTemplateEntity)

    // --- Installment Plans & Items ---
    @Query("SELECT * FROM installment_plans WHERE companyId = :companyId ORDER BY createdAt DESC")
    fun observeInstallmentPlans(companyId: String): Flow<List<InstallmentPlanEntity>>

    @Query("SELECT * FROM installment_items WHERE companyId = :companyId ORDER BY dueDate ASC, installmentNo ASC")
    fun observeInstallmentItems(companyId: String): Flow<List<InstallmentItemEntity>>

    @Query("SELECT * FROM installment_items WHERE companyId = :companyId AND planId = :planId ORDER BY installmentNo ASC")
    suspend fun getInstallmentItemsForPlan(companyId: String, planId: String): List<InstallmentItemEntity>

    @Query("SELECT * FROM installment_plans WHERE companyId = :companyId AND id = :planId LIMIT 1")
    suspend fun getInstallmentPlanById(companyId: String, planId: String): InstallmentPlanEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertInstallmentPlan(plan: InstallmentPlanEntity)

    @Update
    suspend fun updateInstallmentPlan(plan: InstallmentPlanEntity)

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertInstallmentItems(items: List<InstallmentItemEntity>)

    @Update
    suspend fun updateInstallmentItem(item: InstallmentItemEntity)

    // --- Cloud Employee Invites ---
    @Query("SELECT * FROM workspace_invites WHERE companyId = :companyId ORDER BY createdAt DESC")
    fun observeWorkspaceInvites(companyId: String): Flow<List<WorkspaceInviteEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertWorkspaceInvite(invite: WorkspaceInviteEntity)

    @Query("UPDATE workspace_invites SET status = :status WHERE id = :inviteId")
    suspend fun updateInviteStatus(inviteId: String, status: String)
}
