package com.example.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Update
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.CurrencyEntity
import com.example.data.local.entity.EntryCounterEntity
import com.example.data.local.entity.ExchangeRateEntity
import com.example.data.local.entity.FiscalPeriodEntity
import com.example.data.local.entity.JournalEntryEntity
import com.example.data.local.entity.LedgerAccountEntity
import com.example.data.local.entity.PostingEntity
import kotlinx.coroutines.flow.Flow

/**
 * Core Ledger DAO.
 * JournalEntryEntity, PostingEntity, and AuditLogEntity are strictly APPEND-ONLY:
 * zero UPDATE or DELETE methods are defined on them.
 */
@Dao
interface LedgerDao {

    // --- Companies ---
    @Query("SELECT * FROM companies WHERE isActive = 1 ORDER BY isDemo ASC, legalNameAr ASC")
    fun observeCompanies(): Flow<List<CompanyEntity>>

    @Query("SELECT * FROM companies WHERE isActive = 1 ORDER BY isDemo ASC, legalNameAr ASC")
    suspend fun getActiveCompanies(): List<CompanyEntity>

    @Query("SELECT COUNT(*) FROM companies WHERE isActive = 1")
    suspend fun countCompanies(): Int

    @Query("SELECT * FROM companies WHERE id = :companyId LIMIT 1")
    suspend fun getCompanyById(companyId: String): CompanyEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertCompany(company: CompanyEntity)

    @Update
    suspend fun updateCompany(company: CompanyEntity)

    // --- Currencies ---
    @Query("SELECT * FROM currencies WHERE companyId = :companyId ORDER BY isBase DESC, code ASC")
    fun observeCurrencies(companyId: String): Flow<List<CurrencyEntity>>

    @Query("SELECT * FROM currencies WHERE companyId = :companyId")
    suspend fun getCurrencies(companyId: String): List<CurrencyEntity>

    @Query("SELECT * FROM currencies WHERE companyId = :companyId AND code = :code LIMIT 1")
    suspend fun getCurrency(companyId: String, code: String): CurrencyEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertCurrency(currency: CurrencyEntity)

    @Update
    suspend fun updateCurrency(currency: CurrencyEntity)

    // --- Exchange Rates (Append-only revisions) ---
    @Query("SELECT * FROM exchange_rates WHERE companyId = :companyId ORDER BY effectiveDate DESC, revision DESC")
    fun observeExchangeRates(companyId: String): Flow<List<ExchangeRateEntity>>

    @Query(
        "SELECT * FROM exchange_rates WHERE companyId = :companyId AND fromCurrency = :fromCurrency " +
            "AND toCurrency = :toCurrency ORDER BY effectiveDate DESC, revision DESC LIMIT 1"
    )
    suspend fun getLatestExchangeRate(
        companyId: String,
        fromCurrency: String,
        toCurrency: String
    ): ExchangeRateEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertExchangeRate(rate: ExchangeRateEntity)

    // --- Fiscal Periods ---
    @Query("SELECT * FROM fiscal_periods WHERE companyId = :companyId ORDER BY startDate DESC")
    fun observeFiscalPeriods(companyId: String): Flow<List<FiscalPeriodEntity>>

    @Query("SELECT * FROM fiscal_periods WHERE companyId = :companyId")
    suspend fun getFiscalPeriods(companyId: String): List<FiscalPeriodEntity>

    @Query("SELECT * FROM fiscal_periods WHERE companyId = :companyId AND id = :periodId LIMIT 1")
    suspend fun getFiscalPeriod(companyId: String, periodId: String): FiscalPeriodEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertFiscalPeriod(period: FiscalPeriodEntity)

    @Update
    suspend fun updateFiscalPeriod(period: FiscalPeriodEntity)

    // --- Ledger Accounts ---
    @Query("SELECT * FROM ledger_accounts WHERE companyId = :companyId ORDER BY code ASC")
    fun observeAccounts(companyId: String): Flow<List<LedgerAccountEntity>>

    @Query("SELECT * FROM ledger_accounts WHERE companyId = :companyId ORDER BY code ASC")
    suspend fun getAccounts(companyId: String): List<LedgerAccountEntity>

    @Query("SELECT * FROM ledger_accounts WHERE companyId = :companyId AND id = :accountId LIMIT 1")
    suspend fun getAccountById(companyId: String, accountId: String): LedgerAccountEntity?

    @Query("SELECT * FROM ledger_accounts WHERE companyId = :companyId AND code = :code LIMIT 1")
    suspend fun getAccountByCode(companyId: String, code: String): LedgerAccountEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertAccount(account: LedgerAccountEntity)

    @Update
    suspend fun updateAccount(account: LedgerAccountEntity)

    // --- Atomic Entry Counters ---
    @Query("SELECT * FROM entry_counters WHERE companyId = :companyId LIMIT 1")
    suspend fun getCounter(companyId: String): EntryCounterEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertCounter(counter: EntryCounterEntity)

    // --- Journal Entries (APPEND-ONLY) ---
    @Query("SELECT * FROM journal_entries WHERE companyId = :companyId ORDER BY entryNumber DESC")
    fun observeJournalEntries(companyId: String): Flow<List<JournalEntryEntity>>

    @Query("SELECT * FROM journal_entries WHERE companyId = :companyId ORDER BY entryNumber DESC")
    suspend fun getJournalEntries(companyId: String): List<JournalEntryEntity>

    @Query("SELECT * FROM journal_entries WHERE companyId = :companyId AND id = :entryId LIMIT 1")
    suspend fun getJournalEntryById(companyId: String, entryId: String): JournalEntryEntity?

    @Query("SELECT * FROM journal_entries WHERE companyId = :companyId AND idempotencyKey = :key LIMIT 1")
    suspend fun getJournalEntryByIdempotencyKey(companyId: String, key: String): JournalEntryEntity?

    @Query("SELECT * FROM journal_entries WHERE reversalOfId = :originalId LIMIT 1")
    suspend fun getReversalForEntry(originalId: String): JournalEntryEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertJournalEntry(entry: JournalEntryEntity)

    // --- Postings (APPEND-ONLY) ---
    @Query("SELECT * FROM postings WHERE companyId = :companyId ORDER BY id ASC")
    fun observePostings(companyId: String): Flow<List<PostingEntity>>

    @Query("SELECT * FROM postings WHERE companyId = :companyId")
    suspend fun getPostings(companyId: String): List<PostingEntity>

    @Query("SELECT * FROM postings WHERE companyId = :companyId AND journalEntryId = :entryId ORDER BY lineNo ASC")
    suspend fun getPostingsForEntry(companyId: String, entryId: String): List<PostingEntity>

    @Query("SELECT COUNT(*) FROM postings WHERE companyId = :companyId AND currencyCode = :currencyCode")
    suspend fun countPostingsForCurrency(companyId: String, currencyCode: String): Int

    @Query("SELECT COUNT(*) FROM postings WHERE companyId = :companyId")
    suspend fun countPostingsForCompany(companyId: String): Int

    @Query("SELECT COUNT(*) FROM postings WHERE companyId = :companyId AND accountId = :accountId")
    suspend fun countPostingsForAccount(companyId: String, accountId: String): Int

    @Query("SELECT COALESCE(SUM(amountMinor), 0) FROM postings WHERE companyId = :companyId AND accountId = :accountId")
    suspend fun getAccountNetBalanceMinor(companyId: String, accountId: String): Long

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertPostings(postings: List<PostingEntity>)

    // --- Audit Logs (APPEND-ONLY) ---
    @Query("SELECT * FROM audit_logs WHERE companyId = :companyId ORDER BY createdAt DESC, id DESC")
    fun observeAuditLogs(companyId: String): Flow<List<AuditLogEntity>>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertAuditLog(log: AuditLogEntity)
}
