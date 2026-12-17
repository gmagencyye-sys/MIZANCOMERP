package com.example.data.repository

import androidx.room.withTransaction
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.ApprovalRequestEntity
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.BackupRecordEntity
import com.example.data.local.entity.EmployeeEntity
import com.example.data.local.entity.ExpenseClaimEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.PayrollLineEntity
import com.example.data.local.entity.PayrollRunEntity
import com.example.domain.model.PostJournalEntryCommand
import com.example.domain.model.PostingDraftLine
import com.example.domain.model.PostingMapKeys
import com.example.domain.money.LedgerConstraintException
import com.example.domain.money.MoneyEngine
import com.example.domain.money.OperationRequestHashGuard
import com.example.domain.security.MizanPermission
import com.example.domain.security.MizanRole
import com.example.domain.security.RbacEngine
import kotlinx.coroutines.flow.Flow
import java.time.Instant
import java.util.UUID

/**
 * Handles HR & Payroll (M36/M37/M38), Expense Claims (M34),
 * Local RBAC User Management (M48 / Doc 08), and Maker-Checker Approvals (M45).
 */
class HrAndGovernanceRepository(
    private val db: MizanDatabase,
    private val ledgerRepository: LedgerRepository,
    private val advancedAccountingRepository: AdvancedAccountingRepository,
    private val posAndTradeRepository: PosAndTradeRepository,
    private val inventoryAndGovernanceRepository: InventoryAndGovernanceRepository? = null
) {
    private val ledgerDao = db.ledgerDao()
    private val commercialDao = db.commercialDao()
    private val enterpriseDao = db.enterpriseDao()
    private val v6Dao = db.commercialV6Dao()
    private val stockCountHandler: InventoryAndGovernanceRepository
        get() = inventoryAndGovernanceRepository ?: InventoryAndGovernanceRepository(db, ledgerRepository)

    fun observeEmployees(companyId: String): Flow<List<EmployeeEntity>> =
        enterpriseDao.observeEmployees(companyId)

    fun observePayrollRuns(companyId: String): Flow<List<PayrollRunEntity>> =
        enterpriseDao.observePayrollRuns(companyId)

    fun observePayrollLines(companyId: String): Flow<List<PayrollLineEntity>> =
        enterpriseDao.observePayrollLines(companyId)

    fun observeExpenseClaims(companyId: String): Flow<List<ExpenseClaimEntity>> =
        enterpriseDao.observeExpenseClaims(companyId)

    fun observeLocalUsers(companyId: String): Flow<List<LocalUserEntity>> =
        enterpriseDao.observeLocalUsers(companyId)

    fun observeApprovalRequests(companyId: String): Flow<List<ApprovalRequestEntity>> =
        enterpriseDao.observeApprovalRequests(companyId)

    fun observeBackupRecords(companyId: String): Flow<List<BackupRecordEntity>> =
        enterpriseDao.observeBackupRecords(companyId)

    // --- HR Employees ---

    suspend fun createEmployee(
        companyId: String,
        employeeCode: String,
        nameAr: String,
        nameEn: String,
        departmentAr: String,
        jobTitleAr: String,
        phone: String,
        currencyCode: String,
        basicSalaryMinor: Long,
        allowancesMinor: Long,
        deductionsMinor: Long,
        hireDate: String,
        actorUserId: String
    ): EmployeeEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.HR_MANAGE
        )
        if (employeeCode.isBlank() || nameAr.isBlank() || basicSalaryMinor <= 0L) {
            throw LedgerConstraintException("23514", "Employee code, name, and positive basic salary are required.")
        }
        val emp = EmployeeEntity(
            id = "emp-${companyId.take(6)}-${UUID.randomUUID().toString().take(6)}",
            companyId = companyId,
            employeeCode = employeeCode.trim().uppercase(),
            nameAr = nameAr.trim(),
            nameEn = nameEn.trim().ifEmpty { nameAr.trim() },
            departmentAr = departmentAr.trim().ifEmpty { "الإدارة" },
            jobTitleAr = jobTitleAr.trim().ifEmpty { "موظف" },
            phone = phone.trim(),
            currencyCode = currencyCode,
            basicSalaryMinor = basicSalaryMinor,
            allowancesMinor = allowancesMinor.coerceAtLeast(0L),
            deductionsMinor = deductionsMinor.coerceAtLeast(0L),
            hireDate = hireDate,
            status = "active"
        )
        enterpriseDao.insertEmployee(emp)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "create_employee",
                entityTable = "employees",
                entityId = emp.id,
                summary = "${emp.employeeCode} — ${emp.nameAr}",
                createdAt = Instant.now().toString()
            )
        )
        emp
    }

    // --- Payroll Runs (M38) ---

    suspend fun generatePayrollRun(
        companyId: String,
        periodMonth: String,
        fiscalPeriodId: String,
        runDate: String,
        actorUserId: String,
        requireApproval: Boolean = true
    ): PayrollRunEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.PAYROLL_RUN
        )
        val company = ledgerDao.getCompanyById(companyId)
            ?: throw LedgerConstraintException("23503", "Company not found.")
        val activeEmployees = enterpriseDao.getActiveEmployees(companyId)
            .filter { it.currencyCode == company.baseCurrencyCode }
        if (activeEmployees.isEmpty()) {
            throw LedgerConstraintException("23514", "No active employees in base currency (${company.baseCurrencyCode}).")
        }

        val seq = enterpriseDao.countPayrollRuns(companyId) + 1
        val runNumber = "PAY-${periodMonth}-${seq.toString().padStart(2, '0')}"
        val runId = "pay-${companyId.take(6)}-${UUID.randomUUID().toString().take(6)}"
        val nowIso = Instant.now().toString()

        var totalBasic = 0L
        var totalAllowances = 0L
        var totalDeductions = 0L
        var totalNet = 0L

        val lines = activeEmployees.map { emp ->
            val gross = MoneyEngine.safeAdd(emp.basicSalaryMinor, emp.allowancesMinor)
            val net = MoneyEngine.safeAdd(gross, MoneyEngine.safeNegate(emp.deductionsMinor)).coerceAtLeast(0L)
            totalBasic = MoneyEngine.safeAdd(totalBasic, emp.basicSalaryMinor)
            totalAllowances = MoneyEngine.safeAdd(totalAllowances, emp.allowancesMinor)
            totalDeductions = MoneyEngine.safeAdd(totalDeductions, emp.deductionsMinor)
            totalNet = MoneyEngine.safeAdd(totalNet, net)
            PayrollLineEntity(
                id = "$runId-${emp.id.takeLast(6)}",
                companyId = companyId,
                payrollRunId = runId,
                employeeId = emp.id,
                employeeCode = emp.employeeCode,
                employeeNameAr = emp.nameAr,
                employeeNameEn = emp.nameEn,
                basicSalaryMinor = emp.basicSalaryMinor,
                allowancesMinor = emp.allowancesMinor,
                deductionsMinor = emp.deductionsMinor,
                netSalaryMinor = net
            )
        }

        val payrollHash = OperationRequestHashGuard.hashPayrollRun(
            companyId = companyId,
            periodMonth = periodMonth,
            currencyCode = company.baseCurrencyCode,
            lineTokens = lines.map { "${it.employeeId}:${it.basicSalaryMinor}:${it.allowancesMinor}:${it.deductionsMinor}:${it.netSalaryMinor}" }
        )
        val approvalId = if (requireApproval) {
            val reqId = "apr-${UUID.randomUUID().toString().take(8)}"
            enterpriseDao.insertApprovalRequest(
                ApprovalRequestEntity(
                    id = reqId,
                    companyId = companyId,
                    requestType = "payroll_run",
                    entityId = runId,
                    titleAr = "اعتماد مسير رواتب $periodMonth ($runNumber)",
                    titleEn = "Approve Payroll Run $periodMonth ($runNumber)",
                    amountMinor = totalNet,
                    currencyCode = company.baseCurrencyCode,
                    payloadHash = payrollHash,
                    requestedBy = verifiedActor.id,
                    requestedAt = nowIso,
                    status = "pending"
                )
            )
            reqId
        } else null

        val run = PayrollRunEntity(
            id = runId,
            companyId = companyId,
            runNumber = runNumber,
            periodMonth = periodMonth,
            fiscalPeriodId = fiscalPeriodId,
            runDate = runDate,
            currencyCode = company.baseCurrencyCode,
            employeeCount = lines.size,
            totalBasicMinor = totalBasic,
            totalAllowancesMinor = totalAllowances,
            totalDeductionsMinor = totalDeductions,
            totalNetMinor = totalNet,
            status = if (requireApproval) "pending_approval" else "draft",
            approvalRequestId = approvalId,
            createdBy = verifiedActor.id,
            createdAt = nowIso
        )
        enterpriseDao.insertPayrollRun(run)
        enterpriseDao.insertPayrollLines(lines)
        if (!requireApproval) {
            return@withTransaction postApprovedPayrollRunInternal(companyId, run.id, verifiedActor.id)
        }
        run
    }

    private suspend fun postApprovedPayrollRunInternal(
        companyId: String,
        runId: String,
        approverUserId: String
    ): PayrollRunEntity {
        val verifiedApprover = ActorAuthorizationGuard.requireActiveMember(db, companyId, approverUserId)
        val run = enterpriseDao.getPayrollRunById(companyId, runId)
            ?: throw LedgerConstraintException("23503", "Payroll run not found.")
        val payrollExpAccId = advancedAccountingRepository.resolveMappedAccountId(companyId, PostingMapKeys.PAYROLL_EXPENSE)
        val payrollPayableAccId = advancedAccountingRepository.resolveMappedAccountId(companyId, PostingMapKeys.PAYROLL_PAYABLE)

        val posted = ledgerRepository.postJournalEntryInternal(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = run.fiscalPeriodId,
                entryDate = run.runDate,
                description = "إثبات استحقاق مسير الرواتب ${run.runNumber} (${run.periodMonth}) لعدد ${run.employeeCount} موظفين",
                idempotencyKey = "je-pay-${run.id}",
                actorUserId = verifiedApprover.id,
                lines = listOf(
                    PostingDraftLine(payrollExpAccId, run.currencyCode, run.totalNetMinor, "1.000000", "مصروف رواتب وأجور ${run.periodMonth}"),
                    PostingDraftLine(payrollPayableAccId, run.currencyCode, MoneyEngine.safeNegate(run.totalNetMinor), "1.000000", "رواتب مستحقة الدفع ${run.periodMonth}")
                )
            )
        )
        val updated = run.copy(status = "posted", journalEntryId = posted.entry.id)
        enterpriseDao.updatePayrollRun(updated)
        return updated
    }

    suspend fun disbursePayrollRun(
        companyId: String,
        runId: String,
        treasuryAccountId: String,
        paymentDate: String,
        actorUserId: String
    ): PayrollRunEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.PAYROLL_RUN
        )
        val run = enterpriseDao.getPayrollRunById(companyId, runId)
            ?: throw LedgerConstraintException("23503", "Payroll run not found.")
        if (run.status != "posted") {
            throw LedgerConstraintException("42501", "Only posted payroll runs can be disbursed.")
        }
        val treasury = commercialDao.getTreasuryAccountById(companyId, treasuryAccountId)
            ?: throw LedgerConstraintException("23503", "Treasury account not found.")
        if (!treasury.isActive) {
            throw LedgerConstraintException("42501", "Treasury account '${treasury.nameAr}' is inactive.")
        }
        val currentBalance = ledgerDao.getAccountNetBalanceMinor(companyId, treasury.ledgerAccountId)
        if (currentBalance < run.totalNetMinor) {
            throw LedgerConstraintException(
                "INSUFFICIENT_TREASURY_BALANCE",
                "رصيد الخزينة '${treasury.nameAr}' ($currentBalance) غير كافٍ لصرف مسير الرواتب (${run.totalNetMinor})."
            )
        }
        val payrollPayableAccId = advancedAccountingRepository.resolveMappedAccountId(companyId, PostingMapKeys.PAYROLL_PAYABLE)

        val posted = ledgerRepository.postJournalEntryInternal(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = run.fiscalPeriodId,
                entryDate = paymentDate,
                description = "صرف رواتب المسير ${run.runNumber} من ${treasury.nameAr}",
                idempotencyKey = "je-pay-disb-${run.id}",
                actorUserId = verifiedActor.id,
                lines = listOf(
                    PostingDraftLine(payrollPayableAccId, run.currencyCode, run.totalNetMinor, "1.000000", "سداد مستحق رواتب ${run.periodMonth}"),
                    PostingDraftLine(treasury.ledgerAccountId, run.currencyCode, MoneyEngine.safeNegate(run.totalNetMinor), "1.000000", "صرف رواتب من ${treasury.nameAr}")
                )
            )
        )
        val updated = run.copy(status = "paid", paymentJournalEntryId = posted.entry.id)
        enterpriseDao.updatePayrollRun(updated)
        updated
    }

    // --- Expense Claims (M34) ---

    suspend fun submitExpenseClaim(
        companyId: String,
        employeeId: String,
        fiscalPeriodId: String,
        claimDate: String,
        categoryAr: String,
        expenseAccountId: String,
        currencyCode: String,
        exchangeRate: String,
        amountMinor: Long,
        description: String,
        actorUserId: String
    ): ExpenseClaimEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.EXPENSE_SUBMIT
        )
        if (amountMinor <= 0L || description.isBlank()) {
            throw LedgerConstraintException("23514", "Expense claim requires positive amount and description.")
        }
        val emp = enterpriseDao.getEmployeeById(companyId, employeeId)
            ?: throw LedgerConstraintException("23503", "Employee not found.")
        ActorAuthorizationGuard.verifyPostableAccount(db, companyId, expenseAccountId, "expense claim account", currencyCode)
        val seq = enterpriseDao.countExpenseClaims(companyId) + 1
        val claimNumber = "EXP-${seq.toString().padStart(4, '0')}"
        val claimId = "clm-${companyId.take(6)}-${UUID.randomUUID().toString().take(6)}"
        val nowIso = Instant.now().toString()
        val approvalId = "apr-${UUID.randomUUID().toString().take(8)}"

        val claimHash = OperationRequestHashGuard.hashExpenseClaim(
            companyId = companyId,
            employeeId = employeeId,
            claimDate = claimDate,
            category = categoryAr.trim().ifEmpty { "مصروفات سفر وتشغيل" },
            currencyCode = currencyCode,
            amountMinor = amountMinor,
            description = description.trim()
        )
        enterpriseDao.insertApprovalRequest(
            ApprovalRequestEntity(
                id = approvalId,
                companyId = companyId,
                requestType = "expense_claim",
                entityId = claimId,
                titleAr = "اعتماد مطالبة مصروف $claimNumber — ${emp.nameAr}",
                titleEn = "Approve Expense Claim $claimNumber — ${emp.nameEn}",
                amountMinor = amountMinor,
                currencyCode = currencyCode,
                payloadHash = claimHash,
                requestedBy = verifiedActor.id,
                requestedAt = nowIso,
                status = "pending"
            )
        )

        val claim = ExpenseClaimEntity(
            id = claimId,
            companyId = companyId,
            claimNumber = claimNumber,
            employeeId = employeeId,
            fiscalPeriodId = fiscalPeriodId,
            claimDate = claimDate,
            categoryAr = categoryAr.trim().ifEmpty { "مصروفات سفر وتشغيل" },
            expenseAccountId = expenseAccountId,
            currencyCode = currencyCode,
            exchangeRate = MoneyEngine.normalizeExchangeRate(exchangeRate),
            amountMinor = amountMinor,
            description = description.trim(),
            status = "pending_approval",
            approvalRequestId = approvalId,
            createdBy = verifiedActor.id,
            createdAt = nowIso
        )
        enterpriseDao.insertExpenseClaim(claim)
        claim
    }

    private suspend fun postApprovedExpenseClaimInternal(
        companyId: String,
        claimId: String,
        approverUserId: String
    ): ExpenseClaimEntity {
        val verifiedApprover = ActorAuthorizationGuard.requireActiveMember(db, companyId, approverUserId)
        val claim = enterpriseDao.getExpenseClaimById(companyId, claimId)
            ?: throw LedgerConstraintException("23503", "Expense claim not found.")
        val payableAccId = advancedAccountingRepository.resolveMappedAccountId(companyId, PostingMapKeys.EXPENSE_PAYABLE)
        val posted = ledgerRepository.postJournalEntryInternal(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = claim.fiscalPeriodId,
                entryDate = claim.claimDate,
                description = "إثبات مطالبة مصروف ${claim.claimNumber}: ${claim.description}",
                idempotencyKey = "je-clm-${claim.id}",
                actorUserId = verifiedApprover.id,
                lines = listOf(
                    PostingDraftLine(claim.expenseAccountId, claim.currencyCode, claim.amountMinor, claim.exchangeRate, claim.description),
                    PostingDraftLine(payableAccId, claim.currencyCode, MoneyEngine.safeNegate(claim.amountMinor), claim.exchangeRate, "ذمم مطالبات مصروفات ${claim.claimNumber}")
                )
            )
        )
        val updated = claim.copy(status = "posted", journalEntryId = posted.entry.id)
        enterpriseDao.updateExpenseClaim(updated)
        return updated
    }

    suspend fun reimburseExpenseClaim(
        companyId: String,
        claimId: String,
        treasuryAccountId: String,
        reimburseDate: String,
        actorUserId: String
    ): ExpenseClaimEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.TREASURY_VOUCHER
        )
        val claim = enterpriseDao.getExpenseClaimById(companyId, claimId)
            ?: throw LedgerConstraintException("23503", "Expense claim not found.")
        if (claim.status != "posted") {
            throw LedgerConstraintException("42501", "Only approved & posted expense claims can be reimbursed.")
        }
        val treasury = commercialDao.getTreasuryAccountById(companyId, treasuryAccountId)
            ?: throw LedgerConstraintException("23503", "Treasury account not found.")
        if (!treasury.isActive) {
            throw LedgerConstraintException("42501", "Treasury account '${treasury.nameAr}' is inactive.")
        }
        val currentBalance = ledgerDao.getAccountNetBalanceMinor(companyId, treasury.ledgerAccountId)
        if (currentBalance < claim.amountMinor) {
            throw LedgerConstraintException(
                "INSUFFICIENT_TREASURY_BALANCE",
                "رصيد الخزينة '${treasury.nameAr}' ($currentBalance) غير كافٍ لتعويض مطالبة المصروف (${claim.amountMinor})."
            )
        }
        val payableAccId = advancedAccountingRepository.resolveMappedAccountId(companyId, PostingMapKeys.EXPENSE_PAYABLE)
        val posted = ledgerRepository.postJournalEntryInternal(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = claim.fiscalPeriodId,
                entryDate = reimburseDate,
                description = "تعويض وسداد مطالبة مصروف ${claim.claimNumber}",
                idempotencyKey = "je-clm-reimb-${claim.id}",
                actorUserId = verifiedActor.id,
                lines = listOf(
                    PostingDraftLine(payableAccId, claim.currencyCode, claim.amountMinor, claim.exchangeRate, "سداد مطالبة ${claim.claimNumber}"),
                    PostingDraftLine(treasury.ledgerAccountId, claim.currencyCode, MoneyEngine.safeNegate(claim.amountMinor), claim.exchangeRate, "صرف من ${treasury.nameAr}")
                )
            )
        )
        val updated = claim.copy(status = "reimbursed", reimbursementJournalEntryId = posted.entry.id)
        enterpriseDao.updateExpenseClaim(updated)
        updated
    }

    // --- Local RBAC Users & Last Active Owner Protection ---

    suspend fun createLocalUser(
        companyId: String,
        username: String,
        displayNameAr: String,
        displayNameEn: String,
        role: MizanRole,
        pin: String,
        actorUserId: String
    ): LocalUserEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.SECURITY_MANAGE_USERS
        )
        if (username.isBlank() || displayNameAr.isBlank() || pin.length < 4) {
            throw LedgerConstraintException("22P02", "Username, display name, and 4+ digit PIN are required.")
        }
        val salt = RbacEngine.generateSaltHex()
        val hash = RbacEngine.hashPin(pin, salt)
        val nowIso = Instant.now().toString()
        val user = LocalUserEntity(
            id = "usr-${companyId.take(6)}-${UUID.randomUUID().toString().take(6)}",
            companyId = companyId,
            username = username.trim().lowercase(),
            displayNameAr = displayNameAr.trim(),
            displayNameEn = displayNameEn.trim().ifEmpty { displayNameAr.trim() },
            role = role.dbValue,
            pinSaltHex = salt,
            pinHashHex = hash,
            isActive = true,
            createdAt = nowIso
        )
        enterpriseDao.insertLocalUser(user)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "create_rbac_user",
                entityTable = "local_users",
                entityId = user.id,
                summary = "${user.username} (${role.dbValue})",
                createdAt = nowIso
            )
        )
        user
    }

    suspend fun toggleUserActive(
        companyId: String,
        targetUserId: String,
        actorUserId: String
    ): LocalUserEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAuthorizedActor(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permission = MizanPermission.SECURITY_MANAGE_USERS
        )
        val target = enterpriseDao.getLocalUserById(companyId, targetUserId)
            ?: throw LedgerConstraintException("23503", "User not found.")
        if (target.isActive && target.role == MizanRole.OWNER.dbValue) {
            val activeOwners = enterpriseDao.countActiveOwners(companyId)
            if (activeOwners <= 1) {
                throw LedgerConstraintException(
                    "LAST_OWNER_PROTECTED",
                    "Cannot deactivate the last active Owner of this accounting entity."
                )
            }
        }
        val updated = target.copy(isActive = !target.isActive)
        enterpriseDao.updateLocalUser(updated)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = verifiedActor.id,
                action = "toggle_rbac_user",
                entityTable = "local_users",
                entityId = updated.id,
                summary = "${updated.username}: active=${updated.isActive}",
                createdAt = Instant.now().toString()
            )
        )
        updated
    }

    suspend fun verifyUserPin(companyId: String, userId: String, pin: String): LocalUserEntity {
        val user = enterpriseDao.getLocalUserById(companyId, userId)
            ?: throw LedgerConstraintException("23503", "User not found.")
        if (!user.isActive) {
            throw LedgerConstraintException("403_RBAC", "User account is deactivated.")
        }
        if (!RbacEngine.verifyPin(pin, user.pinSaltHex, user.pinHashHex)) {
            throw LedgerConstraintException("401_PIN", "Incorrect PIN for ${user.displayNameAr}.")
        }
        return user
    }

    // --- Maker-Checker Approval Engine (M45) ---

    suspend fun submitPeriodReopenRequest(
        companyId: String,
        periodId: String,
        reason: String,
        actorUserId: String
    ): ApprovalRequestEntity = db.withTransaction {
        val verifiedActor = ActorAuthorizationGuard.requireAnyPermission(
            db = db,
            companyId = companyId,
            actorUserId = actorUserId,
            permissions = setOf(MizanPermission.LEDGER_CLOSE_PERIOD, MizanPermission.LEDGER_REOPEN_PERIOD)
        )
        val period = ledgerDao.getFiscalPeriod(companyId, periodId)
            ?: throw LedgerConstraintException("23503", "Fiscal period not found.")
        val nowIso = Instant.now().toString()
        val req = ApprovalRequestEntity(
            id = "apr-${UUID.randomUUID().toString().take(8)}",
            companyId = companyId,
            requestType = "period_reopen",
            entityId = periodId,
            titleAr = "إعادة فتح الفترة المغلقة ${period.code}: ${reason.trim()}",
            titleEn = "Reopen Closed Period ${period.code}: ${reason.trim()}",
            amountMinor = 0L,
            currencyCode = "",
            payloadHash = MoneyEngine.sha256Hex("$periodId|$reason"),
            requestedBy = verifiedActor.id,
            requestedAt = nowIso,
            status = "pending",
            decisionNote = reason.trim()
        )
        enterpriseDao.insertApprovalRequest(req)
        req
    }

    suspend fun decideApprovalRequest(
        companyId: String,
        requestId: String,
        approve: Boolean,
        decisionNote: String,
        checkerUser: LocalUserEntity?,
        makerCheckerEnabled: Boolean
    ): ApprovalRequestEntity = db.withTransaction {
        val req = enterpriseDao.getApprovalRequestById(companyId, requestId)
            ?: throw LedgerConstraintException("23503", "Approval request not found.")
        if (req.status != "pending") {
            throw LedgerConstraintException("42501", "Approval request was already decided (${req.status}).")
        }
        val decider = ActorAuthorizationGuard.requireVerifiedMakerChecker(
            db = db,
            companyId = companyId,
            makerUserId = req.requestedBy,
            claimedCheckerUserId = checkerUser?.id.orEmpty(),
            makerCheckerEnabled = makerCheckerEnabled
        )
        val nowIso = Instant.now().toString()

        if (approve) {
            when (req.requestType) {
                "payroll_run" -> {
                    val run = enterpriseDao.getPayrollRunById(companyId, req.entityId)
                        ?: throw LedgerConstraintException("23503", "Payroll run not found.")
                    val runLines = enterpriseDao.getPayrollLines(companyId, req.entityId)
                    val currentHash = OperationRequestHashGuard.hashPayrollRun(
                        companyId = companyId,
                        periodMonth = run.periodMonth,
                        currencyCode = run.currencyCode,
                        lineTokens = runLines.map { "${it.employeeId}:${it.basicSalaryMinor}:${it.allowancesMinor}:${it.deductionsMinor}:${it.netSalaryMinor}" }
                    )
                    OperationRequestHashGuard.verifyNoConflict("payroll_run", req.id, req.payloadHash, currentHash)
                    postApprovedPayrollRunInternal(companyId, req.entityId, decider.id)
                }
                "expense_claim" -> {
                    val claim = enterpriseDao.getExpenseClaimById(companyId, req.entityId)
                        ?: throw LedgerConstraintException("23503", "Expense claim not found.")
                    val currentHash = OperationRequestHashGuard.hashExpenseClaim(
                        companyId = companyId,
                        employeeId = claim.employeeId,
                        claimDate = claim.claimDate,
                        category = claim.categoryAr,
                        currencyCode = claim.currencyCode,
                        amountMinor = claim.amountMinor,
                        description = claim.description
                    )
                    OperationRequestHashGuard.verifyNoConflict("expense_claim", req.id, req.payloadHash, currentHash)
                    postApprovedExpenseClaimInternal(companyId, req.entityId, decider.id)
                }
                "credit_debit_note" -> posAndTradeRepository.postApprovedCreditDebitNoteInternal(companyId, req.entityId, decider.id)
                "period_reopen" -> advancedAccountingRepository.reopenFiscalPeriodAudited(
                    companyId = companyId,
                    periodId = req.entityId,
                    reason = req.decisionNote.ifBlank { decisionNote.ifBlank { "إعادة فتح معتمدة" } },
                    actorUserId = req.requestedBy,
                    approverUserId = decider.id
                )
                "stock_count_session" -> stockCountHandler.postApprovedStockCountInternal(
                    companyId = companyId,
                    sessionId = req.entityId,
                    approverUserId = decider.id
                )
            }
        } else {
            when (req.requestType) {
                "expense_claim" -> enterpriseDao.getExpenseClaimById(companyId, req.entityId)?.let {
                    enterpriseDao.updateExpenseClaim(it.copy(status = "rejected"))
                }
                "credit_debit_note" -> enterpriseDao.getCreditDebitNoteById(companyId, req.entityId)?.let {
                    enterpriseDao.updateCreditDebitNote(it.copy(status = "rejected"))
                }
                "payroll_run" -> enterpriseDao.getPayrollRunById(companyId, req.entityId)?.let {
                    enterpriseDao.updatePayrollRun(it.copy(status = "draft"))
                }
                "stock_count_session" -> v6Dao.getStockCountSessionById(companyId, req.entityId)?.let {
                    v6Dao.updateStockCountSession(it.copy(status = "rejected"))
                }
            }
        }

        val decided = req.copy(
            status = if (approve) "approved" else "rejected",
            decidedBy = decider.id,
            decidedAt = nowIso,
            decisionNote = decisionNote.trim().ifEmpty { req.decisionNote }
        )
        enterpriseDao.updateApprovalRequest(decided)
        ledgerDao.insertAuditLog(
            AuditLogEntity(
                id = "aud-${UUID.randomUUID()}",
                companyId = companyId,
                actorUserId = decider.id,
                action = if (approve) "approval_approved" else "approval_rejected",
                entityTable = "approval_requests",
                entityId = decided.id,
                summary = "${decided.requestType} (${decided.entityId}) -> ${decided.status}",
                createdAt = nowIso
            )
        )
        decided
    }
}
