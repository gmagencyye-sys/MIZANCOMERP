package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.cloud.AndroidExecutionMode
import com.example.data.cloud.MizanBackendClientException
import com.example.data.cloud.MizanBackendRestClient
import com.example.data.cloud.RestAnnualCloseFiscalPeriodPayload
import com.example.data.cloud.RestBatch3CsvExportResult
import com.example.data.cloud.RestBatch3FixedAssetsReconSummary
import com.example.data.cloud.RestBatch3ItemSummary
import com.example.data.cloud.RestBatch3PeriodSummary
import com.example.data.cloud.RestCapitalizeFixedAssetPayload
import com.example.data.cloud.RestCloseFiscalPeriodPayload
import com.example.data.cloud.RestCommandOutcome
import com.example.data.cloud.RestCreateBankAccountPayload
import com.example.data.cloud.RestCreateBankReconAdjustmentPayload
import com.example.data.cloud.RestCreateBankReconciliationSessionPayload
import com.example.data.cloud.RestCreateCashAccountPayload
import com.example.data.cloud.RestCreateDepreciationRunPayload
import com.example.data.cloud.RestCreateExpenseClaimPayload
import com.example.data.cloud.RestCreateFixedAssetCategoryPayload
import com.example.data.cloud.RestCreateFixedAssetPayload
import com.example.data.cloud.RestCreateFxRevaluationBatchPayload
import com.example.data.cloud.RestCreateTreasuryTransferPayload
import com.example.data.cloud.RestDisposeFixedAssetPayload
import com.example.data.cloud.RestEntityContext
import com.example.data.cloud.RestFinancialReportExportCsvPayload
import com.example.data.cloud.RestImportBankStatementPayload
import com.example.data.cloud.RestLockFiscalPeriodPayload
import com.example.data.cloud.RestMatchBankStatementLinePayload
import com.example.data.cloud.RestProposeExchangeRatePayload
import com.example.data.cloud.RestReimburseExpenseClaimPayload
import com.example.data.cloud.RestReopenFiscalPeriodPayload
import com.example.data.cloud.RestRequestReopenFiscalPeriodPayload
import com.example.data.cloud.RestReverseDepreciationRunPayload
import com.example.data.cloud.RestReverseExpenseClaimPayload
import com.example.data.cloud.RestReverseFxRevaluationBatchPayload
import com.example.data.cloud.RestReverseTreasuryTransferPayload
import com.example.data.cloud.RestReviewExchangeRateProposalPayload
import com.example.data.cloud.RestSubledgerReconciliationReport
import com.example.data.cloud.RestTransitionBankReconPayload
import com.example.data.cloud.RestTransitionDepreciationRunPayload
import com.example.data.cloud.RestTransitionExpenseClaimPayload
import com.example.data.cloud.RestTransitionFixedAssetStatusPayload
import com.example.data.cloud.RestTransitionFxRevaluationBatchPayload
import com.example.data.cloud.RestUnmatchBankStatementPayload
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
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.util.UUID

/**
 * Isolated Batch 3 Final V1.0 Cloud-Linked ViewModel (ADR-023 / CON-11 / TD-06).
 *
 * Covers:
 * - Treasury (Cash/Bank Accounts, Transfers, Bank Reconciliation)
 * - Operating Expenses
 * - Fixed Assets & Depreciation
 * - FX Governance & Monetary Revaluation
 * - Fiscal Period Close, Annual Close, Audited Reopen & Lock
 * - Core Financial Reports & Audited Safe CSV Export
 */
data class Batch3CloudUiState(
    val isLoading: Boolean = false,
    val activeEntityId: String? = null,
    val entityContext: RestEntityContext? = null,
    val cashAccounts: List<RestBatch3ItemSummary> = emptyList(),
    val bankAccounts: List<RestBatch3ItemSummary> = emptyList(),
    val treasuryTransfers: List<RestBatch3ItemSummary> = emptyList(),
    val bankReconciliations: List<RestBatch3ItemSummary> = emptyList(),
    val expenses: List<RestBatch3ItemSummary> = emptyList(),
    val fixedAssetCategories: List<RestBatch3ItemSummary> = emptyList(),
    val fixedAssets: List<RestBatch3ItemSummary> = emptyList(),
    val depreciationRuns: List<RestBatch3ItemSummary> = emptyList(),
    val fixedAssetsRecon: RestBatch3FixedAssetsReconSummary? = null,
    val exchangeRates: List<RestBatch3ItemSummary> = emptyList(),
    val fxProposals: List<RestBatch3ItemSummary> = emptyList(),
    val fxRevaluations: List<RestBatch3ItemSummary> = emptyList(),
    val fiscalPeriods: List<RestBatch3PeriodSummary> = emptyList(),
    val reconciliation: RestSubledgerReconciliationReport? = null,
    val lastReportSummary: String? = null,
    val lastCsvExport: RestBatch3CsvExportResult? = null,
    val lastOutcome: RestCommandOutcome? = null,
    val errorCode: String? = null,
    val errorMessage: String? = null
) {
    fun hasPermission(permissionKey: String): Boolean {
        val ctx = entityContext ?: return false
        if (ctx.actorRoleCode == "owner") return true
        return ctx.actorPermissions.contains(permissionKey)
    }
}

class Batch3CloudViewModel(
    private val restClient: MizanBackendRestClient
) : ViewModel() {

    private val _uiState = MutableStateFlow(Batch3CloudUiState())
    val uiState: StateFlow<Batch3CloudUiState> = _uiState.asStateFlow()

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
        _uiState.value = Batch3CloudUiState()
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
                message = "Standalone local company is strictly isolated from Cloud PostgreSQL Batch 3."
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
                throw CancellationException("Stale Batch 3 response ignored after session or entity switch.")
            }
            val baseCurr = ctx.baseCurrency?.code.orEmpty()
            val caRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listCashAccounts(accountingEntityId) }
            val baRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listBankAccounts(accountingEntityId) }
            val ttRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listTreasuryTransfers(accountingEntityId) }
            val brRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listBankReconciliations(accountingEntityId) }
            val expRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listExpenses(accountingEntityId) }
            val facRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listFixedAssetCategories(accountingEntityId) }
            val faRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listFixedAssets(accountingEntityId) }
            val depRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listDepreciationRuns(accountingEntityId) }
            val faRecRaw = safeOptionalFetch(JsonObject(emptyMap())) { restClient.getFixedAssetsReconciliation(accountingEntityId) }
            val fxRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listExchangeRates(accountingEntityId) }
            val fxpRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listExchangeRateProposals(accountingEntityId) }
            val fxrRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listFxRevaluations(accountingEntityId) }
            val fpRaw = safeOptionalFetch(JsonArray(emptyList())) { restClient.listFiscalPeriodsDetail(accountingEntityId) }
            val recon = safeOptionalFetch<RestSubledgerReconciliationReport?>(null) {
                restClient.getSubledgerReconciliation(accountingEntityId, strict = false)
            }

            if (currentGeneration != generation || currentUid != uid || currentAccountingEntityId != accountingEntityId) {
                throw CancellationException("Stale Batch 3 response ignored after session or entity switch.")
            }

            _uiState.update {
                it.copy(
                    isLoading = false,
                    activeEntityId = accountingEntityId,
                    entityContext = ctx,
                    cashAccounts = parseItems(caRaw, "code", "name", "status", "currency_code", "current_balance_minor", baseCurr),
                    bankAccounts = parseItems(baRaw, "code", "name", "status", "currency_code", "current_balance_minor", baseCurr),
                    treasuryTransfers = parseItems(ttRaw, "transfer_number", "description", "status", "from_currency_code", "from_amount_minor", baseCurr, "transfer_date"),
                    bankReconciliations = parseItems(brRaw, "session_number", "bank_account_code", "status", "currency_code", "closing_statement_balance_minor", baseCurr, "statement_end_date"),
                    expenses = parseItems(expRaw, "claim_number", "payee_name", "status", "currency_code", "total_base_minor", baseCurr, "expense_date"),
                    fixedAssetCategories = parseItems(facRaw, "code", "name", "status", "", "default_useful_life_months", baseCurr),
                    fixedAssets = parseItems(faRaw, "asset_code", "name", "status", "currency_code", "net_book_value_minor", baseCurr, "acquisition_date"),
                    depreciationRuns = parseItems(depRaw, "run_number", "fiscal_period_code", "status", "", "total_depreciation_minor", baseCurr, "run_date"),
                    fixedAssetsRecon = parseFaRecon(faRecRaw),
                    exchangeRates = parseItems(fxRaw, "from_currency", "source", "effective_date", "to_currency", "rate", baseCurr),
                    fxProposals = parseItems(fxpRaw, "from_currency", "source", "status", "to_currency", "proposed_rate", baseCurr, "effective_date"),
                    fxRevaluations = parseItems(fxrRaw, "batch_number", "reversal_policy", "status", "", "net_unrealized_gain_loss_minor", baseCurr, "revaluation_date"),
                    fiscalPeriods = parsePeriods(fpRaw),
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
                    errorCode = apiErr?.code ?: "BATCH3_WORKSPACE_LOAD_FAILED",
                    errorMessage = apiErr?.message ?: (err.message ?: "Failed to load Batch 3 workspace.")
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

    // --- 1. Treasury & Bank Reconciliation ---

    suspend fun createCashAccountOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateCashAccountPayload,
        idempotencyKey: String = "and-ca-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createCashAccount(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun createBankAccountOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateBankAccountPayload,
        idempotencyKey: String = "and-ba-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createBankAccount(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun createTreasuryTransferOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateTreasuryTransferPayload,
        isExplicitOnlineAction: Boolean = true,
        idempotencyKey: String = "and-ttr-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company, isExplicitOnlineAction) { mode ->
        restClient.createTreasuryTransfer(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun postTreasuryTransferOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        transferId: String,
        isExplicitOnlineAction: Boolean = true,
        idempotencyKey: String = "and-ttr-post-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company, isExplicitOnlineAction) { mode ->
        restClient.postTreasuryTransfer(accountingEntityId, transferId, mode, idempotencyKey)
    }

    suspend fun reverseTreasuryTransferOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        transferId: String,
        payload: RestReverseTreasuryTransferPayload,
        idempotencyKey: String = "and-ttr-rev-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.reverseTreasuryTransfer(accountingEntityId, transferId, mode, idempotencyKey, payload)
    }

    suspend fun importBankStatementOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestImportBankStatementPayload,
        idempotencyKey: String = "and-bsi-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.importBankStatement(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun createBankReconciliationOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateBankReconciliationSessionPayload,
        idempotencyKey: String = "and-brec-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createBankReconciliation(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun matchBankStatementLineOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        sessionId: String,
        payload: RestMatchBankStatementLinePayload,
        idempotencyKey: String = "and-brec-m-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.matchBankStatementLine(accountingEntityId, sessionId, mode, idempotencyKey, payload)
    }

    suspend fun unmatchBankStatementLineOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        sessionId: String,
        payload: RestUnmatchBankStatementPayload,
        idempotencyKey: String = "and-brec-um-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.unmatchBankStatementLine(accountingEntityId, sessionId, mode, idempotencyKey, payload)
    }

    suspend fun createBankReconAdjustmentOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        sessionId: String,
        payload: RestCreateBankReconAdjustmentPayload,
        idempotencyKey: String = "and-brec-adj-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createBankReconAdjustment(accountingEntityId, sessionId, mode, idempotencyKey, payload)
    }

    suspend fun transitionBankReconciliationOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        sessionId: String,
        payload: RestTransitionBankReconPayload,
        idempotencyKey: String = "and-brec-tr-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.transitionBankReconciliation(accountingEntityId, sessionId, mode, idempotencyKey, payload)
    }

    // --- 2. Operating Expenses ---

    suspend fun createExpenseOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateExpenseClaimPayload,
        idempotencyKey: String = "and-exp-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createExpense(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun transitionExpenseOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        expenseId: String,
        payload: RestTransitionExpenseClaimPayload,
        idempotencyKey: String = "and-exp-tr-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.transitionExpense(accountingEntityId, expenseId, mode, idempotencyKey, payload)
    }

    suspend fun reimburseExpenseOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        expenseId: String,
        payload: RestReimburseExpenseClaimPayload,
        idempotencyKey: String = "and-exp-reimb-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.reimburseExpense(accountingEntityId, expenseId, mode, idempotencyKey, payload)
    }

    suspend fun reverseExpenseOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        expenseId: String,
        payload: RestReverseExpenseClaimPayload,
        idempotencyKey: String = "and-exp-rev-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.reverseExpense(accountingEntityId, expenseId, mode, idempotencyKey, payload)
    }

    // --- 3. Fixed Assets & Depreciation ---

    suspend fun createFixedAssetCategoryOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateFixedAssetCategoryPayload,
        idempotencyKey: String = "and-fac-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createFixedAssetCategory(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun createFixedAssetOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateFixedAssetPayload,
        idempotencyKey: String = "and-fa-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createFixedAsset(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun capitalizeFixedAssetOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        assetId: String,
        payload: RestCapitalizeFixedAssetPayload,
        idempotencyKey: String = "and-fa-cap-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.capitalizeFixedAsset(accountingEntityId, assetId, mode, idempotencyKey, payload)
    }

    suspend fun transitionFixedAssetStatusOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        assetId: String,
        payload: RestTransitionFixedAssetStatusPayload,
        idempotencyKey: String = "and-fa-st-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.transitionFixedAssetStatus(accountingEntityId, assetId, mode, idempotencyKey, payload)
    }

    suspend fun disposeFixedAssetOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        assetId: String,
        payload: RestDisposeFixedAssetPayload,
        idempotencyKey: String = "and-fa-disp-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.disposeFixedAsset(accountingEntityId, assetId, mode, idempotencyKey, payload)
    }

    suspend fun createDepreciationRunOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateDepreciationRunPayload,
        idempotencyKey: String = "and-dep-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createDepreciationRun(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun transitionDepreciationRunOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        runId: String,
        payload: RestTransitionDepreciationRunPayload,
        idempotencyKey: String = "and-dep-tr-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.transitionDepreciationRun(accountingEntityId, runId, mode, idempotencyKey, payload)
    }

    suspend fun reverseDepreciationRunOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        runId: String,
        payload: RestReverseDepreciationRunPayload,
        idempotencyKey: String = "and-dep-rev-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.reverseDepreciationRun(accountingEntityId, runId, mode, idempotencyKey, payload)
    }

    // --- 4. FX Governance & Revaluation ---

    suspend fun proposeExchangeRateOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestProposeExchangeRatePayload,
        idempotencyKey: String = "and-fxp-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.proposeExchangeRate(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun reviewExchangeRateProposalOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        proposalId: String,
        payload: RestReviewExchangeRateProposalPayload,
        idempotencyKey: String = "and-fxp-rev-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.reviewExchangeRateProposal(accountingEntityId, proposalId, mode, idempotencyKey, payload)
    }

    suspend fun createFxRevaluationOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestCreateFxRevaluationBatchPayload,
        idempotencyKey: String = "and-fxr-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.createFxRevaluation(accountingEntityId, mode, idempotencyKey, payload)
    }

    suspend fun transitionFxRevaluationOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        batchId: String,
        payload: RestTransitionFxRevaluationBatchPayload,
        idempotencyKey: String = "and-fxr-tr-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.transitionFxRevaluation(accountingEntityId, batchId, mode, idempotencyKey, payload)
    }

    suspend fun reverseFxRevaluationOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        batchId: String,
        payload: RestReverseFxRevaluationBatchPayload,
        idempotencyKey: String = "and-fxr-rev-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.reverseFxRevaluation(accountingEntityId, batchId, mode, idempotencyKey, payload)
    }

    // --- 5. Fiscal Period Close, Annual Close, Reopen & Lock ---

    suspend fun closeFiscalPeriodOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        periodId: String,
        payload: RestCloseFiscalPeriodPayload = RestCloseFiscalPeriodPayload(),
        idempotencyKey: String = "and-fp-close-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.closeFiscalPeriod(accountingEntityId, periodId, mode, idempotencyKey, payload)
    }

    suspend fun annualCloseFiscalPeriodOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        periodId: String,
        payload: RestAnnualCloseFiscalPeriodPayload,
        idempotencyKey: String = "and-fp-ann-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.annualCloseFiscalPeriod(accountingEntityId, periodId, mode, idempotencyKey, payload)
    }

    suspend fun requestReopenFiscalPeriodOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        periodId: String,
        payload: RestRequestReopenFiscalPeriodPayload,
        idempotencyKey: String = "and-fp-reoreq-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.requestReopenFiscalPeriod(accountingEntityId, periodId, mode, idempotencyKey, payload)
    }

    suspend fun reopenFiscalPeriodOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        periodId: String,
        payload: RestReopenFiscalPeriodPayload,
        idempotencyKey: String = "and-fp-reopen-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.reopenFiscalPeriod(accountingEntityId, periodId, mode, idempotencyKey, payload)
    }

    suspend fun lockFiscalPeriodOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        periodId: String,
        idempotencyKey: String = "and-fp-lock-${UUID.randomUUID()}"
    ): Result<RestCommandOutcome> = executeOnline(company) { mode ->
        restClient.lockFiscalPeriod(accountingEntityId, periodId, mode, idempotencyKey, RestLockFiscalPeriodPayload(confirm_lock = true))
    }

    // --- 6. Core Financial Reports & Audited Safe CSV Export ---

    suspend fun loadFinancialReportSummaryOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        reportType: String,
        fiscalPeriodId: String? = null,
        asOfDate: String? = null,
        accountId: String? = null
    ): Result<String> {
        val mode = MizanBackendRestClient.resolveExecutionModeForCompany(company, isExplicitOnlineAction = true)
        if (mode != AndroidExecutionMode.CLOUD_LINKED_ONLINE_CENTRAL) {
            return Result.failure(
                MizanBackendClientException(
                    MizanBackendRestClient.ERR_STANDALONE_ISOLATED,
                    409,
                    "Standalone local company cannot query Cloud financial reports."
                )
            )
        }
        return runCatching {
            val summary = when (reportType) {
                "income_statement" -> {
                    val obj = restClient.getIncomeStatement(accountingEntityId, fiscalPeriodId)
                    "IS Rev=${obj.str("total_revenue_minor") ?: "0"} Exp=${obj.str("total_expense_minor") ?: "0"} Net=${obj.str("net_income_minor") ?: "0"}"
                }
                "balance_sheet" -> {
                    val obj = restClient.getBalanceSheet(accountingEntityId, asOfDate)
                    "BS Assets=${obj.str("total_assets_minor") ?: "0"} LiabEq=${obj.str("total_liabilities_and_equity_minor") ?: "0"} EqOK=${obj["equation_balanced"]?.jsonPrimitive?.booleanOrNull}"
                }
                "general_ledger" -> {
                    val obj = restClient.getGeneralLedgerStatement(accountingEntityId, accountId)
                    val cnt = obj["entries"]?.takeIf { it !is JsonNull }?.jsonArray?.size ?: 0
                    "GL Entries=$cnt Closing=${obj.str("closing_balance_minor") ?: "0"}"
                }
                "cash_flow" -> {
                    val obj = restClient.getCashFlowStatement(accountingEntityId, fiscalPeriodId)
                    "CF Op=${obj.str("net_operating_minor") ?: "0"} Inv=${obj.str("net_investing_minor") ?: "0"} Fin=${obj.str("net_financing_minor") ?: "0"} Reconciled=${obj["cash_bridge_reconciled"]?.jsonPrimitive?.booleanOrNull}"
                }
                else -> {
                    val obj = restClient.getExtendedTrialBalance(accountingEntityId, fiscalPeriodId)
                    val cnt = obj["rows"]?.takeIf { it !is JsonNull }?.jsonArray?.size ?: 0
                    "Extended TB Rows=$cnt Diff=${obj.str("closing_difference_minor") ?: "0"}"
                }
            }
            _uiState.update { it.copy(lastReportSummary = summary, errorCode = null, errorMessage = null) }
            summary
        }.onFailure { err ->
            if (err is CancellationException) throw err
            val apiErr = err as? MizanBackendClientException
            _uiState.update {
                it.copy(
                    errorCode = apiErr?.code ?: "BATCH3_REPORT_FAILED",
                    errorMessage = apiErr?.message ?: (err.message ?: "Failed to load report.")
                )
            }
        }
    }

    suspend fun exportFinancialReportCsvOnline(
        company: CompanyEntity,
        accountingEntityId: String,
        payload: RestFinancialReportExportCsvPayload
    ): Result<RestBatch3CsvExportResult> {
        val mode = MizanBackendRestClient.resolveExecutionModeForCompany(company, isExplicitOnlineAction = true)
        if (mode != AndroidExecutionMode.CLOUD_LINKED_ONLINE_CENTRAL) {
            return Result.failure(
                MizanBackendClientException(
                    MizanBackendRestClient.ERR_STANDALONE_ISOLATED,
                    409,
                    "Standalone local company cannot export Cloud financial CSV reports."
                )
            )
        }
        return runCatching {
            val raw = restClient.exportFinancialReportCsv(accountingEntityId, payload)
            val result = RestBatch3CsvExportResult(
                filename = raw.str("filename") ?: "${payload.report_type}.csv",
                rowCount = raw["row_count"]?.jsonPrimitive?.intOrNull ?: 0,
                csvContent = raw.str("csv_content").orEmpty()
            )
            _uiState.update { it.copy(lastCsvExport = result, errorCode = null, errorMessage = null) }
            result
        }.onFailure { err ->
            if (err is CancellationException) throw err
            val apiErr = err as? MizanBackendClientException
            _uiState.update {
                it.copy(
                    errorCode = apiErr?.code ?: "BATCH3_CSV_EXPORT_FAILED",
                    errorMessage = apiErr?.message ?: (err.message ?: "Failed to export safe CSV.")
                )
            }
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
                    errorCode = apiErr?.code ?: "BATCH3_COMMAND_FAILED",
                    errorMessage = apiErr?.message ?: (err.message ?: "Batch 3 cloud command failed.")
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

    private fun parseItems(
        arr: JsonArray,
        codeKey: String,
        titleKey: String,
        statusKey: String,
        currKey: String,
        amountKey: String,
        fallbackCurr: String,
        dateKey: String = ""
    ): List<RestBatch3ItemSummary> = arr.mapNotNull { el ->
        val obj = el as? JsonObject ?: return@mapNotNull null
        RestBatch3ItemSummary(
            id = obj.str("id").orEmpty(),
            code = obj.str(codeKey).orEmpty(),
            title = obj.str(titleKey).orEmpty(),
            status = obj.str(statusKey).orEmpty(),
            date = if (dateKey.isNotBlank()) obj.str(dateKey).orEmpty() else "",
            amountMinor = obj.str(amountKey) ?: "0",
            currencyCode = if (currKey.isNotBlank()) obj.str(currKey) ?: fallbackCurr else fallbackCurr
        )
    }

    private fun parsePeriods(arr: JsonArray): List<RestBatch3PeriodSummary> =
        arr.mapNotNull { el ->
            val obj = el as? JsonObject ?: return@mapNotNull null
            RestBatch3PeriodSummary(
                id = obj.str("id").orEmpty(),
                periodCode = obj.str("period_code").orEmpty(),
                startDate = obj.str("start_date").orEmpty(),
                endDate = obj.str("end_date").orEmpty(),
                status = obj.str("status") ?: "open",
                closeVersion = obj["close_version"]?.jsonPrimitive?.intOrNull ?: 0
            )
        }

    private fun parseFaRecon(obj: JsonObject): RestBatch3FixedAssetsReconSummary? {
        if (obj.isEmpty()) return null
        return RestBatch3FixedAssetsReconSummary(
            subledgerNetBookMinor = obj.str("subledger_net_book_minor") ?: "0",
            glNetBookMinor = obj.str("gl_net_book_minor") ?: "0",
            varianceMinor = obj.str("variance_minor") ?: "0",
            reconciled = obj["reconciled"]?.jsonPrimitive?.booleanOrNull ?: false
        )
    }

    class Factory(
        private val restClient: MizanBackendRestClient
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            require(modelClass.isAssignableFrom(Batch3CloudViewModel::class.java))
            return Batch3CloudViewModel(restClient) as T
        }
    }
}
