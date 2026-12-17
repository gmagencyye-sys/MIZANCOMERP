package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.InvoiceLineEntity
import com.example.data.local.entity.PaymentAllocationEntity
import com.example.data.repository.CommercialRepository
import com.example.data.repository.DocumentSequenceRepository
import com.example.data.repository.InventoryAndGovernanceRepository
import com.example.domain.model.InvoiceType
import com.example.domain.model.NearDuplicateMatch
import com.example.domain.model.PostInvoiceCommand
import com.example.domain.model.SaveInvoiceDraftCommand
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

data class InvoiceEditorUiState(
    val isBusy: Boolean = false,
    val nearDuplicates: List<NearDuplicateMatch> = emptyList(),
    val statusMessage: String? = null,
    val errorMessage: String? = null
)

@OptIn(ExperimentalCoroutinesApi::class)
class InvoiceEditorViewModel(
    private val db: MizanDatabase,
    private val commercialRepository: CommercialRepository,
    private val sequenceRepository: DocumentSequenceRepository,
    private val inventoryGovernanceRepository: InventoryAndGovernanceRepository
) : ViewModel() {

    private val companyIdFlow = MutableStateFlow("")

    val paymentAllocations: StateFlow<List<PaymentAllocationEntity>> = companyIdFlow
        .flatMapLatest { cid ->
            if (cid.isBlank()) flowOf(emptyList()) else commercialRepository.observePaymentAllocations(cid)
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    private val _uiState = MutableStateFlow(InvoiceEditorUiState())
    val uiState: StateFlow<InvoiceEditorUiState> = _uiState.asStateFlow()

    fun bindCompany(companyId: String) {
        if (companyIdFlow.value != companyId) {
            companyIdFlow.value = companyId
        }
    }

    fun clearFeedback() {
        _uiState.update { it.copy(statusMessage = null, errorMessage = null, nearDuplicates = emptyList()) }
    }

    fun loadDraftLines(companyId: String, draftId: String, onLoaded: (List<InvoiceLineEntity>) -> Unit) {
        viewModelScope.launch {
            runCatching { db.commercialV6Dao().getInvoiceLines(companyId, draftId) }
                .onSuccess(onLoaded)
                .onFailure { e -> _uiState.update { it.copy(errorMessage = e.message) } }
        }
    }

    fun resolveItemUnitPrice(
        companyId: String,
        itemId: String,
        partyId: String?,
        qtyScaled: Long,
        currencyCode: String,
        onResolved: (Long) -> Unit
    ) {
        viewModelScope.launch {
            runCatching {
                inventoryGovernanceRepository.resolveUnitPriceForParty(
                    companyId = companyId,
                    itemId = itemId,
                    partyId = partyId,
                    qtyScaled = qtyScaled,
                    currencyCode = currencyCode
                )
            }.onSuccess(onResolved)
        }
    }

    fun checkNearDuplicates(
        companyId: String,
        invoiceType: InvoiceType,
        partyId: String,
        currencyCode: String,
        totalMinor: Long,
        issueDate: String,
        onResult: (List<NearDuplicateMatch>) -> Unit
    ) {
        viewModelScope.launch {
            val matches = runCatching {
                sequenceRepository.findNearDuplicateInvoices(
                    companyId = companyId,
                    invoiceType = invoiceType,
                    partyId = partyId,
                    currencyCode = currencyCode,
                    totalMinor = totalMinor,
                    issueDate = issueDate
                )
            }.getOrDefault(emptyList())
            _uiState.update { it.copy(nearDuplicates = matches) }
            onResult(matches)
        }
    }

    fun saveDraft(command: SaveInvoiceDraftCommand, onSuccess: (InvoiceEntity) -> Unit) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, errorMessage = null, statusMessage = null) }
            runCatching { commercialRepository.saveInvoiceDraft(command) }
                .onSuccess { draft ->
                    _uiState.update {
                        it.copy(
                            isBusy = false,
                            statusMessage = "تم حفظ المسودة ${draft.invoiceNumber} بنجاح"
                        )
                    }
                    onSuccess(draft)
                }
                .onFailure { e ->
                    _uiState.update { it.copy(isBusy = false, errorMessage = e.message ?: "تعذر حفظ المسودة") }
                }
        }
    }

    fun deleteDraft(companyId: String, draftId: String, actorUserId: String, onDone: () -> Unit = {}) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, errorMessage = null) }
            runCatching { commercialRepository.deleteInvoiceDraft(companyId, draftId, actorUserId) }
                .onSuccess {
                    _uiState.update { it.copy(isBusy = false, statusMessage = "تم حذف المسودة") }
                    onDone()
                }
                .onFailure { e ->
                    _uiState.update { it.copy(isBusy = false, errorMessage = e.message) }
                }
        }
    }

    fun postInvoice(command: PostInvoiceCommand, onSuccess: (InvoiceEntity) -> Unit) {
        viewModelScope.launch {
            _uiState.update { it.copy(isBusy = true, errorMessage = null, statusMessage = null, nearDuplicates = emptyList()) }
            runCatching { commercialRepository.postInvoice(command) }
                .onSuccess { inv ->
                    _uiState.update {
                        it.copy(
                            isBusy = false,
                            statusMessage = "تم ترحيل الفاتورة ${inv.invoiceNumber} بنجاح"
                        )
                    }
                    onSuccess(inv)
                }
                .onFailure { e ->
                    _uiState.update { it.copy(isBusy = false, errorMessage = e.message ?: "تعذر ترحيل الفاتورة") }
                }
        }
    }

    class Factory(
        private val db: MizanDatabase,
        private val commercialRepository: CommercialRepository,
        private val sequenceRepository: DocumentSequenceRepository,
        private val inventoryGovernanceRepository: InventoryAndGovernanceRepository
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            return InvoiceEditorViewModel(db, commercialRepository, sequenceRepository, inventoryGovernanceRepository) as T
        }
    }
}
