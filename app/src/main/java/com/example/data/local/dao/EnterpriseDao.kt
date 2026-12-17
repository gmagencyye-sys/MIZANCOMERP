package com.example.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Update
import com.example.data.local.entity.ApprovalRequestEntity
import com.example.data.local.entity.BackupRecordEntity
import com.example.data.local.entity.CashSessionEntity
import com.example.data.local.entity.CreditDebitNoteEntity
import com.example.data.local.entity.EmployeeEntity
import com.example.data.local.entity.ExpenseClaimEntity
import com.example.data.local.entity.FxRevaluationRunEntity
import com.example.data.local.entity.JournalDraftEntity
import com.example.data.local.entity.JournalDraftLineEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.PayrollLineEntity
import com.example.data.local.entity.PayrollRunEntity
import com.example.data.local.entity.PeriodCloseLogEntity
import com.example.data.local.entity.PostingMapEntity
import com.example.data.local.entity.TradeOrderEntity
import com.example.data.local.entity.TradeOrderLineEntity
import com.example.data.local.entity.UnitOfMeasureEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface EnterpriseDao {

    // --- Journal Drafts ---
    @Query("SELECT * FROM journal_drafts WHERE companyId = :companyId ORDER BY updatedAt DESC")
    fun observeJournalDrafts(companyId: String): Flow<List<JournalDraftEntity>>

    @Query("SELECT * FROM journal_drafts WHERE companyId = :companyId")
    suspend fun getJournalDrafts(companyId: String): List<JournalDraftEntity>

    @Query("SELECT * FROM journal_drafts WHERE companyId = :companyId AND id = :draftId LIMIT 1")
    suspend fun getJournalDraftById(companyId: String, draftId: String): JournalDraftEntity?

    @Query("SELECT COUNT(*) FROM journal_drafts WHERE companyId = :companyId AND fiscalPeriodId = :periodId AND status IN ('draft', 'validated')")
    suspend fun countOpenDraftsInPeriod(companyId: String, periodId: String): Int

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertJournalDraft(draft: JournalDraftEntity)

    @Query("DELETE FROM journal_drafts WHERE companyId = :companyId AND id = :draftId AND status != 'posted'")
    suspend fun deleteJournalDraft(companyId: String, draftId: String)

    @Query("SELECT * FROM journal_draft_lines WHERE companyId = :companyId ORDER BY lineNo ASC")
    fun observeJournalDraftLines(companyId: String): Flow<List<JournalDraftLineEntity>>

    @Query("SELECT * FROM journal_draft_lines WHERE companyId = :companyId AND draftId = :draftId ORDER BY lineNo ASC")
    suspend fun getJournalDraftLines(companyId: String, draftId: String): List<JournalDraftLineEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertJournalDraftLines(lines: List<JournalDraftLineEntity>)

    @Query("DELETE FROM journal_draft_lines WHERE companyId = :companyId AND draftId = :draftId")
    suspend fun deleteJournalDraftLines(companyId: String, draftId: String)

    // --- Posting Maps ---
    @Query("SELECT * FROM posting_maps WHERE companyId = :companyId ORDER BY mapKey ASC, version DESC")
    fun observePostingMaps(companyId: String): Flow<List<PostingMapEntity>>

    @Query("SELECT * FROM posting_maps WHERE companyId = :companyId AND mapKey = :mapKey AND isActive = 1 ORDER BY version DESC LIMIT 1")
    suspend fun getActivePostingMap(companyId: String, mapKey: String): PostingMapEntity?

    @Query("SELECT * FROM posting_maps WHERE companyId = :companyId")
    suspend fun getPostingMaps(companyId: String): List<PostingMapEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertPostingMap(map: PostingMapEntity)

    // --- Period Close & FX Revaluation Logs ---
    @Query("SELECT * FROM period_close_logs WHERE companyId = :companyId ORDER BY createdAt DESC")
    fun observePeriodCloseLogs(companyId: String): Flow<List<PeriodCloseLogEntity>>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertPeriodCloseLog(log: PeriodCloseLogEntity)

    @Query("SELECT * FROM fx_revaluation_runs WHERE companyId = :companyId ORDER BY asOfDate DESC, createdAt DESC")
    fun observeFxRevaluationRuns(companyId: String): Flow<List<FxRevaluationRunEntity>>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertFxRevaluationRun(run: FxRevaluationRunEntity)

    // --- Cash Sessions (POS / M25) ---
    @Query("SELECT * FROM cash_sessions WHERE companyId = :companyId ORDER BY openedAt DESC")
    fun observeCashSessions(companyId: String): Flow<List<CashSessionEntity>>

    @Query("SELECT * FROM cash_sessions WHERE companyId = :companyId AND status IN ('open', 'counting') ORDER BY openedAt DESC LIMIT 1")
    suspend fun getActiveCashSession(companyId: String): CashSessionEntity?

    @Query("SELECT * FROM cash_sessions WHERE companyId = :companyId AND id = :sessionId LIMIT 1")
    suspend fun getCashSessionById(companyId: String, sessionId: String): CashSessionEntity?

    @Query("SELECT COUNT(*) FROM cash_sessions WHERE companyId = :companyId")
    suspend fun countCashSessions(companyId: String): Int

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertCashSession(session: CashSessionEntity)

    @Update
    suspend fun updateCashSession(session: CashSessionEntity)

    // --- Trade Lifecycle Orders (Quotations, Sales Orders, Purchase Orders, Goods Receipts) ---
    @Query("SELECT * FROM trade_orders WHERE companyId = :companyId ORDER BY orderDate DESC, createdAt DESC")
    fun observeTradeOrders(companyId: String): Flow<List<TradeOrderEntity>>

    @Query("SELECT * FROM trade_orders WHERE companyId = :companyId AND id = :orderId LIMIT 1")
    suspend fun getTradeOrderById(companyId: String, orderId: String): TradeOrderEntity?

    @Query("SELECT COUNT(*) FROM trade_orders WHERE companyId = :companyId AND orderType = :orderType")
    suspend fun countTradeOrdersByType(companyId: String, orderType: String): Int

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertTradeOrder(order: TradeOrderEntity)

    @Update
    suspend fun updateTradeOrder(order: TradeOrderEntity)

    @Query("SELECT * FROM trade_order_lines WHERE companyId = :companyId ORDER BY lineNo ASC")
    fun observeTradeOrderLines(companyId: String): Flow<List<TradeOrderLineEntity>>

    @Query("SELECT * FROM trade_order_lines WHERE companyId = :companyId AND orderId = :orderId ORDER BY lineNo ASC")
    suspend fun getTradeOrderLines(companyId: String, orderId: String): List<TradeOrderLineEntity>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertTradeOrderLines(lines: List<TradeOrderLineEntity>)

    // --- Credit / Debit Notes ---
    @Query("SELECT * FROM credit_debit_notes WHERE companyId = :companyId ORDER BY issueDate DESC, createdAt DESC")
    fun observeCreditDebitNotes(companyId: String): Flow<List<CreditDebitNoteEntity>>

    @Query("SELECT * FROM credit_debit_notes WHERE companyId = :companyId AND id = :noteId LIMIT 1")
    suspend fun getCreditDebitNoteById(companyId: String, noteId: String): CreditDebitNoteEntity?

    @Query("SELECT COUNT(*) FROM credit_debit_notes WHERE companyId = :companyId AND noteType = :noteType")
    suspend fun countCreditDebitNotesByType(companyId: String, noteType: String): Int

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertCreditDebitNote(note: CreditDebitNoteEntity)

    @Update
    suspend fun updateCreditDebitNote(note: CreditDebitNoteEntity)

    // --- Units of Measure (M22) ---
    @Query("SELECT * FROM units_of_measure WHERE companyId = :companyId ORDER BY code ASC")
    fun observeUnitsOfMeasure(companyId: String): Flow<List<UnitOfMeasureEntity>>

    @Query("SELECT * FROM units_of_measure WHERE companyId = :companyId AND code = :code LIMIT 1")
    suspend fun getUnitOfMeasure(companyId: String, code: String): UnitOfMeasureEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertUnitOfMeasure(uom: UnitOfMeasureEntity)

    // --- HR Employees & Payroll (M36/M37/M38) ---
    @Query("SELECT * FROM employees WHERE companyId = :companyId ORDER BY employeeCode ASC")
    fun observeEmployees(companyId: String): Flow<List<EmployeeEntity>>

    @Query("SELECT * FROM employees WHERE companyId = :companyId AND status = 'active' ORDER BY employeeCode ASC")
    suspend fun getActiveEmployees(companyId: String): List<EmployeeEntity>

    @Query("SELECT * FROM employees WHERE companyId = :companyId AND id = :employeeId LIMIT 1")
    suspend fun getEmployeeById(companyId: String, employeeId: String): EmployeeEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertEmployee(employee: EmployeeEntity)

    @Update
    suspend fun updateEmployee(employee: EmployeeEntity)

    @Query("SELECT * FROM payroll_runs WHERE companyId = :companyId ORDER BY periodMonth DESC, createdAt DESC")
    fun observePayrollRuns(companyId: String): Flow<List<PayrollRunEntity>>

    @Query("SELECT * FROM payroll_runs WHERE companyId = :companyId AND id = :runId LIMIT 1")
    suspend fun getPayrollRunById(companyId: String, runId: String): PayrollRunEntity?

    @Query("SELECT COUNT(*) FROM payroll_runs WHERE companyId = :companyId")
    suspend fun countPayrollRuns(companyId: String): Int

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertPayrollRun(run: PayrollRunEntity)

    @Update
    suspend fun updatePayrollRun(run: PayrollRunEntity)

    @Query("SELECT * FROM payroll_lines WHERE companyId = :companyId ORDER BY employeeCode ASC")
    fun observePayrollLines(companyId: String): Flow<List<PayrollLineEntity>>

    @Query("SELECT * FROM payroll_lines WHERE companyId = :companyId AND payrollRunId = :runId ORDER BY employeeCode ASC")
    suspend fun getPayrollLines(companyId: String, runId: String): List<PayrollLineEntity>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertPayrollLines(lines: List<PayrollLineEntity>)

    // --- Expense Claims (M34) ---
    @Query("SELECT * FROM expense_claims WHERE companyId = :companyId ORDER BY claimDate DESC, createdAt DESC")
    fun observeExpenseClaims(companyId: String): Flow<List<ExpenseClaimEntity>>

    @Query("SELECT * FROM expense_claims WHERE companyId = :companyId AND id = :claimId LIMIT 1")
    suspend fun getExpenseClaimById(companyId: String, claimId: String): ExpenseClaimEntity?

    @Query("SELECT COUNT(*) FROM expense_claims WHERE companyId = :companyId")
    suspend fun countExpenseClaims(companyId: String): Int

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertExpenseClaim(claim: ExpenseClaimEntity)

    @Update
    suspend fun updateExpenseClaim(claim: ExpenseClaimEntity)

    // --- Local RBAC Users (Doc 08) ---
    @Query("SELECT * FROM local_users WHERE companyId = :companyId ORDER BY role ASC, displayNameAr ASC")
    fun observeLocalUsers(companyId: String): Flow<List<LocalUserEntity>>

    @Query("SELECT * FROM local_users WHERE companyId = :companyId")
    suspend fun getLocalUsers(companyId: String): List<LocalUserEntity>

    @Query("SELECT * FROM local_users WHERE companyId = :companyId AND id = :userId LIMIT 1")
    suspend fun getLocalUserById(companyId: String, userId: String): LocalUserEntity?

    @Query("SELECT COUNT(*) FROM local_users WHERE companyId = :companyId AND role = 'owner' AND isActive = 1")
    suspend fun countActiveOwners(companyId: String): Int

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertLocalUser(user: LocalUserEntity)

    @Update
    suspend fun updateLocalUser(user: LocalUserEntity)

    // --- Maker-Checker Approval Requests (M45) ---
    @Query("SELECT * FROM approval_requests WHERE companyId = :companyId ORDER BY requestedAt DESC")
    fun observeApprovalRequests(companyId: String): Flow<List<ApprovalRequestEntity>>

    @Query("SELECT * FROM approval_requests WHERE companyId = :companyId AND id = :requestId LIMIT 1")
    suspend fun getApprovalRequestById(companyId: String, requestId: String): ApprovalRequestEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertApprovalRequest(request: ApprovalRequestEntity)

    @Update
    suspend fun updateApprovalRequest(request: ApprovalRequestEntity)

    // --- Encrypted Backup Records (M56) ---
    @Query("SELECT * FROM backup_records WHERE companyId = :companyId ORDER BY createdAt DESC")
    fun observeBackupRecords(companyId: String): Flow<List<BackupRecordEntity>>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertBackupRecord(record: BackupRecordEntity)
}
