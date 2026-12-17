package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.local.entity.VoucherEntity
import com.example.data.repository.CommercialRepository
import com.example.data.repository.SyncOutboxRepository
import com.example.domain.model.PostVoucherCommand
import com.example.domain.model.VoucherType
import com.example.domain.money.MoneyEngine
import com.example.domain.money.QuickCurrencyExchangeEngine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.util.UUID

data class QuickExchangeUiState(
    val isPosting: Boolean = false,
    val lastPostedVoucher: VoucherEntity? = null,
    val statusMessage: String? = null,
    val errorMessage: String? = null
)

/**
 * Independent ViewModel for the Quick Currency Exchange screen ("صرف العملات السريع").
 * Posts balanced multi-currency transfer vouchers via CommercialRepository and queues cloud sync outbox entries.
 */
class QuickCurrencyExchangeViewModel(
    private val commercialRepository: CommercialRepository,
    private val syncOutboxRepository: SyncOutboxRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(QuickExchangeUiState())
    val uiState: StateFlow<QuickExchangeUiState> = _uiState.asStateFlow()

    fun executeExchange(
        companyId: String,
        branchId: String?,
        fiscalPeriodId: String,
        voucherDate: String,
        sourceTreasuryId: String,
        sourceLedgerAccountId: String,
        sourceCurrencyCode: String,
        sourceScale: Int,
        sourceAmountMinor: Long,
        sourceRateToBase: String,
        targetTreasuryId: String,
        targetLedgerAccountId: String,
        targetCurrencyCode: String,
        targetScale: Int,
        targetRateToBase: String,
        baseScale: Int,
        feeMinor: Long,
        feeAccountId: String?,
        customTargetAmountMinor: Long?,
        notes: String,
        actorUserId: String,
        onSuccess: (VoucherEntity) -> Unit = {}
    ) {
        if (_uiState.value.isPosting) return
        viewModelScope.launch {
            _uiState.update { it.copy(isPosting = true, statusMessage = null, errorMessage = null) }
            runCatching {
                if (sourceTreasuryId == targetTreasuryId) {
                    throw IllegalArgumentException("يرجى اختيار خزينتين مختلفتين للصرف والتحويل")
                }
                val quote = QuickCurrencyExchangeEngine.computeExchangeQuote(
                    sourceCurrencyCode = sourceCurrencyCode,
                    sourceScale = sourceScale,
                    sourceAmountMinor = sourceAmountMinor,
                    sourceRateToBase = sourceRateToBase,
                    targetCurrencyCode = targetCurrencyCode,
                    targetScale = targetScale,
                    targetRateToBase = targetRateToBase,
                    baseScale = baseScale,
                    feeMinor = feeMinor,
                    customTargetAmountMinor = customTargetAmountMinor
                )
                val idemKey = "fx-exch-${companyId.take(6)}-${UUID.randomUUID()}"
                val desc = notes.trim().ifBlank {
                    "صرف عملة: ${MoneyEngine.formatMinor(quote.sourceAmountMinor, sourceScale, sourceScale, sourceCurrencyCode)} → " +
                        MoneyEngine.formatMinor(quote.targetAmountMinor, targetScale, targetScale, targetCurrencyCode)
                }
                val voucher = commercialRepository.postVoucher(
                    PostVoucherCommand(
                        companyId = companyId,
                        voucherType = VoucherType.TRANSFER,
                        voucherDate = voucherDate,
                        fiscalPeriodId = fiscalPeriodId,
                        treasuryAccountId = sourceTreasuryId,
                        targetTreasuryAccountId = targetTreasuryId,
                        counterpartyAccountId = targetLedgerAccountId,
                        currencyCode = sourceCurrencyCode,
                        exchangeRate = quote.sourceRateToBase,
                        amountMinor = quote.sourceAmountMinor,
                        description = desc,
                        idempotencyKey = idemKey,
                        actorUserId = actorUserId,
                        branchId = branchId,
                        targetCurrencyCode = targetCurrencyCode,
                        targetAmountMinor = quote.targetAmountMinor,
                        targetExchangeRate = quote.targetRateToBase,
                        feeMinor = feeMinor,
                        feeAccountId = feeAccountId
                    )
                )
                runCatching {
                    syncOutboxRepository.enqueueMutation(
                        companyId = companyId,
                        entityType = "voucher",
                        entityId = voucher.id,
                        displayRef = voucher.voucherNumber,
                        idempotencyKey = voucher.idempotencyKey,
                        requestHash = voucher.requestHash
                    )
                }
                voucher
            }.onSuccess { voucher ->
                _uiState.update {
                    it.copy(
                        isPosting = false,
                        lastPostedVoucher = voucher,
                        statusMessage = "تم تنفيذ وترحيل عملية الصرف (${voucher.voucherNumber}) بقيد مزدوج متوازن"
                    )
                }
                onSuccess(voucher)
            }.onFailure { ex ->
                _uiState.update {
                    it.copy(
                        isPosting = false,
                        errorMessage = ex.message ?: "تعذّر تنفيذ عملية الصرف"
                    )
                }
            }
        }
    }

    fun clearFeedback() {
        _uiState.update { it.copy(statusMessage = null, errorMessage = null) }
    }

    class Factory(
        private val commercialRepository: CommercialRepository,
        private val syncOutboxRepository: SyncOutboxRepository
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            QuickCurrencyExchangeViewModel(commercialRepository, syncOutboxRepository) as T
    }
}
