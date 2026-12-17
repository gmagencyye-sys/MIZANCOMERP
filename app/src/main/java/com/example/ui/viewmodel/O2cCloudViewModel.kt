package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.cloud.AndroidExecutionMode
import com.example.data.cloud.MizanBackendClientException
import com.example.data.cloud.MizanBackendRestClient
import com.example.data.cloud.RestApplyAllocationsPayload
import com.example.data.cloud.RestCommandOutcome
import com.example.data.cloud.RestCreateCashReceiptPayload
import com.example.data.cloud.RestCreateCustomerPayload
import com.example.data.cloud.RestCreateItemPayload
import com.example.data.cloud.RestCreateSalesInvoicePayload
import com.example.data.cloud.RestCreateSalesReturnPayload
import com.example.data.cloud.RestCreateWarehousePayload
import com.example.data.cloud.RestEntityContext
import com.example.data.cloud.RestSubledgerReconciliationReport
import com.example.data.local.entity.CompanyEntity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.util.UUID

/**
 * Isolated P1 V1.0 O2C Cloud-Linked ViewModel (ADR-023 / CON-11 / TD-06).
 *
 * Keeps MizanErpViewModel and MainActivity lean while exposing real cloud-linked O2C operations
 * strictly via MizanBackendRestClient -> Node.js/Hono -> PostgreSQL.
 *
 * Guarantees:
 * - Zero hardcoded "USD" currency or country defaults (reads authoritative baseCurrency from /context).
 * - Strict mode isolation: STANDALONE_LOCAL & CLOUD_LINKED_LOCAL_DRAFT cannot auto-post to cloud.
 * - Full in-memory cache wipe on entity switch or sign-out.
 */
data class O2cCloudUiState(
    val isLoading: Boolean = false,
    val activeEntityId: String? = null,
    val entityContext: RestEntityContext? = null,
    val customersCount: Int = 0,
    val itemsCount: Int = 0,
    val warehousesCount: Int = 0,
    val salesInvoicesCount: Int = 0,
    val salesReturnsCount: Int = 0,
    val cashReceiptsCount: Int = 0,
    val allocationsCount: Int = 0,
    val reconciliation: RestSubledgerReconciliationReport? = null,
    val lastOutcome: RestCommandOutcome? = null,
    val errorCode: String? = null,
    val errorMessage: String? = null
)

class O2cCloudViewModel(
    private val restClient: MizanBackendRestClient
) : ViewModel() {

    private val _uiState = MutableStateFlow(O2cCloudUiState())
    val uiState: StateFlow<O2cCloudUiState> = _uiState.asStateFlow()

    private var inFlightJob: Job? = null
    private var currentGeneration: Long = 0L
    private var currentUid: String? = null
    private var currentAccountingEntityId: String? = null

    /**
     * Immediately wipes all cached tenant data when switching accounting entity, switching UID, or signing out.
     */
    fun clearOnEntitySwitchOrSignOut() {
        inFlightJob?.cancel()
        inFlightJob = null
        currentGeneration++
        currentUid = null
        currentAccountingEntityId = null
        _uiState.value = O2cCloudUiState()
    }

    suspend fun loadEntityContextAndSummary(
        company: CompanyEntity,
        accountingEntityId: String,
        uid: String
    ): Result<RestEntityContext> {
        if (uid.isBlank()) {
            clearOnEntitySwitchOrSignOut()
            val ex = MizanBackendClientException("UNAUTHENTICATED_UID", 401, "Firebase UID is required. Fail-closed.")
            _uiState.update { it.copy(isLoading = false, errorCode = ex.code, errorMessage = ex.message) }
            return Result.failure(ex)
        }
        val mode = MizanBackendRestClient.resolveExecutionModeForCompany(company, isExplicitOnlineAction = true)
        if (mode != AndroidExecutionMode.CLOUD_LINKED_ONLINE_CENTRAL) {
            val ex = MizanBackendClientException(
                code = MizanBackendRestClient.ERR_STANDALONE_ISOLATED,
                httpStatus = 409,
                message = "Standalone local company cannot load cloud PostgreSQL O2C context."
            )
            _uiState.update { it.copy(isLoading = false, errorCode = ex.code, errorMessage = ex.message) }
            return Result.failure(ex)
        }

        if ((_uiState.value.activeEntityId != null && _uiState.value.activeEntityId != accountingEntityId) ||
            (currentUid != null && currentUid != uid)
        ) {
            clearOnEntitySwitchOrSignOut()
        }

        inFlightJob?.cancel()
        val generation = ++currentGeneration
        currentUid = uid
        currentAccountingEntityId = accountingEntityId

        _uiState.update { it.copy(isLoading = true, activeEntityId = accountingEntityId, errorCode = null, errorMessage = null) }

        return runCatching {
            val ctx = restClient.getEntityContext(accountingEntityId)
            if (currentGeneration != generation || currentUid != uid || currentAccountingEntityId != accountingEntityId) {
                throw CancellationException("Stale O2C response ignored after session or entity switch.")
            }
            val customers = restClient.listCustomers(accountingEntityId)
            val items = restClient.listItems(accountingEntityId)
            val warehouses = restClient.listWarehouses(accountingEntityId)
            val invoices = restClient.listSalesInvoices(accountingEntityId)
            val returns = restClient.listSalesReturns(accountingEntityId)
            val receipts = restClient.listCashReceipts(accountingEntityId)
            val allocs = restClient.listAllocations(accountingEntityId)
            val recon = restClient.getSubledgerReconciliation(accountingEntityId, strict = false)

            // Race condition barrier: verify generation, UID, and entity match exactly
            if (currentGeneration != generation || currentUid != uid || currentAccountingEntityId != accountingEntityId) {
                throw CancellationException("Stale O2C response ignored after session or entity switch.")
            }

            _uiState.update {
                it.copy(
                    isLoading = false,
                    activeEntityId = accountingEntityId,
                    entityContext = ctx,
                    customersCount = customers.size,
                    itemsCount = items.size,
                    warehousesCount = warehouses.size,
                    salesInvoicesCount = invoices.size,
                    salesReturnsCount = returns.size,
                    cashReceiptsCount = receipts.size,
                    allocationsCount = allocs.size,
                    reconciliation = recon,
                    errorCode = null,
                    errorMessage = null
                )
            }
            ctx
        }.onFailure { err ->
            if (err is CancellationException) throw err
            if (currentGeneration != generation || currentUid != uid || currentAccountingEntityId != accountingEntityId) {
                return@onFailure
            }
            val apiErr = err as? MizanBackendClientException
            _uiState.update {
                it.copy(
                    isLoading = false,
                    errorCode = apiErr?.code ?: "O2C_CONTEXT_LOAD_FAILED",
                    errorMessage = apiErr?.message ?: (err.message ?: "Failed to load O2C context.")
                )
            }
        }
    }

    suspend fun createCustomerOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateCustomerPayload,
        idempotencyKey: String = "and-cust-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createCustomer(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun createItemOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateItemPayload,
        idempotencyKey: String = "and-item-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createItem(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun createWarehouseOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateWarehousePayload,
        idempotencyKey: String = "and-wh-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createWarehouse(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun createSalesInvoiceDraftOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateSalesInvoicePayload,
        idempotencyKey: String = "and-sinv-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createSalesInvoiceDraft(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun postSalesInvoiceOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        invoiceId: String,
        isExplicitOnlineAction: Boolean = true,
        idempotencyKey: String = "and-sinv-post-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company, isExplicitOnlineAction) { mode ->
        restClient.postSalesInvoice(accountingEntityId, invoiceId, mode, idempotencyKey)
    }

    suspend fun createSalesReturnDraftOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateSalesReturnPayload,
        idempotencyKey: String = "and-sret-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createSalesReturnDraft(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun postSalesReturnOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        returnId: String,
        idempotencyKey: String = "and-sret-post-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.postSalesReturn(accountingEntityId, returnId, mode, idempotencyKey)
    }

    suspend fun createCashReceiptDraftOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateCashReceiptPayload,
        idempotencyKey: String = "and-cr-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createCashReceiptDraft(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun postCashReceiptOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        draftId: String,
        idempotencyKey: String = "and-cr-post-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.postCashReceipt(accountingEntityId, draftId, mode, idempotencyKey)
    }

    suspend fun applyAllocationsOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestApplyAllocationsPayload,
        idempotencyKey: String = "and-alloc-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.applyAllocations(accountingEntityId, mode, idempotencyKey, payload)
    }

    fun launchRefresh(company: CompanyEntity, accountingEntityId: String, uid: String) {
        if (uid.isBlank()) {
            clearOnEntitySwitchOrSignOut()
            _uiState.update { it.copy(isLoading = false, errorCode = "UNAUTHENTICATED_UID", errorMessage = "Firebase UID is required. Fail-closed.") }
            return
        }
        inFlightJob?.cancel()
        inFlightJob = viewModelScope.launch {
            loadEntityContextAndSummary(company, accountingEntityId, uid)
        }
    }

    private suspend fun executeOnline(
        company: CompanyEntity,
        isExplicitOnlineAction: Boolean = true,
        block: suspend (AndroidExecutionMode) -> RestCommandOutcome
    ): Result<RestCommandOutcome> {
        val mode = MizanBackendRestClient.resolveExecutionModeForCompany(company, isExplicitOnlineAction)
        _uiState.update { it.copy(isLoading = true, errorCode = null, errorMessage = null) }
        return runCatching {
            val outcome = block(mode)
            _uiState.update { it.copy(isLoading = false, lastOutcome = outcome, errorCode = null, errorMessage = null) }
            outcome
        }.onFailure { err ->
            if (err is CancellationException) throw err
            val apiErr = err as? MizanBackendClientException
            _uiState.update {
                it.copy(
                    isLoading = false,
                    errorCode = apiErr?.code ?: "O2C_COMMAND_FAILED",
                    errorMessage = apiErr?.message ?: (err.message ?: "O2C cloud command failed.")
                )
            }
        }
    }

    class Factory(
        private val restClient: MizanBackendRestClient
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            require(modelClass.isAssignableFrom(O2cCloudViewModel::class.java))
            return O2cCloudViewModel(restClient) as T
        }
    }
}
