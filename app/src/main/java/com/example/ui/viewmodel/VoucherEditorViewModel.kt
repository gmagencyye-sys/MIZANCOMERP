package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.PaymentAllocationEntity
import com.example.data.local.entity.VoucherEntity
import com.example.data.local.entity.VoucherLineEntity
import com.example.data.repository.CommercialRepository
import com.example.data.repository.DocumentSequenceRepository
import com.example.domain.model.NearDuplicateMatch
import com.example.domain.model.PostVoucherCommand
import com.example.domain.model.VoucherType
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class VoucherEditorUiState(
    val isBusy: Boolean = false,
    val nearDuplicates: List<NearDuplicateMatch> = emptyList(),
    val statusMessage: String? = null,
    val errorMessage: String? = null
)

@OptIn(ExperimentalCoroutinesApi::class)
class VoucherEditorViewModel(
    private val db: MizanDatabase,
    private val commercialRepository: CommercialRepository,
    private val sequenceRepository: DocumentSequenceRepository
) : ViewModel() {

    private val companyIdFlow = MutableStateFlow("")

    val voucherLines: StateFlow<List<VoucherLineEntity>> = companyIdFlow
        .flatMapLatest { cid ->
            if (cid.isBlank()) flowOf(emptyList()) else commercialRepository.observeVoucherLines(cid)
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val paymentAllocations: StateFlow<List<PaymentAllocationEntity>> = companyIdFlow
        .flatMapLatest { cid ->
            if (cid.isBlank()) flowOf(emptyList()) else commercialRepository.observePaymentAllocations(cid)
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    private val _uiState = MutableStateFlow(VoucherEditorUiState())
    val uiState: StateFlow<VoucherEditorUiState> = _uiState.asStateFlow()

    fun bindCompany(companyId: String) {
        if (companyIdFlow.value != companyId) {
            companyIdFlow.value = companyId
        }
    }

    fun clearFeedback() {
        _uiState.update { it.copy(statusMessage = null, errorMessage = null, nearDuplicates = emptyList()) }
    }

    fun checkNearDuplicates(
        companyId: String,
        voucherType: VoucherType,
        partyId: String?,
        counterpartyAccountId: String,
        currencyCode: String,
        amountMinor: Long,
        voucherDate: String,
        onResult: (List<NearDuplicateMatch>) -> Unit
    ) {
        viewModelScope.launch {
            val matches = runCatching {
                sequenceRepository.findNearDuplicateVouchers(
                    companyId = companyId,
                    voucherType = voucherType,
                    partyId = partyId,
                    counterpartyAccountId = counterpartyAccountId,
                    currencyCode = currencyCode,
                    amountMinor = amountMinor,
                    voucherDate = voucherDate
                )
            }.getOrDefault(emptyList())
            _uiState.update { it.copy(nearDuplicates = matches) }
            onResult(matches)
        }
    }

    fun postVoucher(command: PostVoucherCommand, onSuccess: (VoucherEntity) -> Unit) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, errorMessage = null, statusMessage = null, nearDuplicates = emptyList()) }
            runCatching { commercialRepository.postVoucher(command) }
                .onSuccess { voucher ->
                    _uiState.update {
                        it.copy(
                            isBusy = false,
                            statusMessage = "تم ترحيل السند ${voucher.voucherNumber} بنجاح"
                        )
                    }
                    onSuccess(voucher)
                }
                .onFailure { e ->
                    _uiState.update { it.copy(isBusy = false, errorMessage = e.message ?: "تعذر ترحيل السند") }
                }
        }
    }

    fun loadVoucherExportData(
        companyId: String,
        voucherId: String,
        onLoaded: (List<VoucherLineEntity>, List<PaymentAllocationEntity>) -> Unit
    ) {
        viewModelScope.launch {
            runCatching {
                val lines = db.commercialV6Dao().getVoucherLines(companyId, voucherId)
                val allocs = db.commercialV6Dao().getAllocationsForVoucher(companyId, voucherId)
                lines to allocs
            }.onSuccess { (lines, allocs) -> onLoaded(lines, allocs) }
        }
    }

    class Factory(
        private val db: MizanDatabase,
        private val commercialRepository: CommercialRepository,
        private val sequenceRepository: DocumentSequenceRepository
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            return VoucherEditorViewModel(db, commercialRepository, sequenceRepository) as T
        }
    }
}
