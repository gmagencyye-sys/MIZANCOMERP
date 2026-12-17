package com.example.domain.reports

import com.example.data.local.dao.SqlAccountStatementRow
import com.example.data.local.dao.SqlCashFlowTotals
import com.example.data.local.dao.SqlCurrencyEquilibriumRow
import com.example.data.local.dao.SqlTrialBalanceRow
import com.example.data.local.entity.CurrencyEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.JournalEntryEntity
import com.example.data.local.entity.LedgerAccountEntity
import com.example.data.local.entity.PartyEntity
import com.example.data.local.entity.PostingEntity
import com.example.domain.model.AccountStatementLine
import com.example.domain.model.AccountStatementReport
import com.example.domain.model.AccountType
import com.example.domain.model.AgingBucketRow
import com.example.domain.model.BalanceSheetSummary
import com.example.domain.model.CashFlowSummary
import com.example.domain.model.CurrencyEquilibriumRow
import com.example.domain.model.IncomeStatementSummary
import com.example.domain.model.PartyType
import com.example.domain.model.TrialBalanceRow
import com.example.domain.money.MoneyEngine
import java.time.LocalDate
import java.time.temporal.ChronoUnit

/**
 * Pure integer financial report projections (zero Float/Double usage).
 * Primary financial statements consume pre-aggregated SQL rows from ReportSqlDao.
 */
object ReportCalculator {

    fun fromSqlTrialBalance(rows: List<SqlTrialBalanceRow>): List<TrialBalanceRow> =
        rows.map { r ->
            TrialBalanceRow(
                accountId = r.accountId,
                accountCode = r.accountCode,
                accountNameAr = r.accountNameAr,
                accountNameEn = r.accountNameEn,
                accountType = AccountType.fromDb(r.accountType),
                currencyCode = r.currencyCode,
                minorUnitScale = r.minorUnitScale,
                displayScale = r.displayScale,
                totalDebitMinor = r.totalDebitMinor,
                totalCreditMinor = r.totalCreditMinor,
                netBalanceMinor = r.netBalanceMinor,
                netBaseBalanceMinor = r.netBaseBalanceMinor,
                postingCount = r.postingCount,
                openingBalanceMinor = r.openingBalanceMinor,
                openingBaseBalanceMinor = r.openingBaseBalanceMinor
            )
        }

    fun fromSqlCurrencyEquilibrium(rows: List<SqlCurrencyEquilibriumRow>): List<CurrencyEquilibriumRow> =
        rows.map { r ->
            CurrencyEquilibriumRow(
                currencyCode = r.currencyCode,
                minorUnitScale = r.minorUnitScale,
                displayScale = r.displayScale,
                grossDebitMinor = r.grossDebitMinor,
                grossCreditMinor = r.grossCreditMinor,
                ledgerNetMinor = r.ledgerNetMinor,
                fxPositionMinor = r.fxPositionMinor,
                fxPositionBaseMinor = r.fxPositionBaseMinor,
                isBalanced = r.ledgerNetMinor == 0L
            )
        }

    fun fromSqlAccountStatement(
        rows: List<SqlAccountStatementRow>,
        openingBalanceMinor: Long = 0L
    ): List<AccountStatementLine> {
        var running = openingBalanceMinor
        return rows.map { r ->
            running = MoneyEngine.safeAdd(running, r.amountMinor)
            AccountStatementLine(
                entryNumber = r.entryNumber,
                entryDate = r.entryDate,
                description = r.description,
                memo = r.memo,
                currencyCode = r.currencyCode,
                exchangeRate = r.exchangeRate,
                amountMinor = r.amountMinor,
                baseAmountMinor = r.baseAmountMinor,
                runningBalanceMinor = running
            )
        }
    }

    fun fromSqlCashFlow(
        baseCurrency: CurrencyEntity?,
        totals: SqlCashFlowTotals
    ): CashFlowSummary {
        val netChange = MoneyEngine.safeAdd(
            MoneyEngine.safeAdd(totals.operatingBaseMinor, totals.investingBaseMinor),
            totals.financingBaseMinor
        )
        return CashFlowSummary(
            baseCurrencyCode = baseCurrency?.code.orEmpty(),
            baseScale = baseCurrency?.minorUnitScale ?: 2,
            baseDisplayScale = baseCurrency?.displayScale ?: 2,
            operatingBaseMinor = totals.operatingBaseMinor,
            investingBaseMinor = totals.investingBaseMinor,
            financingBaseMinor = totals.financingBaseMinor,
            netCashChangeBaseMinor = netChange,
            endingCashBaseMinor = totals.endingCashBaseMinor,
            isReconciled = netChange == totals.endingCashBaseMinor
        )
    }

    fun computeTrialBalance(
        accounts: List<LedgerAccountEntity>,
        currencies: List<CurrencyEntity>,
        postings: List<PostingEntity>
    ): List<TrialBalanceRow> {
        val currencyMap = currencies.associateBy { it.code }
        val postingsByAccount = postings.groupBy { it.accountId }

        return accounts.filter { it.isPostable }.sortedBy { it.code }.map { acc ->
            val accPostings = postingsByAccount[acc.id].orEmpty()
            var debit = 0L
            var credit = 0L
            var net = 0L
            var netBase = 0L
            for (p in accPostings) {
                if (p.amountMinor > 0L) {
                    debit = MoneyEngine.safeAdd(debit, p.amountMinor)
                } else {
                    credit = MoneyEngine.safeAdd(credit, MoneyEngine.safeNegate(p.amountMinor))
                }
                net = MoneyEngine.safeAdd(net, p.amountMinor)
                netBase = MoneyEngine.safeAdd(netBase, p.baseAmountMinor)
            }
            val cur = currencyMap[acc.currencyCode]
            TrialBalanceRow(
                accountId = acc.id,
                accountCode = acc.code,
                accountNameAr = acc.nameAr,
                accountNameEn = acc.nameEn,
                accountType = AccountType.fromDb(acc.accountType),
                currencyCode = acc.currencyCode,
                minorUnitScale = cur?.minorUnitScale ?: 2,
                displayScale = cur?.displayScale ?: 2,
                totalDebitMinor = debit,
                totalCreditMinor = credit,
                netBalanceMinor = net,
                netBaseBalanceMinor = netBase,
                postingCount = accPostings.size
            )
        }
    }

    fun computeIncomeStatement(
        baseCurrency: CurrencyEntity?,
        trialBalance: List<TrialBalanceRow>
    ): IncomeStatementSummary {
        val revenues = trialBalance.filter { it.accountType == AccountType.REVENUE && it.postingCount > 0 }
        val expenses = trialBalance.filter { it.accountType == AccountType.EXPENSE && it.postingCount > 0 }
        val totalRevenue = revenues.fold(0L) { acc, r ->
            MoneyEngine.safeAdd(acc, MoneyEngine.safeNegate(r.netBaseBalanceMinor))
        }
        val totalExpense = expenses.fold(0L) { acc, r ->
            MoneyEngine.safeAdd(acc, r.netBaseBalanceMinor)
        }
        val netIncome = MoneyEngine.safeAdd(totalRevenue, MoneyEngine.safeNegate(totalExpense))
        return IncomeStatementSummary(
            baseCurrencyCode = baseCurrency?.code.orEmpty(),
            baseScale = baseCurrency?.minorUnitScale ?: 2,
            baseDisplayScale = baseCurrency?.displayScale ?: 2,
            revenueRows = revenues,
            expenseRows = expenses,
            totalRevenueBaseMinor = totalRevenue,
            totalExpenseBaseMinor = totalExpense,
            netIncomeBaseMinor = netIncome
        )
    }

    fun computeBalanceSheet(
        baseCurrency: CurrencyEntity?,
        trialBalance: List<TrialBalanceRow>,
        incomeStatement: IncomeStatementSummary
    ): BalanceSheetSummary {
        val assets = trialBalance.filter { it.accountType == AccountType.ASSET && it.postingCount > 0 }
        val liabilities = trialBalance.filter { it.accountType == AccountType.LIABILITY && it.postingCount > 0 }
        val equities = trialBalance.filter { it.accountType == AccountType.EQUITY && it.postingCount > 0 }

        val totalAssets = assets.fold(0L) { acc, r -> MoneyEngine.safeAdd(acc, r.netBaseBalanceMinor) }
        val totalLiabilities = liabilities.fold(0L) { acc, r ->
            MoneyEngine.safeAdd(acc, MoneyEngine.safeNegate(r.netBaseBalanceMinor))
        }
        val rawEquity = equities.fold(0L) { acc, r ->
            MoneyEngine.safeAdd(acc, MoneyEngine.safeNegate(r.netBaseBalanceMinor))
        }
        val totalEquityWithNet = MoneyEngine.safeAdd(rawEquity, incomeStatement.netIncomeBaseMinor)
        val rhs = MoneyEngine.safeAdd(totalLiabilities, totalEquityWithNet)
        return BalanceSheetSummary(
            baseCurrencyCode = baseCurrency?.code.orEmpty(),
            baseScale = baseCurrency?.minorUnitScale ?: 2,
            baseDisplayScale = baseCurrency?.displayScale ?: 2,
            assetRows = assets,
            liabilityRows = liabilities,
            equityRows = equities,
            totalAssetsBaseMinor = totalAssets,
            totalLiabilitiesBaseMinor = totalLiabilities,
            totalEquityWithNetIncomeBaseMinor = totalEquityWithNet,
            retainedNetIncomeBaseMinor = incomeStatement.netIncomeBaseMinor,
            isBalanced = totalAssets == rhs
        )
    }

    fun computeTrialBalanceWithPeriod(
        accounts: List<LedgerAccountEntity>,
        currencies: List<CurrencyEntity>,
        entries: List<JournalEntryEntity>,
        postings: List<PostingEntity>,
        fromDate: String = "",
        toDate: String = ""
    ): List<TrialBalanceRow> {
        val from = fromDate.trim()
        val to = toDate.trim()
        val currencyMap = currencies.associateBy { it.code }
        val entryMap = entries.associateBy { it.id }
        val postingsByAccount = postings.groupBy { it.accountId }

        return accounts.filter { it.isPostable }.sortedBy { it.code }.map { acc ->
            val accPostings = postingsByAccount[acc.id].orEmpty()
            var opening = 0L
            var openingBase = 0L
            var periodDebit = 0L
            var periodCredit = 0L
            var closing = 0L
            var closingBase = 0L
            var count = 0

            for (p in accPostings) {
                val je = entryMap[p.journalEntryId] ?: continue
                if (to.isNotEmpty() && je.entryDate > to) continue
                count++
                closing = MoneyEngine.safeAdd(closing, p.amountMinor)
                closingBase = MoneyEngine.safeAdd(closingBase, p.baseAmountMinor)

                if (from.isNotEmpty() && je.entryDate < from) {
                    opening = MoneyEngine.safeAdd(opening, p.amountMinor)
                    openingBase = MoneyEngine.safeAdd(openingBase, p.baseAmountMinor)
                } else {
                    if (p.amountMinor > 0L) {
                        periodDebit = MoneyEngine.safeAdd(periodDebit, p.amountMinor)
                    } else {
                        periodCredit = MoneyEngine.safeAdd(periodCredit, MoneyEngine.safeNegate(p.amountMinor))
                    }
                }
            }
            val cur = currencyMap[acc.currencyCode]
            TrialBalanceRow(
                accountId = acc.id,
                accountCode = acc.code,
                accountNameAr = acc.nameAr,
                accountNameEn = acc.nameEn,
                accountType = AccountType.fromDb(acc.accountType),
                currencyCode = acc.currencyCode,
                minorUnitScale = cur?.minorUnitScale ?: 2,
                displayScale = cur?.displayScale ?: 2,
                totalDebitMinor = periodDebit,
                totalCreditMinor = periodCredit,
                netBalanceMinor = closing,
                netBaseBalanceMinor = closingBase,
                postingCount = count,
                openingBalanceMinor = opening,
                openingBaseBalanceMinor = openingBase
            )
        }
    }

    fun computeAccountStatement(
        accountId: String,
        entries: List<JournalEntryEntity>,
        postings: List<PostingEntity>
    ): List<AccountStatementLine> =
        computeAccountStatementWithOpening(accountId, entries, postings).lines

    fun computeAccountStatementWithOpening(
        accountId: String,
        entries: List<JournalEntryEntity>,
        postings: List<PostingEntity>,
        fromDate: String = "",
        toDate: String = ""
    ): AccountStatementReport {
        val from = fromDate.trim()
        val to = toDate.trim()
        val entryMap = entries.associateBy { it.id }
        val matching = postings
            .filter { it.accountId == accountId }
            .mapNotNull { p -> entryMap[p.journalEntryId]?.let { je -> je to p } }
            .sortedWith(
                compareBy<Pair<JournalEntryEntity, PostingEntity>> { it.first.entryDate }
                    .thenBy { it.first.entryNumber }
                    .thenBy { it.second.lineNo }
            )

        var opening = 0L
        var openingBase = 0L
        val periodPairs = mutableListOf<Pair<JournalEntryEntity, PostingEntity>>()

        for (pair in matching) {
            val (je, p) = pair
            if (to.isNotEmpty() && je.entryDate > to) continue
            if (from.isNotEmpty() && je.entryDate < from) {
                opening = MoneyEngine.safeAdd(opening, p.amountMinor)
                openingBase = MoneyEngine.safeAdd(openingBase, p.baseAmountMinor)
            } else {
                periodPairs.add(pair)
            }
        }

        var running = opening
        val lines = periodPairs.map { (je, p) ->
            running = MoneyEngine.safeAdd(running, p.amountMinor)
            AccountStatementLine(
                entryNumber = je.entryNumber,
                entryDate = je.entryDate,
                description = je.description,
                memo = p.memo,
                currencyCode = p.currencyCode,
                exchangeRate = p.exchangeRate,
                amountMinor = p.amountMinor,
                baseAmountMinor = p.baseAmountMinor,
                runningBalanceMinor = running
            )
        }
        return AccountStatementReport(
            openingBalanceMinor = opening,
            openingBaseBalanceMinor = openingBase,
            lines = lines,
            closingBalanceMinor = running
        )
    }

    fun computeAgingReport(
        parties: List<PartyEntity>,
        invoices: List<InvoiceEntity>,
        asOfDate: LocalDate = LocalDate.now(),
        isArabic: Boolean = true
    ): List<AgingBucketRow> {
        val partyMap = parties.associateBy { it.id }
        val openInvoices = invoices.filter {
            it.status != "draft" && it.status != "void" && it.totalMinor > it.paidMinor
        }
        val grouped = openInvoices.groupBy { it.partyId }
        return grouped.mapNotNull { (partyId, list) ->
            val party = partyMap[partyId] ?: return@mapNotNull null
            var b0 = 0L
            var b31 = 0L
            var b61 = 0L
            var b90 = 0L
            for (inv in list) {
                val due = MoneyEngine.safeAdd(inv.totalMinor, MoneyEngine.safeNegate(inv.paidMinor))
                val dueDate = runCatching { LocalDate.parse(inv.dueDate) }.getOrDefault(asOfDate)
                val overdueDays = ChronoUnit.DAYS.between(dueDate, asOfDate).coerceAtLeast(0L)
                when {
                    overdueDays <= 30L -> b0 = MoneyEngine.safeAdd(b0, due)
                    overdueDays <= 60L -> b31 = MoneyEngine.safeAdd(b31, due)
                    overdueDays <= 90L -> b61 = MoneyEngine.safeAdd(b61, due)
                    else -> b90 = MoneyEngine.safeAdd(b90, due)
                }
            }
            val total = MoneyEngine.safeAdd(MoneyEngine.safeAdd(b0, b31), MoneyEngine.safeAdd(b61, b90))
            AgingBucketRow(
                partyId = party.id,
                partyCode = party.code,
                partyName = if (isArabic) party.nameAr else party.nameEn,
                partyType = PartyType.fromDb(party.partyType),
                currencyCode = party.currencyCode,
                currentMinor = b0,
                days31To60Minor = b31,
                days61To90Minor = b61,
                over90DaysMinor = b90,
                totalOpenMinor = total
            )
        }.sortedByDescending { it.totalOpenMinor }
    }
}
