import { SUPPORTED_ISO_4217_CODES } from "../accounting/iso-currencies.js";
import { ERROR_CATALOG } from "./error-catalog.js";

/**
 * MIZAN ERP — Deterministic OpenAPI 3.1.0 Specification Generator
 *
 * Enforces CON-08 canonical paths (forbids ambiguous /receipts, /returns, /audit),
 * documents all 17 canonical error responses, Firebase Bearer authentication,
 * Idempotency-Key header contract, and Owner Decision 3 DocumentAttribution schema.
 */

export const FORBIDDEN_AMBIGUOUS_PATHS = ["/receipts", "/returns", "/audit"] as const;

export function buildMizanOpenApi31Document(): Record<string, unknown> {
  const errorCodes = Object.keys(ERROR_CATALOG);

  const standardErrorResponses = {
    "401": { description: "UNAUTHENTICATED — Missing, invalid, revoked, or anonymous Firebase ID token." },
    "403": { description: "FORBIDDEN / DEVICE_REVOKED — Live DB membership or RBAC permission denied." },
    "404": { description: "NOT_FOUND_OR_FORBIDDEN — Resource does not exist within tenant boundary." },
    "409": {
      description:
        "CONFLICT / STALE_VERSION / IDEMPOTENCY_CONFLICT / PERIOD_CLOSED / STOCK_UNAVAILABLE / APPROVAL_REQUIRED.",
    },
    "422": { description: "VALIDATION_FAILED / CURSOR_INVALID / MATCH_TOLERANCE_EXCEEDED." },
    "429": { description: "RATE_LIMITED — Retry-After header present." },
    "500": { description: "INTERNAL — Sanitized server error with correlation_id." },
    "503": { description: "QUOTA_EXCEEDED / DEPENDENCY_UNAVAILABLE." },
  };

  const idempotencyHeaderParam = {
    name: "Idempotency-Key",
    in: "header",
    required: true,
    schema: { type: "string", minLength: 8, maxLength: 128 },
    description:
      "Sole source of truth for financial idempotency. Duplicating inside payload is rejected with 422 VALIDATION_FAILED.",
  };

  const requestHashHeaderParam = {
    name: "X-Request-Hash",
    in: "header",
    required: false,
    schema: { type: "string", pattern: "^[a-f0-9]{64}$" },
    description:
      "Optional client-computed canonical requestHash v1 (SHA-256 hex). Verified against server canonical hash; mismatch fails closed with 422 VALIDATION_FAILED.",
  };

  const aeIdParam = {
    name: "ae_id",
    in: "path",
    required: true,
    schema: { type: "string", format: "uuid" },
  };

  const uuidPathParam = (name: string) => ({
    name,
    in: "path",
    required: true,
    schema: { type: "string", format: "uuid" },
  });

  const stringPathParam = (name: string) => ({
    name,
    in: "path",
    required: true,
    schema: { type: "string" },
  });

  const commandRequestBody = {
    required: true,
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/CommandEnvelope" },
      },
    },
  };

  const doc: Record<string, unknown> = {
    openapi: "3.1.0",
    info: {
      title: "MIZAN ERP Unified REST API (ADR-023)",
      version: "2.1.0-v1-core",
      description:
        "Authoritative REST contract shared by Android (Cloud-Linked) and Web (React/TS Online-Only) over Node.js/Hono + PostgreSQL. Enforces 187 canonical RBAC permissions (OD-2026-12-13-05), pure financial Debit Notes (AP reduction without item_id), fail-closed Subledger-to-GL reconciliation, signed 64-bit integer minor-unit strings (never floats), and server-derived DocumentAttribution metadata (OD-2026-12-13-03).",
    },
    servers: [{ url: "/api/v1", description: "Unified API v1 Base Path" }],
    security: [{ FirebaseBearerAuth: [] }],
    paths: {
      "/health": {
        get: {
          operationId: "getHealth",
          security: [],
          summary: "Service liveness probe (no secrets exposed)",
          responses: {
            "200": { description: "Healthy" },
          },
        },
      },
      "/openapi.json": {
        get: {
          operationId: "getOpenApiSpec",
          security: [],
          summary: "Authoritative OpenAPI 3.1.0 specification matching live runtime routes 1:1",
          responses: {
            "200": { description: "OpenAPI 3.1.0 JSON document" },
          },
        },
      },
      "/entities/{ae_id}/idempotency/{key}": {
        get: {
          operationId: "getIdempotencyRecord",
          summary: "Online ambiguity recovery lookup for a previously submitted Idempotency-Key",
          parameters: [
            aeIdParam,
            { name: "key", in: "path", required: true, schema: { type: "string", minLength: 8, maxLength: 128 } },
          ],
          responses: {
            "200": { description: "Committed idempotency record returned" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/exchange-rates": {
        get: {
          operationId: "listExchangeRates",
          summary: "List immutable Append-Only exchange rate revisions for the accounting entity",
          parameters: [aeIdParam],
          responses: {
            "200": { description: "Exchange rate revisions list" },
            ...standardErrorResponses,
          },
        },
        post: {
          operationId: "appendExchangeRateRevision",
          summary: "Append a new immutable exchange rate revision (AUD-04: Append-Only, no PUT/PATCH/DELETE)",
          parameters: [aeIdParam, idempotencyHeaderParam],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CommandEnvelope" },
              },
            },
          },
          responses: {
            "201": { description: "Exchange rate revision appended with server DocumentAttribution" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/exchange-rates/{rate_id}": {
        put: {
          operationId: "rejectExchangeRatePut",
          summary: "Explicitly rejects exchange rate overwrite with HTTP 405 (AUD-04 / OD-2026-12-13-01 Append-Only)",
          parameters: [
            aeIdParam,
            { name: "rate_id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "405": { description: "METHOD_NOT_ALLOWED — exchange_rates is strictly Append-Only; POST a new revision instead." },
          },
        },
        patch: {
          operationId: "rejectExchangeRatePatch",
          summary: "Explicitly rejects exchange rate patch with HTTP 405 (AUD-04 / OD-2026-12-13-01 Append-Only)",
          parameters: [
            aeIdParam,
            { name: "rate_id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "405": { description: "METHOD_NOT_ALLOWED — exchange_rates is strictly Append-Only; POST a new revision instead." },
          },
        },
        delete: {
          operationId: "rejectExchangeRateDelete",
          summary: "Explicitly rejects exchange rate deletion with HTTP 405 (AUD-04 / OD-2026-12-13-01 Append-Only)",
          parameters: [
            aeIdParam,
            { name: "rate_id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "405": { description: "METHOD_NOT_ALLOWED — exchange_rates is strictly Append-Only; historical revisions are immutable." },
          },
        },
      },
      "/entities/{ae_id}/journal-entries": {
        post: {
          operationId: "postJournalEntry",
          summary: "Atomically post a balanced double-entry journal entry (Append-Only)",
          parameters: [aeIdParam, idempotencyHeaderParam],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CommandEnvelope" },
              },
            },
          },
          responses: {
            "201": { description: "Journal entry posted (CLOUD_POSTED)" },
            "200": { description: "Idempotent replay returned" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/journal-entries/{entry_id}/reverse": {
        post: {
          operationId: "reverseJournalEntry",
          summary: "Create a unique exact sign-inverted reversal entry preserving historical rates",
          parameters: [
            aeIdParam,
            { name: "entry_id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
            idempotencyHeaderParam,
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CommandEnvelope" },
              },
            },
          },
          responses: {
            "201": { description: "Reversal entry posted (CLOUD_POSTED)" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/sales-invoices": {
        get: {
          operationId: "listSalesInvoices",
          summary: "List sales invoices for the active accounting entity (optional status filter)",
          parameters: [
            aeIdParam,
            { name: "status", in: "query", required: false, schema: { type: "string", enum: ["draft", "posted", "reversed"] } },
          ],
          responses: {
            "200": { description: "Sales invoices list with RBAC cost/margin projection" },
            ...standardErrorResponses,
          },
        },
        post: {
          operationId: "createSalesInvoice",
          summary: "Create draft sales invoice with mandatory server-derived DocumentAttribution (OD-2026-12-13-03)",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: {
            "201": { description: "Draft sales invoice recorded with server DocumentAttribution and projected fields" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/context": {
        get: {
          operationId: "getEntityContext",
          summary: "Load authoritative entity context (base currency, currencies, periods, taxes, COA, cash/bank accounts, UOMs, actor permissions)",
          parameters: [aeIdParam],
          responses: {
            "200": { description: "Authoritative entity context bootstrap payload" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/customers": {
        get: {
          operationId: "listCustomers",
          summary: "List customers linked to the accounting entity",
          parameters: [
            aeIdParam,
            { name: "include_inactive", in: "query", required: false, schema: { type: "boolean" } },
          ],
          responses: { "200": { description: "Customer list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createCustomer",
          summary: "Create a customer (workspace party identity + accounting entity party link)",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Customer created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/customers/{customer_id}": {
        get: {
          operationId: "getCustomer",
          summary: "Get a single customer by ID within tenant scope",
          parameters: [aeIdParam, uuidPathParam("customer_id")],
          responses: { "200": { description: "Customer detail" }, ...standardErrorResponses },
        },
        patch: {
          operationId: "updateCustomer",
          summary: "Update a customer with optimistic concurrency (expected_version)",
          parameters: [aeIdParam, uuidPathParam("customer_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Customer updated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/customers/{customer_id}/archive": {
        post: {
          operationId: "archiveCustomer",
          summary: "Archive (deactivate) a customer without deleting historical documents",
          parameters: [aeIdParam, uuidPathParam("customer_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Customer archived" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/customers/{customer_id}/activate": {
        post: {
          operationId: "activateCustomer",
          summary: "Reactivate an archived customer",
          parameters: [aeIdParam, uuidPathParam("customer_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Customer activated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/uoms": {
        get: {
          operationId: "listUoms",
          summary: "List units of measure for the accounting entity",
          parameters: [aeIdParam],
          responses: { "200": { description: "UOM list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createUom",
          summary: "Create a unit of measure",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "UOM created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/items": {
        get: {
          operationId: "listItems",
          summary: "List stock and service items for the accounting entity",
          parameters: [
            aeIdParam,
            { name: "include_inactive", in: "query", required: false, schema: { type: "boolean" } },
          ],
          responses: { "200": { description: "Item list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createItem",
          summary: "Create a stock or service item with GL account mappings",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Item created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/items/{item_id}": {
        get: {
          operationId: "getItem",
          summary: "Get a single item by ID within tenant scope",
          parameters: [aeIdParam, uuidPathParam("item_id")],
          responses: { "200": { description: "Item detail" }, ...standardErrorResponses },
        },
        patch: {
          operationId: "updateItem",
          summary: "Update item attributes (valuation/UOM/type/GL locked once stock movements exist)",
          parameters: [aeIdParam, uuidPathParam("item_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Item updated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/items/{item_id}/deactivate": {
        post: {
          operationId: "deactivateItem",
          summary: "Deactivate an item so it cannot be added to new sales documents",
          parameters: [aeIdParam, uuidPathParam("item_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Item deactivated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/warehouses": {
        get: {
          operationId: "listWarehouses",
          summary: "List warehouses for the accounting entity",
          parameters: [aeIdParam],
          responses: { "200": { description: "Warehouse list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createWarehouse",
          summary: "Create a warehouse",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Warehouse created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/warehouses/{warehouse_id}": {
        get: {
          operationId: "getWarehouse",
          summary: "Get warehouse detail by ID",
          parameters: [aeIdParam, uuidPathParam("warehouse_id")],
          responses: { "200": { description: "Warehouse detail" }, ...standardErrorResponses },
        },
        patch: {
          operationId: "updateWarehouse",
          summary: "Update warehouse name/code/site/negative-stock policy",
          parameters: [aeIdParam, uuidPathParam("warehouse_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Warehouse updated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/warehouses/{warehouse_id}/lifecycle": {
        post: {
          operationId: "transitionWarehouseLifecycle",
          summary: "Transition warehouse lifecycle (draft->active, active<->suspended, ->closed with zero stock check)",
          parameters: [aeIdParam, uuidPathParam("warehouse_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Warehouse lifecycle transitioned" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/sales-invoices/{invoice_id}": {
        get: {
          operationId: "getSalesInvoice",
          summary: "Get sales invoice detail including lines, returnable quantities, and allocated/outstanding balances",
          parameters: [aeIdParam, uuidPathParam("invoice_id")],
          responses: { "200": { description: "Sales invoice detail" }, ...standardErrorResponses },
        },
        patch: {
          operationId: "updateSalesInvoiceDraft",
          summary: "Edit a draft sales invoice header and/or lines (posted invoices fail closed with 409)",
          parameters: [aeIdParam, uuidPathParam("invoice_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Sales invoice draft updated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/sales-invoices/{invoice_id}/validate": {
        post: {
          operationId: "validateSalesInvoice",
          summary: "Validate a draft sales invoice before posting (checks customer, period, lines, stock, accounts)",
          parameters: [aeIdParam, uuidPathParam("invoice_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Sales invoice validated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/sales-invoices/{invoice_id}/post": {
        post: {
          operationId: "postSalesInvoice",
          summary: "Atomically post a sales invoice: balanced GL (DR AR / CR Revenue + Tax, DR COGS / CR Inventory) + FIFO stock issue",
          parameters: [aeIdParam, uuidPathParam("invoice_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Sales invoice posted (CLOUD_POSTED)" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/sales-returns": {
        get: {
          operationId: "listSalesReturns",
          summary: "List sales returns for the accounting entity",
          parameters: [aeIdParam],
          responses: { "200": { description: "Sales returns list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createSalesReturnDraft",
          summary: "Create a draft sales return linked to a posted sales invoice (prevents over-return)",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Sales return draft created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/sales-returns/{return_id}": {
        get: {
          operationId: "getSalesReturn",
          summary: "Get sales return detail with lines",
          parameters: [aeIdParam, uuidPathParam("return_id")],
          responses: { "200": { description: "Sales return detail" }, ...standardErrorResponses },
        },
        patch: {
          operationId: "updateSalesReturnDraft",
          summary: "Update a draft sales return (posted returns fail closed with 409)",
          parameters: [aeIdParam, uuidPathParam("return_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Sales return draft updated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/sales-returns/{return_id}/post": {
        post: {
          operationId: "postSalesReturn",
          summary: "Atomically post a sales return: independent reversal GL + return_in stock movement + FIFO layer restoration",
          parameters: [aeIdParam, uuidPathParam("return_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Sales return posted (CLOUD_POSTED)" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/cash-receipts": {
        get: {
          operationId: "listCashReceipts",
          summary: "List cash receipt drafts and posted receipts with allocated/unallocated balances",
          parameters: [aeIdParam],
          responses: { "200": { description: "Cash receipts list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createCashReceiptDraft",
          summary: "Create a draft cash receipt",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Cash receipt draft created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/cash-receipts/{receipt_id}": {
        get: {
          operationId: "getCashReceipt",
          summary: "Get a cash receipt (draft or posted) by ID",
          parameters: [aeIdParam, uuidPathParam("receipt_id")],
          responses: { "200": { description: "Cash receipt detail" }, ...standardErrorResponses },
        },
        patch: {
          operationId: "updateCashReceiptDraft",
          summary: "Update a draft cash receipt (posted cash receipts are Append-Only and fail closed with 409)",
          parameters: [aeIdParam, uuidPathParam("receipt_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Cash receipt draft updated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/cash-receipts/{receipt_id}/post": {
        post: {
          operationId: "postCashReceipt",
          summary: "Atomically post a draft cash receipt: balanced GL (DR Cash/Bank / CR AR) + immutable cash_receipts record",
          parameters: [aeIdParam, uuidPathParam("receipt_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Cash receipt posted (CLOUD_POSTED)" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/allocations": {
        get: {
          operationId: "listAllocations",
          summary: "List invoice payment allocations (filterable by cash_receipt_id or sales_invoice_id)",
          parameters: [
            aeIdParam,
            { name: "cash_receipt_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
            { name: "sales_invoice_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
          ],
          responses: { "200": { description: "Allocations list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "applyAllocations",
          summary: "Atomically allocate a posted cash receipt across one or more posted sales invoices (locks invoices + receipt; prevents over-allocation)",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Allocations applied atomically" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/audit-events": {
        get: {
          operationId: "listAuditEvents",
          summary: "Canonical CON-08 append-only audit log query (backed exclusively by audit_logs)",
          parameters: [aeIdParam],
          responses: { "200": { description: "Audit events page" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/ai/financial-advisor": {
        post: {
          operationId: "aiFinancialAdvisor",
          summary: "Server-only Gemini advisor (CON-07: read-only, behind AiPrivacySanitizer & ai.advisor.read)",
          parameters: [aeIdParam],
          responses: { "200": { description: "Advisory response" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/ai/invoice-draft-extract": {
        post: {
          operationId: "aiInvoiceDraftExtract",
          summary: "Server-only Gemini draft extraction (CON-07: human-review draft only, NEVER auto-posts)",
          parameters: [aeIdParam],
          responses: { "200": { description: "Extracted draft proposal" }, ...standardErrorResponses },
        },
      },
      "/profile/avatar": {
        get: {
          operationId: "getProfileAvatar",
          summary: "Download authenticated user's own private profile avatar bytes (never accepts uid query params)",
          responses: {
            "200": {
              description: "Private profile avatar binary (image/jpeg, image/png, or image/webp) with X-Content-Type-Options: nosniff and Cache-Control: private, no-store",
            },
            ...standardErrorResponses,
          },
        },
        put: {
          operationId: "uploadProfileAvatar",
          summary: "Upload authenticated user's own profile avatar (OD-2026-12-13-04: JPEG/PNG/WEBP <= 5 MiB, magic-byte verified)",
          responses: {
            "200": { description: "Profile avatar stored privately with verified metadata" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/logo": {
        put: {
          operationId: "uploadEntityLogo",
          summary: "Upload company/accounting entity/site logo (OD-2026-12-13-04: Owner/Admin entity.logo.write only)",
          parameters: [aeIdParam],
          responses: {
            "200": { description: "Entity logo stored privately under FORCE RLS" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/media-assets/{asset_id}": {
        get: {
          operationId: "getPrivateMediaAsset",
          summary: "Fetch private media asset metadata/content behind active membership & RLS (never public URLs)",
          parameters: [
            aeIdParam,
            { name: "asset_id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": { description: "Authorized private media asset returned" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/debit-notes": {
        post: {
          operationId: "postDebitNote",
          summary: "Post pure financial Debit Note reducing AP (NO item_id permitted; atomic double-entry GL + AP subledger; enforces canonical M17 permission purchase_return.post within 187-key catalog)",
          parameters: [aeIdParam, idempotencyHeaderParam],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CommandEnvelope" },
              },
            },
          },
          responses: {
            "201": { description: "Debit note posted (CLOUD_POSTED)" },
            "200": { description: "Idempotent replay returned" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/reconciliation/subledger-to-gl": {
        get: {
          operationId: "getSubledgerToGlReconciliation",
          summary: "Fail-closed AR/AP/Inventory/Cash Subledger-to-GL reconciliation (never fabricates zero balances when unmapped)",
          parameters: [
            aeIdParam,
            { name: "strict", in: "query", required: false, schema: { type: "boolean" } },
          ],
          responses: {
            "200": { description: "Reconciliation report with explicit RECONCILED or UNRECONCILED_FAIL_CLOSED status" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/reports/trial-balance": {
        get: {
          operationId: "getTrialBalance",
          summary: "Live Trial Balance from PostgreSQL security_invoker=true v_trial_balance view",
          parameters: [aeIdParam],
          responses: {
            "200": { description: "Trial balance rows" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/rbac/catalog": {
        get: {
          operationId: "getRbacCatalog",
          summary: "Authoritative 187-permission RBAC catalog (OD-2026-12-13-05) and live role grants",
          parameters: [aeIdParam],
          responses: {
            "200": { description: "187-permission catalog and actor role permissions" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/modules/v1-manifest": {
        get: {
          operationId: "getV1ModuleManifest",
          summary: "Authoritative 33-module V1.0 registry annotated with live RBAC access for the authenticated actor",
          parameters: [aeIdParam],
          responses: {
            "200": { description: "33-module V1.0 manifest" },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/modules/catalog": {
        get: {
          operationId: "getFull60ModuleCatalog",
          summary: "Full 60-module MIZAN ERP enterprise registry (V1.0 33 + V1.1 8 + V1.2 9 + V2.0 10) annotated with live RBAC access",
          parameters: [
            aeIdParam,
            {
              name: "wave",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["V1.0", "V1.1", "V1.2", "V2.0"] },
            },
          ],
          responses: {
            "200": { description: "60-module enterprise catalog" },
            ...standardErrorResponses,
          },
        },
      },
      // --- Batch 2 V1.0 P2P & Inventory Operational Routes ---
      "/entities/{ae_id}/suppliers": {
        get: {
          operationId: "listSuppliers",
          summary: "List suppliers linked to unified workspace party identities (masked remittance unless authorized)",
          parameters: [
            aeIdParam,
            { name: "search", in: "query", required: false, schema: { type: "string" } },
            { name: "status", in: "query", required: false, schema: { type: "string", enum: ["active", "suspended", "on_hold", "closed"] } },
          ],
          responses: { "200": { description: "Suppliers list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createSupplier",
          summary: "Create or link a supplier to unified Party (supports dual customer+supplier party_kind='both' and duplicate tax ID review flagging)",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Supplier created" }, "200": { description: "Idempotent replay" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/suppliers/{supplier_id}": {
        get: {
          operationId: "getSupplier",
          summary: "Get supplier detail including open AP summary and pending remittance change requests",
          parameters: [aeIdParam, uuidPathParam("supplier_id")],
          responses: { "200": { description: "Supplier detail" }, ...standardErrorResponses },
        },
        patch: {
          operationId: "updateSupplier",
          summary: "Update supplier attributes (blocks direct remittance mutation after financial usage; requires Maker-Checker request)",
          parameters: [aeIdParam, uuidPathParam("supplier_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Supplier updated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/suppliers/{supplier_id}/lifecycle": {
        post: {
          operationId: "transitionSupplierLifecycle",
          summary: "Transition supplier lifecycle state (active / suspended / on_hold / closed)",
          parameters: [aeIdParam, uuidPathParam("supplier_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Supplier lifecycle transitioned" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/suppliers/{supplier_id}/remittance-change-requests": {
        post: {
          operationId: "createSupplierRemittanceChangeRequest",
          summary: "Submit a Maker-Checker change request for sensitive supplier remittance/bank details",
          parameters: [aeIdParam, uuidPathParam("supplier_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Remittance change request created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/suppliers/remittance-change-requests/{request_id}/review": {
        post: {
          operationId: "reviewSupplierRemittanceChangeRequest",
          summary: "Approve or reject a supplier remittance change request (enforces Maker-Checker non-self-approval)",
          parameters: [aeIdParam, uuidPathParam("request_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Remittance change request reviewed" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/suppliers/{supplier_id}/statement": {
        get: {
          operationId: "getSupplierStatement",
          summary: "Get supplier AP statement with running balance across posted invoices, returns, debit notes, and payments",
          parameters: [aeIdParam, uuidPathParam("supplier_id")],
          responses: { "200": { description: "Supplier statement" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/matching-tolerances": {
        get: {
          operationId: "getMatchingTolerances",
          summary: "Get entity-configured P2P matching tolerances (CON-13: zero hardcoded defaults)",
          parameters: [aeIdParam],
          responses: { "200": { description: "Configured matching tolerances or unconfigured state" }, ...standardErrorResponses },
        },
        put: {
          operationId: "upsertMatchingTolerances",
          summary: "Configure P2P receipt-to-invoice quantity/price/tax tolerances and Maker-Checker thresholds",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Matching tolerances updated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/goods-receipts": {
        get: {
          operationId: "listGoodsReceipts",
          summary: "List goods receipts with line accepted/rejected quarantine breakdown",
          parameters: [aeIdParam, { name: "party_link_id", in: "query", required: false, schema: { type: "string", format: "uuid" } }],
          responses: { "200": { description: "Goods receipts list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createGoodsReceipt",
          summary: "Create a draft goods receipt linked to a supplier and warehouse (separating received, accepted, and quarantined rejected quantities)",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Goods receipt created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/goods-receipts/{receipt_id}": {
        get: {
          operationId: "getGoodsReceipt",
          summary: "Get a goods receipt with line acceptance and invoiced tracking",
          parameters: [aeIdParam, uuidPathParam("receipt_id")],
          responses: { "200": { description: "Goods receipt detail" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/goods-receipts/{receipt_id}/inspect": {
        post: {
          operationId: "inspectGoodsReceipt",
          summary: "Record goods receipt inspection results (draft -> inspected)",
          parameters: [aeIdParam, uuidPathParam("receipt_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Goods receipt inspected" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/goods-receipts/{receipt_id}/decide": {
        post: {
          operationId: "decideGoodsReceipt",
          summary: "Accept, partially accept, or reject an inspected goods receipt (enforces segregation of duties on variances)",
          parameters: [aeIdParam, uuidPathParam("receipt_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Goods receipt decision recorded" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/goods-receipts/{receipt_id}/post": {
        post: {
          operationId: "postGoodsReceipt",
          summary: "Atomically post accepted goods receipt quantities: stock movements + FIFO/WAVG cost layers + GRNI GL (Dr Inventory / Cr GRNI)",
          parameters: [aeIdParam, uuidPathParam("receipt_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Goods receipt posted (CLOUD_POSTED)" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/goods-receipts/{receipt_id}/reverse": {
        post: {
          operationId: "reverseGoodsReceipt",
          summary: "Create a linked reversal document for a posted goods receipt (Append-Only; mirrors stock and GRNI GL)",
          parameters: [aeIdParam, uuidPathParam("receipt_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Goods receipt reversal posted" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/supplier-invoices": {
        get: {
          operationId: "listSupplierInvoices",
          summary: "List supplier invoices with dynamic settlement status, match exceptions, and AP remaining balance",
          parameters: [aeIdParam, { name: "party_link_id", in: "query", required: false, schema: { type: "string", format: "uuid" } }],
          responses: { "200": { description: "Supplier invoices list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createSupplierInvoice",
          summary: "Create a draft supplier invoice with normalized duplicate reference prevention and optional goods receipt linking",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Supplier invoice draft created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/supplier-invoices/{invoice_id}": {
        get: {
          operationId: "getSupplierInvoice",
          summary: "Get supplier invoice detail including lines, match exceptions, and dispute history",
          parameters: [aeIdParam, uuidPathParam("invoice_id")],
          responses: { "200": { description: "Supplier invoice detail" }, ...standardErrorResponses },
        },
        patch: {
          operationId: "updateSupplierInvoiceDraft",
          summary: "Update a draft supplier invoice (posted invoices are Append-Only and fail closed)",
          parameters: [aeIdParam, uuidPathParam("invoice_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Supplier invoice draft updated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/supplier-invoices/{invoice_id}/match": {
        post: {
          operationId: "matchSupplierInvoice",
          summary: "Evaluate Receipt-to-Invoice quantity, price, and tax matching against configured entity tolerances (produces matched or exception state)",
          parameters: [aeIdParam, uuidPathParam("invoice_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Supplier invoice match result" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/supplier-invoices/{invoice_id}/approve": {
        post: {
          operationId: "approveSupplierInvoice",
          summary: "Approve a matched or variance-override supplier invoice (enforces Maker-Checker non-self-approval)",
          parameters: [aeIdParam, uuidPathParam("invoice_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Supplier invoice approved" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/supplier-invoices/{invoice_id}/post": {
        post: {
          operationId: "postSupplierInvoice",
          summary: "Atomically post supplier invoice: clears GRNI / expenses + optional recoverable input tax (CON-13) + Cr AP Control (zero duplicate stock movement)",
          parameters: [aeIdParam, uuidPathParam("invoice_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Supplier invoice posted (CLOUD_POSTED)" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/supplier-invoices/{invoice_id}/status-action": {
        post: {
          operationId: "supplierInvoiceStatusAction",
          summary: "Dispute/resolve a posted supplier invoice or void an unposted draft supplier invoice",
          parameters: [aeIdParam, uuidPathParam("invoice_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Supplier invoice status action recorded" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/purchase-returns": {
        get: {
          operationId: "listPurchaseReturns",
          summary: "List purchase returns with lines and workflow state",
          parameters: [aeIdParam],
          responses: { "200": { description: "Purchase returns list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createPurchaseReturn",
          summary: "Create a draft purchase return linked to a posted goods receipt and optional supplier invoice",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Purchase return draft created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/purchase-returns/{return_id}": {
        get: {
          operationId: "getPurchaseReturn",
          summary: "Get purchase return detail",
          parameters: [aeIdParam, uuidPathParam("return_id")],
          responses: { "200": { description: "Purchase return detail" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/purchase-returns/{return_id}/transition": {
        post: {
          operationId: "transitionPurchaseReturn",
          summary: "Advance purchase return workflow (request / approve / dispatch / confirm_received / reject / cancel)",
          parameters: [aeIdParam, uuidPathParam("return_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Purchase return transitioned" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/purchase-returns/{return_id}/post": {
        post: {
          operationId: "postPurchaseReturn",
          summary: "Atomically post purchase return: return_out movement + historical FIFO/WAVG layer consumption + AP reduction + proportional recoverable tax reversal",
          parameters: [aeIdParam, uuidPathParam("return_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Purchase return posted (CLOUD_POSTED)" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/supplier-debit-notes": {
        get: {
          operationId: "listSupplierDebitNotes",
          summary: "List supplier debit notes linked to supplier invoices, goods receipts, or purchase returns",
          parameters: [aeIdParam],
          responses: { "200": { description: "Supplier debit notes list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createSupplierDebitNote",
          summary: "Post a supplier debit note with single-application guard (zero stock movement for price/tax variance; blocks double AP reduction on posted returns)",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Supplier debit note posted (CLOUD_POSTED)" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/payments": {
        get: {
          operationId: "listSupplierPayments",
          summary: "List supplier payments with allocation breakdown and unallocated remaining amount",
          parameters: [aeIdParam, { name: "party_link_id", in: "query", required: false, schema: { type: "string", format: "uuid" } }],
          responses: { "200": { description: "Supplier payments list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createSupplierPayment",
          summary: "Create a draft supplier payment voucher (blocks on-hold/suspended suppliers and overpayments)",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Supplier payment draft created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/payments/{payment_id}": {
        get: {
          operationId: "getSupplierPayment",
          summary: "Get supplier payment detail",
          parameters: [aeIdParam, uuidPathParam("payment_id")],
          responses: { "200": { description: "Supplier payment detail" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/payments/{payment_id}/approve": {
        post: {
          operationId: "approveSupplierPayment",
          summary: "Approve a supplier payment voucher (Maker-Checker when above entity threshold)",
          parameters: [aeIdParam, uuidPathParam("payment_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Supplier payment approved" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/payments/{payment_id}/post": {
        post: {
          operationId: "postSupplierPayment",
          summary: "Atomically post supplier payment: Dr AP Control / Cr Cash or Bank Account (immutable)",
          parameters: [aeIdParam, uuidPathParam("payment_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Supplier payment posted (CLOUD_POSTED)" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/payables": {
        get: {
          operationId: "getPayablesAging",
          summary: "Get live AP Aging report and open payables summary from PostgreSQL",
          parameters: [
            aeIdParam,
            { name: "as_of_date", in: "query", required: false, schema: { type: "string", format: "date" } },
            { name: "party_link_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
          ],
          responses: { "200": { description: "AP aging report" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/payable-allocations": {
        get: {
          operationId: "listPayableAllocations",
          summary: "List supplier payable allocations (independent from O2C /allocations)",
          parameters: [
            aeIdParam,
            { name: "payment_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
            { name: "supplier_invoice_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
          ],
          responses: { "200": { description: "Payable allocations list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "applyPayableAllocations",
          summary: "Atomically allocate a posted supplier payment across one or more posted supplier invoices without duplicate cash posting",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Payable allocations applied" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/payable-allocations/preview": {
        post: {
          operationId: "previewPayableAllocations",
          summary: "Preview manual or FIFO automatic payable allocation before confirming",
          parameters: [aeIdParam],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object" } } },
          },
          responses: { "200": { description: "Payable allocation preview" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/transfers": {
        get: {
          operationId: "listStockTransfers",
          summary: "List single-AE multi-warehouse stock transfers",
          parameters: [aeIdParam],
          responses: { "200": { description: "Stock transfers list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createStockTransfer",
          summary: "Create a draft stock transfer between two active warehouses in the same accounting entity",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Stock transfer draft created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/transfers/{transfer_id}": {
        get: {
          operationId: "getStockTransfer",
          summary: "Get stock transfer detail",
          parameters: [aeIdParam, uuidPathParam("transfer_id")],
          responses: { "200": { description: "Stock transfer detail" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/transfers/{transfer_id}/approve": {
        post: {
          operationId: "approveStockTransfer",
          summary: "Approve and optionally reserve available stock for a draft transfer",
          parameters: [aeIdParam, uuidPathParam("transfer_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Stock transfer approved/reserved" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/transfers/{transfer_id}/dispatch": {
        post: {
          operationId: "dispatchStockTransfer",
          summary: "Dispatch stock transfer from source warehouse (consumes exact FIFO/WAVG layers into in-transit without unwarranted GL)",
          parameters: [aeIdParam, uuidPathParam("transfer_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Stock transfer dispatched" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/transfers/{transfer_id}/receive": {
        post: {
          operationId: "receiveStockTransfer",
          summary: "Receive full or partial in-transit transfer quantities at destination warehouse preserving exact cost layers and blocking duplicate receive",
          parameters: [aeIdParam, uuidPathParam("transfer_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Stock transfer received" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/transfers/{transfer_id}/cancel": {
        post: {
          operationId: "cancelStockTransfer",
          summary: "Cancel an un-dispatched stock transfer and release reservations",
          parameters: [aeIdParam, uuidPathParam("transfer_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Stock transfer cancelled" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/counts": {
        get: {
          operationId: "listStockCounts",
          summary: "List stock count sessions with stale-snapshot detection and variance summaries",
          parameters: [aeIdParam],
          responses: { "200": { description: "Stock count sessions list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createStockCount",
          summary: "Create a stock count session with cutoff timestamp and deterministic system stock snapshot",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Stock count session created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/counts/{count_id}": {
        get: {
          operationId: "getStockCount",
          summary: "Get stock count session detail and counted variance lines",
          parameters: [aeIdParam, uuidPathParam("count_id")],
          responses: { "200": { description: "Stock count session detail" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/counts/{count_id}/lines": {
        post: {
          operationId: "recordStockCountLines",
          summary: "Record first/second/recount physical quantities (supports snapshot refresh on recount)",
          parameters: [aeIdParam, uuidPathParam("count_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Stock count lines recorded" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/counts/{count_id}/review": {
        post: {
          operationId: "reviewOrApproveStockCount",
          summary: "Review, flag recount_required on stale snapshots, approve (Maker-Checker), or cancel a stock count session",
          parameters: [aeIdParam, uuidPathParam("count_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Stock count review/approval recorded" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/counts/{count_id}/post": {
        post: {
          operationId: "postStockCountVariance",
          summary: "Atomically post approved stock count variances: Append-Only Stock Adjustment + stock movements + balanced GL (Inventory Gain/Loss)",
          parameters: [aeIdParam, uuidPathParam("count_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Stock count variance posted (CLOUD_POSTED)" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/adjustments": {
        get: {
          operationId: "listStockAdjustments",
          summary: "List Append-Only posted stock adjustments",
          parameters: [aeIdParam],
          responses: { "200": { description: "Stock adjustments list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createAndPostStockAdjustment",
          summary: "Create and atomically post an Append-Only stock adjustment with FIFO/WAVG valuation and balanced GL",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Stock adjustment posted (CLOUD_POSTED)" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/stock": {
        get: {
          operationId: "getStockCard",
          summary: "Get warehouse stock balances and Append-Only stock movement card (cost fields masked for unauthorized roles)",
          parameters: [
            aeIdParam,
            { name: "warehouse_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
            { name: "item_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
          ],
          responses: { "200": { description: "Stock card and balances" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/valuation": {
        get: {
          operationId: "getInventoryValuation",
          summary: "Get FIFO/WAVG inventory valuation summary and open cost layer breakdown matching GL inventory control",
          parameters: [
            aeIdParam,
            { name: "warehouse_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
            { name: "item_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
          ],
          responses: { "200": { description: "Inventory valuation and cost layers" }, ...standardErrorResponses },
        },
      },
      // --- Batch 3 Final V1.0 Treasury, Expenses, Fixed Assets, FX, Period Close & Core Reports ---
      "/entities/{ae_id}/cash-accounts": {
        get: {
          operationId: "listCashAccounts",
          summary: "List cash accounts for the accounting entity",
          parameters: [aeIdParam],
          responses: { "200": { description: "Cash accounts list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createCashAccount",
          summary: "Create a cash account linked to a postable ledger account",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Cash account created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/bank-accounts": {
        get: {
          operationId: "listBankAccounts",
          summary: "List bank accounts for the accounting entity",
          parameters: [aeIdParam],
          responses: { "200": { description: "Bank accounts list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createBankAccount",
          summary: "Create a bank account linked to a postable ledger account",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Bank account created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/treasury-transfers": {
        get: {
          operationId: "listTreasuryTransfers",
          summary: "List cash/bank treasury transfers including cross-currency FX clearing leg info",
          parameters: [aeIdParam],
          responses: { "200": { description: "Treasury transfers list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createTreasuryTransfer",
          summary: "Create (and optionally post) an atomic dual-leg cash/bank treasury transfer",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Treasury transfer created or posted" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/treasury-transfers/{transfer_id}/post": {
        post: {
          operationId: "postTreasuryTransfer",
          summary: "Atomically post a draft treasury transfer (supports cross-currency FX clearing and realized FX gain/loss)",
          parameters: [aeIdParam, uuidPathParam("transfer_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Treasury transfer posted" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/treasury-transfers/{transfer_id}/reverse": {
        post: {
          operationId: "reverseTreasuryTransfer",
          summary: "Create an independent reversal journal entry for a posted treasury transfer",
          parameters: [aeIdParam, uuidPathParam("transfer_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Treasury transfer reversed" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/bank-reconciliations/imports": {
        get: {
          operationId: "listBankStatementImports",
          summary: "List imported bank statement batches with SHA-256 deduplication metadata",
          parameters: [aeIdParam, { name: "bank_account_id", in: "query", required: false, schema: { type: "string", format: "uuid" } }],
          responses: { "200": { description: "Bank statement imports list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "importBankStatement",
          summary: "Import a CSV or structured bank statement batch (SHA-256 deduplicated, zero GL posting)",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Bank statement imported" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/bank-reconciliations": {
        get: {
          operationId: "listBankReconciliations",
          summary: "List bank reconciliation sessions",
          parameters: [aeIdParam],
          responses: { "200": { description: "Bank reconciliation sessions" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createBankReconciliationSession",
          summary: "Open a bank reconciliation session for a bank account and period",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Bank reconciliation session created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/bank-reconciliations/{session_id}": {
        get: {
          operationId: "getBankReconciliation",
          summary: "Get bank reconciliation session detail with statement lines, book postings, and matches",
          parameters: [aeIdParam, uuidPathParam("session_id")],
          responses: { "200": { description: "Bank reconciliation detail" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/bank-reconciliations/{session_id}/match": {
        post: {
          operationId: "matchBankStatementLine",
          summary: "Match a bank statement line against 1 or more book postings (1:1, 1:N, partial) without modifying GL",
          parameters: [aeIdParam, uuidPathParam("session_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Statement line matched" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/bank-reconciliations/{session_id}/unmatch": {
        post: {
          operationId: "unmatchBankStatementLine",
          summary: "Unmatch a previously matched bank statement allocation with audit trail",
          parameters: [aeIdParam, uuidPathParam("session_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Statement line unmatched" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/bank-reconciliations/{session_id}/adjustments": {
        post: {
          operationId: "createBankReconciliationAdjustment",
          summary: "Create and post an explicit bank fee or interest income journal entry linked to reconciliation",
          parameters: [aeIdParam, uuidPathParam("session_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Bank adjustment posted" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/bank-reconciliations/{session_id}/transition": {
        post: {
          operationId: "transitionBankReconciliation",
          summary: "Maker-Checker transition for bank reconciliation session (review -> close -> reopen)",
          parameters: [aeIdParam, uuidPathParam("session_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Bank reconciliation transitioned" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/expenses": {
        get: {
          operationId: "listExpenses",
          summary: "List operating expense claims",
          parameters: [aeIdParam, { name: "status", in: "query", required: false, schema: { type: "string" } }],
          responses: { "200": { description: "Expense claims list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createExpenseClaim",
          summary: "Create a multi-line operating expense claim with duplicate detection warning",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Expense claim created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/expenses/{expense_id}": {
        get: {
          operationId: "getExpense",
          summary: "Get operating expense claim detail with lines",
          parameters: [aeIdParam, uuidPathParam("expense_id")],
          responses: { "200": { description: "Expense claim detail" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/expenses/{expense_id}/transition": {
        post: {
          operationId: "transitionExpenseClaim",
          summary: "Submit, approve/reject (Maker-Checker), or post an operating expense claim",
          parameters: [aeIdParam, uuidPathParam("expense_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Expense claim transitioned" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/expenses/{expense_id}/reimburse": {
        post: {
          operationId: "reimburseExpenseClaim",
          summary: "Settle a posted payable expense claim from cash or bank without duplicating the expense debit",
          parameters: [aeIdParam, uuidPathParam("expense_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Expense claim reimbursed" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/expenses/{expense_id}/reverse": {
        post: {
          operationId: "reverseExpenseClaim",
          summary: "Create an independent reversal journal entry for a posted expense claim",
          parameters: [aeIdParam, uuidPathParam("expense_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Expense claim reversed" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fixed-assets/categories": {
        get: {
          operationId: "listFixedAssetCategories",
          summary: "List fixed asset categories and GL mappings",
          parameters: [aeIdParam],
          responses: { "200": { description: "Fixed asset categories" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createFixedAssetCategory",
          summary: "Create a fixed asset category with asset, accum depr, expense, and disposal accounts",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Fixed asset category created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fixed-assets": {
        get: {
          operationId: "listFixedAssets",
          summary: "List fixed assets with NBV and status",
          parameters: [aeIdParam],
          responses: { "200": { description: "Fixed assets register" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createFixedAsset",
          summary: "Register a fixed asset (enforces capitalization source deduplication)",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Fixed asset registered" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fixed-assets/{asset_id}": {
        get: {
          operationId: "getFixedAsset",
          summary: "Get fixed asset detail including components, depreciation schedule history, and disposal",
          parameters: [aeIdParam, uuidPathParam("asset_id")],
          responses: { "200": { description: "Fixed asset detail" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fixed-assets/{asset_id}/capitalize": {
        post: {
          operationId: "capitalizeFixedAsset",
          summary: "Capitalize a proposed fixed asset to GL and activate for depreciation",
          parameters: [aeIdParam, uuidPathParam("asset_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Fixed asset capitalized" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fixed-assets/{asset_id}/status": {
        post: {
          operationId: "transitionFixedAssetStatus",
          summary: "Transition fixed asset status (active / impaired / suspended)",
          parameters: [aeIdParam, uuidPathParam("asset_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Fixed asset status updated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fixed-assets/{asset_id}/dispose": {
        post: {
          operationId: "disposeFixedAsset",
          summary: "Atomically dispose of a fixed asset once (clears Cost + Accum Depr, recognizes proceeds and Gain/Loss)",
          parameters: [aeIdParam, uuidPathParam("asset_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Fixed asset disposed" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/reports/fixed-assets-reconciliation": {
        get: {
          operationId: "getFixedAssetsReconciliation",
          summary: "Fail-closed Fixed Assets NBV vs GL reconciliation view",
          parameters: [aeIdParam],
          responses: { "200": { description: "Fixed assets reconciliation report" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/depreciation-runs": {
        get: {
          operationId: "listDepreciationRuns",
          summary: "List straight-line monthly depreciation runs",
          parameters: [aeIdParam],
          responses: { "200": { description: "Depreciation runs list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createDepreciationRun",
          summary: "Calculate a period straight-line depreciation preview run (respects in-service date and salvage cap)",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Depreciation run calculated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/depreciation-runs/{run_id}": {
        get: {
          operationId: "getDepreciationRun",
          summary: "Get depreciation run detail and asset-level lines",
          parameters: [aeIdParam, uuidPathParam("run_id")],
          responses: { "200": { description: "Depreciation run detail" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/depreciation-runs/{run_id}/transition": {
        post: {
          operationId: "transitionDepreciationRun",
          summary: "Maker-Checker transition for depreciation run (review -> approve -> post -> close)",
          parameters: [aeIdParam, uuidPathParam("run_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Depreciation run transitioned" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/depreciation-runs/{run_id}/reverse": {
        post: {
          operationId: "reverseDepreciationRun",
          summary: "Create an independent reversal journal entry for a posted depreciation run",
          parameters: [aeIdParam, uuidPathParam("run_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Depreciation run reversed" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/exchange-rate-proposals": {
        get: {
          operationId: "listExchangeRateProposals",
          summary: "List Maker-Checker exchange rate proposals",
          parameters: [aeIdParam],
          responses: { "200": { description: "Exchange rate proposals list" }, ...standardErrorResponses },
        },
        post: {
          operationId: "proposeExchangeRate",
          summary: "Submit an exchange rate proposal for Maker-Checker review",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Exchange rate proposal created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/exchange-rate-proposals/{proposal_id}/review": {
        post: {
          operationId: "reviewExchangeRateProposal",
          summary: "Approve or reject an exchange rate proposal (blocks self-approval; appends to Append-Only exchange_rates on approval)",
          parameters: [aeIdParam, uuidPathParam("proposal_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Exchange rate proposal reviewed" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fx-revaluations": {
        get: {
          operationId: "listFxRevaluationBatches",
          summary: "List monetary-only FX revaluation batches",
          parameters: [aeIdParam],
          responses: { "200": { description: "FX revaluation batches" }, ...standardErrorResponses },
        },
        post: {
          operationId: "createFxRevaluationBatch",
          summary: "Calculate a monetary-only period-end unrealized FX revaluation batch (strictly excludes non-monetary items)",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "FX revaluation batch calculated" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fx-revaluations/{batch_id}": {
        get: {
          operationId: "getFxRevaluationBatch",
          summary: "Get FX revaluation batch detail and monetary account deltas",
          parameters: [aeIdParam, uuidPathParam("batch_id")],
          responses: { "200": { description: "FX revaluation batch detail" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fx-revaluations/{batch_id}/transition": {
        post: {
          operationId: "transitionFxRevaluationBatch",
          summary: "Maker-Checker transition for FX revaluation batch (review -> approve -> post)",
          parameters: [aeIdParam, uuidPathParam("batch_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "FX revaluation batch transitioned" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fx-revaluations/{batch_id}/reverse": {
        post: {
          operationId: "reverseFxRevaluationBatch",
          summary: "Create an independent reversal journal entry for a posted FX revaluation batch",
          parameters: [aeIdParam, uuidPathParam("batch_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "FX revaluation batch reversed" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fiscal-periods": {
        get: {
          operationId: "listFiscalPeriodsDetail",
          summary: "List fiscal periods with closing checklist snapshots and lock metadata",
          parameters: [aeIdParam],
          responses: { "200": { description: "Fiscal periods list" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fiscal-periods/{period_id}/close-preview": {
        get: {
          operationId: "previewFiscalPeriodClose",
          summary: "Compute live fail-closed closing checklist snapshot for a fiscal period",
          parameters: [aeIdParam, uuidPathParam("period_id")],
          responses: { "200": { description: "Fiscal period closing checklist preview" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fiscal-periods/{period_id}/close": {
        post: {
          operationId: "closeFiscalPeriod",
          summary: "Lock row with FOR UPDATE and close fiscal period after validating checklist (or authorized time-bounded exception override)",
          parameters: [aeIdParam, uuidPathParam("period_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Fiscal period closed" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fiscal-periods/{period_id}/annual-close": {
        post: {
          operationId: "annualCloseFiscalPeriod",
          summary: "Post separate year-end P&L closing entry into Retained Earnings without overwriting historical entries",
          parameters: [aeIdParam, uuidPathParam("period_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Annual closing entry posted" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fiscal-periods/{period_id}/reopen-requests": {
        post: {
          operationId: "requestReopenFiscalPeriod",
          summary: "Submit a Maker reopen request for a closed fiscal period",
          parameters: [aeIdParam, uuidPathParam("period_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "201": { description: "Fiscal period reopen request created" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fiscal-periods/{period_id}/reopen": {
        post: {
          operationId: "reopenFiscalPeriod",
          summary: "Maker-Checker audited reopen of a closed fiscal period (blocks locked periods; appends fiscal_period_reopen_logs)",
          parameters: [aeIdParam, uuidPathParam("period_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Fiscal period reopened" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/fiscal-periods/{period_id}/lock": {
        post: {
          operationId: "lockFiscalPeriod",
          summary: "Owner-only hard lock of a closed fiscal period",
          parameters: [aeIdParam, uuidPathParam("period_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: commandRequestBody,
          responses: { "200": { description: "Fiscal period permanently locked" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/reports/trial-balance/extended": {
        get: {
          operationId: "getExtendedTrialBalance",
          summary: "Server-computed extended trial balance with opening, period debit/credit, and closing base minor totals",
          parameters: [
            aeIdParam,
            { name: "fiscal_period_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
            { name: "start_date", in: "query", required: false, schema: { type: "string", format: "date" } },
            { name: "end_date", in: "query", required: false, schema: { type: "string", format: "date" } },
            { name: "as_of_date", in: "query", required: false, schema: { type: "string", format: "date" } },
          ],
          responses: { "200": { description: "Extended trial balance" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/reports/income-statement": {
        get: {
          operationId: "getIncomeStatement",
          summary: "Server-computed Income Statement (Revenue - Expenses = Net Income) with explicit unclassified accounts",
          parameters: [
            aeIdParam,
            { name: "fiscal_period_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
            { name: "start_date", in: "query", required: false, schema: { type: "string", format: "date" } },
            { name: "end_date", in: "query", required: false, schema: { type: "string", format: "date" } },
          ],
          responses: { "200": { description: "Income statement" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/reports/balance-sheet": {
        get: {
          operationId: "getBalanceSheet",
          summary: "Server-computed Balance Sheet (Assets = Liabilities + Equity + Unclosed Current Earnings, zero double counting)",
          parameters: [
            aeIdParam,
            { name: "fiscal_period_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
            { name: "as_of_date", in: "query", required: false, schema: { type: "string", format: "date" } },
          ],
          responses: { "200": { description: "Balance sheet" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/reports/general-ledger": {
        get: {
          operationId: "getGeneralLedgerStatement",
          summary: "Server-computed General Ledger Statement with chronological running balance and JE drill-down",
          parameters: [
            aeIdParam,
            { name: "account_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
            { name: "start_date", in: "query", required: false, schema: { type: "string", format: "date" } },
            { name: "end_date", in: "query", required: false, schema: { type: "string", format: "date" } },
          ],
          responses: { "200": { description: "General ledger statement" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/reports/cash-flow": {
        get: {
          operationId: "getCashFlowStatement",
          summary: "Server-computed Cash Flow Statement excluding internal treasury transfers (Opening + Net = Closing === GL Cash)",
          parameters: [
            aeIdParam,
            { name: "fiscal_period_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
            { name: "start_date", in: "query", required: false, schema: { type: "string", format: "date" } },
            { name: "end_date", in: "query", required: false, schema: { type: "string", format: "date" } },
          ],
          responses: { "200": { description: "Cash flow statement" }, ...standardErrorResponses },
        },
      },
      "/entities/{ae_id}/reports/export-csv": {
        post: {
          operationId: "exportFinancialReportCsv",
          summary: "Generate formula-injection-safe UTF-8 BOM CSV export with localized AR/EN headers and Append-Only audit log",
          parameters: [aeIdParam],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object" } } },
          },
          responses: { "200": { description: "Formula-safe CSV payload" }, ...standardErrorResponses },
        },
      },
      // --- Wave 2A: Self-Registration, 3-Mode Onboarding & Team Invitations ---
      "/me/workspaces": {
        get: {
          operationId: "getMeWorkspaces",
          summary: "Discover caller's active workspaces, accounting entities, and verified-email pending invitations",
          responses: {
            "200": {
              description: "Workspaces, entities, and pending invitations summary",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/MeWorkspacesResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/onboarding/bootstrap": {
        post: {
          operationId: "bootstrapOnboardingWorkspace",
          summary: "Atomically bootstrap a new workspace/accounting entity in PERSONAL, SMALL_BUSINESS, or ENTERPRISE mode",
          parameters: [idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/OnboardingBootstrapRequest" },
              },
            },
          },
          responses: {
            "201": {
              description: "Workspace & accounting entity bootstrapped",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/OnboardingBootstrapResponseEnvelope" },
                },
              },
            },
            "200": {
              description: "Idempotent replay returned",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/OnboardingBootstrapResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/profile-mode": {
        patch: {
          operationId: "updateEntityProfileMode",
          summary: "Switch accounting entity profile mode (PERSONAL / SMALL_BUSINESS / ENTERPRISE) with additive CoA & posting_maps seeding",
          parameters: [aeIdParam],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/UpdateProfileModeRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Entity profile mode updated",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/UpdateProfileModeResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/invitations": {
        get: {
          operationId: "listEntityInvitations",
          summary: "List invitations for the accounting entity (token hashes strictly excluded)",
          parameters: [aeIdParam],
          responses: {
            "200": {
              description: "Entity invitations list",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ListEntityInvitationsResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
        post: {
          operationId: "createEntityInvitation",
          summary: "Create a team invitation (SHA-256 token hash persisted; high-entropy plaintext invite_token returned once only on 201)",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CreateInvitationRequest" },
              },
            },
          },
          responses: {
            "201": {
              description: "Invitation created with one-time invite_token",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/CreateInvitationResponseEnvelope" },
                },
              },
            },
            "200": {
              description: "Idempotent replay with token redacted",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/CreateInvitationResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/invitations/{invitation_id}/revoke": {
        post: {
          operationId: "revokeEntityInvitation",
          summary: "Revoke an active PENDING invitation for the accounting entity",
          parameters: [aeIdParam, uuidPathParam("invitation_id")],
          responses: {
            "200": {
              description: "Invitation revoked",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/RevokeInvitationResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/invitations/accept": {
        post: {
          operationId: "acceptInvitation",
          summary: "Accept a team invitation using one-time invite_token and verified matching Firebase email",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/AcceptInvitationRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Invitation accepted and membership activated",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/AcceptInvitationResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/members": {
        get: {
          operationId: "listEntityMembers",
          summary: "List active and historical accounting entity members and their roles",
          parameters: [aeIdParam],
          responses: {
            "200": {
              description: "Accounting entity members list",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ListEntityMembersResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/members/{membership_id}": {
        patch: {
          operationId: "updateEntityMember",
          summary: "Update member role or status (enforces Last-Active-Owner 409 guard and anti-privilege-escalation)",
          parameters: [aeIdParam, uuidPathParam("membership_id")],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/UpdateMemberRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Entity member updated and workspace membership synchronized",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/UpdateMemberResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/items/by-barcode/{barcode}": {
        get: {
          operationId: "lookupItemByBarcode",
          summary: "Scan barcode and resolve item master data, packaging UOM conversions & pricing",
          parameters: [aeIdParam, stringPathParam("barcode")],
          responses: {
            "200": {
              description: "Item barcode resolved",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/BarcodeLookupResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/items/{item_id}/barcodes": {
        post: {
          operationId: "registerItemBarcode",
          summary: "Register new barcode or packaging multiplier for item",
          parameters: [aeIdParam, uuidPathParam("item_id"), idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CreateItemBarcodeRequest" },
              },
            },
          },
          responses: {
            "201": {
              description: "Item barcode registered",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ItemBarcodeResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/batches": {
        get: {
          operationId: "listItemBatches",
          summary: "List batches/lots filtered by item, warehouse, or status",
          parameters: [
            aeIdParam,
            { name: "item_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
            { name: "warehouse_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
            { name: "status", in: "query", required: false, schema: { type: "string", enum: ["ACTIVE", "EXPIRED", "DEPLETED", "QUARANTINED"] } },
          ],
          responses: {
            "200": {
              description: "List of batches/lots",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/BatchListResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
        post: {
          operationId: "createItemBatch",
          summary: "Create new batch/lot with lot_number, received_date, and expiry_date",
          parameters: [aeIdParam, idempotencyHeaderParam, requestHashHeaderParam],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CreateBatchRequest" },
              },
            },
          },
          responses: {
            "201": {
              description: "Batch created",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/BatchResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/batches/{batch_id}": {
        patch: {
          operationId: "updateItemBatch",
          summary: "Update batch status (quarantine/active/expired), expiry date, or quantities",
          parameters: [aeIdParam, uuidPathParam("batch_id")],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/UpdateBatchRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Batch updated",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/BatchResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/batches/fefo-allocate-preview": {
        post: {
          operationId: "previewFefoAllocation",
          summary: "Deterministic simulation of First-Expired, First-Out batch allocation without state mutation",
          parameters: [aeIdParam],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/FefoAllocatePreviewRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "FEFO allocation preview result",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/FefoAllocatePreviewResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/me/notification-preferences": {
        get: {
          operationId: "getMyNotificationPreferences",
          summary: "Get current caller M51 notification preferences (global or entity-scoped)",
          parameters: [
            { name: "accounting_entity_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": {
              description: "Notification preferences",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/NotificationPreferencesResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
        put: {
          operationId: "updateMyNotificationPreferences",
          summary: "Update current caller M51 notification preferences",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/NotificationPreferencesRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Updated notification preferences",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/NotificationPreferencesResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/me/notifications": {
        get: {
          operationId: "listMyNotifications",
          summary: "List notifications feed for current user principal",
          parameters: [
            { name: "accounting_entity_id", in: "query", required: false, schema: { type: "string", format: "uuid" } },
            { name: "status", in: "query", required: false, schema: { type: "string", enum: ["unread", "read", "dismissed"] } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200 } },
          ],
          responses: {
            "200": {
              description: "List of notifications",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/NotificationListResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/me/notifications/{notification_id}/read": {
        post: {
          operationId: "markMyNotificationRead",
          summary: "Mark specific notification as read",
          parameters: [uuidPathParam("notification_id")],
          responses: {
            "200": {
              description: "Notification marked as read",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/NotificationResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/me/notifications/{notification_id}/dismiss": {
        post: {
          operationId: "dismissMyNotification",
          summary: "Dismiss specific notification",
          parameters: [uuidPathParam("notification_id")],
          responses: {
            "200": {
              description: "Notification dismissed",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/NotificationResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/me/notifications/read-all": {
        post: {
          operationId: "markAllMyNotificationsRead",
          summary: "Mark all unread notifications as read for current user principal",
          responses: {
            "200": {
              description: "All notifications marked as read",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ReadAllNotificationsResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
      "/entities/{ae_id}/notifications/evaluate-alerts": {
        post: {
          operationId: "evaluateAlerts",
          summary: "Evaluate expiry/reorder alerts and emit idempotent notifications to entity members",
          parameters: [aeIdParam],
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/EvaluateAlertsRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Evaluated alerts result",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/EvaluateAlertsResponseEnvelope" },
                },
              },
            },
            ...standardErrorResponses,
          },
        },
      },
    },
    components: {
      securitySchemes: {
        FirebaseBearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "Firebase JWT (verified via Firebase Admin SDK checkRevoked=true; anonymous forbidden)",
        },
      },
      schemas: {
        CommandEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["command_id", "execution_mode", "schema_version", "payload"],
          properties: {
            command_id: { type: "string", format: "uuid" },
            execution_mode: {
              type: "string",
              enum: ["STANDALONE_LOCAL", "CLOUD_LINKED_LOCAL_DRAFT", "CLOUD_LINKED_ONLINE_CENTRAL"],
            },
            local_operation_id: { type: "string", format: "uuid" },
            resource_id: { type: "string", format: "uuid" },
            expected_version: { type: "integer", minimum: 1 },
            base_server_version: { type: "integer", minimum: 1 },
            schema_version: { type: "integer", minimum: 1 },
            payload: { type: "object" },
          },
        },
        DocumentAttribution: {
          type: "object",
          additionalProperties: false,
          required: [
            "document_number",
            "entity",
            "created_by",
            "created_at_utc",
            "updated_by",
            "updated_at_utc",
            "approved_by",
            "approved_at_utc",
          ],
          properties: {
            document_number: { type: "string" },
            entity: {
              type: "object",
              additionalProperties: false,
              required: [
                "accounting_entity_id",
                "accounting_entity_name",
                "legal_entity_id",
                "legal_entity_name",
                "legal_registration_no",
                "tax_registration_no",
                "site_id",
                "site_code",
                "site_name",
                "entity_timezone",
              ],
              properties: {
                accounting_entity_id: { type: "string", format: "uuid" },
                accounting_entity_name: { type: "string" },
                legal_entity_id: { type: ["string", "null"], format: "uuid" },
                legal_entity_name: { type: ["string", "null"] },
                legal_registration_no: { type: ["string", "null"] },
                tax_registration_no: { type: ["string", "null"] },
                site_id: { type: ["string", "null"], format: "uuid" },
                site_code: { type: ["string", "null"] },
                site_name: { type: ["string", "null"] },
                entity_timezone: { type: "string" },
              },
            },
            created_by: { $ref: "#/components/schemas/ActorSnapshot" },
            created_at_utc: { type: "string", format: "date-time" },
            updated_by: { $ref: "#/components/schemas/ActorSnapshot" },
            updated_at_utc: { type: "string", format: "date-time" },
            approved_by: { oneOf: [{ $ref: "#/components/schemas/ActorSnapshot" }, { type: "null" }] },
            approved_at_utc: { type: ["string", "null"], format: "date-time" },
          },
        },
        ActorSnapshot: {
          type: "object",
          additionalProperties: false,
          required: ["user_id", "username", "display_name", "role_code"],
          properties: {
            user_id: { type: "string", format: "uuid" },
            username: { type: "string" },
            display_name: { type: "string" },
            role_code: { type: "string", enum: ["owner", "admin", "accountant", "operator", "viewer"] },
          },
        },
        CanonicalErrorCode: {
          type: "string",
          enum: errorCodes,
        },
        ResponseMeta: {
          type: "object",
          additionalProperties: false,
          required: ["correlation_id", "trace_id", "request_id"],
          properties: {
            correlation_id: { type: "string", minLength: 4, maxLength: 128 },
            trace_id: { type: "string", minLength: 4, maxLength: 128 },
            request_id: { type: "string", minLength: 4, maxLength: 128 },
          },
        },
        EntityProfileMode: {
          type: "string",
          enum: ["PERSONAL", "SMALL_BUSINESS", "ENTERPRISE"],
        },
        RoleCode: {
          type: "string",
          enum: ["owner", "admin", "accountant", "operator", "viewer"],
        },
        MemberStatus: {
          type: "string",
          enum: ["active", "suspended", "revoked"],
        },
        SupportedCurrencyCode: {
          type: "string",
          description:
            "Currently supported ISO-4217 currency subset with verified 0/2/3 minor unit scales (not a full global ISO-4217 registry).",
          enum: [...SUPPORTED_ISO_4217_CODES],
        },
        OnboardingBootstrapRequest: {
          type: "object",
          additionalProperties: false,
          required: ["entity_name", "entity_profile_mode", "base_currency_code"],
          properties: {
            workspace_id: { type: "string", format: "uuid" },
            workspace_name: {
              type: "string",
              minLength: 2,
              maxLength: 120,
              description: "Workspace name when creating a new workspace (defaults to entity_name if omitted).",
            },
            entity_name: {
              type: "string",
              minLength: 2,
              maxLength: 120,
              description: "Accounting entity / ledger display name (persisted on accounting_entities.display_name).",
            },
            entity_profile_mode: { $ref: "#/components/schemas/EntityProfileMode" },
            base_currency_code: { $ref: "#/components/schemas/SupportedCurrencyCode" },
            entity_timezone: { type: "string", minLength: 2, maxLength: 64, default: "UTC" },
            legal_name: {
              type: "string",
              minLength: 2,
              maxLength: 160,
              description: "Official legal entity name; required whenever country_code or tax_number is supplied.",
            },
            tax_number: {
              type: "string",
              minLength: 2,
              maxLength: 64,
              description: "Tax/VAT registration number persisted to legal_entities.tax_registration_number.",
            },
            country_code: { type: "string", pattern: "^[A-Z]{2}$" },
            fiscal_year_code: { type: "string", pattern: "^[A-Za-z0-9_-]{2,24}$" },
            fiscal_period_start_date: { type: "string", format: "date" },
            fiscal_period_end_date: { type: "string", format: "date" },
            display_name: {
              type: "string",
              minLength: 1,
              maxLength: 120,
              description: "Caller user profile display name (principals.display_name), distinct from entity_name.",
            },
          },
        },
        OnboardingBootstrapResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "object",
              additionalProperties: false,
              required: [
                "principal_id",
                "workspace",
                "accounting_entity",
                "legal_entity_id",
                "tax_number",
                "main_site_id",
                "coa_accounts_created",
                "posting_maps_created",
                "fiscal_periods_created",
                "role_code",
                "replayed",
              ],
              properties: {
                principal_id: { type: "string", format: "uuid" },
                workspace: {
                  type: "object",
                  additionalProperties: false,
                  required: ["id", "display_name", "workspace_type", "created_new"],
                  properties: {
                    id: { type: "string", format: "uuid" },
                    display_name: { type: "string" },
                    workspace_type: { type: "string" },
                    created_new: { type: "boolean" },
                  },
                },
                accounting_entity: {
                  type: "object",
                  additionalProperties: false,
                  required: [
                    "id",
                    "workspace_id",
                    "entity_name",
                    "display_name",
                    "entity_type",
                    "entity_profile_mode",
                    "feature_flags",
                    "setup_state",
                    "base_currency_code",
                    "base_currency_minor_unit_scale",
                    "entity_timezone",
                  ],
                  properties: {
                    id: { type: "string", format: "uuid" },
                    workspace_id: { type: "string", format: "uuid" },
                    entity_name: { type: "string" },
                    display_name: { type: "string" },
                    entity_type: { type: "string", enum: ["personal", "business"] },
                    entity_profile_mode: { $ref: "#/components/schemas/EntityProfileMode" },
                    feature_flags: { type: "object", additionalProperties: { type: "boolean" } },
                    setup_state: { type: "string" },
                    base_currency_code: { $ref: "#/components/schemas/SupportedCurrencyCode" },
                    base_currency_minor_unit_scale: { type: "integer", enum: [0, 2, 3] },
                    entity_timezone: { type: "string" },
                  },
                },
                legal_entity_id: { type: ["string", "null"], format: "uuid" },
                tax_number: { type: ["string", "null"] },
                main_site_id: { type: "string", format: "uuid" },
                coa_accounts_created: { type: "integer", minimum: 0 },
                posting_maps_created: { type: "integer", minimum: 0 },
                fiscal_periods_created: { type: "integer", minimum: 0 },
                role_code: { $ref: "#/components/schemas/RoleCode" },
                replayed: { type: "boolean" },
              },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        MeWorkspacesResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "object",
              additionalProperties: false,
              required: ["requires_onboarding", "principal", "workspaces", "pending_invitations"],
              properties: {
                requires_onboarding: { type: "boolean" },
                principal: {
                  oneOf: [
                    { type: "null" },
                    {
                      type: "object",
                      additionalProperties: false,
                      required: ["id", "firebase_uid", "username", "display_name", "email", "preferred_timezone"],
                      properties: {
                        id: { type: "string", format: "uuid" },
                        firebase_uid: { type: "string" },
                        username: { type: "string" },
                        display_name: { type: "string" },
                        email: { type: "string" },
                        preferred_timezone: { type: "string" },
                      },
                    },
                  ],
                },
                workspaces: { type: "array", items: { type: "object" } },
                pending_invitations: { type: "array", items: { type: "object" } },
              },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        UpdateProfileModeRequest: {
          type: "object",
          additionalProperties: false,
          required: ["entity_profile_mode"],
          properties: {
            entity_profile_mode: { $ref: "#/components/schemas/EntityProfileMode" },
          },
        },
        UpdateProfileModeResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "object",
              additionalProperties: false,
              required: [
                "accounting_entity_id",
                "previous_profile_mode",
                "entity_profile_mode",
                "entity_type",
                "feature_flags",
                "version",
                "coa_accounts_added",
                "posting_maps_added",
              ],
              properties: {
                accounting_entity_id: { type: "string", format: "uuid" },
                previous_profile_mode: { $ref: "#/components/schemas/EntityProfileMode" },
                entity_profile_mode: { $ref: "#/components/schemas/EntityProfileMode" },
                entity_type: { type: "string", enum: ["personal", "business"] },
                feature_flags: { type: "object", additionalProperties: { type: "boolean" } },
                version: { type: "integer", minimum: 1 },
                coa_accounts_added: { type: "integer", minimum: 0 },
                posting_maps_added: { type: "integer", minimum: 0 },
              },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        CreateInvitationRequest: {
          type: "object",
          additionalProperties: false,
          required: ["invited_email", "role_code"],
          properties: {
            invited_email: { type: "string", format: "email", minLength: 3, maxLength: 320 },
            role_code: { $ref: "#/components/schemas/RoleCode" },
            expires_in_hours: { type: "integer", minimum: 1, maximum: 720, default: 72 },
          },
        },
        CreateInvitationResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "resource_id", "data", "effects", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            resource_id: { type: "string", format: "uuid" },
            data: {
              type: "object",
              additionalProperties: false,
              required: [
                "id",
                "workspace_id",
                "accounting_entity_id",
                "invited_email",
                "role_code",
                "status",
                "expires_at",
                "created_at",
                "invite_token",
                "token_redacted_on_replay",
                "replayed",
              ],
              properties: {
                id: { type: "string", format: "uuid" },
                workspace_id: { type: "string", format: "uuid" },
                accounting_entity_id: { type: "string", format: "uuid" },
                invited_email: { type: "string", format: "email" },
                role_code: { $ref: "#/components/schemas/RoleCode" },
                status: { type: "string", enum: ["PENDING", "ACCEPTED", "REVOKED", "EXPIRED"] },
                expires_at: { type: "string", format: "date-time" },
                created_at: { type: "string", format: "date-time" },
                invite_token: { type: ["string", "null"] },
                token_redacted_on_replay: { type: "boolean" },
                replayed: { type: "boolean" },
              },
            },
            effects: { type: "array", items: { type: "object" } },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        ListEntityInvitationsResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "object",
              additionalProperties: false,
              required: ["accounting_entity_id", "invitations"],
              properties: {
                accounting_entity_id: { type: "string", format: "uuid" },
                invitations: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: [
                      "id",
                      "workspace_id",
                      "accounting_entity_id",
                      "invited_email",
                      "role_code",
                      "status",
                      "invited_by_principal_id",
                      "accepted_by_principal_id",
                      "accepted_at",
                      "revoked_at",
                      "expires_at",
                      "created_at",
                    ],
                    properties: {
                      id: { type: "string", format: "uuid" },
                      workspace_id: { type: "string", format: "uuid" },
                      accounting_entity_id: { type: "string", format: "uuid" },
                      invited_email: { type: "string", format: "email" },
                      role_code: { $ref: "#/components/schemas/RoleCode" },
                      status: { type: "string", enum: ["PENDING", "ACCEPTED", "REVOKED", "EXPIRED"] },
                      invited_by_principal_id: { type: "string", format: "uuid" },
                      accepted_by_principal_id: { type: ["string", "null"], format: "uuid" },
                      accepted_at: { type: ["string", "null"], format: "date-time" },
                      revoked_at: { type: ["string", "null"], format: "date-time" },
                      expires_at: { type: "string", format: "date-time" },
                      created_at: { type: "string", format: "date-time" },
                    },
                  },
                },
              },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        RevokeInvitationResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "object",
              additionalProperties: false,
              required: [
                "id",
                "workspace_id",
                "accounting_entity_id",
                "invited_email",
                "role_code",
                "status",
                "revoked_at",
                "expires_at",
                "created_at",
              ],
              properties: {
                id: { type: "string", format: "uuid" },
                workspace_id: { type: "string", format: "uuid" },
                accounting_entity_id: { type: "string", format: "uuid" },
                invited_email: { type: "string", format: "email" },
                role_code: { $ref: "#/components/schemas/RoleCode" },
                status: { type: "string", enum: ["REVOKED"] },
                revoked_at: { type: "string", format: "date-time" },
                expires_at: { type: "string", format: "date-time" },
                created_at: { type: "string", format: "date-time" },
              },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        AcceptInvitationRequest: {
          type: "object",
          additionalProperties: false,
          required: ["invite_token"],
          properties: {
            invite_token: { type: "string", minLength: 16, maxLength: 256 },
            display_name: { type: "string", minLength: 1, maxLength: 120 },
          },
        },
        AcceptInvitationResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "object",
              additionalProperties: false,
              required: [
                "invitation_id",
                "workspace_id",
                "accounting_entity_id",
                "accounting_entity_name",
                "entity_profile_mode",
                "base_currency_code",
                "role_code",
                "membership_id",
                "principal_id",
                "status",
              ],
              properties: {
                invitation_id: { type: "string", format: "uuid" },
                workspace_id: { type: "string", format: "uuid" },
                accounting_entity_id: { type: "string", format: "uuid" },
                accounting_entity_name: { type: "string" },
                entity_profile_mode: { $ref: "#/components/schemas/EntityProfileMode" },
                base_currency_code: { $ref: "#/components/schemas/SupportedCurrencyCode" },
                role_code: { $ref: "#/components/schemas/RoleCode" },
                membership_id: { type: "string", format: "uuid" },
                principal_id: { type: "string", format: "uuid" },
                status: { type: "string", enum: ["ACCEPTED"] },
              },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        ListEntityMembersResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "object",
              additionalProperties: false,
              required: ["accounting_entity_id", "members"],
              properties: {
                accounting_entity_id: { type: "string", format: "uuid" },
                members: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: [
                      "membership_id",
                      "accounting_entity_id",
                      "principal_id",
                      "username",
                      "display_name",
                      "email",
                      "role_code",
                      "status",
                      "created_at_utc",
                      "updated_at_utc",
                    ],
                    properties: {
                      membership_id: { type: "string", format: "uuid" },
                      accounting_entity_id: { type: "string", format: "uuid" },
                      principal_id: { type: "string", format: "uuid" },
                      username: { type: "string" },
                      display_name: { type: "string" },
                      email: { type: "string", format: "email" },
                      role_code: { $ref: "#/components/schemas/RoleCode" },
                      status: { $ref: "#/components/schemas/MemberStatus" },
                      created_at_utc: { type: "string", format: "date-time" },
                      updated_at_utc: { type: "string", format: "date-time" },
                    },
                  },
                },
              },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        UpdateMemberRequest: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            role_code: { $ref: "#/components/schemas/RoleCode" },
            status: { $ref: "#/components/schemas/MemberStatus" },
          },
        },
        UpdateMemberResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "object",
              additionalProperties: false,
              required: [
                "membership_id",
                "accounting_entity_id",
                "principal_id",
                "role_code",
                "status",
                "workspace_membership",
                "updated_at_utc",
              ],
              properties: {
                membership_id: { type: "string", format: "uuid" },
                accounting_entity_id: { type: "string", format: "uuid" },
                principal_id: { type: "string", format: "uuid" },
                role_code: { $ref: "#/components/schemas/RoleCode" },
                status: { $ref: "#/components/schemas/MemberStatus" },
                workspace_membership: { type: ["object", "null"] },
                updated_at_utc: { type: "string", format: "date-time" },
              },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        CreateItemBarcodeRequest: {
          type: "object",
          additionalProperties: false,
          required: ["barcode"],
          properties: {
            barcode: { type: "string", minLength: 1, maxLength: 64 },
            barcode_format: { type: "string", minLength: 1, maxLength: 32, default: "EAN13" },
            is_primary: { type: "boolean", default: false },
            package_name: { type: ["string", "null"] },
            uom_id: { type: ["string", "null"], format: "uuid" },
            conversion_numerator: { type: "string", pattern: "^[1-9][0-9]{0,18}$", default: "1" },
            conversion_denominator: { type: "string", pattern: "^[1-9][0-9]{0,18}$", default: "1" },
            unit_price_minor: { type: ["string", "null"], pattern: "^[0-9]{1,18}$" },
            unit_cost_minor: { type: ["string", "null"], pattern: "^[0-9]{1,18}$" },
            is_active: { type: "boolean", default: true },
          },
        },
        ItemBarcodeOutput: {
          type: "object",
          additionalProperties: false,
          required: [
            "id", "accounting_entity_id", "item_id", "barcode", "barcode_format",
            "is_primary", "package_name", "uom_id", "conversion_numerator",
            "conversion_denominator", "unit_price_minor", "is_active", "created_at_utc"
          ],
          properties: {
            id: { type: "string", format: "uuid" },
            accounting_entity_id: { type: "string", format: "uuid" },
            item_id: { type: "string", format: "uuid" },
            barcode: { type: "string" },
            barcode_format: { type: "string" },
            is_primary: { type: "boolean" },
            package_name: { type: ["string", "null"] },
            uom_id: { type: ["string", "null"], format: "uuid" },
            conversion_numerator: { type: "string" },
            conversion_denominator: { type: "string" },
            unit_price_minor: { type: ["string", "null"] },
            unit_cost_minor: { type: ["string", "null"] },
            is_active: { type: "boolean" },
            created_at_utc: { type: "string", format: "date-time" },
          },
        },
        ItemBarcodeResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: { $ref: "#/components/schemas/ItemBarcodeOutput" },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        BarcodeLookupResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "object",
              additionalProperties: false,
              required: ["barcode", "item"],
              properties: {
                barcode: { $ref: "#/components/schemas/ItemBarcodeOutput" },
                item: { type: "object" },
              },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        CreateBatchRequest: {
          type: "object",
          additionalProperties: false,
          required: ["item_id", "warehouse_id", "lot_number", "quantity_on_hand_scaled", "received_date"],
          properties: {
            item_id: { type: "string", format: "uuid" },
            warehouse_id: { type: "string", format: "uuid" },
            lot_number: { type: "string", minLength: 1, maxLength: 128 },
            status: { type: "string", enum: ["ACTIVE", "EXPIRED", "DEPLETED", "QUARANTINED"], default: "ACTIVE" },
            quantity_on_hand_scaled: { type: "string", pattern: "^[0-9]{1,18}$" },
            reserved_quantity_scaled: { type: "string", pattern: "^[0-9]{1,18}$", default: "0" },
            unit_scale: { type: "integer", minimum: 0, maximum: 6, default: 2 },
            production_date: { type: ["string", "null"], format: "date" },
            received_date: { type: "string", format: "date" },
            expiry_date: { type: ["string", "null"], format: "date" },
            supplier_party_id: { type: ["string", "null"], format: "uuid" },
            source_document_type: { type: ["string", "null"], minLength: 1, maxLength: 64 },
            source_document_id: { type: ["string", "null"], format: "uuid" },
          },
        },
        UpdateBatchRequest: {
          type: "object",
          additionalProperties: false,
          properties: {
            status: { type: "string", enum: ["ACTIVE", "EXPIRED", "DEPLETED", "QUARANTINED"] },
            production_date: { type: ["string", "null"], format: "date" },
            expiry_date: { type: ["string", "null"], format: "date" },
            quantity_on_hand_scaled: { type: "string", pattern: "^[0-9]{1,18}$" },
            reserved_quantity_scaled: { type: "string", pattern: "^[0-9]{1,18}$" },
            supplier_party_id: { type: ["string", "null"], format: "uuid" },
            source_document_type: { type: ["string", "null"], minLength: 1, maxLength: 64 },
            source_document_id: { type: ["string", "null"], format: "uuid" },
          },
        },
        ItemBatchOutput: {
          type: "object",
          additionalProperties: false,
          required: [
            "id", "accounting_entity_id", "item_id", "warehouse_id", "lot_number",
            "status", "quantity_on_hand_scaled", "reserved_quantity_scaled",
            "unit_scale", "production_date", "received_date", "expiry_date",
            "supplier_party_id", "source_document_type", "source_document_id",
            "created_at_utc", "updated_at_utc"
          ],
          properties: {
            id: { type: "string", format: "uuid" },
            accounting_entity_id: { type: "string", format: "uuid" },
            item_id: { type: "string", format: "uuid" },
            warehouse_id: { type: "string", format: "uuid" },
            lot_number: { type: "string" },
            status: { type: "string", enum: ["ACTIVE", "EXPIRED", "DEPLETED", "QUARANTINED"] },
            quantity_on_hand_scaled: { type: "string" },
            reserved_quantity_scaled: { type: "string" },
            unit_scale: { type: "integer" },
            production_date: { type: ["string", "null"], format: "date" },
            received_date: { type: "string", format: "date" },
            expiry_date: { type: ["string", "null"], format: "date" },
            supplier_party_id: { type: ["string", "null"], format: "uuid" },
            source_document_type: { type: ["string", "null"] },
            source_document_id: { type: ["string", "null"], format: "uuid" },
            created_at_utc: { type: "string", format: "date-time" },
            updated_at_utc: { type: "string", format: "date-time" },
          },
        },
        BatchResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: { $ref: "#/components/schemas/ItemBatchOutput" },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        BatchListResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "array",
              items: { $ref: "#/components/schemas/ItemBatchOutput" },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        FefoAllocatePreviewRequest: {
          type: "object",
          additionalProperties: false,
          required: ["item_id", "requested_quantity_scaled"],
          properties: {
            item_id: { type: "string", format: "uuid" },
            warehouse_id: { type: "string", format: "uuid" },
            requested_quantity_scaled: { type: "string", pattern: "^[1-9][0-9]{0,18}$" },
            as_of_date: { type: "string", format: "date" },
          },
        },
        FefoAllocatePreviewResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "object",
              additionalProperties: false,
              required: [
                "item_id", "requested_quantity_scaled", "allocated_quantity_scaled",
                "remaining_unallocated_scaled", "allocations", "expiry_policy",
                "has_expired_batches", "has_near_expiry_batches", "blocked", "message"
              ],
              properties: {
                item_id: { type: "string", format: "uuid" },
                requested_quantity_scaled: { type: "string" },
                allocated_quantity_scaled: { type: "string" },
                remaining_unallocated_scaled: { type: "string" },
                allocations: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: [
                      "batch_id", "lot_number", "warehouse_id", "expiry_date",
                      "status", "available_quantity_scaled", "allocated_quantity_scaled",
                      "is_expired", "is_expiring_soon", "warning"
                    ],
                    properties: {
                      batch_id: { type: "string", format: "uuid" },
                      lot_number: { type: "string" },
                      warehouse_id: { type: "string", format: "uuid" },
                      expiry_date: { type: ["string", "null"], format: "date" },
                      status: { type: "string" },
                      available_quantity_scaled: { type: "string" },
                      allocated_quantity_scaled: { type: "string" },
                      is_expired: { type: "boolean" },
                      is_expiring_soon: { type: "boolean" },
                      warning: { type: ["string", "null"] },
                    },
                  },
                },
                expiry_policy: { type: "string", enum: ["ALLOW", "WARN", "BLOCK"] },
                has_expired_batches: { type: "boolean" },
                has_near_expiry_batches: { type: "boolean" },
                blocked: { type: "boolean" },
                message: { type: "string" },
              },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        NotificationPreferencesRequest: {
          type: "object",
          additionalProperties: false,
          properties: {
            accounting_entity_id: { type: ["string", "null"], format: "uuid" },
            global_enabled: { type: "boolean" },
            expiry_alerts_enabled: { type: "boolean" },
            expiry_lead_days: { type: "integer", minimum: 1, maximum: 3650 },
            lead_days: { type: "array", items: { type: "integer", minimum: 1, maximum: 3650 } },
            reminder_time_local: { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
            timezone: { type: "string" },
            quiet_hours_start: { type: ["string", "null"] },
            quiet_hours_end: { type: ["string", "null"] },
            categories: { type: "object", additionalProperties: { type: "boolean" } },
            channels: { type: "object", additionalProperties: { type: "boolean" } },
          },
        },
        NotificationPreferencesResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "object",
              additionalProperties: false,
              required: [
                "principal_id", "accounting_entity_id", "global_enabled", "expiry_alerts_enabled",
                "expiry_lead_days", "lead_days", "reminder_time_local", "timezone",
                "quiet_hours_start", "quiet_hours_end", "categories", "channels", "updated_at_utc"
              ],
              properties: {
                principal_id: { type: "string", format: "uuid" },
                accounting_entity_id: { type: ["string", "null"], format: "uuid" },
                global_enabled: { type: "boolean" },
                expiry_alerts_enabled: { type: "boolean" },
                expiry_lead_days: { type: "integer" },
                lead_days: { type: "array", items: { type: "integer" } },
                reminder_time_local: { type: "string" },
                timezone: { type: "string" },
                quiet_hours_start: { type: ["string", "null"] },
                quiet_hours_end: { type: ["string", "null"] },
                categories: { type: "object" },
                channels: { type: "object" },
                updated_at_utc: { type: "string", format: "date-time" },
              },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        NotificationOutput: {
          type: "object",
          additionalProperties: false,
          required: [
            "id", "principal_id", "accounting_entity_id", "category", "severity",
            "title", "body", "dedupe_key", "status", "read_at_utc", "dismissed_at_utc",
            "metadata", "created_at_utc"
          ],
          properties: {
            id: { type: "string", format: "uuid" },
            principal_id: { type: "string", format: "uuid" },
            accounting_entity_id: { type: ["string", "null"], format: "uuid" },
            category: {
              type: "string",
              enum: [
                "BATCH_EXPIRING", "BATCH_EXPIRED", "STOCK_LOW", "INSTALLMENT_DUE",
                "AR_INVOICE_OVERDUE", "AP_BILL_DUE", "APPROVAL_PENDING", "TEAM_INVITATION",
                "TEAM_ROLE_CHANGED", "FISCAL_PERIOD_CLOSING", "RECONCILIATION_ALERT", "SECURITY_ALERT", "SYSTEM_BACKUP"
              ],
            },
            severity: { type: "string", enum: ["INFO", "WARNING", "CRITICAL"] },
            title: { type: "string" },
            body: { type: "string" },
            dedupe_key: { type: "string" },
            status: { type: "string", enum: ["unread", "read", "dismissed"] },
            read_at_utc: { type: ["string", "null"], format: "date-time" },
            dismissed_at_utc: { type: ["string", "null"], format: "date-time" },
            metadata: { type: "object" },
            created_at_utc: { type: "string", format: "date-time" },
          },
        },
        NotificationResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: { $ref: "#/components/schemas/NotificationOutput" },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        NotificationListResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "array",
              items: { $ref: "#/components/schemas/NotificationOutput" },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        ReadAllNotificationsResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "object",
              additionalProperties: false,
              required: ["updated_count"],
              properties: {
                updated_count: { type: "integer" },
              },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
        EvaluateAlertsRequest: {
          type: "object",
          additionalProperties: false,
          properties: {
            as_of_date: { type: "string", format: "date" },
            channel_dispatch: { type: "string", enum: ["in_app_only", "all_configured"], default: "in_app_only" },
          },
        },
        EvaluateAlertsResponseEnvelope: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "data", "meta"],
          properties: {
            ok: { type: "boolean", const: true },
            data: {
              type: "object",
              additionalProperties: false,
              required: ["accounting_entity_id", "evaluated_at_utc", "alerts_generated_count", "alerts", "channel_results"],
              properties: {
                accounting_entity_id: { type: "string", format: "uuid" },
                evaluated_at_utc: { type: "string", format: "date-time" },
                alerts_generated_count: { type: "integer" },
                alerts: {
                  type: "array",
                  items: { $ref: "#/components/schemas/NotificationOutput" },
                },
                channel_results: { type: "object" },
              },
            },
            meta: { $ref: "#/components/schemas/ResponseMeta" },
          },
        },
      },
    },
  };

  return doc;
}

export function validateOpenApiContractInvariants(doc: Record<string, unknown>): void {
  if (doc["openapi"] !== "3.1.0") {
    throw new Error(`Expected OpenAPI 3.1.0, got ${String(doc["openapi"])}`);
  }
  const paths = doc["paths"] as Record<string, unknown> | undefined;
  if (!paths || Object.keys(paths).length === 0) {
    throw new Error("OpenAPI paths cannot be empty.");
  }
  for (const pathKey of Object.keys(paths)) {
    for (const forbidden of FORBIDDEN_AMBIGUOUS_PATHS) {
      if (pathKey.endsWith(forbidden)) {
        throw new Error(`CON-08 violation: forbidden ambiguous path '${pathKey}' found in OpenAPI spec.`);
      }
    }
  }
}
