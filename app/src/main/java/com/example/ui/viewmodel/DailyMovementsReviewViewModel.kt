package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import com.example.domain.reports.DailyDatePreset
import com.example.domain.reports.DailyMovementCategory
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import java.time.LocalDate

data class DailyReviewFilterState(
    val datePreset: DailyDatePreset = DailyDatePreset.TODAY,
    val category: DailyMovementCategory = DailyMovementCategory.ALL,
    val searchQuery: String = ""
) {
    fun resolveDateRange(referenceDate: LocalDate = LocalDate.now()): Pair<String?, String?> =
        when (datePreset) {
            DailyDatePreset.TODAY -> referenceDate.toString() to referenceDate.toString()
            DailyDatePreset.YESTERDAY -> {
                val y = referenceDate.minusDays(1).toString()
                y to y
            }
            DailyDatePreset.LAST_7_DAYS -> referenceDate.minusDays(6).toString() to referenceDate.toString()
            DailyDatePreset.ALL -> null to null
        }
}

/**
 * Independent ViewModel for the Daily Movements Review screen ("مراجعة الحركات اليومية").
 * Keeps filter/search/preset state decoupled from MizanErpViewModel.
 */
class DailyMovementsReviewViewModel : ViewModel() {

    private val _filterState = MutableStateFlow(DailyReviewFilterState())
    val filterState: StateFlow<DailyReviewFilterState> = _filterState.asStateFlow()

    fun selectDatePreset(preset: DailyDatePreset) {
        _filterState.update { it.copy(datePreset = preset) }
    }

    fun selectCategory(category: DailyMovementCategory) {
        _filterState.update { it.copy(category = category) }
    }

    fun updateSearchQuery(query: String) {
        _filterState.update { it.copy(searchQuery = query) }
    }

    fun resetFilters() {
        _filterState.value = DailyReviewFilterState()
    }
}
