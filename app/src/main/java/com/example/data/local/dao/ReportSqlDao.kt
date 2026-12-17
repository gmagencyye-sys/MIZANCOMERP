package com.example.data.local.dao

import androidx.room.Dao
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

data class SqlTrialBalanceRow(
    val accountId: String,
    val accountCode: String,
    val accountNameAr: String,
    val accountNameEn: String,
    val accountType: String,
    val currencyCode: String,
    val minorUnitScale: Int,
    val displayScale: Int,
    val openingBalanceMinor: Long,
    val openingBaseBalanceMinor: Long,
    val totalDebitMinor: Long,
    val totalCreditMinor: Long,
    val netBalanceMinor: Long,
    val netBaseBalanceMinor: Long,
    val postingCount: Int
)

data class SqlAccountOpeningBalance(
    val openingMinor: Long,
    val openingBaseMinor: Long
)

data class SqlCurrencyEquilibriumRow(
    val currencyCode: String,
    val minorUnitScale: Int,
    val displayScale: Int,
    val grossDebitMinor: Long,
    val grossCreditMinor: Long,
    val ledgerNetMinor: Long,
    val fxPositionMinor: Long,
    val fxPositionBaseMinor: Long
)

data class SqlAccountStatementRow(
    val entryNumber: Long,
    val entryDate: String,
    val description: String,
    val memo: String,
    val currencyCode: String,
    val exchangeRate: String,
    val amountMinor: Long,
    val baseAmountMinor: Long
)

data class SqlCashFlowTotals(
    val operatingBaseMinor: Long,
    val investingBaseMinor: Long,
    val financingBaseMinor: Long,
    val endingCashBaseMinor: Long
)

data class SqlSubledgerBalance(
    val subledgerTotalMinor: Long,
    val glControlTotalMinor: Long
)

/**
 * Pure SQL-side financial report aggregations (GROUP BY / SUM / CASE).
 * Avoids loading raw ledger postings into UI/Kotlin memory for report math.
 */
@Dao
interface ReportSqlDao {

    @Query(
        """
        SELECT 
            a.id AS accountId,
            a.code AS accountCode,
            a.nameAr AS accountNameAr,
            a.nameEn AS accountNameEn,
            a.accountType AS accountType,
            a.currencyCode AS currencyCode,
            COALESCE(c.minorUnitScale, 2) AS minorUnitScale,
            COALESCE(c.displayScale, 2) AS displayScale,
            COALESCE(SUM(CASE
                WHEN je.id IS NOT NULL AND :fromDate != '' AND je.entryDate < :fromDate
                THEN p.amountMinor ELSE 0 END), 0) AS openingBalanceMinor,
            COALESCE(SUM(CASE
                WHEN je.id IS NOT NULL AND :fromDate != '' AND je.entryDate < :fromDate
                THEN p.baseAmountMinor ELSE 0 END), 0) AS openingBaseBalanceMinor,
            COALESCE(SUM(CASE
                WHEN je.id IS NOT NULL
                 AND (:fromDate = '' OR je.entryDate >= :fromDate)
                 AND (:toDate = '' OR je.entryDate <= :toDate)
                 AND p.amountMinor > 0
                THEN p.amountMinor ELSE 0 END), 0) AS totalDebitMinor,
            COALESCE(SUM(CASE
                WHEN je.id IS NOT NULL
                 AND (:fromDate = '' OR je.entryDate >= :fromDate)
                 AND (:toDate = '' OR je.entryDate <= :toDate)
                 AND p.amountMinor < 0
                THEN -p.amountMinor ELSE 0 END), 0) AS totalCreditMinor,
            COALESCE(SUM(CASE
                WHEN je.id IS NOT NULL
                 AND (:toDate = '' OR je.entryDate <= :toDate)
                THEN p.amountMinor ELSE 0 END), 0) AS netBalanceMinor,
            COALESCE(SUM(CASE
                WHEN je.id IS NOT NULL
                 AND (:toDate = '' OR je.entryDate <= :toDate)
                THEN p.baseAmountMinor ELSE 0 END), 0) AS netBaseBalanceMinor,
            COALESCE(SUM(CASE
                WHEN je.id IS NOT NULL
                 AND (:toDate = '' OR je.entryDate <= :toDate)
                THEN 1 ELSE 0 END), 0) AS postingCount
        FROM ledger_accounts a
        LEFT JOIN currencies c ON c.companyId = a.companyId AND c.code = a.currencyCode
        LEFT JOIN postings p ON p.companyId = a.companyId AND p.accountId = a.id
        LEFT JOIN journal_entries je ON je.id = p.journalEntryId
        WHERE a.companyId = :companyId AND a.isPostable = 1
        GROUP BY a.id
        ORDER BY a.code ASC
        """
    )
    fun observeSqlTrialBalance(
        companyId: String,
        fromDate: String = "",
        toDate: String = ""
    ): Flow<List<SqlTrialBalanceRow>>

    @Query(
        """
        SELECT 
            c.code AS currencyCode,
            c.minorUnitScale AS minorUnitScale,
            c.displayScale AS displayScale,
            COALESCE(SUM(CASE WHEN p.amountMinor > 0 THEN p.amountMinor ELSE 0 END), 0) AS grossDebitMinor,
            COALESCE(SUM(CASE WHEN p.amountMinor < 0 THEN -p.amountMinor ELSE 0 END), 0) AS grossCreditMinor,
            COALESCE(SUM(p.amountMinor), 0) AS ledgerNetMinor,
            COALESCE(SUM(CASE WHEN a.isFxPosition = 1 OR a.accountType = 'fx_position' THEN p.amountMinor ELSE 0 END), 0) AS fxPositionMinor,
            COALESCE(SUM(CASE WHEN a.isFxPosition = 1 OR a.accountType = 'fx_position' THEN p.baseAmountMinor ELSE 0 END), 0) AS fxPositionBaseMinor
        FROM currencies c
        LEFT JOIN postings p ON p.companyId = c.companyId AND p.currencyCode = c.code
        LEFT JOIN ledger_accounts a ON a.id = p.accountId
        WHERE c.companyId = :companyId AND c.isActive = 1
        GROUP BY c.code
        ORDER BY c.isBase DESC, c.code ASC
        """
    )
    fun observeSqlCurrencyEquilibrium(companyId: String): Flow<List<SqlCurrencyEquilibriumRow>>

    @Query(
        """
        SELECT
            COALESCE(SUM(p.amountMinor), 0) AS openingMinor,
            COALESCE(SUM(p.baseAmountMinor), 0) AS openingBaseMinor
        FROM postings p
        INNER JOIN journal_entries je ON je.id = p.journalEntryId
        WHERE p.companyId = :companyId
          AND p.accountId = :accountId
          AND :fromDate != ''
          AND je.entryDate < :fromDate
        """
    )
    suspend fun getSqlAccountOpeningBalance(
        companyId: String,
        accountId: String,
        fromDate: String
    ): SqlAccountOpeningBalance

    @Query(
        """
        SELECT
            je.entryNumber AS entryNumber,
            je.entryDate AS entryDate,
            je.description AS description,
            p.memo AS memo,
            p.currencyCode AS currencyCode,
            p.exchangeRate AS exchangeRate,
            p.amountMinor AS amountMinor,
            p.baseAmountMinor AS baseAmountMinor
        FROM postings p
        INNER JOIN journal_entries je ON je.id = p.journalEntryId
        WHERE p.companyId = :companyId AND p.accountId = :accountId
          AND (:fromDate = '' OR je.entryDate >= :fromDate)
          AND (:toDate = '' OR je.entryDate <= :toDate)
        ORDER BY je.entryDate ASC, je.entryNumber ASC, p.lineNo ASC
        """
    )
    suspend fun getSqlAccountStatement(
        companyId: String,
        accountId: String,
        fromDate: String = "",
        toDate: String = ""
    ): List<SqlAccountStatementRow>

    /**
     * Cash Flow classification in SQL based on treasury-linked cash/bank accounts vs counterparty accounts.
     */
    @Query(
        """
        SELECT
            COALESCE(SUM(CASE
                WHEN a.accountType IN ('revenue', 'expense')
                  OR a.code LIKE '11%' OR a.code LIKE '12%' OR a.code LIKE '20%' OR a.code LIKE '21%' OR a.code LIKE '22%'
                THEN -p.baseAmountMinor ELSE 0 END), 0) AS operatingBaseMinor,
            COALESCE(SUM(CASE
                WHEN a.code LIKE '15%' THEN -p.baseAmountMinor ELSE 0 END), 0) AS investingBaseMinor,
            COALESCE(SUM(CASE
                WHEN a.accountType = 'equity' OR a.code LIKE '25%' THEN -p.baseAmountMinor ELSE 0 END), 0) AS financingBaseMinor,
            COALESCE(SUM(CASE
                WHEN a.id IN (SELECT ledgerAccountId FROM treasury_accounts WHERE companyId = :companyId)
                  OR a.code LIKE '10%'
                THEN p.baseAmountMinor ELSE 0 END), 0) AS endingCashBaseMinor
        FROM postings p
        INNER JOIN ledger_accounts a ON a.id = p.accountId
        INNER JOIN journal_entries je ON je.id = p.journalEntryId
        WHERE p.companyId = :companyId
          AND (:fromDate = '' OR je.entryDate >= :fromDate)
          AND (:toDate = '' OR je.entryDate <= :toDate)
        """
    )
    fun observeSqlCashFlowTotals(
        companyId: String,
        fromDate: String = "",
        toDate: String = ""
    ): Flow<SqlCashFlowTotals>

    // --- Subledger-to-GL Reconciliation Queries ---

    @Query(
        """
        SELECT
            COALESCE((SELECT SUM(totalMinor - paidMinor) FROM invoices
                      WHERE companyId = :companyId AND invoiceType = 'sales'
                        AND status IN ('posted', 'partially_paid')), 0) AS subledgerTotalMinor,
            COALESCE((SELECT SUM(p.amountMinor) FROM postings p
                      INNER JOIN ledger_accounts a ON a.id = p.accountId
                      WHERE p.companyId = :companyId AND a.code LIKE '11%'), 0) AS glControlTotalMinor
        """
    )
    suspend fun getArReconciliation(companyId: String): SqlSubledgerBalance

    @Query(
        """
        SELECT
            COALESCE((SELECT SUM(totalMinor - paidMinor) FROM invoices
                      WHERE companyId = :companyId AND invoiceType = 'purchase'
                        AND status IN ('posted', 'partially_paid')), 0) AS subledgerTotalMinor,
            COALESCE((SELECT SUM(-p.amountMinor) FROM postings p
                      INNER JOIN ledger_accounts a ON a.id = p.accountId
                      WHERE p.companyId = :companyId AND a.code LIKE '202%'), 0) AS glControlTotalMinor
        """
    )
    suspend fun getApReconciliation(companyId: String): SqlSubledgerBalance

    @Query(
        """
        SELECT
            COALESCE((SELECT SUM((qtyOnHandScaled * weightedAvgCostMinor) / 100) FROM inventory_items
                      WHERE companyId = :companyId AND isActive = 1), 0) AS subledgerTotalMinor,
            COALESCE((SELECT SUM(p.amountMinor) FROM postings p
                      INNER JOIN ledger_accounts a ON a.id = p.accountId
                      WHERE p.companyId = :companyId AND a.code LIKE '121%'), 0) AS glControlTotalMinor
        """
    )
    suspend fun getInventoryReconciliation(companyId: String): SqlSubledgerBalance

    @Query(
        """
        SELECT
            COALESCE((SELECT SUM(acquisitionCostMinor - accumulatedDepreciationMinor) FROM fixed_assets
                      WHERE companyId = :companyId AND status != 'disposed'), 0) AS subledgerTotalMinor,
            COALESCE((SELECT SUM(p.amountMinor) FROM postings p
                      INNER JOIN ledger_accounts a ON a.id = p.accountId
                      WHERE p.companyId = :companyId AND a.code LIKE '15%'), 0) AS glControlTotalMinor
        """
    )
    suspend fun getFixedAssetsReconciliation(companyId: String): SqlSubledgerBalance

    @Query("SELECT COALESCE(SUM(baseAmountMinor), 0) FROM postings WHERE companyId = :companyId")
    suspend fun getGlobalBaseImbalance(companyId: String): Long
}
