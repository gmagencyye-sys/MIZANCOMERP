package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.local.MizanDatabase
import com.example.data.prefs.MizanPreferences
import com.example.data.repository.AdvancedAccountingRepository
import com.example.domain.model.AccountStatementReport
import com.example.domain.model.CashFlowSummary
import com.example.domain.model.TrialBalanceRow
import java.time.LocalDate
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class ReportsFilterState(
    val fromDate: String = "",
    val toDate: String = "",
    val selectedAccountId: String = ""
)

data class ReportsUiState(
    val fromDate: String = "",
    val toDate: String = "",
    val dateErrorAr: String? = null,
    val dateErrorEn: String? = null,
    val selectedAccountId: String = "",
    val sqlTrialBalance: List<TrialBalanceRow> = emptyList(),
    val sqlCashFlow: CashFlowSummary? = null,
    val sqlAccountStatement: AccountStatementReport = AccountStatementReport(),
    val isLoadingStatement: Boolean = false
) {
    val hasValidDateFilter: Boolean
        get() = dateErrorAr == null && (fromDate.isNotBlank() || toDate.isNotBlank())
}

/**
 * Pure date-range validation helper (100% JVM unit-testable).
 */
object ReportDateRangeValidator {
    private val isoDateRegex = Regex("^\\d{4}-\\d{2}-\\d{2}$")

    fun validate(fromDate: String, toDate: String): Pair<String, String>? {
        val from = fromDate.trim()
        val to = toDate.trim()
        val parsedFrom = if (from.isNotEmpty()) {
            if (!isoDateRegex.matches(from)) {
                return "صيغة تاريخ البداية يجب أن تكون YYYY-MM-DD" to "Start date must use YYYY-MM-DD format"
            }
            runCatching { LocalDate.parse(from) }.getOrNull()
                ?: return "تاريخ البداية غير صالح" to "Invalid start date"
        } else null

        val parsedTo = if (to.isNotEmpty()) {
            if (!isoDateRegex.matches(to)) {
                return "صيغة تاريخ النهاية يجب أن تكون YYYY-MM-DD" to "End date must use YYYY-MM-DD format"
            }
            runCatching { LocalDate.parse(to) }.getOrNull()
                ?: return "تاريخ النهاية غير صالح" to "Invalid end date"
        } else null

        if (parsedFrom != null && parsedTo != null && parsedFrom.isAfter(parsedTo)) {
            return "تاريخ البداية يجب أن يسبق أو يساوي تاريخ النهاية" to "Start date must be on or before end date"
        }
        return null
    }
}

/**
 * Independent modular ViewModel driving SQL-side date-filtered Trial Balance, Cash Flow,
 * and Account Statement reports directly from ReportSqlDao without loading raw postings
 * into UI memory or bloating MizanErpViewModel.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ReportsViewModel(
    private val db: MizanDatabase,
    private val preferences: MizanPreferences,
    private val advancedRepo: AdvancedAccountingRepository
) : ViewModel() {

    private val _filter = MutableStateFlow(ReportsFilterState())
    private val _uiState = MutableStateFlow(ReportsUiState())
    val uiState: StateFlow<ReportsUiState> = _uiState.asStateFlow()

    init {
        val companyIdFlow = preferences.preferencesFlow
            .map { it.activeCompanyId }
            .distinctUntilChanged()

        val validDateFilterFlow = _filter
            .map { f ->
                val err = ReportDateRangeValidator.validate(f.fromDate, f.toDate)
                if (err == null) f.fromDate.trim() to f.toDate.trim() else null
            }
            .distinctUntilChanged()

        // 1. SQL-side Trial Balance (re-runs SQL GROUP BY whenever company, postings, or date range changes)
        viewModelScope.launch {
            combine(companyIdFlow, validDateFilterFlow) { cid, range -> cid to range }
                .flatMapLatest { (cid, range) ->
                    if (cid.isBlank() || range == null) flowOf(emptyList())
                    else advancedRepo.observeSqlTrialBalance(cid, range.first, range.second)
                }
                .collect { rows ->
                    _uiState.update { it.copy(sqlTrialBalance = rows) }
                }
        }

        // 2. SQL-side Cash Flow Statement (filtered by fromDate / toDate)
        viewModelScope.launch {
            combine(companyIdFlow, validDateFilterFlow) { cid, range -> cid to range }
                .flatMapLatest { (cid, range) ->
                    if (cid.isBlank() || range == null) {
                        flowOf(null)
                    } else {
                        db.ledgerDao().observeCurrencies(cid).flatMapLatest { currencies ->
                            val baseCur = currencies.firstOrNull { it.isBase } ?: currencies.firstOrNull()
                            advancedRepo.observeSqlCashFlow(cid, baseCur, range.first, range.second)
                        }
                    }
                }
                .collect { cf ->
                    _uiState.update { it.copy(sqlCashFlow = cf) }
                }
        }

        // 3. SQL-side Account Statement (with Opening Balance prior to fromDate)
        // Triggered whenever company, selected account, valid date range, or ledger postings change
        viewModelScope.launch {
            combine(
                companyIdFlow,
                _filter,
                _uiState.map { it.sqlTrialBalance.sumOf { r -> r.postingCount } }.distinctUntilChanged()
            ) { cid, f, _ -> cid to f }
                .collect { (cid, f) ->
                    val err = ReportDateRangeValidator.validate(f.fromDate, f.toDate)
                    if (cid.isBlank() || f.selectedAccountId.isBlank() || err != null) {
                        if (f.selectedAccountId.isBlank()) {
                            _uiState.update { it.copy(sqlAccountStatement = AccountStatementReport(), isLoadingStatement = false) }
                        }
                        return@collect
                    }
                    _uiState.update { it.copy(isLoadingStatement = true) }
                    val report = runCatching {
                        advancedRepo.getSqlAccountStatementReport(
                            companyId = cid,
                            accountId = f.selectedAccountId,
                            fromDate = f.fromDate.trim(),
                            toDate = f.toDate.trim()
                        )
                    }.getOrDefault(AccountStatementReport())
                    _uiState.update { it.copy(sqlAccountStatement = report, isLoadingStatement = false) }
                }
        }
    }

    fun setFromDate(date: String) {
        val trimmed = date.trim()
        val to = _filter.value.toDate.trim()
        val err = ReportDateRangeValidator.validate(trimmed, to)
        _filter.update { it.copy(fromDate = trimmed) }
        _uiState.update { it.copy(fromDate = trimmed, dateErrorAr = err?.first, dateErrorEn = err?.second) }
    }

    fun setToDate(date: String) {
        val from = _filter.value.fromDate.trim()
        val trimmed = date.trim()
        val err = ReportDateRangeValidator.validate(from, trimmed)
        _filter.update { it.copy(toDate = trimmed) }
        _uiState.update { it.copy(toDate = trimmed, dateErrorAr = err?.first, dateErrorEn = err?.second) }
    }

    fun clearDateRange() {
        _filter.update { it.copy(fromDate = "", toDate = "") }
        _uiState.update { it.copy(fromDate = "", toDate = "", dateErrorAr = null, dateErrorEn = null) }
    }

    fun selectAccount(accountId: String) {
        if (_filter.value.selectedAccountId == accountId) return
        _filter.update { it.copy(selectedAccountId = accountId) }
        _uiState.update { it.copy(selectedAccountId = accountId) }
    }

    class Factory(
        private val db: MizanDatabase,
        private val preferences: MizanPreferences,
        private val advancedRepo: AdvancedAccountingRepository
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            ReportsViewModel(db, preferences, advancedRepo) as T
    }
}
