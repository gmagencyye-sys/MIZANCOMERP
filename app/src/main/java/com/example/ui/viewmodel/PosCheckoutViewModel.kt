package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.repository.BarcodeLookupResult
import com.example.data.repository.InventoryAndGovernanceRepository
import com.example.data.repository.PosAndTradeRepository
import com.example.data.repository.PosCheckoutResult
import com.example.domain.model.PosCheckoutCommand
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class PosCheckoutUiState(
    val isBusy: Boolean = false,
    val lastResult: PosCheckoutResult? = null,
    val errorMessage: String? = null
)

class PosCheckoutViewModel(
    private val posAndTradeRepository: PosAndTradeRepository,
    private val inventoryGovernanceRepository: InventoryAndGovernanceRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(PosCheckoutUiState())
    val uiState: StateFlow<PosCheckoutUiState> = _uiState.asStateFlow()

    fun clearFeedback() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    fun lookupBarcodeWithTierPrice(
        companyId: String,
        rawCode: String,
        partyId: String?,
        currencyCode: String,
        onFound: (BarcodeLookupResult, Long) -> Unit,
        onNotFound: () -> Unit
    ) {
        viewModelScope.launch {
            val lookup = runCatching {
                inventoryGovernanceRepository.findItemByAnyBarcode(companyId, rawCode)
            }.getOrNull()
            if (lookup == null) {
                onNotFound()
                return@launch
            }
            val unitPrice = runCatching {
                inventoryGovernanceRepository.resolveUnitPriceForParty(
                    companyId = companyId,
                    itemId = lookup.item.id,
                    partyId = partyId,
                    qtyScaled = lookup.packFactorScaled,
                    currencyCode = currencyCode
                )
            }.getOrDefault(lookup.item.salePriceMinor)
            onFound(lookup, unitPrice)
        }
    }

    fun checkoutMixedPos(
        command: PosCheckoutCommand,
        onSuccess: (PosCheckoutResult) -> Unit
    ) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, errorMessage = null) }
            runCatching { posAndTradeRepository.checkoutPosSale(command) }
                .onSuccess { result ->
                    _uiState.update { it.copy(isBusy = false, lastResult = result) }
                    onSuccess(result)
                }
                .onFailure { e ->
                    _uiState.update { it.copy(isBusy = false, errorMessage = e.message ?: "تعذر إتمام عملية نقطة البيع") }
                }
        }
    }

    class Factory(
        private val posAndTradeRepository: PosAndTradeRepository,
        private val inventoryGovernanceRepository: InventoryAndGovernanceRepository
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            return PosCheckoutViewModel(posAndTradeRepository, inventoryGovernanceRepository) as T
        }
    }
}
