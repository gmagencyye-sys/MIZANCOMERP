package com.example.data.local.entity

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

/**
 * POS & Cashbox shift session (M25 / M24):
 * Lifecycle: open -> counting -> closed
 */
@Entity(
    tableName = "cash_sessions",
    indices = [
        Index(value = ["companyId", "status"]),
        Index(value = ["companyId", "treasuryAccountId"])
    ]
)
data class CashSessionEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val sessionNumber: String,
    val treasuryAccountId: String,
    val currencyCode: String,
    val openedByUserId: String,
    val openedAt: String,
    val openingFloatMinor: Long,
    val cashSalesMinor: Long = 0L,
    val cardSalesMinor: Long = 0L,
    val creditSalesMinor: Long = 0L,
    val expectedCashMinor: Long = 0L,
    val countedCashMinor: Long? = null,
    val varianceMinor: Long = 0L,
    val status: String, // open | counting | closed
    val closedByUserId: String? = null,
    val closedAt: String? = null,
    val varianceJournalEntryId: String? = null,
    val notes: String = ""
)

/**
 * Full trade lifecycle document header (M08 Quotations, M09 Sales Orders, M14 Purchase Orders, M15 Goods Receipts).
 */
@Entity(
    tableName = "trade_orders",
    indices = [
        Index(value = ["companyId", "orderNumber"], unique = true),
        Index(value = ["companyId", "orderType"])
    ]
)
data class TradeOrderEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val orderType: String, // quotation | sales_order | purchase_order | goods_receipt
    val orderNumber: String,
    val partyId: String,
    val sourceOrderId: String? = null,
    val convertedInvoiceId: String? = null,
    val orderDate: String,
    val validUntilDate: String,
    val currencyCode: String,
    val exchangeRate: String,
    val subtotalMinor: Long,
    val discountMinor: Long,
    val taxMinor: Long,
    val totalMinor: Long,
    val status: String, // draft | confirmed | converted | received | cancelled
    val notes: String = "",
    val createdBy: String,
    val createdAt: String
)

@Entity(
    tableName = "trade_order_lines",
    indices = [Index(value = ["companyId", "orderId"])]
)
data class TradeOrderLineEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val orderId: String,
    val lineNo: Int,
    val itemId: String?,
    val warehouseId: String?,
    val description: String,
    val uomCode: String,
    val qtyScaled: Long,
    val unitPriceMinor: Long,
    val discountMinor: Long,
    val taxRateBps: Int,
    val taxMinor: Long,
    val lineTotalMinor: Long
)

/**
 * Post-posting commercial correction note (Credit Note / Debit Note).
 */
@Entity(
    tableName = "credit_debit_notes",
    indices = [
        Index(value = ["companyId", "noteNumber"], unique = true),
        Index(value = ["companyId", "originalInvoiceId"])
    ]
)
data class CreditDebitNoteEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val noteType: String, // credit_note | debit_note
    val noteNumber: String,
    val originalInvoiceId: String,
    val partyId: String,
    val fiscalPeriodId: String,
    val issueDate: String,
    val currencyCode: String,
    val exchangeRate: String,
    val subtotalMinor: Long,
    val taxMinor: Long,
    val totalMinor: Long,
    val reason: String,
    val status: String, // pending_approval | posted | rejected
    val journalEntryId: String? = null,
    val approvalRequestId: String? = null,
    val createdBy: String,
    val createdAt: String,
    val requestHash: String = "",
    val idempotencyKey: String = ""
)

/**
 * Exact rational Unit of Measure conversions (M22) — zero floating point.
 * Converted qty = rawQty * numerator / denominator
 */
@Entity(
    tableName = "units_of_measure",
    primaryKeys = ["companyId", "code"]
)
data class UnitOfMeasureEntity(
    val companyId: String,
    val code: String,
    val nameAr: String,
    val nameEn: String,
    val baseUomCode: String,
    val numerator: Long = 1L,
    val denominator: Long = 1L,
    val isActive: Boolean = true
)

/**
 * HR Employee master record (M36 / M37).
 */
@Entity(
    tableName = "employees",
    indices = [Index(value = ["companyId", "employeeCode"], unique = true)]
)
data class EmployeeEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val employeeCode: String,
    val nameAr: String,
    val nameEn: String,
    val departmentAr: String,
    val jobTitleAr: String,
    val phone: String,
    val currencyCode: String,
    val basicSalaryMinor: Long,
    val allowancesMinor: Long,
    val deductionsMinor: Long,
    val hireDate: String,
    val status: String = "active" // active | inactive
)

/**
 * Payroll Run header (M38): draft -> pending_approval -> posted
 */
@Entity(
    tableName = "payroll_runs",
    indices = [
        Index(value = ["companyId", "runNumber"], unique = true),
        Index(value = ["companyId", "periodMonth"])
    ]
)
data class PayrollRunEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val runNumber: String,
    val periodMonth: String, // YYYY-MM
    val fiscalPeriodId: String,
    val runDate: String,
    val currencyCode: String,
    val employeeCount: Int,
    val totalBasicMinor: Long,
    val totalAllowancesMinor: Long,
    val totalDeductionsMinor: Long,
    val totalNetMinor: Long,
    val status: String, // draft | pending_approval | posted | paid
    val journalEntryId: String? = null,
    val paymentJournalEntryId: String? = null,
    val approvalRequestId: String? = null,
    val createdBy: String,
    val createdAt: String
)

@Entity(
    tableName = "payroll_lines",
    indices = [Index(value = ["companyId", "payrollRunId"])]
)
data class PayrollLineEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val payrollRunId: String,
    val employeeId: String,
    val employeeCode: String,
    val employeeNameAr: String,
    val employeeNameEn: String,
    val basicSalaryMinor: Long,
    val allowancesMinor: Long,
    val deductionsMinor: Long,
    val netSalaryMinor: Long
)

/**
 * Employee Expense Claim (M34): submitted -> pending_approval -> posted -> reimbursed | rejected
 */
@Entity(
    tableName = "expense_claims",
    indices = [
        Index(value = ["companyId", "claimNumber"], unique = true),
        Index(value = ["companyId", "status"])
    ]
)
data class ExpenseClaimEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val claimNumber: String,
    val employeeId: String,
    val fiscalPeriodId: String,
    val claimDate: String,
    val categoryAr: String,
    val expenseAccountId: String,
    val currencyCode: String,
    val exchangeRate: String,
    val amountMinor: Long,
    val description: String,
    val status: String, // pending_approval | posted | reimbursed | rejected
    val journalEntryId: String? = null,
    val reimbursementJournalEntryId: String? = null,
    val approvalRequestId: String? = null,
    val createdBy: String,
    val createdAt: String
)

/**
 * Local RBAC User (Doc 08): 5 base roles (owner | admin | accountant | operator | viewer)
 * PIN stored as PBKDF2WithHmacSHA256 hash + per-user random salt.
 */
@Entity(
    tableName = "local_users",
    indices = [Index(value = ["companyId", "username"], unique = true)]
)
data class LocalUserEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val username: String,
    val displayNameAr: String,
    val displayNameEn: String,
    val role: String, // owner | admin | accountant | operator | viewer
    val pinSaltHex: String,
    val pinHashHex: String,
    val isActive: Boolean = true,
    val createdAt: String
)

/**
 * Maker-Checker Approval Request (M45) with frozen amount & payload hash.
 */
@Entity(
    tableName = "approval_requests",
    indices = [Index(value = ["companyId", "status"])]
)
data class ApprovalRequestEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val requestType: String, // payroll_run | expense_claim | credit_debit_note | period_reopen | cash_variance | journal_draft
    val entityId: String,
    val titleAr: String,
    val titleEn: String,
    val amountMinor: Long,
    val currencyCode: String,
    val payloadHash: String,
    val requestedBy: String,
    val requestedAt: String,
    val status: String, // pending | approved | rejected
    val decidedBy: String? = null,
    val decidedAt: String? = null,
    val decisionNote: String = ""
)

/**
 * Encrypted Backup & Restore Audit Record (M56).
 */
@Entity(
    tableName = "backup_records",
    indices = [Index(value = ["companyId", "createdAt"])]
)
data class BackupRecordEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val fileName: String,
    val action: String, // export | restore_verified
    val createdBy: String,
    val recordCount: Int,
    val checksumSha256: String,
    val isBalancedSnapshot: Boolean,
    val encryptionAlgo: String,
    val createdAt: String
)
