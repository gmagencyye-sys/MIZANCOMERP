package com.example.data.cloud

import com.example.data.local.entity.CompanyEntity
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.text.Normalizer
import java.util.UUID

/**
 * ADR-023 / CON-10 / CON-11 / TD-06 — Unified Android REST Client for MIZAN Node.js + PostgreSQL Backend
 *
 * Security & Architectural Invariants:
 * 1. ZERO Firestore financial writes (CON-10). All cloud-linked financial operations route ONLY through `/api/v1`.
 * 2. Strict Mode Separation (CON-11):
 *    - `STANDALONE_LOCAL` (`company.cloudWorkspaceId.isNullOrBlank()`, `LOCAL_COMMITTED`) NEVER calls cloud APIs.
 *    - `CLOUD_LINKED_LOCAL_DRAFT` NEVER auto-posts (`TD-06 = OPEN / UNDECIDED`).
 *    - Only explicit `CLOUD_LINKED_ONLINE_CENTRAL` commands post to PostgreSQL and receive `CLOUD_POSTED`.
 * 3. Every request carries a verified non-anonymous Firebase Auth ID Token (`Authorization: Bearer <idToken>`)
 *    obtained dynamically from FirebaseAuth (NEVER stored in SharedPreferences/DataStore/Room/logs).
 * 4. Every mutating financial command carries `Idempotency-Key` + Canonical Request Hash v1 (`X-Request-Hash`)
 *    matching Backend & Web bit-for-bit across all 6 Golden Vectors.
 * 5. Fails closed when `baseUrl` is blank/unconfigured (CON-06 — zero fabricated production endpoints).
 * 6. Pure BigInt minor units serialized strictly as decimal integer strings (ZERO Float/Double).
 */

enum class AndroidExecutionMode(val wireValue: String) {
    STANDALONE_LOCAL("STANDALONE_LOCAL"),
    CLOUD_LINKED_LOCAL_DRAFT("CLOUD_LINKED_LOCAL_DRAFT"),
    CLOUD_LINKED_ONLINE_CENTRAL("CLOUD_LINKED_ONLINE_CENTRAL")
}

data class RestHttpRequest(
    val method: String,
    val url: String,
    val headers: Map<String, String>,
    val bodyJson: String? = null
)

data class RestHttpResponse(
    val statusCode: Int,
    val body: String
)

fun interface RestHttpTransport {
    suspend fun execute(request: RestHttpRequest): RestHttpResponse
}

class MizanBackendClientException(
    val code: String,
    val httpStatus: Int,
    override val message: String
) : RuntimeException("$code ($httpStatus): $message")

data class CanonicalHashResult(
    val canonicalJson: String,
    val requestHash: String,
    val version: Int = 1
)

/**
 * Shared Canonical Request Hash v1 algorithm (identical across Backend, Web, Android).
 */
object MizanCanonicalRequestHashV1 {
    const val VERSION = 1

    private val FINANCIAL_STRING_KEYS = setOf(
        "amount_minor",
        "unit_price_minor",
        "unit_cost_minor",
        "allocated_minor",
        "quantity_scaled",
        "credit_limit_minor",
        "default_unit_price_minor",
        "exchange_rate",
        "received_qty_scaled",
        "accepted_qty_scaled",
        "rejected_qty_scaled",
        "quarantine_qty_scaled",
        "requested_qty_scaled",
        "dispatched_qty_scaled",
        "counted_qty_scaled",
        "quantity_delta_scaled",
        "tax_minor",
        "tax_tolerance_minor",
        "require_maker_checker_above_minor",
        "opening_balance_minor",
        "from_amount_minor",
        "to_amount_minor",
        "from_exchange_rate",
        "to_exchange_rate",
        "running_balance_minor",
        "opening_statement_balance_minor",
        "closing_statement_balance_minor",
        "matched_amount_minor",
        "acquisition_cost_minor",
        "salvage_value_minor",
        "cost_minor",
        "impairment_minor",
        "proceeds_minor",
        "proposed_rate"
    )

    fun sha256Hex(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun nfc(value: String): String = Normalizer.normalize(value, Normalizer.Form.NFC)

    private fun escapeJsonString(raw: String): String {
        val normalized = nfc(raw)
        val sb = StringBuilder(normalized.length + 2)
        sb.append('"')
        for (i in 0 until normalized.length) {
            when (val ch = normalized[i]) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> {
                    if (ch.code < 0x20) {
                        sb.append("\\u%04x".format(ch.code))
                    } else {
                        sb.append(ch)
                    }
                }
            }
        }
        sb.append('"')
        return sb.toString()
    }

    private fun serializeElement(element: JsonElement, keyContext: String? = null): String {
        return when (element) {
            is JsonNull -> "null"
            is JsonPrimitive -> {
                if (element.isString) {
                    escapeJsonString(element.content)
                } else {
                    val raw = element.content
                    if (raw == "true" || raw == "false") {
                        raw
                    } else {
                        if (keyContext != null && keyContext in FINANCIAL_STRING_KEYS) {
                            throw MizanBackendClientException(
                                code = "FLOAT_OR_NUMBER_FORBIDDEN_FOR_MONEY",
                                httpStatus = 422,
                                message = "Financial field '$keyContext' must be serialized as a canonical string, never a JSON number."
                            )
                        }
                        val parsedDouble = raw.toDoubleOrNull()
                            ?: throw MizanBackendClientException("INVALID_CANONICAL_NUMBER", 422, "Invalid JSON number: $raw")
                        if (!parsedDouble.isFinite()) {
                            throw MizanBackendClientException("NON_FINITE_NUMBER", 422, "Non-finite numbers are forbidden.")
                        }
                        if (raw.contains('.') || raw.contains('e', ignoreCase = true)) {
                            throw MizanBackendClientException(
                                code = "FLOAT_FORBIDDEN_IN_CANONICAL_HASH",
                                httpStatus = 422,
                                message = "Floating-point JSON number '$raw' is forbidden in canonical request hashing."
                            )
                        }
                        val longVal = raw.toLongOrNull()
                            ?: throw MizanBackendClientException("INVALID_INTEGER", 422, "Integer out of range: $raw")
                        if (longVal == 0L) "0" else longVal.toString()
                    }
                }
            }
            is JsonArray -> {
                element.joinToString(prefix = "[", postfix = "]", separator = ",") { item ->
                    serializeElement(item, null)
                }
            }
            is JsonObject -> {
                val normalizedEntries = element.entries
                    .map { (k, v) -> nfc(k) to v }
                    .sortedWith { a, b -> a.first.compareTo(b.first) }
                normalizedEntries.joinToString(prefix = "{", postfix = "}", separator = ",") { (k, v) ->
                    "${escapeJsonString(k)}:${serializeElement(v, k)}"
                }
            }
        }
    }

    fun compute(
        method: String,
        path: String,
        accountingEntityId: String,
        payload: JsonElement,
        expectedVersion: Int? = null
    ): CanonicalHashResult {
        val normMethod = nfc(method.trim().uppercase())
        val normPath = nfc(path.trim())
        val normAeId = nfc(accountingEntityId.trim())
        val versionToken = expectedVersion?.toString() ?: "null"
        val payloadCanonical = serializeElement(payload, null)
        // Keys strictly in UTF-16 ascending order:
        // accounting_entity_id, expected_version, method, path, payload, v
        val canonicalJson =
            """{"accounting_entity_id":${escapeJsonString(normAeId)},"expected_version":$versionToken,"method":${escapeJsonString(normMethod)},"path":${escapeJsonString(normPath)},"payload":$payloadCanonical,"v":$VERSION}"""
        return CanonicalHashResult(
            canonicalJson = canonicalJson,
            requestHash = sha256Hex(canonicalJson),
            version = VERSION
        )
    }
}

/**
 * Dynamic Firebase Auth ID Token provider for Android runtime.
 * Never persists tokens; rejects anonymous/signed-out sessions fail-closed.
 */
object FirebaseRuntimeBearerTokenProvider {
    suspend fun getIdToken(forceRefresh: Boolean = false): String? {
        val user = runCatching { FirebaseAuth.getInstance().currentUser }.getOrNull() ?: return null
        if (user.isAnonymous) return null
        return runCatching { user.getIdToken(forceRefresh).await().token }.getOrNull()
    }
}

// --- Command & Entity DTOs ---

@Serializable
data class RestJournalPostingLine(
    val account_id: String,
    val currency_code: String,
    val amount_minor: String,
    val exchange_rate: String = "1.000000",
    val memo: String = ""
)

@Serializable
data class RestPostJournalPayload(
    val fiscal_period_id: String,
    val entry_date: String,
    val description: String,
    val site_id: String? = null,
    val lines: List<RestJournalPostingLine>
)

/**
 * Pure Financial Debit Note Payload (V1.0 M17) — STRICTLY NO item_id or stock fields.
 */
@Serializable
data class RestPostDebitNotePayload(
    val party_link_id: String,
    val supplier_invoice_id: String? = null,
    val fiscal_period_id: String,
    val site_id: String? = null,
    val issue_date: String,
    val currency_code: String,
    val exchange_rate: String = "1.000000",
    val amount_minor: String,
    val ap_account_id: String,
    val offset_account_id: String,
    val reason: String
)

// --- P1 V1.0 O2C Payloads ---

@Serializable
data class RestCreateCustomerPayload(
    val code: String,
    val display_name: String,
    val party_role: String = "customer",
    val tax_number: String? = null,
    val phone: String? = null,
    val email: String? = null,
    val credit_limit_minor: String = "0",
    val payment_terms_days: Int = 0,
    val ar_account_id: String? = null,
    val notes: String? = null
)

@Serializable
data class RestUpdateCustomerPayload(
    val code: String? = null,
    val display_name: String? = null,
    val tax_number: String? = null,
    val phone: String? = null,
    val email: String? = null,
    val credit_limit_minor: String? = null,
    val payment_terms_days: Int? = null,
    val ar_account_id: String? = null,
    val notes: String? = null
)

@Serializable
data class RestCreateUomPayload(
    val code: String,
    val name: String,
    val unit_scale: Int = 2
)

@Serializable
data class RestCreateItemPayload(
    val sku: String,
    val name: String,
    val item_type: String = "stock",
    val uom_id: String,
    val valuation_method: String = "fifo",
    val default_unit_price_minor: String = "0",
    val inventory_account_id: String? = null,
    val cogs_account_id: String? = null,
    val revenue_account_id: String
)

@Serializable
data class RestCreateWarehousePayload(
    val code: String,
    val name: String,
    val site_id: String? = null,
    val status: String = "active",
    val allow_negative_stock: Boolean = false
)

@Serializable
data class RestSalesInvoiceLineInput(
    val item_id: String? = null,
    val warehouse_id: String? = null,
    val description: String,
    val quantity_scaled: String,
    val unit_scale: Int = 2,
    val unit_price_minor: String,
    val tax_rate_bps: Int = 0
)

@Serializable
data class RestCreateSalesInvoicePayload(
    val party_id: String,
    val fiscal_period_id: String,
    val site_id: String? = null,
    val issue_date: String,
    val due_date: String,
    val currency_code: String,
    val exchange_rate: String = "1.000000",
    val notes: String? = null,
    val lines: List<RestSalesInvoiceLineInput>
)

@Serializable
data class RestUpdateSalesInvoiceDraftPayload(
    val party_id: String? = null,
    val fiscal_period_id: String? = null,
    val issue_date: String? = null,
    val due_date: String? = null,
    val currency_code: String? = null,
    val exchange_rate: String? = null,
    val notes: String? = null,
    val lines: List<RestSalesInvoiceLineInput>? = null
)

@Serializable
data class RestConfirmActionPayload(
    val confirm_post: Boolean = true
)

@Serializable
data class RestValidateInvoicePayload(
    val confirm_validate: Boolean = true
)

@Serializable
data class RestSalesReturnLineInput(
    val sales_invoice_line_id: String,
    val quantity_scaled: String,
    val warehouse_id: String? = null
)

@Serializable
data class RestCreateSalesReturnPayload(
    val sales_invoice_id: String,
    val fiscal_period_id: String,
    val site_id: String? = null,
    val return_date: String,
    val reason: String,
    val lines: List<RestSalesReturnLineInput>
)

@Serializable
data class RestCreateCashReceiptPayload(
    val party_id: String,
    val fiscal_period_id: String,
    val site_id: String? = null,
    val receipt_date: String,
    val currency_code: String,
    val exchange_rate: String = "1.000000",
    val amount_minor: String,
    val cash_account_id: String? = null,
    val bank_account_id: String? = null,
    val reference: String? = null,
    val notes: String? = null
)

@Serializable
data class RestAllocationItemInput(
    val sales_invoice_id: String,
    val allocated_minor: String
)

@Serializable
data class RestApplyAllocationsPayload(
    val cash_receipt_id: String,
    val allocations: List<RestAllocationItemInput>
)

@Serializable
data class RestCommandEnvelope<T>(
    val command_id: String,
    val execution_mode: String,
    val schema_version: Int = 1,
    val expected_version: Int? = null,
    val payload: T
)

data class RestCommandOutcome(
    val httpStatus: Int,
    val resourceId: String,
    val documentNumber: String,
    val operationState: String,
    val replayed: Boolean,
    val rawBody: String
)

data class RestCurrencyInfo(
    val code: String,
    val name: String,
    val minorUnitScale: Int,
    val isBase: Boolean
)

data class RestFiscalPeriodInfo(
    val id: String,
    val periodCode: String,
    val startDate: String,
    val endDate: String,
    val status: String
)

data class RestEntityContext(
    val accountingEntityId: String,
    val accountingEntityName: String,
    val workspaceId: String,
    val countryCode: String?,
    val baseCurrency: RestCurrencyInfo?,
    val currencies: List<RestCurrencyInfo>,
    val fiscalPeriods: List<RestFiscalPeriodInfo>,
    val actorRoleCode: String,
    val actorPermissions: Set<String>
)

data class RestReconciliationRow(
    val subledgerCode: String,
    val controlAccountMapped: Boolean,
    val subledgerMinor: String,
    val glMinor: String,
    val varianceMinor: String,
    val reconciled: Boolean,
    val failClosedReason: String?
)

data class RestSubledgerReconciliationReport(
    val accountingEntityId: String,
    val overallStatus: String,
    val rows: List<RestReconciliationRow>
)

object DefaultUrlConnectionTransport : RestHttpTransport {
    override suspend fun execute(request: RestHttpRequest): RestHttpResponse = withContext(Dispatchers.IO) {
        val conn = try {
            (URL(request.url).openConnection() as HttpURLConnection).apply {
                if (request.method == "PATCH") {
                    try {
                        requestMethod = "PATCH"
                    } catch (_: Exception) {
                        requestMethod = "POST"
                        setRequestProperty("X-HTTP-Method-Override", "PATCH")
                    }
                } else {
                    requestMethod = request.method
                }
                connectTimeout = 15_000
                readTimeout = 20_000
                useCaches = false
                doInput = true
                request.headers.forEach { (k, v) -> setRequestProperty(k, v) }
                if (request.bodyJson != null) {
                    doOutput = true
                }
            }
        } catch (ioe: IOException) {
            throw MizanBackendClientException("NETWORK_ERROR", 0, ioe.message ?: "Network connection failed.")
        }
        try {
            if (request.bodyJson != null) {
                conn.outputStream.use { os ->
                    os.write(request.bodyJson.toByteArray(Charsets.UTF_8))
                    os.flush()
                }
            }
            val code = conn.responseCode
            val stream = if (code in 200..399) conn.inputStream else conn.errorStream
            val body = stream?.use { input ->
                BufferedReader(InputStreamReader(input, Charsets.UTF_8)).readText()
            }.orEmpty()
            RestHttpResponse(statusCode = code, body = body)
        } catch (ioe: IOException) {
            throw MizanBackendClientException("NETWORK_ERROR", 0, ioe.message ?: "Network I/O error.")
        } finally {
            conn.disconnect()
        }
    }
}

class MizanBackendRestClient(
    private val baseUrlProvider: () -> String,
    private val bearerTokenProvider: suspend () -> String?,
    private val transport: RestHttpTransport = DefaultUrlConnectionTransport
) {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = false
    }

    companion object {
        const val ERR_BACKEND_NOT_CONFIGURED = "BACKEND_BASE_URL_NOT_CONFIGURED"
        const val ERR_UNAUTHENTICATED = "FIREBASE_ID_TOKEN_REQUIRED"
        const val ERR_STANDALONE_ISOLATED = "STANDALONE_LOCAL_LEDGER_ISOLATED"
        const val ERR_TD06_DRAFT_BLOCKED = "TD06_OFFLINE_DRAFT_AUTO_POST_BLOCKED"

        fun sha256Hex(input: String): String = MizanCanonicalRequestHashV1.sha256Hex(input)

        fun resolveExecutionModeForCompany(company: CompanyEntity, isExplicitOnlineAction: Boolean): AndroidExecutionMode {
            if (company.isDemo || company.cloudWorkspaceId.isNullOrBlank()) {
                return AndroidExecutionMode.STANDALONE_LOCAL
            }
            return if (isExplicitOnlineAction) {
                AndroidExecutionMode.CLOUD_LINKED_ONLINE_CENTRAL
            } else {
                AndroidExecutionMode.CLOUD_LINKED_LOCAL_DRAFT
            }
        }
    }

    private fun requireConfiguredBaseUrl(): String {
        val raw = baseUrlProvider().trim().trimEnd('/')
        if (raw.isBlank() || (!raw.startsWith("https://") && !raw.startsWith("http://localhost") && !raw.startsWith("http://10.0.2.2") && !raw.startsWith("http://127.0.0.1"))) {
            throw MizanBackendClientException(
                code = ERR_BACKEND_NOT_CONFIGURED,
                httpStatus = 503,
                message = "Unified MIZAN Backend REST URL is not configured or not HTTPS (CON-06 fail-closed)."
            )
        }
        return raw
    }

    private suspend fun requireBearerToken(): String {
        val tok = bearerTokenProvider()?.trim().orEmpty()
        if (tok.length < 16) {
            throw MizanBackendClientException(
                code = ERR_UNAUTHENTICATED,
                httpStatus = 401,
                message = "A valid non-anonymous Firebase Auth ID token is required."
            )
        }
        return tok
    }

    private fun assertOnlineCloudExecution(mode: AndroidExecutionMode) {
        when (mode) {
            AndroidExecutionMode.STANDALONE_LOCAL -> throw MizanBackendClientException(
                code = ERR_STANDALONE_ISOLATED,
                httpStatus = 409,
                message = "Standalone Local Mode (LOCAL_COMMITTED) is isolated from Cloud PostgreSQL (CON-11)."
            )
            AndroidExecutionMode.CLOUD_LINKED_LOCAL_DRAFT -> throw MizanBackendClientException(
                code = ERR_TD06_DRAFT_BLOCKED,
                httpStatus = 409,
                message = "Offline local drafts cannot auto-post to Cloud PostgreSQL while TD-06 remains OPEN / UNDECIDED."
            )
            AndroidExecutionMode.CLOUD_LINKED_ONLINE_CENTRAL -> Unit
        }
    }

    private suspend inline fun <reified T> executeSignedCommand(
        method: String,
        accountingEntityId: String,
        path: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: T,
        commandId: String = UUID.randomUUID().toString(),
        expectedVersion: Int? = null
    ): RestCommandOutcome {
        assertOnlineCloudExecution(executionMode)
        val cleanKey = idempotencyKey.trim()
        require(cleanKey.length >= 8) { "Idempotency-Key must be at least 8 characters." }

        val base = requireConfiguredBaseUrl()
        val token = requireBearerToken()
        val envelope = RestCommandEnvelope(
            command_id = commandId,
            execution_mode = executionMode.wireValue,
            schema_version = 1,
            expected_version = expectedVersion,
            payload = payload
        )
        val bodyJson = json.encodeToString(envelope)
        val payloadElement = json.parseToJsonElement(bodyJson).jsonObject["payload"] ?: JsonNull
        val hashResult = MizanCanonicalRequestHashV1.compute(
            method = method,
            path = path,
            accountingEntityId = accountingEntityId,
            payload = payloadElement,
            expectedVersion = expectedVersion
        )

        val response = transport.execute(
            RestHttpRequest(
                method = method,
                url = "$base$path",
                headers = mapOf(
                    "Authorization" to "Bearer $token",
                    "Content-Type" to "application/json",
                    "Idempotency-Key" to cleanKey,
                    "X-Request-Hash" to hashResult.requestHash
                ),
                bodyJson = bodyJson
            )
        )
        return parseCommandOutcome(response)
    }

    private suspend fun executeGet(path: String): JsonObject {
        val base = requireConfiguredBaseUrl()
        val token = requireBearerToken()
        val response = transport.execute(
            RestHttpRequest(
                method = "GET",
                url = "$base$path",
                headers = mapOf("Authorization" to "Bearer $token")
            )
        )
        if (response.statusCode !in 200..299) {
            throw parseApiError(response)
        }
        return json.parseToJsonElement(response.body).jsonObject
    }

    // --- Authoritative Entity Context (Zero hardcoded USD!) ---

    suspend fun getEntityContext(accountingEntityId: String): RestEntityContext {
        val root = executeGet("/api/v1/entities/$accountingEntityId/context")
        val data = root["data"]?.jsonObject
            ?: throw MizanBackendClientException("INVALID_RESPONSE", 500, "Missing data object in /context response.")
        val baseCurrObj = data["base_currency"]?.takeIf { it !is JsonNull }?.jsonObject
        val baseCurrency = baseCurrObj?.let {
            RestCurrencyInfo(
                code = it["code"]?.jsonPrimitive?.content.orEmpty(),
                name = it["name"]?.jsonPrimitive?.content.orEmpty(),
                minorUnitScale = it["minor_unit_scale"]?.jsonPrimitive?.intOrNull ?: 2,
                isBase = true
            )
        }
        val currencies = data["currencies"]?.jsonArray?.map { el ->
            val obj = el.jsonObject
            RestCurrencyInfo(
                code = obj["code"]?.jsonPrimitive?.content.orEmpty(),
                name = obj["name"]?.jsonPrimitive?.content.orEmpty(),
                minorUnitScale = obj["minor_unit_scale"]?.jsonPrimitive?.intOrNull ?: 2,
                isBase = obj["is_base"]?.jsonPrimitive?.booleanOrNull ?: false
            )
        }.orEmpty()
        val periods = data["fiscal_periods"]?.jsonArray?.map { el ->
            val obj = el.jsonObject
            RestFiscalPeriodInfo(
                id = obj["id"]?.jsonPrimitive?.content.orEmpty(),
                periodCode = obj["period_code"]?.jsonPrimitive?.content.orEmpty(),
                startDate = obj["start_date"]?.jsonPrimitive?.content.orEmpty(),
                endDate = obj["end_date"]?.jsonPrimitive?.content.orEmpty(),
                status = obj["status"]?.jsonPrimitive?.content.orEmpty()
            )
        }.orEmpty()
        val actorObj = data["actor"]?.jsonObject
        val perms = actorObj?.get("permissions")?.jsonArray
            ?.mapNotNull { it.jsonPrimitive.content }
            ?.toSet()
            .orEmpty()

        return RestEntityContext(
            accountingEntityId = data["accounting_entity_id"]?.jsonPrimitive?.content ?: accountingEntityId,
            accountingEntityName = data["accounting_entity_name"]?.jsonPrimitive?.content.orEmpty(),
            workspaceId = data["workspace_id"]?.jsonPrimitive?.content.orEmpty(),
            countryCode = data["country_code"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.content,
            baseCurrency = baseCurrency,
            currencies = currencies,
            fiscalPeriods = periods,
            actorRoleCode = actorObj?.get("role_code")?.jsonPrimitive?.content.orEmpty(),
            actorPermissions = perms
        )
    }

    // --- Core GL & Debit Note ---

    suspend fun postJournalEntry(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestPostJournalPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/journal-entries",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun postDebitNote(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestPostDebitNotePayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/debit-notes",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    // --- P1 V1.0 O2C Operations ---

    suspend fun listCustomers(accountingEntityId: String, includeInactive: Boolean = false): JsonArray {
        val q = if (includeInactive) "?include_inactive=true" else ""
        return executeGet("/api/v1/entities/$accountingEntityId/customers$q")["data"]?.jsonArray ?: JsonArray(emptyList())
    }

    suspend fun createCustomer(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateCustomerPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/customers",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun updateCustomer(
        accountingEntityId: String,
        customerId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        expectedVersion: Int,
        payload: RestUpdateCustomerPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "PATCH",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/customers/$customerId",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun createUom(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateUomPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/uoms",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listItems(accountingEntityId: String, includeInactive: Boolean = false): JsonArray {
        val q = if (includeInactive) "?include_inactive=true" else ""
        return executeGet("/api/v1/entities/$accountingEntityId/items$q")["data"]?.jsonArray ?: JsonArray(emptyList())
    }

    suspend fun createItem(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateItemPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/items",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listWarehouses(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/warehouses")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun createWarehouse(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateWarehousePayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/warehouses",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listSalesInvoices(accountingEntityId: String, status: String? = null): JsonArray {
        val q = if (!status.isNullOrBlank()) "?status=${status.trim()}" else ""
        return executeGet("/api/v1/entities/$accountingEntityId/sales-invoices$q")["data"]?.jsonArray ?: JsonArray(emptyList())
    }

    suspend fun getSalesInvoice(accountingEntityId: String, invoiceId: String): JsonObject =
        executeGet("/api/v1/entities/$accountingEntityId/sales-invoices/$invoiceId")["data"]?.jsonObject ?: JsonObject(emptyMap())

    suspend fun createSalesInvoiceDraft(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateSalesInvoicePayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/sales-invoices",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun updateSalesInvoiceDraft(
        accountingEntityId: String,
        invoiceId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        expectedVersion: Int,
        payload: RestUpdateSalesInvoiceDraftPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "PATCH",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/sales-invoices/$invoiceId",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun validateSalesInvoice(
        accountingEntityId: String,
        invoiceId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/sales-invoices/$invoiceId/validate",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = RestValidateInvoicePayload(confirm_validate = true),
        commandId = commandId
    )

    suspend fun postSalesInvoice(
        accountingEntityId: String,
        invoiceId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/sales-invoices/$invoiceId/post",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = RestConfirmActionPayload(confirm_post = true),
        commandId = commandId
    )

    suspend fun listSalesReturns(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/sales-returns")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun createSalesReturnDraft(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateSalesReturnPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/sales-returns",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun postSalesReturn(
        accountingEntityId: String,
        returnId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/sales-returns/$returnId/post",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = RestConfirmActionPayload(confirm_post = true),
        commandId = commandId
    )

    suspend fun listCashReceipts(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/cash-receipts")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun createCashReceiptDraft(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateCashReceiptPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/cash-receipts",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun postCashReceipt(
        accountingEntityId: String,
        draftId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/cash-receipts/$draftId/post",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = RestConfirmActionPayload(confirm_post = true),
        commandId = commandId
    )

    suspend fun listAllocations(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/allocations")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun applyAllocations(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestApplyAllocationsPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/allocations",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    // --- Batch 2 V1.0 P2P & Inventory Operations (Online PostgreSQL Only; O2C & /debit-notes untouched) ---

    suspend fun listSuppliers(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/suppliers")["data"]
            ?.jsonObject?.get("suppliers")?.jsonArray ?: JsonArray(emptyList())

    suspend fun createSupplier(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateSupplierPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/suppliers",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun updateSupplier(
        accountingEntityId: String,
        supplierId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        expectedVersion: Int,
        payload: RestUpdateSupplierPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "PATCH",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/suppliers/$supplierId",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun transitionSupplierLifecycle(
        accountingEntityId: String,
        supplierId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestSupplierLifecyclePayload,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/suppliers/$supplierId/lifecycle",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun requestSupplierBankChange(
        accountingEntityId: String,
        supplierId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestSupplierBankChangeRequestPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/suppliers/$supplierId/remittance-change-requests",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun approveSupplierBankChange(
        accountingEntityId: String,
        requestId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestSupplierBankChangeDecisionPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/suppliers/remittance-change-requests/$requestId/review",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun getSupplierStatement(accountingEntityId: String, supplierId: String): JsonObject =
        executeGet("/api/v1/entities/$accountingEntityId/suppliers/$supplierId/statement")["data"]
            ?.jsonObject ?: JsonObject(emptyMap())

    suspend fun getMatchingTolerances(accountingEntityId: String): JsonObject =
        executeGet("/api/v1/entities/$accountingEntityId/matching-tolerances")["data"]
            ?.jsonObject ?: JsonObject(emptyMap())

    suspend fun upsertMatchingTolerances(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestMatchingTolerancesPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "PUT",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/matching-tolerances",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listGoodsReceipts(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/goods-receipts")["data"]
            ?.jsonObject?.get("goods_receipts")?.jsonArray ?: JsonArray(emptyList())

    suspend fun createGoodsReceipt(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateGoodsReceiptPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/goods-receipts",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun inspectGoodsReceipt(
        accountingEntityId: String,
        grId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestInspectGoodsReceiptPayload,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/goods-receipts/$grId/inspect",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun decideGoodsReceiptQuarantine(
        accountingEntityId: String,
        grId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestQuarantineDecisionPayload,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/goods-receipts/$grId/decide",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun postGoodsReceipt(
        accountingEntityId: String,
        grId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        notes: String? = null,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/goods-receipts/$grId/post",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = RestPostGoodsReceiptPayload(notes = notes),
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun reverseGoodsReceipt(
        accountingEntityId: String,
        grId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestReverseGoodsReceiptPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/goods-receipts/$grId/reverse",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listSupplierInvoices(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/supplier-invoices")["data"]
            ?.jsonObject?.get("supplier_invoices")?.jsonArray ?: JsonArray(emptyList())

    suspend fun createSupplierInvoice(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateSupplierInvoicePayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/supplier-invoices",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun matchSupplierInvoice(
        accountingEntityId: String,
        invoiceId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        notes: String? = null,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/supplier-invoices/$invoiceId/match",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = RestMatchSupplierInvoicePayload(notes = notes),
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun approveSupplierInvoiceOverride(
        accountingEntityId: String,
        invoiceId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestApproveOverridePayload,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/supplier-invoices/$invoiceId/approve",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun postSupplierInvoice(
        accountingEntityId: String,
        invoiceId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        notes: String? = null,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/supplier-invoices/$invoiceId/post",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = RestPostSupplierInvoicePayload(notes = notes),
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun disputeOrVoidSupplierInvoice(
        accountingEntityId: String,
        invoiceId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestDisputeOrVoidSupplierInvoicePayload,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/supplier-invoices/$invoiceId/status-action",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun listPurchaseReturns(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/purchase-returns")["data"]
            ?.jsonObject?.get("purchase_returns")?.jsonArray ?: JsonArray(emptyList())

    suspend fun createPurchaseReturn(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreatePurchaseReturnPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/purchase-returns",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun transitionPurchaseReturn(
        accountingEntityId: String,
        returnId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestTransitionPurchaseReturnPayload,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/purchase-returns/$returnId/transition",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun postPurchaseReturn(
        accountingEntityId: String,
        returnId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestPostPurchaseReturnPayload = RestPostPurchaseReturnPayload(),
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/purchase-returns/$returnId/post",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun listSupplierDebitNotes(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/supplier-debit-notes")["data"]
            ?.jsonObject?.get("supplier_debit_notes")?.jsonArray ?: JsonArray(emptyList())

    suspend fun createSupplierDebitNote(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateSupplierDebitNotePayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/supplier-debit-notes",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listSupplierPayments(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/payments")["data"]
            ?.jsonObject?.get("payments")?.jsonArray ?: JsonArray(emptyList())

    suspend fun createSupplierPayment(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateSupplierPaymentPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/payments",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun approveSupplierPayment(
        accountingEntityId: String,
        paymentId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestApprovePaymentPayload,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/payments/$paymentId/approve",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun postSupplierPayment(
        accountingEntityId: String,
        paymentId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestPostSupplierPaymentPayload = RestPostSupplierPaymentPayload(),
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/payments/$paymentId/post",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun getPayablesAging(accountingEntityId: String): JsonObject =
        executeGet("/api/v1/entities/$accountingEntityId/payables")["data"]
            ?.jsonObject ?: JsonObject(emptyMap())

    suspend fun listPayableAllocations(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/payable-allocations")["data"]
            ?.jsonObject?.get("payable_allocations")?.jsonArray ?: JsonArray(emptyList())

    suspend fun previewPayableAllocations(
        accountingEntityId: String,
        payload: RestPreviewPayableAllocationPayload
    ): JsonObject {
        val base = requireConfiguredBaseUrl()
        val token = requireBearerToken()
        val response = transport.execute(
            RestHttpRequest(
                method = "POST",
                url = "$base/api/v1/entities/$accountingEntityId/payable-allocations/preview",
                headers = mapOf(
                    "Authorization" to "Bearer $token",
                    "Content-Type" to "application/json"
                ),
                bodyJson = json.encodeToString(payload)
            )
        )
        if (response.statusCode !in 200..299) {
            throw parseApiError(response)
        }
        return json.parseToJsonElement(response.body).jsonObject["data"]?.jsonObject ?: JsonObject(emptyMap())
    }

    suspend fun applyPayableAllocations(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestApplyPayableAllocationsPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/payable-allocations",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listStockTransfers(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/transfers")["data"]
            ?.jsonObject?.get("transfers")?.jsonArray ?: JsonArray(emptyList())

    suspend fun createStockTransfer(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateStockTransferPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/transfers",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun approveStockTransfer(
        accountingEntityId: String,
        transferId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestApproveStockTransferPayload = RestApproveStockTransferPayload(),
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/transfers/$transferId/approve",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun dispatchStockTransfer(
        accountingEntityId: String,
        transferId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestDispatchStockTransferPayload = RestDispatchStockTransferPayload(),
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/transfers/$transferId/dispatch",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun receiveStockTransfer(
        accountingEntityId: String,
        transferId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestReceiveStockTransferPayload,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/transfers/$transferId/receive",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun cancelStockTransfer(
        accountingEntityId: String,
        transferId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        reason: String,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/transfers/$transferId/cancel",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = RestCancelStockTransferPayload(reason = reason),
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun listStockCounts(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/counts")["data"]
            ?.jsonObject?.get("counts")?.jsonArray ?: JsonArray(emptyList())

    suspend fun createStockCount(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateStockCountPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/counts",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun recordStockCountLines(
        accountingEntityId: String,
        countId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestRecordStockCountLinesPayload,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/counts/$countId/lines",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun reviewOrApproveStockCount(
        accountingEntityId: String,
        countId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestReviewStockCountPayload,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/counts/$countId/review",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun postStockCount(
        accountingEntityId: String,
        countId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        reason: String,
        expectedVersion: Int? = null,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/counts/$countId/post",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = RestPostStockCountPayload(reason = reason),
        commandId = commandId,
        expectedVersion = expectedVersion
    )

    suspend fun createStockAdjustment(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateStockAdjustmentPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/adjustments",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun getStockCard(accountingEntityId: String): JsonObject =
        executeGet("/api/v1/entities/$accountingEntityId/stock")["data"]
            ?.jsonObject ?: JsonObject(emptyMap())

    suspend fun getInventoryValuation(accountingEntityId: String): JsonObject =
        executeGet("/api/v1/entities/$accountingEntityId/valuation")["data"]
            ?.jsonObject ?: JsonObject(emptyMap())

    suspend fun getSubledgerReconciliation(
        accountingEntityId: String,
        strict: Boolean = false
    ): RestSubledgerReconciliationReport {
        val query = if (strict) "?strict=true" else ""
        val root = executeGet("/api/v1/entities/$accountingEntityId/reconciliation/subledger-to-gl$query")
        val data = root["data"]?.jsonObject ?: throw MizanBackendClientException("INVALID_RESPONSE", 500, "Missing data object.")
        val rows = data["rows"]?.jsonArray?.map { el ->
            val obj = el.jsonObject
            RestReconciliationRow(
                subledgerCode = obj["subledger_code"]?.jsonPrimitive?.content.orEmpty(),
                controlAccountMapped = obj["control_account_mapped"]?.jsonPrimitive?.booleanOrNull ?: false,
                subledgerMinor = obj["subledger_minor"]?.jsonPrimitive?.content ?: "0",
                glMinor = obj["gl_minor"]?.jsonPrimitive?.content ?: "0",
                varianceMinor = obj["variance_minor"]?.jsonPrimitive?.content ?: "0",
                reconciled = obj["reconciled"]?.jsonPrimitive?.booleanOrNull ?: false,
                failClosedReason = obj["fail_closed_reason"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.content
            )
        }.orEmpty()
        return RestSubledgerReconciliationReport(
            accountingEntityId = data["accounting_entity_id"]?.jsonPrimitive?.content ?: accountingEntityId,
            overallStatus = data["overall_status"]?.jsonPrimitive?.content ?: "UNRECONCILED_FAIL_CLOSED",
            rows = rows
        )
    }

    suspend fun lookupIdempotencyStatus(
        accountingEntityId: String,
        idempotencyKey: String
    ): RestHttpResponse {
        val base = requireConfiguredBaseUrl()
        val token = requireBearerToken()
        return transport.execute(
            RestHttpRequest(
                method = "GET",
                url = "$base/api/v1/entities/$accountingEntityId/idempotency/${idempotencyKey.trim()}",
                headers = mapOf("Authorization" to "Bearer $token")
            )
        )
    }

    // --- Batch 3 Final V1.0 Operations (Treasury, Bank Recon, Expenses, Fixed Assets, FX, Period Close, Reports) ---

    suspend fun listCashAccounts(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/cash-accounts")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun createCashAccount(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateCashAccountPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/cash-accounts",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listBankAccounts(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/bank-accounts")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun createBankAccount(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateBankAccountPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/bank-accounts",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listTreasuryTransfers(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/treasury-transfers")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun createTreasuryTransfer(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateTreasuryTransferPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/treasury-transfers",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun postTreasuryTransfer(
        accountingEntityId: String,
        transferId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/treasury-transfers/$transferId/post",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = RestConfirmActionPayload(confirm_post = true),
        commandId = commandId
    )

    suspend fun reverseTreasuryTransfer(
        accountingEntityId: String,
        transferId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestReverseTreasuryTransferPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/treasury-transfers/$transferId/reverse",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listBankStatementImports(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/bank-reconciliations/imports")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun importBankStatement(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestImportBankStatementPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/bank-reconciliations/imports",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listBankReconciliations(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/bank-reconciliations")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun createBankReconciliation(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateBankReconciliationSessionPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/bank-reconciliations",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun getBankReconciliationDetail(accountingEntityId: String, sessionId: String): JsonObject =
        executeGet("/api/v1/entities/$accountingEntityId/bank-reconciliations/$sessionId")["data"]?.jsonObject ?: JsonObject(emptyMap())

    suspend fun matchBankStatementLine(
        accountingEntityId: String,
        sessionId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestMatchBankStatementLinePayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/bank-reconciliations/$sessionId/match",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun unmatchBankStatementLine(
        accountingEntityId: String,
        sessionId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestUnmatchBankStatementPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/bank-reconciliations/$sessionId/unmatch",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun createBankReconAdjustment(
        accountingEntityId: String,
        sessionId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateBankReconAdjustmentPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/bank-reconciliations/$sessionId/adjustments",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun transitionBankReconciliation(
        accountingEntityId: String,
        sessionId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestTransitionBankReconPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/bank-reconciliations/$sessionId/transition",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listExpenses(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/expenses")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun createExpense(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateExpenseClaimPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/expenses",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun transitionExpense(
        accountingEntityId: String,
        expenseId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestTransitionExpenseClaimPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/expenses/$expenseId/transition",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun reimburseExpense(
        accountingEntityId: String,
        expenseId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestReimburseExpenseClaimPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/expenses/$expenseId/reimburse",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun reverseExpense(
        accountingEntityId: String,
        expenseId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestReverseExpenseClaimPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/expenses/$expenseId/reverse",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listFixedAssetCategories(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/fixed-assets/categories")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun createFixedAssetCategory(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateFixedAssetCategoryPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/fixed-assets/categories",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listFixedAssets(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/fixed-assets")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun createFixedAsset(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateFixedAssetPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/fixed-assets",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun capitalizeFixedAsset(
        accountingEntityId: String,
        assetId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCapitalizeFixedAssetPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/fixed-assets/$assetId/capitalize",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun transitionFixedAssetStatus(
        accountingEntityId: String,
        assetId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestTransitionFixedAssetStatusPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/fixed-assets/$assetId/status",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun disposeFixedAsset(
        accountingEntityId: String,
        assetId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestDisposeFixedAssetPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/fixed-assets/$assetId/dispose",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun getFixedAssetsReconciliation(accountingEntityId: String): JsonObject =
        executeGet("/api/v1/entities/$accountingEntityId/reports/fixed-assets-reconciliation")["data"]?.jsonObject ?: JsonObject(emptyMap())

    suspend fun listDepreciationRuns(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/depreciation-runs")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun createDepreciationRun(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateDepreciationRunPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/depreciation-runs",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun transitionDepreciationRun(
        accountingEntityId: String,
        runId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestTransitionDepreciationRunPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/depreciation-runs/$runId/transition",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun reverseDepreciationRun(
        accountingEntityId: String,
        runId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestReverseDepreciationRunPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/depreciation-runs/$runId/reverse",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listExchangeRates(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/exchange-rates")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun listExchangeRateProposals(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/exchange-rate-proposals")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun proposeExchangeRate(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestProposeExchangeRatePayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/exchange-rate-proposals",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun reviewExchangeRateProposal(
        accountingEntityId: String,
        proposalId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestReviewExchangeRateProposalPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/exchange-rate-proposals/$proposalId/review",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listFxRevaluations(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/fx-revaluations")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun createFxRevaluation(
        accountingEntityId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCreateFxRevaluationBatchPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/fx-revaluations",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun transitionFxRevaluation(
        accountingEntityId: String,
        batchId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestTransitionFxRevaluationBatchPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/fx-revaluations/$batchId/transition",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun reverseFxRevaluation(
        accountingEntityId: String,
        batchId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestReverseFxRevaluationBatchPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/fx-revaluations/$batchId/reverse",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun listFiscalPeriodsDetail(accountingEntityId: String): JsonArray =
        executeGet("/api/v1/entities/$accountingEntityId/fiscal-periods")["data"]?.jsonArray ?: JsonArray(emptyList())

    suspend fun previewFiscalPeriodClose(accountingEntityId: String, periodId: String): JsonObject =
        executeGet("/api/v1/entities/$accountingEntityId/fiscal-periods/$periodId/close-preview")["data"]?.jsonObject ?: JsonObject(emptyMap())

    suspend fun closeFiscalPeriod(
        accountingEntityId: String,
        periodId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestCloseFiscalPeriodPayload = RestCloseFiscalPeriodPayload(),
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/fiscal-periods/$periodId/close",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun annualCloseFiscalPeriod(
        accountingEntityId: String,
        periodId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestAnnualCloseFiscalPeriodPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/fiscal-periods/$periodId/annual-close",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun requestReopenFiscalPeriod(
        accountingEntityId: String,
        periodId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestRequestReopenFiscalPeriodPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/fiscal-periods/$periodId/reopen-requests",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun reopenFiscalPeriod(
        accountingEntityId: String,
        periodId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestReopenFiscalPeriodPayload,
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/fiscal-periods/$periodId/reopen",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun lockFiscalPeriod(
        accountingEntityId: String,
        periodId: String,
        executionMode: AndroidExecutionMode,
        idempotencyKey: String,
        payload: RestLockFiscalPeriodPayload = RestLockFiscalPeriodPayload(confirm_lock = true),
        commandId: String = UUID.randomUUID().toString()
    ): RestCommandOutcome = executeSignedCommand(
        method = "POST",
        accountingEntityId = accountingEntityId,
        path = "/api/v1/entities/$accountingEntityId/fiscal-periods/$periodId/lock",
        executionMode = executionMode,
        idempotencyKey = idempotencyKey,
        payload = payload,
        commandId = commandId
    )

    suspend fun getExtendedTrialBalance(accountingEntityId: String, fiscalPeriodId: String? = null): JsonObject {
        val q = if (!fiscalPeriodId.isNullOrBlank()) "?fiscal_period_id=$fiscalPeriodId" else ""
        return executeGet("/api/v1/entities/$accountingEntityId/reports/trial-balance/extended$q")["data"]?.jsonObject ?: JsonObject(emptyMap())
    }

    suspend fun getIncomeStatement(accountingEntityId: String, fiscalPeriodId: String? = null): JsonObject {
        val q = if (!fiscalPeriodId.isNullOrBlank()) "?fiscal_period_id=$fiscalPeriodId" else ""
        return executeGet("/api/v1/entities/$accountingEntityId/reports/income-statement$q")["data"]?.jsonObject ?: JsonObject(emptyMap())
    }

    suspend fun getBalanceSheet(accountingEntityId: String, asOfDate: String? = null): JsonObject {
        val q = if (!asOfDate.isNullOrBlank()) "?as_of_date=$asOfDate" else ""
        return executeGet("/api/v1/entities/$accountingEntityId/reports/balance-sheet$q")["data"]?.jsonObject ?: JsonObject(emptyMap())
    }

    suspend fun getGeneralLedgerStatement(accountingEntityId: String, accountId: String? = null): JsonObject {
        val q = if (!accountId.isNullOrBlank()) "?account_id=$accountId" else ""
        return executeGet("/api/v1/entities/$accountingEntityId/reports/general-ledger$q")["data"]?.jsonObject ?: JsonObject(emptyMap())
    }

    suspend fun getCashFlowStatement(accountingEntityId: String, fiscalPeriodId: String? = null): JsonObject {
        val q = if (!fiscalPeriodId.isNullOrBlank()) "?fiscal_period_id=$fiscalPeriodId" else ""
        return executeGet("/api/v1/entities/$accountingEntityId/reports/cash-flow$q")["data"]?.jsonObject ?: JsonObject(emptyMap())
    }

    suspend fun exportFinancialReportCsv(
        accountingEntityId: String,
        payload: RestFinancialReportExportCsvPayload
    ): JsonObject {
        val base = requireConfiguredBaseUrl()
        val token = requireBearerToken()
        val response = transport.execute(
            RestHttpRequest(
                method = "POST",
                url = "$base/api/v1/entities/$accountingEntityId/reports/export-csv",
                headers = mapOf(
                    "Authorization" to "Bearer $token",
                    "Content-Type" to "application/json"
                ),
                bodyJson = json.encodeToString(payload)
            )
        )
        if (response.statusCode !in 200..299) {
            throw parseApiError(response)
        }
        return json.parseToJsonElement(response.body).jsonObject["data"]?.jsonObject ?: JsonObject(emptyMap())
    }

    private fun parseCommandOutcome(response: RestHttpResponse): RestCommandOutcome {
        if (response.statusCode !in 200..299) {
            throw parseApiError(response)
        }
        val root = json.parseToJsonElement(response.body).jsonObject
        val data = root["data"]?.takeIf { it !is JsonNull }?.jsonObject
        val attribution = root["attribution"]?.takeIf { it !is JsonNull }?.jsonObject
            ?: data?.get("attribution")?.takeIf { it !is JsonNull }?.jsonObject
        return RestCommandOutcome(
            httpStatus = response.statusCode,
            resourceId = root["resource_id"]?.jsonPrimitive?.content
                ?: data?.get("id")?.jsonPrimitive?.content.orEmpty(),
            documentNumber = data?.get("document_number")?.jsonPrimitive?.content
                ?: attribution?.get("document_number")?.jsonPrimitive?.content.orEmpty(),
            operationState = root["operation_state"]?.jsonPrimitive?.content ?: "CLOUD_POSTED",
            replayed = data?.get("replayed")?.jsonPrimitive?.booleanOrNull ?: (response.statusCode == 200),
            rawBody = response.body
        )
    }

    private fun parseApiError(response: RestHttpResponse): MizanBackendClientException {
        val parsed: JsonObject? = runCatching { json.parseToJsonElement(response.body).jsonObject }.getOrNull()
        val errObj = parsed?.get("error")?.takeIf { it !is JsonNull }?.jsonObject
        val code = errObj?.get("code")?.jsonPrimitive?.content ?: "HTTP_${response.statusCode}"
        val message = errObj?.get("message")?.jsonPrimitive?.content ?: response.body.take(240)
        return MizanBackendClientException(code = code, httpStatus = response.statusCode, message = message)
    }
}
