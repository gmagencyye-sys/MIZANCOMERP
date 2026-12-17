package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.local.MizanDatabase
import com.example.data.local.dao.AssetProfitabilitySqlRow
import com.example.data.local.entity.RentalAssetEntity
import com.example.data.local.entity.RentalContractEntity
import com.example.data.local.entity.RentalInstallmentEntity
import com.example.data.local.entity.RentalMaintenanceLogEntity
import com.example.data.prefs.MizanPreferences
import com.example.data.repository.CreateRentalAssetCommand
import com.example.data.repository.CreateRentalContractCommand
import com.example.data.repository.RentalLeaseRepository
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.LocalDate

data class RentalModuleUiState(
    val assets: List<RentalAssetEntity> = emptyList(),
    val contracts: List<RentalContractEntity> = emptyList(),
    val installments: List<RentalInstallmentEntity> = emptyList(),
    val maintenanceLogs: List<RentalMaintenanceLogEntity> = emptyList(),
    val assetProfitability: List<AssetProfitabilitySqlRow> = emptyList(),
    val isBusy: Boolean = false,
    val feedbackMessage: String? = null,
    val errorMessage: String? = null
) {
    val overdueInstallmentsCount: Int
        get() {
            val today = LocalDate.now().toString()
            return installments.count { it.status != "paid" && it.status != "waived" && it.dueDate < today }
        }

    val expiringSoonContractsCount: Int
        get() {
            val today = LocalDate.now()
            val limit = today.plusDays(14).toString()
            val todayStr = today.toString()
            return contracts.count { it.status == "active" && it.endDate >= todayStr && it.endDate <= limit }
        }

    val totalCollectedMinor: Long
        get() = assetProfitability.sumOf { it.collectedRentMinor }

    val totalMaintenanceMinor: Long
        get() = assetProfitability.sumOf { it.maintenanceCostMinor }

    val netFleetProfitMinor: Long
        get() = totalCollectedMinor - totalMaintenanceMinor
}

/**
 * Independent modular ViewModel for Rental & Lease-to-Own ERP.
 * Keeps MizanErpViewModel clean and focused on core accounting.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class RentalLeaseViewModel(
    private val db: MizanDatabase,
    private val preferences: MizanPreferences,
    private val rentalRepository: RentalLeaseRepository
) : ViewModel() {

    private val _actionState = MutableStateFlow(Triple(false, null as String?, null as String?))

    private val rentalDataFlow = preferences.preferencesFlow.flatMapLatest { prefs ->
        val cid = prefs.activeCompanyId
        if (cid.isBlank()) {
            flowOf(RentalModuleUiState())
        } else {
            val dao = db.rentalAndMonetizationDao()
            combine(
                dao.observeRentalAssets(cid),
                dao.observeRentalContracts(cid),
                dao.observeRentalInstallments(cid),
                dao.observeMaintenanceLogs(cid),
                dao.observeAssetProfitability(cid)
            ) { assets, contracts, installments, logs, prof ->
                RentalModuleUiState(
                    assets = assets,
                    contracts = contracts,
                    installments = installments,
                    maintenanceLogs = logs,
                    assetProfitability = prof
                )
            }
        }
    }

    val uiState: StateFlow<RentalModuleUiState> = combine(rentalDataFlow, _actionState) { data, (busy, ok, err) ->
        data.copy(isBusy = busy, feedbackMessage = ok, errorMessage = err)
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = RentalModuleUiState()
    )

    fun clearMessages() {
        _actionState.value = Triple(false, null, null)
    }

    fun createAsset(cmd: CreateRentalAssetCommand, onSuccess: () -> Unit = {}) {
        viewModelScope.launch {
            _actionState.value = Triple(true, null, null)
            runCatching { rentalRepository.createRentalAsset(cmd) }
                .onSuccess { asset ->
                    val capNote = if (asset.isCapitalizedInLedger) " وتم إثبات القيد المحاسبي في 1250" else ""
                    _actionState.value = Triple(false, "تم تسجيل الأصل (${asset.nameAr}) بنجاح$capNote", null)
                    onSuccess()
                }
                .onFailure { err ->
                    _actionState.value = Triple(false, null, err.localizedMessage ?: "تعذّر تسجيل الأصل")
                }
        }
    }

    fun updateAssetStatus(companyId: String, assetId: String, status: String, actorUserId: String) {
        viewModelScope.launch {
            runCatching { rentalRepository.updateAssetStatus(companyId, assetId, status, actorUserId) }
                .onSuccess { _actionState.value = Triple(false, "تم تحديث حالة الأصل بنجاح", null) }
                .onFailure { err -> _actionState.value = Triple(false, null, err.localizedMessage) }
        }
    }

    fun createContract(cmd: CreateRentalContractCommand, onSuccess: (RentalContractEntity) -> Unit = {}) {
        viewModelScope.launch {
            _actionState.value = Triple(true, null, null)
            runCatching { rentalRepository.createRentalContract(cmd) }
                .onSuccess { contract ->
                    val typeAr = if (contract.contractType == "lease_to_own") "الإيجار المنتهي بالتمليك" else "الإيجار التشغيلي"
                    _actionState.value = Triple(false, "تم إصدار عقد $typeAr (${contract.contractNumber}) وترحيل القيود المتوازنة", null)
                    onSuccess(contract)
                }
                .onFailure { err ->
                    _actionState.value = Triple(false, null, err.localizedMessage ?: "تعذّر إنشاء العقد")
                }
        }
    }

    fun collectInstallment(
        installmentId: String,
        fiscalPeriodId: String,
        treasuryLedgerAccountId: String,
        extraFeeMinor: Long,
        actorUserId: String,
        onSuccess: () -> Unit = {}
    ) {
        viewModelScope.launch {
            _actionState.value = Triple(true, null, null)
            runCatching {
                rentalRepository.collectRentalInstallment(
                    installmentId = installmentId,
                    fiscalPeriodId = fiscalPeriodId,
                    treasuryLedgerAccountId = treasuryLedgerAccountId,
                    extraFeeMinor = extraFeeMinor,
                    actorUserId = actorUserId
                )
            }.onSuccess { (_, transfer) ->
                val msg = if (transfer != null) {
                    "تم تحصيل القسط الأخير وإتمام نقل ملكية الأصل (${transfer.asset.nameAr}) تلقائياً بقيد متوازن!"
                } else {
                    "تم تحصيل الدفعة وترحيل سند القبض المحاسبي بنجاح"
                }
                _actionState.value = Triple(false, msg, null)
                onSuccess()
            }.onFailure { err ->
                _actionState.value = Triple(false, null, err.localizedMessage ?: "تعذّر تحصيل القسط")
            }
        }
    }

    fun settleDepositAndCloseContract(
        contractId: String,
        fiscalPeriodId: String,
        treasuryLedgerAccountId: String,
        refundMinor: Long,
        forfeitMinor: Long,
        earlyTermination: Boolean,
        sendToMaintenance: Boolean,
        actorUserId: String,
        onSuccess: () -> Unit = {}
    ) {
        viewModelScope.launch {
            _actionState.value = Triple(true, null, null)
            runCatching {
                rentalRepository.settleDepositAndCloseContract(
                    contractId = contractId,
                    fiscalPeriodId = fiscalPeriodId,
                    treasuryLedgerAccountId = treasuryLedgerAccountId,
                    refundToTenantMinor = refundMinor,
                    forfeitForDamagesMinor = forfeitMinor,
                    earlyTermination = earlyTermination,
                    sendAssetToMaintenance = sendToMaintenance,
                    actorUserId = actorUserId
                )
            }.onSuccess { contract ->
                val actionAr = if (earlyTermination) "الفسخ المبكر واسترداد الأصل" else "إنهاء العقد وتسوية التأمين"
                _actionState.value = Triple(false, "تم $actionAr بنجاح (${contract.contractNumber})", null)
                onSuccess()
            }.onFailure { err ->
                _actionState.value = Triple(false, null, err.localizedMessage ?: "تعذّر تسوية العقد")
            }
        }
    }

    fun recordMaintenanceExpense(
        companyId: String,
        branchId: String?,
        assetId: String,
        fiscalPeriodId: String,
        treasuryLedgerAccountId: String,
        category: String,
        description: String,
        costMinor: Long,
        currencyCode: String,
        actorUserId: String,
        onSuccess: () -> Unit = {}
    ) {
        viewModelScope.launch {
            _actionState.value = Triple(true, null, null)
            runCatching {
                rentalRepository.recordAssetMaintenanceExpense(
                    companyId = companyId,
                    branchId = branchId,
                    assetId = assetId,
                    fiscalPeriodId = fiscalPeriodId,
                    treasuryLedgerAccountId = treasuryLedgerAccountId,
                    category = category,
                    description = description,
                    costMinor = costMinor,
                    currencyCode = currencyCode,
                    actorUserId = actorUserId
                )
            }.onSuccess {
                _actionState.value = Triple(false, "تم تسجيل مصروف الصيانة وربطه بربحية الأصل (حساب 5250)", null)
                onSuccess()
            }.onFailure { err ->
                _actionState.value = Triple(false, null, err.localizedMessage ?: "تعذّر تسجيل الصيانة")
            }
        }
    }

    class Factory(
        private val db: MizanDatabase,
        private val preferences: MizanPreferences,
        private val rentalRepository: RentalLeaseRepository
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            RentalLeaseViewModel(db, preferences, rentalRepository) as T
    }
}
