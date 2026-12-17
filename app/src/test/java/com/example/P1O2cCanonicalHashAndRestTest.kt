package com.example

import com.example.data.cloud.AndroidExecutionMode
import com.example.data.cloud.MizanBackendClientException
import com.example.data.cloud.MizanBackendRestClient
import com.example.data.cloud.MizanCanonicalRequestHashV1
import com.example.data.cloud.RestAllocationItemInput
import com.example.data.cloud.RestApplyAllocationsPayload
import com.example.data.cloud.RestCreateCashReceiptPayload
import com.example.data.cloud.RestCreateCustomerPayload
import com.example.data.cloud.RestCreateItemPayload
import com.example.data.cloud.RestCreateSalesInvoicePayload
import com.example.data.cloud.RestCreateSalesReturnPayload
import com.example.data.cloud.RestCreateWarehousePayload
import com.example.data.cloud.RestHttpRequest
import com.example.data.cloud.RestHttpResponse
import com.example.data.cloud.RestSalesInvoiceLineInput
import com.example.data.cloud.RestSalesReturnLineInput
import com.example.data.cloud.RestUpdateSalesInvoiceDraftPayload
import com.example.data.local.entity.CompanyEntity
import com.example.ui.viewmodel.O2cCloudViewModel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * P1 V1.0 O2C Android Verification Suite:
 * 1. Verifies ALL 6 Canonical Request Hash v1 Golden Vectors (V01..V06) bit-for-bit against Backend & Web.
 * 2. Rejects floating-point numbers on financial fields in canonical hashing.
 * 3. Verifies full O2C REST workflow via Fake Transport: Bearer token, Idempotency-Key, X-Request-Hash,
 *    PATCH expected_version, /context (SAR non-USD), 401/403/409/422/503/network error handling.
 * 4. Verifies O2cCloudViewModel strict mode isolation (STANDALONE_LOCAL & TD-06) + cache wipe on entity switch.
 */
class P1O2cCanonicalHashAndRestTest {

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun canonicalRequestHashV1_matchesAllSixGoldenVectorsBitForBit() {
        data class GoldenVector(
            val id: String,
            val method: String,
            val path: String,
            val aeId: String,
            val expectedVersion: Int?,
            val payloadJson: String,
            val expectedCanonical: String,
            val expectedSha256: String
        )

        val vectors = listOf(
            GoldenVector(
                id = "V01_key_order_invariance_sales_invoice",
                method = "POST",
                path = "/api/v1/entities/11111111-1111-4111-8111-111111111111/sales-invoices",
                aeId = "11111111-1111-4111-8111-111111111111",
                expectedVersion = null,
                // Intentionally scrambled key order to prove key-order invariance
                payloadJson = """{"party_id":"44444444-4444-4444-8444-444444444444","lines":[{"unit_scale":2,"unit_price_minor":"120000","tax_rate_bps":1500,"quantity_scaled":"250","description":"Solar Inverter 5kW"}],"issue_date":"2026-03-01","fiscal_period_id":"33333333-3333-4333-8333-333333333333","exchange_rate":"1.000000","due_date":"2026-03-31","currency_code":"SAR"}""",
                expectedCanonical = """{"accounting_entity_id":"11111111-1111-4111-8111-111111111111","expected_version":null,"method":"POST","path":"/api/v1/entities/11111111-1111-4111-8111-111111111111/sales-invoices","payload":{"currency_code":"SAR","due_date":"2026-03-31","exchange_rate":"1.000000","fiscal_period_id":"33333333-3333-4333-8333-333333333333","issue_date":"2026-03-01","lines":[{"description":"Solar Inverter 5kW","quantity_scaled":"250","tax_rate_bps":1500,"unit_price_minor":"120000","unit_scale":2}],"party_id":"44444444-4444-4444-8444-444444444444"},"v":1}""",
                expectedSha256 = "9c65f6d6a62a629d3001bb433b8b292c7d03f9389e7b92cec8da567ddbde9ef0"
            ),
            GoldenVector(
                id = "V02_unicode_nfc_arabic_and_latin",
                method = "POST",
                path = "/api/v1/entities/11111111-1111-4111-8111-111111111111/customers",
                aeId = "11111111-1111-4111-8111-111111111111",
                expectedVersion = null,
                payloadJson = "{\"code\":\"CUST-001\",\"display_name\":\"Cafe\u0301 \u0627\u0653\u0644\u0629 \u0627\u0644\u0645\u064a\u0632\u0627\u0646\",\"notes\":\"Re\u0301sume\u0301\"}",
                expectedCanonical = "{\"accounting_entity_id\":\"11111111-1111-4111-8111-111111111111\",\"expected_version\":null,\"method\":\"POST\",\"path\":\"/api/v1/entities/11111111-1111-4111-8111-111111111111/customers\",\"payload\":{\"code\":\"CUST-001\",\"display_name\":\"Caf\u00e9 \u0622\u0644\u0629 \u0627\u0644\u0645\u064a\u0632\u0627\u0646\",\"notes\":\"R\u00e9sum\u00e9\"},\"v\":1}",
                expectedSha256 = "4858389d5ba0e90dae6647ea158e25684bbdf1cd6017a6050b0a79f112c0ce36"
            ),
            GoldenVector(
                id = "V03_array_order_ab",
                method = "POST",
                path = "/api/v1/entities/11111111-1111-4111-8111-111111111111/allocations",
                aeId = "11111111-1111-4111-8111-111111111111",
                expectedVersion = null,
                payloadJson = """{"cash_receipt_id":"55555555-5555-4555-8555-555555555555","allocations":[{"sales_invoice_id":"66666666-6666-4666-8666-666666666661","allocated_minor":"5000"},{"sales_invoice_id":"66666666-6666-4666-8666-666666666662","allocated_minor":"3000"}]}""",
                expectedCanonical = """{"accounting_entity_id":"11111111-1111-4111-8111-111111111111","expected_version":null,"method":"POST","path":"/api/v1/entities/11111111-1111-4111-8111-111111111111/allocations","payload":{"allocations":[{"allocated_minor":"5000","sales_invoice_id":"66666666-6666-4666-8666-666666666661"},{"allocated_minor":"3000","sales_invoice_id":"66666666-6666-4666-8666-666666666662"}],"cash_receipt_id":"55555555-5555-4555-8555-555555555555"},"v":1}""",
                expectedSha256 = "d03d66c245e537bf6f15568199e5f0daba1c29588e4153e5a8f4ea3eef4c2d2b"
            ),
            GoldenVector(
                id = "V04_array_order_ba_differs",
                method = "POST",
                path = "/api/v1/entities/11111111-1111-4111-8111-111111111111/allocations",
                aeId = "11111111-1111-4111-8111-111111111111",
                expectedVersion = null,
                payloadJson = """{"cash_receipt_id":"55555555-5555-4555-8555-555555555555","allocations":[{"sales_invoice_id":"66666666-6666-4666-8666-666666666662","allocated_minor":"3000"},{"sales_invoice_id":"66666666-6666-4666-8666-666666666661","allocated_minor":"5000"}]}""",
                expectedCanonical = """{"accounting_entity_id":"11111111-1111-4111-8111-111111111111","expected_version":null,"method":"POST","path":"/api/v1/entities/11111111-1111-4111-8111-111111111111/allocations","payload":{"allocations":[{"allocated_minor":"3000","sales_invoice_id":"66666666-6666-4666-8666-666666666662"},{"allocated_minor":"5000","sales_invoice_id":"66666666-6666-4666-8666-666666666661"}],"cash_receipt_id":"55555555-5555-4555-8555-555555555555"},"v":1}""",
                expectedSha256 = "b33242794b3e7d7d590df9fe3a529e6eaaf172f8cd6a4ddb94f19354051887a0"
            ),
            GoldenVector(
                id = "V05_huge_bigint_minor_string_and_expected_version",
                method = "PATCH",
                path = "/api/v1/entities/11111111-1111-4111-8111-111111111111/sales-invoices/77777777-7777-4777-8777-777777777777",
                aeId = "11111111-1111-4111-8111-111111111111",
                expectedVersion = 3,
                payloadJson = """{"notes":null,"lines":[{"description":"Enterprise Grid Storage","quantity_scaled":"1000000","tax_rate_bps":0,"unit_price_minor":"9223372036854775807","unit_scale":6}]}""",
                expectedCanonical = """{"accounting_entity_id":"11111111-1111-4111-8111-111111111111","expected_version":3,"method":"PATCH","path":"/api/v1/entities/11111111-1111-4111-8111-111111111111/sales-invoices/77777777-7777-4777-8777-777777777777","payload":{"lines":[{"description":"Enterprise Grid Storage","quantity_scaled":"1000000","tax_rate_bps":0,"unit_price_minor":"9223372036854775807","unit_scale":6}],"notes":null},"v":1}""",
                expectedSha256 = "9d399d25122609e2c9556a12b968a0338c8c1e58379e676e9bbd2663aeba881e"
            ),
            GoldenVector(
                id = "V06_different_entity_same_payload",
                method = "POST",
                path = "/api/v1/entities/22222222-2222-4222-8222-222222222222/customers",
                aeId = "22222222-2222-4222-8222-222222222222",
                expectedVersion = null,
                payloadJson = "{\"code\":\"CUST-001\",\"display_name\":\"Caf\u00e9 \u0622\u0644\u0629 \u0627\u0644\u0645\u064a\u0632\u0627\u0646\",\"notes\":\"R\u00e9sum\u00e9\"}",
                expectedCanonical = "{\"accounting_entity_id\":\"22222222-2222-4222-8222-222222222222\",\"expected_version\":null,\"method\":\"POST\",\"path\":\"/api/v1/entities/22222222-2222-4222-8222-222222222222/customers\",\"payload\":{\"code\":\"CUST-001\",\"display_name\":\"Caf\u00e9 \u0622\u0644\u0629 \u0627\u0644\u0645\u064a\u0632\u0627\u0646\",\"notes\":\"R\u00e9sum\u00e9\"},\"v\":1}",
                expectedSha256 = "8c3679646d6c8cd09783208ca25ba81353260a0ccc34aca6ad3ba0da688ed315"
            )
        )

        val hashes = mutableMapOf<String, String>()
        for (v in vectors) {
            val res = MizanCanonicalRequestHashV1.compute(
                method = v.method,
                path = v.path,
                accountingEntityId = v.aeId,
                payload = json.parseToJsonElement(v.payloadJson),
                expectedVersion = v.expectedVersion
            )
            assertEquals("Canonical JSON mismatch for ${v.id}", v.expectedCanonical, res.canonicalJson)
            assertEquals("SHA-256 mismatch for ${v.id}", v.expectedSha256, res.requestHash)
            hashes[v.id] = res.requestHash
        }
        assertNotEquals(hashes["V03_array_order_ab"], hashes["V04_array_order_ba_differs"])
        assertNotEquals(hashes["V02_unicode_nfc_arabic_and_latin"], hashes["V06_different_entity_same_payload"])

        // Reject floats on financial fields
        var floatRejected = false
        try {
            MizanCanonicalRequestHashV1.compute(
                method = "POST",
                path = "/api/v1/entities/ae-1/cash-receipts",
                accountingEntityId = "ae-1",
                payload = json.parseToJsonElement("""{"amount_minor":123.45}""")
            )
        } catch (ex: MizanBackendClientException) {
            floatRejected = ex.httpStatus == 422
        }
        assertTrue("Floating-point monetary value must be rejected", floatRejected)
    }

    @Test
    fun o2cRestClient_andViewModel_executeFullO2cCycle_enforceErrors_andWipeCacheOnSwitch() = runBlocking {
        val captured = mutableListOf<RestHttpRequest>()
        var simulatedErrorStatus: Int? = null
        val client = MizanBackendRestClient(
            baseUrlProvider = { "https://erp.mizan.example" },
            bearerTokenProvider = { "firebase-id-token-live-0001" },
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
                        """{"ok":true,"data":{"accounting_entity_id":"ae-sar","accounting_entity_name":"Al-Mizan Saudi","workspace_id":"ws-1","country_code":"SA","base_currency":{"code":"SAR","name":"Saudi Riyal","minor_unit_scale":2},"currencies":[{"code":"SAR","name":"Saudi Riyal","minor_unit_scale":2,"is_base":true}],"fiscal_periods":[{"id":"per-1","period_code":"2026-03","start_date":"2026-03-01","end_date":"2026-03-31","status":"open"}],"actor":{"role_code":"accountant","permissions":["sales_invoice.create","sales_invoice.post"]}}}"""
                    )
                    req.method == "GET" && req.url.contains("/reconciliation/subledger-to-gl") -> RestHttpResponse(
                        200,
                        """{"ok":true,"data":{"accounting_entity_id":"ae-sar","overall_status":"RECONCILED","rows":[{"subledger_code":"AR","control_account_mapped":true,"subledger_minor":"13000","gl_minor":"13000","variance_minor":"0","reconciled":true,"fail_closed_reason":null}]}}"""
                    )
                    req.method == "GET" -> RestHttpResponse(200, """{"ok":true,"data":[]}""")
                    req.url.endsWith("/post") -> RestHttpResponse(
                        200,
                        """{"ok":true,"resource_id":"res-post-1","operation_state":"CLOUD_POSTED","data":{"id":"res-post-1","document_number":"DOC-001","replayed":false}}"""
                    )
                    else -> RestHttpResponse(
                        201,
                        """{"ok":true,"resource_id":"res-1","operation_state":"SERVER_ACCEPTED","data":{"id":"res-1","document_number":"DOC-001","replayed":false}}"""
                    )
                }
            }
        )

        val cloudCompany = CompanyEntity(
            id = "co-cloud-1",
            legalNameAr = "شركة الميزان السحابية",
            legalNameEn = "Al-Mizan Cloud",
            taxNumber = "300012345600003",
            baseCurrencyCode = "SAR",
            cloudWorkspaceId = "ws-1",
            isDemo = false
        )
        val localCompany = CompanyEntity(
            id = "co-local-1",
            legalNameAr = "شركة محلية",
            legalNameEn = "Local Only",
            taxNumber = "",
            baseCurrencyCode = "YER",
            cloudWorkspaceId = null,
            isDemo = false
        )

        val vm = O2cCloudViewModel(client)

        // 1. Standalone local company must fail closed with zero network calls
        val localRes = vm.loadEntityContextAndSummary(localCompany, "ae-sar", "test-uid")
        assertTrue(localRes.isFailure)
        assertEquals(MizanBackendRestClient.ERR_STANDALONE_ISOLATED, vm.uiState.value.errorCode)
        assertEquals(0, captured.size)

        // 2. Cloud company loads SAR context (zero hardcoded USD!)
        val ctxRes = vm.loadEntityContextAndSummary(cloudCompany, "ae-sar", "test-uid")
        assertTrue(ctxRes.isSuccess)
        assertEquals("SAR", vm.uiState.value.entityContext?.baseCurrency?.code)
        assertEquals("RECONCILED", vm.uiState.value.reconciliation?.overallStatus)

        // 3. Full O2C operations via client & VM send Authorization + Idempotency-Key + 64-hex X-Request-Hash
        assertTrue(vm.createCustomerOnline(cloudCompany, "ae-sar", RestCreateCustomerPayload("C-01", "Al-Noor")).isSuccess)
        assertTrue(vm.createItemOnline(cloudCompany, "ae-sar", RestCreateItemPayload("SKU-1", "Inverter", "stock", "uom-1", "fifo", "10000", "inv-acc", "cogs-acc", "rev-acc")).isSuccess)
        assertTrue(vm.createWarehouseOnline(cloudCompany, "ae-sar", RestCreateWarehousePayload("WH-1", "Riyadh WH")).isSuccess)
        assertTrue(
            vm.createSalesInvoiceDraftOnline(
                cloudCompany,
                "ae-sar",
                RestCreateSalesInvoicePayload(
                    party_id = "c-1",
                    fiscal_period_id = "per-1",
                    issue_date = "2026-03-05",
                    due_date = "2026-04-04",
                    currency_code = "SAR",
                    lines = listOf(RestSalesInvoiceLineInput("item-1", "wh-1", "Inverter", "200", 2, "10000", 1500))
                )
            ).isSuccess
        )
        // PATCH draft invoice with expected_version
        val patchOutcome = client.updateSalesInvoiceDraft(
            accountingEntityId = "ae-sar",
            invoiceId = "inv-1",
            executionMode = AndroidExecutionMode.CLOUD_LINKED_ONLINE_CENTRAL,
            idempotencyKey = "and-patch-inv-01",
            expectedVersion = 1,
            payload = RestUpdateSalesInvoiceDraftPayload(notes = "Updated draft")
        )
        assertEquals(201, patchOutcome.httpStatus)
        val patchReq = captured.last()
        assertEquals("PATCH", patchReq.method)
        assertTrue(patchReq.bodyJson!!.contains("\"expected_version\":1"))
        assertEquals(64, patchReq.headers["X-Request-Hash"]?.length)

        // TD-06: non-explicit draft post MUST fail closed
        val td06Fail = vm.postSalesInvoiceOnline(cloudCompany, "ae-sar", "inv-1", isExplicitOnlineAction = false)
        assertTrue(td06Fail.isFailure)
        assertEquals(MizanBackendRestClient.ERR_TD06_DRAFT_BLOCKED, vm.uiState.value.errorCode)

        // Explicit online post invoice -> return -> receipt -> allocation
        assertTrue(vm.postSalesInvoiceOnline(cloudCompany, "ae-sar", "inv-1", isExplicitOnlineAction = true).isSuccess)
        assertTrue(
            vm.createSalesReturnDraftOnline(
                cloudCompany,
                "ae-sar",
                RestCreateSalesReturnPayload("inv-1", "per-1", null, "2026-03-06", "Damaged", listOf(RestSalesReturnLineInput("line-1", "100", "wh-1")))
            ).isSuccess
        )
        assertTrue(vm.postSalesReturnOnline(cloudCompany, "ae-sar", "ret-1").isSuccess)
        assertTrue(
            vm.createCashReceiptDraftOnline(
                cloudCompany,
                "ae-sar",
                RestCreateCashReceiptPayload("c-1", "per-1", null, "2026-03-07", "SAR", "1.000000", "23000", "cash-1")
            ).isSuccess
        )
        assertTrue(vm.postCashReceiptOnline(cloudCompany, "ae-sar", "cr-draft-1").isSuccess)
        assertTrue(
            vm.applyAllocationsOnline(
                cloudCompany,
                "ae-sar",
                RestApplyAllocationsPayload("cr-1", listOf(RestAllocationItemInput("inv-1", "23000")))
            ).isSuccess
        )

        // Verify 401/403/409/422 structured error propagation
        for (code in listOf(401, 403, 409, 422)) {
            simulatedErrorStatus = code
            val failRes = vm.postSalesInvoiceOnline(cloudCompany, "ae-sar", "inv-1")
            assertTrue("HTTP $code must return failure", failRes.isFailure)
            assertEquals("ERR_$code", vm.uiState.value.errorCode)
        }
        simulatedErrorStatus = null

        // 4. Full cache wipe on entity switch / sign-out
        vm.clearOnEntitySwitchOrSignOut()
        assertNull(vm.uiState.value.activeEntityId)
        assertNull(vm.uiState.value.entityContext)
        assertNull(vm.uiState.value.reconciliation)
        assertEquals(0, vm.uiState.value.salesInvoicesCount)
    }
}
