package com.example.data.local.entity

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

@Entity(tableName = "companies")
data class CompanyEntity(
    @PrimaryKey val id: String,
    val legalNameAr: String,
    val legalNameEn: String,
    val taxNumber: String,
    val baseCurrencyCode: String,
    val isActive: Boolean = true,
    val country: String = "",
    val commercialReg: String = "",
    val phone: String = "",
    val address: String = "",
    val businessSize: String = "enterprise", // solo | shop | enterprise | custom
    val enabledModulesCsv: String = "ledger,commercial,pos,inventory,treasury,hr,branches,recurring,reports,approvals,security",
    val isDemo: Boolean = false,
    val cloudWorkspaceId: String? = null,
    val devicePrefix: String = "B01-D01",
    val defaultTaxBps: Int = 0,
    val logoTag: String = ""
)

@Entity(
    tableName = "currencies",
    primaryKeys = ["companyId", "code"]
)
data class CurrencyEntity(
    val companyId: String,
    val code: String,
    val nameAr: String,
    val nameEn: String,
    val symbol: String,
    val minorUnitScale: Int,
    val displayScale: Int,
    val isBase: Boolean,
    val isActive: Boolean = true
)

@Entity(
    tableName = "exchange_rates",
    indices = [Index(value = ["companyId", "fromCurrency", "toCurrency", "effectiveDate"])]
)
data class ExchangeRateEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val fromCurrency: String,
    val toCurrency: String,
    val effectiveDate: String,
    val rate: String, // NUMERIC(18, 6) Direct Quote
    val source: String,
    val revision: Int = 1,
    val supersedesId: String? = null,
    val createdAt: String
)

@Entity(
    tableName = "fiscal_periods",
    indices = [Index(value = ["companyId", "code"], unique = true)]
)
data class FiscalPeriodEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val code: String,
    val nameAr: String,
    val nameEn: String,
    val startDate: String, // YYYY-MM-DD
    val endDate: String,   // YYYY-MM-DD
    val status: String,    // open | closed | locked
    val closedAt: String? = null
)

@Entity(
    tableName = "ledger_accounts",
    indices = [
        Index(value = ["companyId", "code"], unique = true),
        Index(value = ["companyId", "parentAccountId"])
    ]
)
data class LedgerAccountEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val code: String,
    val nameAr: String,
    val nameEn: String,
    val accountType: String,   // asset | liability | equity | revenue | expense | fx_position
    val normalBalance: String, // debit | credit
    val currencyCode: String,
    val isFxPosition: Boolean,
    val isActive: Boolean = true,
    val parentAccountId: String? = null,
    val isPostable: Boolean = true,
    val isArchived: Boolean = false,
    val archivedAt: String? = null
)

@Entity(tableName = "entry_counters")
data class EntryCounterEntity(
    @PrimaryKey val companyId: String,
    val lastEntryNumber: Long = 0L,
    val lastTxid: Long = 1000L
)

/**
 * Append-only journal entry header protected by SQLite BEFORE UPDATE/DELETE triggers.
 */
@Entity(
    tableName = "journal_entries",
    indices = [
        Index(value = ["companyId", "entryNumber"], unique = true),
        Index(value = ["companyId", "idempotencyKey"], unique = true),
        Index(value = ["reversalOfId"], unique = true)
    ]
)
data class JournalEntryEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val fiscalPeriodId: String,
    val entryNumber: Long,
    val entryDate: String,
    val description: String,
    val idempotencyKey: String,
    val requestHash: String,
    val postedTxid: Long,
    val reversalOfId: String? = null,
    val createdBy: String,
    val createdAt: String,
    val branchId: String? = null,
    val displayNumber: String? = null
)

/**
 * Append-only double-entry posting line protected by SQLite triggers.
 * amountMinor > 0 is Debit, amountMinor < 0 is Credit, 0 is forbidden.
 */
@Entity(
    tableName = "postings",
    indices = [
        Index(value = ["companyId", "journalEntryId"]),
        Index(value = ["companyId", "accountId"]),
        Index(value = ["companyId", "currencyCode"])
    ]
)
data class PostingEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val journalEntryId: String,
    val accountId: String,
    val lineNo: Int,
    val currencyCode: String,
    val amountMinor: Long,
    val exchangeRate: String,
    val baseAmountMinor: Long,
    val memo: String
)

/**
 * Append-only immutable audit trail protected by SQLite BEFORE UPDATE/DELETE triggers.
 */
@Entity(
    tableName = "audit_logs",
    indices = [Index(value = ["companyId", "createdAt"])]
)
data class AuditLogEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val actorUserId: String,
    val action: String,
    val entityTable: String,
    val entityId: String,
    val summary: String,
    val idempotencyKey: String? = null,
    val createdAt: String
)

/**
 * Editable journal draft header (separated from append-only journal_entries).
 * Lifecycle: draft -> validated -> posted | discarded
 */
@Entity(
    tableName = "journal_drafts",
    indices = [Index(value = ["companyId", "status"])]
)
data class JournalDraftEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val fiscalPeriodId: String,
    val draftDate: String,
    val description: String,
    val status: String, // draft | validated | posted | discarded
    val postedJournalEntryId: String? = null,
    val createdBy: String,
    val updatedAt: String
)

@Entity(
    tableName = "journal_draft_lines",
    indices = [Index(value = ["companyId", "draftId"])]
)
data class JournalDraftLineEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val draftId: String,
    val lineNo: Int,
    val accountId: String,
    val currencyCode: String,
    val amountMinor: Long,
    val exchangeRate: String,
    val memo: String
)

/**
 * Versioned AE-scoped posting maps resolving semantic accounting roles to GL accounts.
 */
@Entity(
    tableName = "posting_maps",
    indices = [Index(value = ["companyId", "mapKey", "version"], unique = true)]
)
data class PostingMapEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val mapKey: String,        // e.g. SALES_REVENUE, AR_CONTROL, AP_CONTROL, VAT_PAYABLE, FX_GAIN_LOSS, RETAINED_EARNINGS, PAYROLL_EXPENSE, PAYROLL_PAYABLE, CASH_VARIANCE, ASSET_DISPOSAL_GAIN_LOSS, OPENING_EQUITY, EXPENSE_PAYABLE
    val version: Int = 1,
    val accountId: String,
    val descriptionAr: String,
    val descriptionEn: String,
    val isActive: Boolean = true,
    val updatedAt: String
)

/**
 * Audited fiscal period close / reopen checklist record.
 */
@Entity(
    tableName = "period_close_logs",
    indices = [Index(value = ["companyId", "fiscalPeriodId"])]
)
data class PeriodCloseLogEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val fiscalPeriodId: String,
    val action: String, // close | reopen | annual_close
    val unpostedDraftCount: Int,
    val subledgerVarianceMinor: Long,
    val closingJournalEntryId: String?,
    val reason: String,
    val actorUserId: String,
    val approvedByUserId: String?,
    val createdAt: String
)

/**
 * Period-end unrealized FX revaluation run log.
 */
@Entity(
    tableName = "fx_revaluation_runs",
    indices = [Index(value = ["companyId", "asOfDate"])]
)
data class FxRevaluationRunEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val fiscalPeriodId: String,
    val asOfDate: String,
    val currencyCode: String,
    val closingRate: String,
    val netAdjustmentBaseMinor: Long,
    val journalEntryId: String,
    val createdBy: String,
    val createdAt: String
)
