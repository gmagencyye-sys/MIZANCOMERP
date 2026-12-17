package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.cloud.AndroidExecutionMode
import com.example.data.cloud.MizanBackendClientException
import com.example.data.cloud.MizanBackendRestClient
import com.example.data.cloud.RestApplyPayableAllocationsPayload
import com.example.data.cloud.RestApproveOverridePayload
import com.example.data.cloud.RestApprovePaymentPayload
import com.example.data.cloud.RestApproveStockTransferPayload
import com.example.data.cloud.RestCommandOutcome
import com.example.data.cloud.RestCreateGoodsReceiptPayload
import com.example.data.cloud.RestCreatePurchaseReturnPayload
import com.example.data.cloud.RestCreateStockAdjustmentPayload
import com.example.data.cloud.RestCreateStockCountPayload
import com.example.data.cloud.RestCreateStockTransferPayload
import com.example.data.cloud.RestCreateSupplierDebitNotePayload
import com.example.data.cloud.RestCreateSupplierInvoicePayload
import com.example.data.cloud.RestCreateSupplierPayload
import com.example.data.cloud.RestCreateSupplierPaymentPayload
import com.example.data.cloud.RestDispatchStockTransferPayload
import com.example.data.cloud.RestDisputeOrVoidSupplierInvoicePayload
import com.example.data.cloud.RestEntityContext
import com.example.data.cloud.RestInspectGoodsReceiptPayload
import com.example.data.cloud.RestMatchingTolerancesPayload
import com.example.data.cloud.RestP2pDocumentSummary
import com.example.data.cloud.RestP2pSupplierSummary
import com.example.data.cloud.RestP2pValuationSummary
import com.example.data.cloud.RestPreviewPayableAllocationPayload
import com.example.data.cloud.RestQuarantineDecisionPayload
import com.example.data.cloud.RestReceiveStockTransferPayload
import com.example.data.cloud.RestRecordStockCountLinesPayload
import com.example.data.cloud.RestReverseGoodsReceiptPayload
import com.example.data.cloud.RestReviewStockCountPayload
import com.example.data.cloud.RestSubledgerReconciliationReport
import com.example.data.cloud.RestSupplierBankChangeDecisionPayload
import com.example.data.cloud.RestSupplierBankChangeRequestPayload
import com.example.data.cloud.RestSupplierLifecyclePayload
import com.example.data.cloud.RestSupplierStatementEntry
import com.example.data.cloud.RestSupplierStatementSummary
import com.example.data.cloud.RestTransitionPurchaseReturnPayload
import com.example.data.cloud.RestUpdateSupplierPayload
import com.example.data.local.entity.CompanyEntity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.util.UUID

/**
 * Isolated Batch 2 V1.0 P2P & Inventory Cloud-Linked ViewModel (ADR-023 / CON-11 / TD-06).
 *
 * Guarantees:
 * - Room v8 remains strictly frozen (zero local P2P tables or financial outbox).
 * - Strict mode isolation: STANDALONE_LOCAL & CLOUD_LINKED_LOCAL_DRAFT cannot call or auto-post to PostgreSQL.
 * - Zero local accounting or costing calculations (all amounts, statuses, tolerances & valuation come from server).
 * - Full in-memory wipe on accounting entity switch or sign-out.
 */
data class RestRefOption(
    val id: String,
    val label: String,
    val secondaryId: String? = null
)

data class P2pInventoryCloudUiState(
    val isLoading: Boolean = false,
    val activeEntityId: String? = null,
    val entityContext: RestEntityContext? = null,
    val warehouses: List<RestRefOption> = emptyList(),
    val items: List<RestRefOption> = emptyList(),
    val suppliers: List<RestP2pSupplierSummary> = emptyList(),
    val selectedStatement: RestSupplierStatementSummary? = null,
    val goodsReceipts: List<RestP2pDocumentSummary> = emptyList(),
    val supplierInvoices: List<RestP2pDocumentSummary> = emptyList(),
    val purchaseReturns: List<RestP2pDocumentSummary> = emptyList(),
    val debitNotes: List<RestP2pDocumentSummary> = emptyList(),
    val payments: List<RestP2pDocumentSummary> = emptyList(),
    val transfers: List<RestP2pDocumentSummary> = emptyList(),
    val counts: List<RestP2pDocumentSummary> = emptyList(),
    val openPayablesMinor: String = "0",
    val payableAllocationPreviewText: String? = null,
    val valuation: RestP2pValuationSummary? = null,
    val reconciliation: RestSubledgerReconciliationReport? = null,
    val lastOutcome: RestCommandOutcome? = null,
    val errorCode: String? = null,
    val errorMessage: String? = null
) {
    fun hasPermission(permissionKey: String): Boolean {
        val ctx = entityContext ?: return false
        return ctx.actorPermissions.contains(permissionKey)
    }

    fun canReadRemittance(): Boolean =
        hasPermission("payment.create") || hasPermission("bank_account.update")

    fun canReadInventoryCost(): Boolean =
        hasPermission("item.cost.read") || hasPermission("fifo_layer.cost.read")
}

class P2pInventoryCloudViewModel(
    private val restClient: MizanBackendRestClient
) : ViewModel() {

    private val _uiState = MutableStateFlow(P2pInventoryCloudUiState())
    val uiState: StateFlow<P2pInventoryCloudUiState> = _uiState.asStateFlow()

    private var inFlightJob: Job? = null
    private var currentGeneration: Long = 0L
    private var currentUid: String? = null
    private var currentAccountingEntityId: String? = null

    fun clearOnEntitySwitchOrSignOut() {
        inFlightJob?.cancel()
        inFlightJob = null
        currentGeneration++
        currentUid = null
        currentAccountingEntityId = null
        _uiState.value = P2pInventoryCloudUiState()
    }

    fun clearStatement() {
        _uiState.update { it.copy(selectedStatement = null) }
    }

    suspend fun loadWorkspace(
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
                message = "Standalone local company is strictly isolated from Cloud PostgreSQL P2P & Inventory."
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

        _uiState.update {
            it.copy(
                isLoading = true,
                activeEntityId = accountingEntityId,
                errorCode = null,
                errorMessage = null
            )
        }

        return runCatching {
            val ctx = restClient.getEntityContext(accountingEntityId)
            if (currentGeneration != generation || currentUid != uid || currentAccountingEntityId != accountingEntityId) {
                throw CancellationException("Stale P2P response ignored after session or entity switch.")
            }
            val baseCurr = ctx.baseCurrency?.code.orEmpty()
            val warehousesRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listWarehouses(accountingEntityId) }
            val itemsRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listItems(accountingEntityId) }
            val suppliersRaw = restClient.listSuppliers(accountingEntityId)
            val grRaw = restClient.listGoodsReceipts(accountingEntityId)
            val sinvRaw = restClient.listSupplierInvoices(accountingEntityId)
            val pretRaw = restClient.listPurchaseReturns(accountingEntityId)
            val sdnRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listSupplierDebitNotes(accountingEntityId) }
            val payRaw = restClient.listSupplierPayments(accountingEntityId)
            val apAgingRaw = restClient.getPayablesAging(accountingEntityId)
            val trRaw = restClient.listStockTransfers(accountingEntityId)
            val cntRaw = restClient.listStockCounts(accountingEntityId)
            val valRaw = restClient.getInventoryValuation(accountingEntityId)
            val recon = restClient.getSubledgerReconciliation(accountingEntityId, strict = false)

            if (currentGeneration != generation || currentUid != uid || currentAccountingEntityId != accountingEntityId) {
                throw CancellationException("Stale P2P response ignored after session or entity switch.")
            }

            _uiState.update {
                it.copy(
                    isLoading = false,
                    activeEntityId = accountingEntityId,
                    entityContext = ctx,
                    warehouses = parseRefOptions(warehousesRaw, codeKey = "code", labelKey = "name"),
                    items = parseRefOptions(itemsRaw, codeKey = "sku", labelKey = "name", secondaryKey = "uom_id"),
                    suppliers = parseSuppliers(suppliersRaw, baseCurr),
                    goodsReceipts = parseDocs(grRaw, "receipt_date", "supplier_name", "total_accepted_base_minor", baseCurr),
                    supplierInvoices = parseDocs(sinvRaw, "issue_date", "supplier_name", "grand_total_minor", baseCurr, extraKey = "match_status"),
                    purchaseReturns = parseDocs(pretRaw, "return_date", "supplier_name", "total_minor", baseCurr, extraKey = "goods_condition"),
                    debitNotes = parseDocs(sdnRaw, "issue_date", "supplier_name", "amount_minor", baseCurr, extraKey = "debit_note_kind"),
                    payments = parseDocs(payRaw, "payment_date", "supplier_name", "amount_minor", baseCurr, extraKey = "payment_method"),
                    transfers = parseDocs(trRaw, "transfer_date", "to_warehouse_code", "total_value_minor", baseCurr, extraKey = "from_warehouse_code"),
                    counts = parseDocs(cntRaw, "count_date", "warehouse_name", "total_variance_minor", baseCurr, extraKey = "snapshot_stale"),
                    openPayablesMinor = apAgingRaw.str("total_open_payable_minor") ?: "0",
                    valuation = parseValuation(valRaw),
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
                    errorCode = apiErr?.code ?: "P2P_WORKSPACE_LOAD_FAILED",
                    errorMessage = apiErr?.message ?: (err.message ?: "Failed to load P2P & Inventory workspace.")
                )
            }
        }
    }

    fun launchRefresh(company: CompanyEntity, accountingEntityId: String, uid: String) {
        if (uid.isBlank()) {
            clearOnEntitySwitchOrSignOut()
            _uiState.update { it.copy(isLoading = false, errorCode = "UNAUTHENTICATED_UID", errorMessage = "Firebase UID is required. Fail-closed.") }
            return
        }
        inFlightJob?.cancel()
        inFlightJob = viewModelScope.launch {
            loadWorkspace(company, accountingEntityId, uid)
        }
    }

    suspend fun loadSupplierStatementOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        supplierId: String
    ): Result<RestSupplierStatementSummary> {
        val mode = MizanBackendRestClient.resolveExecutionModeForCompany(company, isExplicitOnlineAction = true)
        if (mode != AndroidExecutionMode.CLOUD_LINKED_ONLINE_CENTRAL) {
            return Result.failure(
                MizanBackendClientException(
                    MizanBackendRestClient.ERR_STANDALONE_ISOLATED,
                    409,
                    "Standalone local company cannot query Cloud supplier statement."
                )
            )
        }
        return runCatching {
            val raw = restClient.getSupplierStatement(accountingEntityId, supplierId)
            val entries = raw["entries"]?.takeIf { it !is JsonNull }?.jsonArray?.mapNotNull { el ->
                val obj = el as? JsonObject ?: return@mapNotNull null
                RestSupplierStatementEntry(
                    entryType = obj.str("entry_type") ?: "entry",
                    documentNumber = obj.str("document_number").orEmpty(),
                    entryDate = obj.str("entry_date").orEmpty(),
                    debitMinor = obj.str("debit_minor") ?: "0",
                    creditMinor = obj.str("credit_minor") ?: "0",
                    runningBalanceMinor = obj.str("running_balance_minor") ?: "0"
                )
            }.orEmpty()
            val summary = RestSupplierStatementSummary(
                supplierId = raw.str("supplier_id") ?: supplierId,
                supplierCode = raw.str("supplier_code").orEmpty(),
                supplierName = raw.str("supplier_name").orEmpty(),
                supplierStatus = raw.str("supplier_status") ?: "active",
                currencyCode = raw.str("currency_code") ?: (_uiState.value.entityContext?.baseCurrency?.code.orEmpty()),
                closingPayableMinor = raw.str("closing_payable_minor") ?: "0",
                entries = entries
            )
            _uiState.update { it.copy(selectedStatement = summary, errorCode = null, errorMessage = null) }
            summary
        }.onFailure { err ->
            if (err is CancellationException) throw err
            val apiErr = err as? MizanBackendClientException
            _uiState.update {
                it.copy(
                    errorCode = apiErr?.code ?: "P2P_STATEMENT_FAILED",
                    errorMessage = apiErr?.message ?: (err.message ?: "Failed to load supplier statement.")
                )
            }
        }
    }

    suspend fun previewPayableAllocationsOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestPreviewPayableAllocationPayload
    ): Result<JsonObject> {
        val mode = MizanBackendRestClient.resolveExecutionModeForCompany(company, isExplicitOnlineAction = true)
        if (mode != AndroidExecutionMode.CLOUD_LINKED_ONLINE_CENTRAL) {
            return Result.failure(
                MizanBackendClientException(
                    MizanBackendRestClient.ERR_STANDALONE_ISOLATED,
                    409,
                    "Standalone local company cannot preview Cloud FIFO allocations."
                )
            )
        }
        return runCatching {
            val raw = restClient.previewPayableAllocations(accountingEntityId, payload)
            val suggested = raw["suggested_allocations"]?.takeIf { it !is JsonNull }?.jsonArray.orEmpty()
            val unallocated = raw.str("remaining_unallocated_minor") ?: "0"
            val summaryText = if (suggested.isEmpty()) {
                "FIFO Preview: 0 invoices matched (unallocated=$unallocated)"
            } else {
                val lines = suggested.joinToString(", ") { el ->
                    val o = el.jsonObject
                    "${o.str("document_number") ?: o.str("supplier_invoice_id")}: ${o.str("allocated_minor")}"
                }
                "FIFO Preview: $lines (unallocated=$unallocated)"
            }
            _uiState.update { it.copy(payableAllocationPreviewText = summaryText, errorCode = null, errorMessage = null) }
            raw
        }.onFailure { err ->
            if (err is CancellationException) throw err
            val apiErr = err as? MizanBackendClientException
            _uiState.update {
                it.copy(
                    errorCode = apiErr?.code ?: "P2P_PREVIEW_FAILED",
                    errorMessage = apiErr?.message ?: (err.message ?: "Failed to preview FIFO allocations.")
                )
            }
        }
    }

    // --- Online-Only Mutating Commands (strict mode & idempotency guard) ---

    suspend fun createSupplierOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateSupplierPayload,
        isExplicitOnlineAction: Boolean = true,
        idempotencyKey: String = "and-sup-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company, isExplicitOnlineAction) { mode ->
        restClient.createSupplier(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun updateSupplierOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        supplierId: String,
        expectedVersion: Int,
        payload: RestUpdateSupplierPayload,
        idempotencyKey: String = "and-sup-upd-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.updateSupplier(accountingEntityId, supplierId, mode, idempotencyKey, expectedVersion, payload)
    }

    suspend fun transitionSupplierLifecycleOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        supplierId: String,
        payload: RestSupplierLifecyclePayload,
        idempotencyKey: String = "and-sup-life-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.transitionSupplierLifecycle(accountingEntityId, supplierId, mode, idempotencyKey, payload)
    }

    suspend fun requestSupplierBankChangeOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        supplierId: String,
        payload: RestSupplierBankChangeRequestPayload,
        idempotencyKey: String = "and-sup-bank-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.requestSupplierBankChange(accountingEntityId, supplierId, mode, idempotencyKey, payload)
    }

    suspend fun approveSupplierBankChangeOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        requestId: String,
        payload: RestSupplierBankChangeDecisionPayload,
        idempotencyKey: String = "and-sup-bank-app-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.approveSupplierBankChange(accountingEntityId, requestId, mode, idempotencyKey, payload)
    }

    suspend fun upsertMatchingTolerancesOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestMatchingTolerancesPayload,
        idempotencyKey: String = "and-tol-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.upsertMatchingTolerances(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun createGoodsReceiptOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateGoodsReceiptPayload,
        idempotencyKey: String = "and-gr-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createGoodsReceipt(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun inspectGoodsReceiptOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        grId: String,
        payload: RestInspectGoodsReceiptPayload,
        idempotencyKey: String = "and-gr-insp-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.inspectGoodsReceipt(accountingEntityId, grId, mode, idempotencyKey, payload)
    }

    suspend fun decideQuarantineOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        grId: String,
        payload: RestQuarantineDecisionPayload,
        idempotencyKey: String = "and-gr-quar-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.decideGoodsReceiptQuarantine(accountingEntityId, grId, mode, idempotencyKey, payload)
    }

    suspend fun postGoodsReceiptOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        grId: String,
        isExplicitOnlineAction: Boolean = true,
        idempotencyKey: String = "and-gr-post-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company, isExplicitOnlineAction) { mode ->
        restClient.postGoodsReceipt(accountingEntityId, grId, mode, idempotencyKey)
    }

    suspend fun reverseGoodsReceiptOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        grId: String,
        payload: RestReverseGoodsReceiptPayload,
        idempotencyKey: String = "and-gr-rev-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.reverseGoodsReceipt(accountingEntityId, grId, mode, idempotencyKey, payload)
    }

    suspend fun createSupplierInvoiceOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateSupplierInvoicePayload,
        idempotencyKey: String = "and-sinv-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createSupplierInvoice(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun matchSupplierInvoiceOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        invoiceId: String,
        idempotencyKey: String = "and-sinv-match-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.matchSupplierInvoice(accountingEntityId, invoiceId, mode, idempotencyKey)
    }

    suspend fun approveSupplierInvoiceOverrideOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        invoiceId: String,
        payload: RestApproveOverridePayload,
        idempotencyKey: String = "and-sinv-ovr-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.approveSupplierInvoiceOverride(accountingEntityId, invoiceId, mode, idempotencyKey, payload)
    }

    suspend fun postSupplierInvoiceOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        invoiceId: String,
        isExplicitOnlineAction: Boolean = true,
        idempotencyKey: String = "and-sinv-post-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company, isExplicitOnlineAction) { mode ->
        restClient.postSupplierInvoice(accountingEntityId, invoiceId, mode, idempotencyKey)
    }

    suspend fun disputeOrVoidSupplierInvoiceOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        invoiceId: String,
        payload: RestDisputeOrVoidSupplierInvoicePayload,
        idempotencyKey: String = "and-sinv-act-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.disputeOrVoidSupplierInvoice(accountingEntityId, invoiceId, mode, idempotencyKey, payload)
    }

    suspend fun createPurchaseReturnOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreatePurchaseReturnPayload,
        idempotencyKey: String = "and-pret-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createPurchaseReturn(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun transitionPurchaseReturnOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        returnId: String,
        payload: RestTransitionPurchaseReturnPayload,
        idempotencyKey: String = "and-pret-tr-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.transitionPurchaseReturn(accountingEntityId, returnId, mode, idempotencyKey, payload)
    }

    suspend fun postPurchaseReturnOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        returnId: String,
        idempotencyKey: String = "and-pret-post-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.postPurchaseReturn(accountingEntityId, returnId, mode, idempotencyKey)
    }

    suspend fun createSupplierDebitNoteOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateSupplierDebitNotePayload,
        idempotencyKey: String = "and-sdn-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createSupplierDebitNote(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun createSupplierPaymentOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateSupplierPaymentPayload,
        idempotencyKey: String = "and-spay-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createSupplierPayment(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun approveSupplierPaymentOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        paymentId: String,
        payload: RestApprovePaymentPayload,
        idempotencyKey: String = "and-spay-app-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.approveSupplierPayment(accountingEntityId, paymentId, mode, idempotencyKey, payload)
    }

    suspend fun postSupplierPaymentOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        paymentId: String,
        idempotencyKey: String = "and-spay-post-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.postSupplierPayment(accountingEntityId, paymentId, mode, idempotencyKey)
    }

    suspend fun applyPayableAllocationsOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestApplyPayableAllocationsPayload,
        idempotencyKey: String = "and-palloc-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.applyPayableAllocations(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun createStockTransferOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateStockTransferPayload,
        idempotencyKey: String = "and-tr-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createStockTransfer(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun approveStockTransferOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        transferId: String,
        payload: RestApproveStockTransferPayload = RestApproveStockTransferPayload(),
        idempotencyKey: String = "and-tr-app-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.approveStockTransfer(accountingEntityId, transferId, mode, idempotencyKey, payload)
    }

    suspend fun dispatchStockTransferOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        transferId: String,
        payload: RestDispatchStockTransferPayload = RestDispatchStockTransferPayload(),
        idempotencyKey: String = "and-tr-disp-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.dispatchStockTransfer(accountingEntityId, transferId, mode, idempotencyKey, payload)
    }

    suspend fun receiveStockTransferOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        transferId: String,
        payload: RestReceiveStockTransferPayload,
        idempotencyKey: String = "and-tr-recv-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.receiveStockTransfer(accountingEntityId, transferId, mode, idempotencyKey, payload)
    }

    suspend fun cancelStockTransferOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        transferId: String,
        reason: String,
        idempotencyKey: String = "and-tr-canc-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.cancelStockTransfer(accountingEntityId, transferId, mode, idempotencyKey, reason)
    }

    suspend fun createStockCountOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateStockCountPayload,
        idempotencyKey: String = "and-cnt-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createStockCount(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun recordStockCountLinesOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        countId: String,
        payload: RestRecordStockCountLinesPayload,
        idempotencyKey: String = "and-cnt-lines-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.recordStockCountLines(accountingEntityId, countId, mode, idempotencyKey, payload)
    }

    suspend fun reviewOrApproveStockCountOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        countId: String,
        payload: RestReviewStockCountPayload,
        idempotencyKey: String = "and-cnt-rev-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.reviewOrApproveStockCount(accountingEntityId, countId, mode, idempotencyKey, payload)
    }

    suspend fun postStockCountOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        countId: String,
        reason: String,
        idempotencyKey: String = "and-cnt-post-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.postStockCount(accountingEntityId, countId, mode, idempotencyKey, reason)
    }

    suspend fun createStockAdjustmentOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateStockAdjustmentPayload,
        idempotencyKey: String = "and-adj-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createStockAdjustment(accountingEntityId, mode, idempotencyKey, payload)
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
            _uiState.update {
                it.copy(
                    isLoading = false,
                    lastOutcome = outcome,
                    errorCode = null,
                    errorMessage = null
                )
            }
            outcome
        }.onFailure { err ->
            if (err is CancellationException) throw err
            val apiErr = err as? MizanBackendClientException
            _uiState.update {
                it.copy(
                    isLoading = false,
                    errorCode = apiErr?.code ?: "P2P_COMMAND_FAILED",
                    errorMessage = apiErr?.message ?: (err.message ?: "P2P cloud command failed.")
                )
            }
        }
    }

    private suspend inline fun <T> safeOptionalFetch(fallback: T, block: suspend () -> T): T =
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            fallback
        }

    private fun JsonObject.str(key: String): String? =
        this[key]?.takeIf { it !is JsonNull }?.jsonPrimitive?.content

    private fun parseRefOptions(
        arr: JsonArray,
        codeKey: String,
        labelKey: String,
        secondaryKey: String? = null
    ): List<RestRefOption> = arr.mapNotNull { el ->
        val obj = el as? JsonObject ?: return@mapNotNull null
        val id = obj.str("id") ?: return@mapNotNull null
        val code = obj.str(codeKey).orEmpty()
        val label = obj.str(labelKey).orEmpty()
        RestRefOption(
            id = id,
            label = if (code.isNotBlank() && label.isNotBlank()) "$code — $label" else (label.ifBlank { code.ifBlank { id.take(8) } }),
            secondaryId = secondaryKey?.let { obj.str(it) }
        )
    }

    private fun parseSuppliers(arr: JsonArray, fallbackCurrency: String): List<RestP2pSupplierSummary> =
        arr.mapNotNull { el ->
            val obj = el as? JsonObject ?: return@mapNotNull null
            RestP2pSupplierSummary(
                id = obj.str("id").orEmpty(),
                code = obj.str("code").orEmpty(),
                displayName = obj.str("display_name").orEmpty(),
                partyKind = obj.str("party_kind") ?: "supplier",
                supplierStatus = obj.str("supplier_status") ?: "active",
                taxNumber = obj.str("tax_number"),
                remittanceBankName = obj.str("remittance_bank_name"),
                remittanceIbanMasked = obj.str("remittance_iban_masked"),
                duplicateTaxReviewFlag = obj["duplicate_tax_review_flag"]?.jsonPrimitive?.booleanOrNull ?: false,
                openPayableMinor = obj.str("open_payable_minor") ?: "0",
                currencyCode = obj.str("currency_code") ?: fallbackCurrency
            )
        }

    private fun parseDocs(
        arr: JsonArray,
        dateKey: String,
        counterpartyKey: String,
        amountKey: String,
        fallbackCurrency: String,
        extraKey: String? = null
    ): List<RestP2pDocumentSummary> =
        arr.mapNotNull { el ->
            val obj = el as? JsonObject ?: return@mapNotNull null
            val rawExtra = extraKey?.let { key ->
                val v = obj[key]
                when {
                    v == null || v is JsonNull -> null
                    v.jsonPrimitive.booleanOrNull == true -> "STALE_SNAPSHOT"
                    v.jsonPrimitive.booleanOrNull == false -> null
                    else -> v.jsonPrimitive.content
                }
            }
            RestP2pDocumentSummary(
                id = obj.str("id").orEmpty(),
                documentNumber = obj.str("document_number").orEmpty(),
                status = obj.str("status") ?: "draft",
                workflowStatus = obj.str("workflow_status") ?: obj.str("status") ?: "draft",
                date = obj.str(dateKey).orEmpty(),
                counterpartyName = obj.str(counterpartyKey).orEmpty(),
                amountMinor = obj.str(amountKey) ?: "0",
                currencyCode = obj.str("currency_code") ?: fallbackCurrency,
                extraBadge = rawExtra
            )
        }

    private fun parseValuation(obj: JsonObject): RestP2pValuationSummary? {
        if (obj.isEmpty()) return null
        val costVisible = obj["cost_visible"]?.jsonPrimitive?.booleanOrNull ?: true
        val reconObj = obj["reconciliation"]?.takeIf { it !is JsonNull }?.jsonObject
        val layersCount = obj["layers"]?.takeIf { it !is JsonNull }?.jsonArray?.size ?: 0
        return RestP2pValuationSummary(
            costVisible = costVisible,
            totalValuationMinor = obj.str("total_valuation_minor"),
            subledgerMinor = reconObj?.str("subledger_minor"),
            glMinor = reconObj?.str("gl_minor"),
            varianceMinor = reconObj?.str("variance_minor") ?: "0",
            reconciled = reconObj?.get("reconciled")?.jsonPrimitive?.booleanOrNull ?: false,
            layerCount = layersCount
        )
    }

    class Factory(
        private val restClient: MizanBackendRestClient
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            require(modelClass.isAssignableFrom(P2pInventoryCloudViewModel::class.java))
            return P2pInventoryCloudViewModel(restClient) as T
        }
    }
}
