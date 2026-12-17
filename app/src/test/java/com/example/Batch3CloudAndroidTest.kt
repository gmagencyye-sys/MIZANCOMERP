package com.example

import com.example.data.cloud.MizanBackendClientException
import com.example.data.cloud.MizanBackendRestClient
import com.example.data.cloud.MizanCanonicalRequestHashV1
import com.example.data.cloud.RestAnnualCloseFiscalPeriodPayload
import com.example.data.cloud.RestBankStatementImportLineInput
import com.example.data.cloud.RestCapitalizeFixedAssetPayload
import com.example.data.cloud.RestCloseFiscalPeriodPayload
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
import com.example.data.cloud.RestExpenseClaimLineInput
import com.example.data.cloud.RestFinancialReportExportCsvPayload
import com.example.data.cloud.RestFixedAssetComponentInput
import com.example.data.cloud.RestHttpRequest
import com.example.data.cloud.RestHttpResponse
import com.example.data.cloud.RestHttpTransport
import com.example.data.cloud.RestImportBankStatementPayload
import com.example.data.cloud.RestMatchBankAllocationInput
import com.example.data.cloud.RestMatchBankStatementLinePayload
import com.example.data.cloud.RestPeriodExceptionOverrideInput
import com.example.data.cloud.RestProposeExchangeRatePayload
import com.example.data.cloud.RestReimburseExpenseClaimPayload
import com.example.data.cloud.RestReopenFiscalPeriodPayload
import com.example.data.cloud.RestRequestReopenFiscalPeriodPayload
import com.example.data.cloud.RestReverseDepreciationRunPayload
import com.example.data.cloud.RestReverseExpenseClaimPayload
import com.example.data.cloud.RestReverseFxRevaluationBatchPayload
import com.example.data.cloud.RestReverseTreasuryTransferPayload
import com.example.data.cloud.RestReviewExchangeRateProposalPayload
import com.example.data.cloud.RestTransitionBankReconPayload
import com.example.data.cloud.RestTransitionDepreciationRunPayload
import com.example.data.cloud.RestTransitionExpenseClaimPayload
import com.example.data.cloud.RestTransitionFixedAssetStatusPayload
import com.example.data.cloud.RestTransitionFxRevaluationBatchPayload
import com.example.data.cloud.RestUnmatchBankStatementPayload
import com.example.data.local.entity.CompanyEntity
import com.example.ui.viewmodel.Batch3CloudViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.security.MessageDigest

/**
 * Batch 3 Final V1.0 Android Verification Suite:
 * 1. Verifies CanonicalHashV1 rejects JSON float/number literals on Batch 3 money & FX rate keys.
 * 2. Verifies STANDALONE_LOCAL & TD-06 fail-closed isolation and entity-switch cache wipe.
 * 3. Verifies full Batch 3 command surface (Treasury, Bank Recon, Expenses, Fixed Assets & Depreciation,
 *    FX Proposals & Revaluation, Fiscal Period Close/Annual-Close/Reopen/Lock, Core Reports & Safe CSV Export)
 *    with exact REST endpoints, Bearer Auth, Idempotency-Key, 64-hex X-Request-Hash, schema_version=1,
 *    raw JSON export-csv body, and HTTP error propagation.
 * 4. Verifies Room v8 schema (8.json) remains bit-for-bit frozen.
 */
class Batch3CloudAndroidTest {

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun canonicalHashV1_rejectsFloatsOnBatch3FinancialAndFxKeys() {
        val badPayloads = listOf(
            """{"opening_balance_minor":12.5}""",
            """{"from_amount_minor":500.25}""",
            """{"proposed_rate":3.75}""",
            """{"acquisition_cost_minor":1000.1}""",
            """{"matched_amount_minor":45.5}"""
        )
        for (raw in badPayloads) {
            var rejected = false
            try {
                MizanCanonicalRequestHashV1.compute(
                    method = "POST",
                    path = "/api/v1/entities/ae-b3/cash-accounts",
                    accountingEntityId = "ae-b3",
                    payload = json.parseToJsonElement(raw)
                )
            } catch (ex: MizanBackendClientException) {
                rejected = ex.httpStatus == 422
            }
            assertTrue("Expected float rejection for payload $raw", rejected)
        }
    }

    @Test
    fun batch3CloudViewModel_executesFullBatch3Cycle_enforcesIsolation_andWipesCache() = runBlocking {
        val captured = mutableListOf<RestHttpRequest>()
        var simulatedErrorStatus: Int? = null

        val client = MizanBackendRestClient(
            baseUrlProvider = { "https://erp.mizan.example" },
            bearerTokenProvider = { "firebase-id-token-live-batch3-0001" },
            transport = { req ->
                captured += req
                simulatedErrorStatus?.let { errCode ->
                    return@MizanBackendRestClient RestHttpResponse(
                        statusCode = errCode,
                        body = """{"ok":false,"error":{"code":"ERR_$errCode","message":"Simulated $errCode"}}"""
                    )
                }
                when {
                    req.url.endsWith("/context") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":{"accounting_entity_id":"ae-b3","accounting_entity_name":"Al-Mizan Batch 3 SAR","workspace_id":"ws-b3","country_code":"SA","base_currency":{"code":"SAR","name":"Saudi Riyal","minor_unit_scale":2},"currencies":[{"code":"SAR","name":"Saudi Riyal","minor_unit_scale":2,"is_base":true},{"code":"EUR","name":"Euro","minor_unit_scale":2,"is_base":false}],"fiscal_periods":[{"id":"per-2026-05","period_code":"2026-05","start_date":"2026-05-01","end_date":"2026-05-31","status":"open"}],"actor":{"role_code":"owner","permissions":["treasury_account.create","treasury_transfer.post","bank_reconciliation.close","expense_claim.post","fixed_asset.capitalize","depreciation.post","exchange_rate.approve","fx_revaluation.post","fiscal_period.close","report.export"]}}}"""
                    )
                    req.method == "GET" && req.url.endsWith("/cash-accounts") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":[{"id":"ca-1","code":"CSH-SAR","name":"Main Cash","status":"active","currency_code":"SAR","current_balance_minor":"100000"}]}"""
                    )
                    req.method == "GET" && req.url.endsWith("/bank-accounts") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":[{"id":"ba-1","code":"BNK-SAR","name":"Alinma Bank","status":"active","currency_code":"SAR","current_balance_minor":"500000"}]}"""
                    )
                    req.method == "GET" && req.url.endsWith("/treasury-transfers") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":[{"id":"ttr-1","transfer_number":"TTR-0001","description":"Cash funding","status":"posted","from_currency_code":"SAR","from_amount_minor":"25000","transfer_date":"2026-05-05"}]}"""
                    )
                    req.method == "GET" && req.url.endsWith("/bank-reconciliations") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":[{"id":"brec-1","session_number":"BREC-0001","bank_account_code":"BNK-SAR","status":"in_progress","currency_code":"SAR","closing_statement_balance_minor":"500000","statement_end_date":"2026-05-31"}]}"""
                    )
                    req.method == "GET" && req.url.endsWith("/expenses") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":[{"id":"exp-1","claim_number":"EXP-0001","payee_name":"Tariq Field Ops","status":"posted","currency_code":"SAR","total_base_minor":"12500","expense_date":"2026-05-08"}]}"""
                    )
                    req.method == "GET" && req.url.endsWith("/fixed-assets/categories") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":[{"id":"fac-1","code":"COMP","name":"IT Equipment","status":"active","default_useful_life_months":"36"}]}"""
                    )
                    req.method == "GET" && req.url.endsWith("/fixed-assets") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":[{"id":"fa-1","asset_code":"FA-0001","name":"Server Rack","status":"active","currency_code":"SAR","net_book_value_minor":"350000","acquisition_date":"2026-05-01"}]}"""
                    )
                    req.method == "GET" && req.url.endsWith("/depreciation-runs") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":[{"id":"dep-1","run_number":"DEP-0001","fiscal_period_code":"2026-05","status":"posted","total_depreciation_minor":"10000","run_date":"2026-05-31"}]}"""
                    )
                    req.method == "GET" && req.url.endsWith("/reports/fixed-assets-reconciliation") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":{"subledger_net_book_minor":"350000","gl_net_book_minor":"350000","variance_minor":"0","reconciled":true}}"""
                    )
                    req.method == "GET" && req.url.endsWith("/exchange-rates") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":[{"id":"fx-1","from_currency":"EUR","to_currency":"SAR","rate":"4.050000","effective_date":"2026-05-01","source":"SAMA"}]}"""
                    )
                    req.method == "GET" && req.url.endsWith("/exchange-rate-proposals") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":[{"id":"fxp-1","from_currency":"EUR","to_currency":"SAR","proposed_rate":"4.100000","status":"approved","effective_date":"2026-05-31","source":"SAMA"}]}"""
                    )
                    req.method == "GET" && req.url.endsWith("/fx-revaluations") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":[{"id":"fxr-1","batch_number":"FXR-0001","reversal_policy":"manual_or_explicit","status":"posted","net_unrealized_gain_loss_minor":"5000","revaluation_date":"2026-05-31"}]}"""
                    )
                    req.method == "GET" && req.url.endsWith("/fiscal-periods") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":[{"id":"per-2026-05","period_code":"2026-05","start_date":"2026-05-01","end_date":"2026-05-31","status":"open","close_version":0}]}"""
                    )
                    req.method == "GET" && req.url.contains("/reconciliation/subledger-to-gl") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":{"accounting_entity_id":"ae-b3","overall_status":"RECONCILED","rows":[{"subledger_code":"CASH","control_account_mapped":true,"subledger_minor":"600000","gl_minor":"600000","variance_minor":"0","reconciled":true,"fail_closed_reason":null}]}}"""
                    )
                    req.method == "GET" && req.url.contains("/reports/trial-balance/extended") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":{"rows":[{"account_code":"1010"}],"closing_difference_minor":"0"}}"""
                    )
                    req.method == "GET" && req.url.contains("/reports/income-statement") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":{"total_revenue_minor":"200000","total_expense_minor":"125000","net_income_minor":"75000"}}"""
                    )
                    req.method == "GET" && req.url.contains("/reports/balance-sheet") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":{"total_assets_minor":"950000","total_liabilities_and_equity_minor":"950000","equation_balanced":true}}"""
                    )
                    req.method == "GET" && req.url.contains("/reports/general-ledger") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":{"entries":[{"entry_id":"je-1"}],"closing_balance_minor":"100000"}}"""
                    )
                    req.method == "GET" && req.url.contains("/reports/cash-flow") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":{"net_operating_minor":"60000","net_investing_minor":"-20000","net_financing_minor":"0","cash_bridge_reconciled":true}}"""
                    )
                    req.method == "POST" && req.url.endsWith("/reports/export-csv") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":{"filename":"trial_balance_2026-05.csv","row_count":3,"csv_content":"account,balance\n1010,\"1000.00\"\n"}}"""
                    )
                    else -> RestHttpResponse(
                        201,
                        """{"ok":true,"resource_id":"res-b3-1","operation_state":"CLOUD_POSTED","data":{"id":"res-b3-1","document_number":"B3-001","replayed":false}}"""
                    )
                }
            }
        )

        val cloudCompany = CompanyEntity(
            id = "co-cloud-b3",
            legalNameAr = "شركة الميزان السحابية",
            legalNameEn = "Al-Mizan Cloud Batch 3",
            taxNumber = "300012345600003",
            baseCurrencyCode = "SAR",
            cloudWorkspaceId = "ws-b3",
            isDemo = false
        )
        val localCompany = CompanyEntity(
            id = "co-local-b3",
            legalNameAr = "شركة محلية",
            legalNameEn = "Standalone Local",
            taxNumber = "",
            baseCurrencyCode = "YER",
            cloudWorkspaceId = null,
            isDemo = false
        )

        val vm = Batch3CloudViewModel(client)

        // 1. Standalone Local company MUST fail closed with zero network calls
        val localRes = vm.loadWorkspace(localCompany, "ae-b3", "test-uid")
        assertTrue(localRes.isFailure)
        assertEquals(MizanBackendRestClient.ERR_STANDALONE_ISOLATED, vm.uiState.value.errorCode)
        assertEquals(0, captured.size)

        val localReportRes = vm.loadFinancialReportSummaryOnline(localCompany, "ae-b3", "trial_balance")
        assertTrue(localReportRes.isFailure)
        assertEquals(0, captured.size)

        val localCsvRes = vm.exportFinancialReportCsvOnline(
            localCompany,
            "ae-b3",
            RestFinancialReportExportCsvPayload("trial_balance", "en")
        )
        assertTrue(localCsvRes.isFailure)
        assertEquals(0, captured.size)

        // 2. Cloud company loads full Batch 3 workspace
        val loadRes = vm.loadWorkspace(cloudCompany, "ae-b3", "test-uid")
        assertTrue(loadRes.isSuccess)
        assertEquals("SAR", vm.uiState.value.entityContext?.baseCurrency?.code)
        assertEquals(1, vm.uiState.value.cashAccounts.size)
        assertEquals(1, vm.uiState.value.bankAccounts.size)
        assertEquals(1, vm.uiState.value.treasuryTransfers.size)
        assertEquals(1, vm.uiState.value.bankReconciliations.size)
        assertEquals(1, vm.uiState.value.expenses.size)
        assertEquals(1, vm.uiState.value.fixedAssetCategories.size)
        assertEquals(1, vm.uiState.value.fixedAssets.size)
        assertEquals(1, vm.uiState.value.depreciationRuns.size)
        assertEquals("0", vm.uiState.value.fixedAssetsRecon?.varianceMinor)
        assertTrue(vm.uiState.value.fixedAssetsRecon?.reconciled == true)
        assertEquals(1, vm.uiState.value.exchangeRates.size)
        assertEquals(1, vm.uiState.value.fxProposals.size)
        assertEquals(1, vm.uiState.value.fxRevaluations.size)
        assertEquals(1, vm.uiState.value.fiscalPeriods.size)
        assertEquals("2026-05", vm.uiState.value.fiscalPeriods.first().periodCode)
        assertTrue(vm.uiState.value.hasPermission("fiscal_period.close"))

        // 3. TD-06 guard: non-explicit online action MUST fail closed
        val td06Fail = vm.postTreasuryTransferOnline(cloudCompany, "ae-b3", "ttr-1", isExplicitOnlineAction = false)
        assertTrue(td06Fail.isFailure)
        assertEquals(MizanBackendRestClient.ERR_TD06_DRAFT_BLOCKED, vm.uiState.value.errorCode)

        // 4. Execute full Batch 3 command surface (Treasury, Bank Recon, Expenses, Fixed Assets, FX, Period Close)
        assertTrue(vm.createCashAccountOnline(cloudCompany, "ae-b3", RestCreateCashAccountPayload("CSH-2", "Petty Cash", "acc-cash", "SAR", opening_balance_minor = "5000")).isSuccess)
        assertTrue(captured.last().url.endsWith("/cash-accounts"))

        assertTrue(vm.createBankAccountOnline(cloudCompany, "ae-b3", RestCreateBankAccountPayload("BNK-2", "Payroll Bank", "SNB", "acc-bank", "SAR", iban_masked = "SA**************4455", opening_balance_minor = "100000")).isSuccess)
        assertTrue(captured.last().url.endsWith("/bank-accounts"))

        assertTrue(vm.createTreasuryTransferOnline(cloudCompany, "ae-b3", RestCreateTreasuryTransferPayload("per-2026-05", transfer_date = "2026-05-05", from_account_type = "bank", from_account_id = "ba-1", to_account_type = "cash", to_account_id = "ca-1", from_amount_minor = "25000", post_immediately = false)).isSuccess)
        assertTrue(vm.postTreasuryTransferOnline(cloudCompany, "ae-b3", "ttr-1").isSuccess)
        assertTrue(vm.reverseTreasuryTransferOnline(cloudCompany, "ae-b3", "ttr-1", RestReverseTreasuryTransferPayload("2026-05-06", "Duplicate funding")).isSuccess)

        assertTrue(vm.importBankStatementOnline(cloudCompany, "ae-b3", RestImportBankStatementPayload("ba-1", "may2026.csv", lines = listOf(RestBankStatementImportLineInput("2026-05-05", description = "Funding", amount_minor = "-25000")))).isSuccess)
        assertTrue(vm.createBankReconciliationOnline(cloudCompany, "ae-b3", RestCreateBankReconciliationSessionPayload("ba-1", "per-2026-05", statement_start_date = "2026-05-01", statement_end_date = "2026-05-31", opening_statement_balance_minor = "525000", closing_statement_balance_minor = "500000")).isSuccess)
        assertTrue(vm.matchBankStatementLineOnline(cloudCompany, "ae-b3", "brec-1", RestMatchBankStatementLinePayload("bsl-1", listOf(RestMatchBankAllocationInput("je-1", "post-1", "-25000")))).isSuccess)
        assertTrue(vm.unmatchBankStatementLineOnline(cloudCompany, "ae-b3", "brec-1", RestUnmatchBankStatementPayload("m-1", "Rematch split")).isSuccess)
        assertTrue(vm.createBankReconAdjustmentOnline(cloudCompany, "ae-b3", "brec-1", RestCreateBankReconAdjustmentPayload("per-2026-05", adjustment_date = "2026-05-31", adjustment_type = "bank_fee", amount_minor = "500", offset_account_id = "acc-fee", description = "Monthly wire fee")).isSuccess)
        assertTrue(vm.transitionBankReconciliationOnline(cloudCompany, "ae-b3", "brec-1", RestTransitionBankReconPayload("close")).isSuccess)

        assertTrue(vm.createExpenseOnline(cloudCompany, "ae-b3", RestCreateExpenseClaimPayload("per-2026-05", expense_date = "2026-05-08", payee_name = "Tariq Field Ops", payment_source_type = "cash", cash_account_id = "ca-1", currency_code = "SAR", exchange_rate = "1.000000", description = "Travel", lines = listOf(RestExpenseClaimLineInput("acc-exp", "Fuel", amount_minor = "12500")))).isSuccess)
        assertTrue(vm.transitionExpenseOnline(cloudCompany, "ae-b3", "exp-1", RestTransitionExpenseClaimPayload("post", confirm_post = true)).isSuccess)
        assertTrue(vm.reimburseExpenseOnline(cloudCompany, "ae-b3", "exp-1", RestReimburseExpenseClaimPayload("per-2026-05", "2026-05-09", "bank", bank_account_id = "ba-1", exchange_rate = "1.000000")).isSuccess)
        assertTrue(vm.reverseExpenseOnline(cloudCompany, "ae-b3", "exp-1", RestReverseExpenseClaimPayload("2026-05-10", "Entered in wrong period")).isSuccess)

        assertTrue(vm.createFixedAssetCategoryOnline(cloudCompany, "ae-b3", RestCreateFixedAssetCategoryPayload("VEH", "Vehicles", 60, "acc-fa", "acc-ad", "acc-de", "acc-gl")).isSuccess)
        assertTrue(vm.createFixedAssetOnline(cloudCompany, "ae-b3", RestCreateFixedAssetPayload("FA-0002", "Delivery Van", "fac-1", acquisition_date = "2026-05-01", in_service_date = "2026-05-01", currency_code = "SAR", exchange_rate = "1.000000", acquisition_cost_minor = "1200000", salvage_value_minor = "120000", useful_life_months = 60, source_type = "manual_bank", components = listOf(RestFixedAssetComponentInput("ENG", "Engine", "400000", "40000", 60)))).isSuccess)
        assertTrue(vm.capitalizeFixedAssetOnline(cloudCompany, "ae-b3", "fa-1", RestCapitalizeFixedAssetPayload("per-2026-05", "2026-05-01", "2026-05-01", "bank", bank_account_id = "ba-1")).isSuccess)
        assertTrue(vm.transitionFixedAssetStatusOnline(cloudCompany, "ae-b3", "fa-1", RestTransitionFixedAssetStatusPayload("impaired", impairment_minor = "25000", reason = "Market revaluation")).isSuccess)
        assertTrue(vm.createDepreciationRunOnline(cloudCompany, "ae-b3", RestCreateDepreciationRunPayload("per-2026-05", "2026-05-31")).isSuccess)
        assertTrue(vm.transitionDepreciationRunOnline(cloudCompany, "ae-b3", "dep-1", RestTransitionDepreciationRunPayload("post", confirm_post = true)).isSuccess)
        assertTrue(vm.reverseDepreciationRunOnline(cloudCompany, "ae-b3", "dep-1", RestReverseDepreciationRunPayload("2026-05-31", "Re-run after capitalization")).isSuccess)
        assertTrue(vm.disposeFixedAssetOnline(cloudCompany, "ae-b3", "fa-1", RestDisposeFixedAssetPayload("per-2026-05", "2026-05-31", "sale", "SAR", "1.000000", proceeds_minor = "360000", proceeds_account_type = "bank", bank_account_id = "ba-1")).isSuccess)

        assertTrue(vm.proposeExchangeRateOnline(cloudCompany, "ae-b3", RestProposeExchangeRatePayload("EUR", "SAR", "2026-05-31", "4.100000", "SAMA")).isSuccess)
        assertTrue(vm.reviewExchangeRateProposalOnline(cloudCompany, "ae-b3", "fxp-1", RestReviewExchangeRateProposalPayload("approved", "Verified SAMA closing rate")).isSuccess)
        assertTrue(vm.createFxRevaluationOnline(cloudCompany, "ae-b3", RestCreateFxRevaluationBatchPayload("per-2026-05", "2026-05-31", "2026-05-31")).isSuccess)
        assertTrue(vm.transitionFxRevaluationOnline(cloudCompany, "ae-b3", "fxr-1", RestTransitionFxRevaluationBatchPayload("post", confirm_post = true)).isSuccess)
        assertTrue(vm.reverseFxRevaluationOnline(cloudCompany, "ae-b3", "fxr-1", RestReverseFxRevaluationBatchPayload("2026-06-01", "Next period opening reversal")).isSuccess)

        assertTrue(vm.closeFiscalPeriodOnline(cloudCompany, "ae-b3", "per-2026-05", RestCloseFiscalPeriodPayload(RestPeriodExceptionOverrideInput("Reviewed", "2026-06-01T00:00:00Z"))).isSuccess)
        assertTrue(vm.annualCloseFiscalPeriodOnline(cloudCompany, "ae-b3", "per-2026-05", RestAnnualCloseFiscalPeriodPayload("2026-05-31", "Year-end closing")).isSuccess)
        assertTrue(vm.requestReopenFiscalPeriodOnline(cloudCompany, "ae-b3", "per-2026-05", RestRequestReopenFiscalPeriodPayload("Audit adjustment")).isSuccess)
        assertTrue(vm.reopenFiscalPeriodOnline(cloudCompany, "ae-b3", "per-2026-05", RestReopenFiscalPeriodPayload("req-1", "Checker approved reopen")).isSuccess)
        assertTrue(vm.lockFiscalPeriodOnline(cloudCompany, "ae-b3", "per-2026-05").isSuccess)

        // Verify all signed Batch 3 commands carried Authorization, Idempotency-Key, 64-hex X-Request-Hash, and schema_version=1
        val signedCommands = captured.filter { it.method != "GET" && !it.url.endsWith("/reports/export-csv") }
        assertTrue("Expected >= 33 signed Batch 3 commands, got ${signedCommands.size}", signedCommands.size >= 33)
        for (req in signedCommands) {
            assertTrue(req.headers["Authorization"]?.startsWith("Bearer ") == true)
            assertTrue((req.headers["Idempotency-Key"]?.length ?: 0) >= 8)
            assertEquals(64, req.headers["X-Request-Hash"]?.length)
            assertTrue(req.bodyJson?.contains("\"schema_version\":1") == true)
        }

        // 5. Verify Core Financial Reports & Raw JSON Safe CSV Export (no command envelope!)
        assertTrue(vm.loadFinancialReportSummaryOnline(cloudCompany, "ae-b3", "trial_balance", "per-2026-05").getOrNull()?.contains("Extended TB Rows=1") == true)
        assertTrue(vm.loadFinancialReportSummaryOnline(cloudCompany, "ae-b3", "income_statement", "per-2026-05").getOrNull()?.contains("Net=75000") == true)
        assertTrue(vm.loadFinancialReportSummaryOnline(cloudCompany, "ae-b3", "balance_sheet", asOfDate = "2026-05-31").getOrNull()?.contains("EqOK=true") == true)
        assertTrue(vm.loadFinancialReportSummaryOnline(cloudCompany, "ae-b3", "general_ledger", accountId = "acc-1").getOrNull()?.contains("Closing=100000") == true)
        assertTrue(vm.loadFinancialReportSummaryOnline(cloudCompany, "ae-b3", "cash_flow", "per-2026-05").getOrNull()?.contains("Reconciled=true") == true)

        val csvRes = vm.exportFinancialReportCsvOnline(
            cloudCompany,
            "ae-b3",
            RestFinancialReportExportCsvPayload("trial_balance", "en", fiscal_period_id = "per-2026-05")
        )
        assertTrue(csvRes.isSuccess)
        assertEquals("trial_balance_2026-05.csv", csvRes.getOrNull()?.filename)
        assertEquals(3, csvRes.getOrNull()?.rowCount)
        val exportReq = captured.last()
        assertTrue(exportReq.url.endsWith("/reports/export-csv"))
        assertFalse("CSV export must send raw payload without command envelope", exportReq.bodyJson!!.contains("\"schema_version\""))
        assertNull("CSV export must not require X-Request-Hash", exportReq.headers["X-Request-Hash"])

        // 6. Verify structured HTTP error propagation
        for (status in listOf(401, 403, 409, 422)) {
            simulatedErrorStatus = status
            val res = vm.closeFiscalPeriodOnline(cloudCompany, "ae-b3", "per-2026-05")
            assertTrue(res.isFailure)
            assertEquals("ERR_$status", vm.uiState.value.errorCode)
        }
        simulatedErrorStatus = null

        // 7. Entity switch / sign-out wipes all volatile Batch 3 state
        vm.clearOnEntitySwitchOrSignOut()
        assertNull(vm.uiState.value.activeEntityId)
        assertNull(vm.uiState.value.entityContext)
        assertTrue(vm.uiState.value.cashAccounts.isEmpty())
        assertTrue(vm.uiState.value.bankAccounts.isEmpty())
        assertTrue(vm.uiState.value.expenses.isEmpty())
        assertTrue(vm.uiState.value.fixedAssets.isEmpty())
        assertTrue(vm.uiState.value.fiscalPeriods.isEmpty())
        assertNull(vm.uiState.value.fixedAssetsRecon)
        assertNull(vm.uiState.value.lastReportSummary)
        assertNull(vm.uiState.value.lastCsvExport)
    }

    private fun buildBatch3EndpointResponse(
        request: RestHttpRequest,
        entityId: String,
        entityName: String,
        cashCode: String,
        cashBalanceMinor: String
    ): RestHttpResponse {
        val url = request.url
        return when {
            url.endsWith("/context") -> RestHttpResponse(
                200,
                """{"ok":true,"data":{"accounting_entity_id":"$entityId","accounting_entity_name":"$entityName","workspace_id":"ws-$entityId","country_code":"SA","base_currency":{"code":"SAR","name":"Saudi Riyal","minor_unit_scale":2},"currencies":[],"fiscal_periods":[],"actor":{"role_code":"owner","permissions":[]}}}"""
            )
            url.endsWith("/cash-accounts") -> RestHttpResponse(
                200,
                """{"ok":true,"data":[{"id":"ca-$entityId","code":"$cashCode","name":"Cash $entityName","status":"active","currency_code":"SAR","current_balance_minor":"$cashBalanceMinor"}]}"""
            )
            url.endsWith("/bank-accounts") -> RestHttpResponse(
                200,
                """{"ok":true,"data":[{"id":"ba-$entityId","code":"BNK-$entityId","name":"Bank $entityName","status":"active","currency_code":"SAR","current_balance_minor":"500000"}]}"""
            )
            url.endsWith("/reports/fixed-assets-reconciliation") -> RestHttpResponse(
                200,
                """{"ok":true,"data":{"subledger_net_book_minor":"0","gl_net_book_minor":"0","variance_minor":"0","reconciled":true}}"""
            )
            url.contains("/reconciliation/subledger-to-gl") -> RestHttpResponse(
                200,
                """{"ok":true,"data":{"accounting_entity_id":"$entityId","overall_status":"RECONCILED","rows":[]}}"""
            )
            else -> RestHttpResponse(200, """{"ok":true,"data":[]}""")
        }
    }

    @Test
    fun androidCloudUidSwitchAndStaleResponseTest() = runBlocking {
        val transportASignal = CompletableDeferred<Unit>()
        val transportBSignal = CompletableDeferred<Unit>()
        val deferredContextRespA = CompletableDeferred<RestHttpResponse>()
        val deferredContextRespB = CompletableDeferred<RestHttpResponse>()

        var totalCalls = 0
        var contextCallIndex = 0
        val transport = object : RestHttpTransport {
            override suspend fun execute(request: RestHttpRequest): RestHttpResponse {
                totalCalls++
                if (request.url.endsWith("/context")) {
                    contextCallIndex++
                    return if (contextCallIndex == 1) {
                        transportASignal.complete(Unit)
                        deferredContextRespA.await()
                    } else {
                        transportBSignal.complete(Unit)
                        deferredContextRespB.await()
                    }
                }
                return buildBatch3EndpointResponse(
                    request = request,
                    entityId = "ae-A",
                    entityName = "UID B Context",
                    cashCode = "CSH-UID-B",
                    cashBalanceMinor = "200000"
                )
            }
        }
        val restClient = MizanBackendRestClient(
            baseUrlProvider = { "https://api.mizan.test" },
            bearerTokenProvider = { "token-1234567890abcdef" },
            transport = transport
        )
        val vm = Batch3CloudViewModel(restClient)
        val companyA = CompanyEntity(
            id = "comp-1",
            legalNameAr = "شركة أ",
            legalNameEn = "Company A",
            taxNumber = "300000000000003",
            baseCurrencyCode = "SAR",
            cloudWorkspaceId = "ae-A",
            isDemo = false
        )

        // 1. Blank UID blocks all network requests (Zero network calls, UNAUTHENTICATED_UID)
        val blankUidRes = vm.loadWorkspace(companyA, "ae-A", "")
        assertTrue(blankUidRes.isFailure)
        assertEquals("UNAUTHENTICATED_UID", vm.uiState.value.errorCode)
        assertEquals(0, totalCalls)

        // 2. UID switch from A to B on the SAME entity with separate deferreds & entry signals
        val jobA = launch {
            vm.loadWorkspace(companyA, "ae-A", "uid-user-A")
        }
        transportASignal.await() // Proves request A entered transport

        val jobB = launch {
            vm.loadWorkspace(companyA, "ae-A", "uid-user-B")
        }
        transportBSignal.await() // Proves request B entered transport

        // Complete B successfully with UID B context & endpoint data
        deferredContextRespB.complete(
            RestHttpResponse(
                200,
                """{"ok":true,"data":{"accounting_entity_id":"ae-A","accounting_entity_name":"UID B Context","workspace_id":"ws-B","country_code":"SA","base_currency":{"code":"SAR","name":"Saudi Riyal","minor_unit_scale":2},"currencies":[],"fiscal_periods":[],"actor":{"role_code":"owner","permissions":[]}}}"""
            )
        )
        jobB.join()
        assertEquals("UID B Context", vm.uiState.value.entityContext?.accountingEntityName)
        assertEquals("CSH-UID-B", vm.uiState.value.cashAccounts.firstOrNull()?.code)
        assertEquals("200000", vm.uiState.value.cashAccounts.firstOrNull()?.amountMinor)
        assertNull(vm.uiState.value.errorCode)

        // Complete stale response A after B succeeded, proving it does NOT overwrite B's state
        deferredContextRespA.complete(
            RestHttpResponse(
                200,
                """{"ok":true,"data":{"accounting_entity_id":"ae-A","accounting_entity_name":"UID A Stale Context","workspace_id":"ws-A","country_code":"SA","base_currency":{"code":"SAR","name":"Saudi Riyal","minor_unit_scale":2},"currencies":[],"fiscal_periods":[],"actor":{"role_code":"owner","permissions":[]}}}"""
            )
        )
        jobA.join()

        // Assert final state still reflects B, not stale A
        assertEquals("UID B Context", vm.uiState.value.entityContext?.accountingEntityName)
        assertEquals("CSH-UID-B", vm.uiState.value.cashAccounts.firstOrNull()?.code)
        assertEquals("200000", vm.uiState.value.cashAccounts.firstOrNull()?.amountMinor)
        assertNull(vm.uiState.value.errorCode)

        // 3. Sign-out / blank UID wipes previous UID B cloud state without making network calls
        val callsBeforeSignOut = totalCalls
        val postSignOutRes = vm.loadWorkspace(companyA, "ae-A", "")
        assertTrue(postSignOutRes.isFailure)
        assertEquals(callsBeforeSignOut, totalCalls)
        assertNull(vm.uiState.value.entityContext)
        assertTrue(vm.uiState.value.cashAccounts.isEmpty())
        assertEquals("UNAUTHENTICATED_UID", vm.uiState.value.errorCode)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun androidCloudLaunchRefreshCancelsInFlightJobTest() = runBlocking {
        val testDispatcher = UnconfinedTestDispatcher()
        Dispatchers.setMain(testDispatcher)
        try {
            val transportASignal = CompletableDeferred<Unit>()
            val jobACancelledSignal = CompletableDeferred<Unit>()
            val transportBSignal = CompletableDeferred<Unit>()
            val deferredContextA = CompletableDeferred<RestHttpResponse>()
            val deferredContextB = CompletableDeferred<RestHttpResponse>()

            var ctxCallIndex = 0
            val transport = object : RestHttpTransport {
                override suspend fun execute(request: RestHttpRequest): RestHttpResponse {
                    if (request.url.endsWith("/context")) {
                        ctxCallIndex++
                        return if (ctxCallIndex == 1) {
                            transportASignal.complete(Unit)
                            try {
                                deferredContextA.await()
                            } catch (ex: CancellationException) {
                                jobACancelledSignal.complete(Unit)
                                throw ex
                            }
                        } else {
                            transportBSignal.complete(Unit)
                            deferredContextB.await()
                        }
                    }
                    return buildBatch3EndpointResponse(
                        request = request,
                        entityId = "ae-A",
                        entityName = "UID B Refreshed",
                        cashCode = "CSH-REF-B",
                        cashBalanceMinor = "777000"
                    )
                }
            }
            val restClient = MizanBackendRestClient(
                baseUrlProvider = { "https://api.mizan.test" },
                bearerTokenProvider = { "token-1234567890abcdef" },
                transport = transport
            )
            val vm = Batch3CloudViewModel(restClient)
            val companyA = CompanyEntity(
                id = "comp-1",
                legalNameAr = "شركة أ",
                legalNameEn = "Company A",
                taxNumber = "300000000000003",
                baseCurrencyCode = "SAR",
                cloudWorkspaceId = "ae-A",
                isDemo = false
            )

            vm.launchRefresh(companyA, "ae-A", "uid-user-A")
            transportASignal.await()

            vm.launchRefresh(companyA, "ae-A", "uid-user-B")
            jobACancelledSignal.await()
            transportBSignal.await()

            deferredContextB.complete(
                RestHttpResponse(
                    200,
                    """{"ok":true,"data":{"accounting_entity_id":"ae-A","accounting_entity_name":"UID B Refreshed","workspace_id":"ws-B","country_code":"SA","base_currency":{"code":"SAR","name":"Saudi Riyal","minor_unit_scale":2},"currencies":[],"fiscal_periods":[],"actor":{"role_code":"owner","permissions":[]}}}"""
                )
            )

            assertFalse(vm.uiState.value.isLoading)
            assertEquals("UID B Refreshed", vm.uiState.value.entityContext?.accountingEntityName)
            assertEquals("CSH-REF-B", vm.uiState.value.cashAccounts.firstOrNull()?.code)
            assertEquals("777000", vm.uiState.value.cashAccounts.firstOrNull()?.amountMinor)
            assertNull(vm.uiState.value.errorCode)
        } finally {
            Dispatchers.resetMain()
        }
    }

    @Test
    fun androidCloudTenantSwitchAndStaleResponseTest() = runBlocking {
        val transportTenantASignal = CompletableDeferred<Unit>()
        val transportTenantBSignal = CompletableDeferred<Unit>()
        val deferredTenantRespA = CompletableDeferred<RestHttpResponse>()
        val deferredTenantRespB = CompletableDeferred<RestHttpResponse>()

        val tenantTransport = object : RestHttpTransport {
            override suspend fun execute(request: RestHttpRequest): RestHttpResponse {
                val isTenantA = request.url.contains("/entities/ae-A/")
                if (request.url.endsWith("/context")) {
                    return if (isTenantA) {
                        transportTenantASignal.complete(Unit)
                        deferredTenantRespA.await()
                    } else {
                        transportTenantBSignal.complete(Unit)
                        deferredTenantRespB.await()
                    }
                }
                return if (isTenantA) {
                    buildBatch3EndpointResponse(
                        request = request,
                        entityId = "ae-A",
                        entityName = "Tenant A Stale",
                        cashCode = "CSH-TENANT-A",
                        cashBalanceMinor = "111000"
                    )
                } else {
                    buildBatch3EndpointResponse(
                        request = request,
                        entityId = "ae-B",
                        entityName = "Tenant B",
                        cashCode = "CSH-TENANT-B",
                        cashBalanceMinor = "999000"
                    )
                }
            }
        }
        val restClient = MizanBackendRestClient(
            baseUrlProvider = { "https://api.mizan.test" },
            bearerTokenProvider = { "token-1234567890abcdef" },
            transport = tenantTransport
        )
        val vm = Batch3CloudViewModel(restClient)
        val companyA = CompanyEntity(
            id = "comp-1",
            legalNameAr = "شركة أ",
            legalNameEn = "Company A",
            taxNumber = "300000000000003",
            baseCurrencyCode = "SAR",
            cloudWorkspaceId = "ae-A",
            isDemo = false
        )
        val companyB = CompanyEntity(
            id = "comp-2",
            legalNameAr = "شركة ب",
            legalNameEn = "Company B",
            taxNumber = "300000000000004",
            baseCurrencyCode = "SAR",
            cloudWorkspaceId = "ae-B",
            isDemo = false
        )

        // Start Tenant A request
        val jobTenantA = launch {
            vm.loadWorkspace(companyA, "ae-A", "uid-user")
        }
        transportTenantASignal.await() // Wait for Tenant A to arrive in transport

        // Start Tenant B request (bumps generation & updates active entity to ae-B)
        val jobTenantB = launch {
            vm.loadWorkspace(companyB, "ae-B", "uid-user")
        }
        transportTenantBSignal.await() // Wait for Tenant B to arrive in transport

        // Complete B first
        deferredTenantRespB.complete(
            RestHttpResponse(
                200,
                """{"ok":true,"data":{"accounting_entity_id":"ae-B","accounting_entity_name":"Tenant B","workspace_id":"ws-B","country_code":"SA","base_currency":{"code":"SAR","name":"Saudi Riyal","minor_unit_scale":2},"currencies":[],"fiscal_periods":[],"actor":{"role_code":"owner","permissions":[]}}}"""
            )
        )
        jobTenantB.join()

        // Verify Tenant B data is present
        assertEquals("ae-B", vm.uiState.value.activeEntityId)
        assertEquals("Tenant B", vm.uiState.value.entityContext?.accountingEntityName)
        assertEquals("CSH-TENANT-B", vm.uiState.value.cashAccounts.firstOrNull()?.code)
        assertEquals("999000", vm.uiState.value.cashAccounts.firstOrNull()?.amountMinor)
        assertNull(vm.uiState.value.errorCode)

        // Complete delayed Tenant A response after B succeeded
        deferredTenantRespA.complete(
            RestHttpResponse(
                200,
                """{"ok":true,"data":{"accounting_entity_id":"ae-A","accounting_entity_name":"Tenant A Stale","workspace_id":"ws-A","country_code":"SA","base_currency":{"code":"SAR","name":"Saudi Riyal","minor_unit_scale":2},"currencies":[],"fiscal_periods":[],"actor":{"role_code":"owner","permissions":[]}}}"""
            )
        )
        jobTenantA.join()

        // Verify Tenant B data remains unchanged (stale response A did not overwrite B)
        assertEquals("ae-B", vm.uiState.value.activeEntityId)
        assertEquals("Tenant B", vm.uiState.value.entityContext?.accountingEntityName)
        assertEquals("CSH-TENANT-B", vm.uiState.value.cashAccounts.firstOrNull()?.code)
        assertEquals("999000", vm.uiState.value.cashAccounts.firstOrNull()?.amountMinor)
        assertNull(vm.uiState.value.errorCode)
    }

    @Test
    fun roomSchemaV8_remainsBitForBitFrozen() {
        val candidates = listOf(
            File("schemas/com.example.data.local.MizanDatabase/8.json"),
            File("app/schemas/com.example.data.local.MizanDatabase/8.json")
        )
        val schemaFile = candidates.firstOrNull { it.exists() }
        assertTrue("Room v8 schema 8.json must exist", schemaFile != null)
        val digest = MessageDigest.getInstance("SHA-256").digest(schemaFile!!.readBytes())
        val hex = digest.joinToString("") { "%02x".format(it) }
        assertEquals(
            "Room v8 schema MUST remain frozen!",
            "c86a20fe1e0209d3de5582fa7a97c21136b11fbd731f81b393d4e3737f8dba2d",
            hex
        )
    }
}
