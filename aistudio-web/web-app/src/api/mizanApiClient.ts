import {
  assertOnlineForFinancialOperation,
  computeCanonicalRequestHashV1,
  generateIdempotencyKey,
} from "../domain/onlineOnlyGuard";
import {
  validatePureFinancialDebitNotePayload,
  type PureFinancialDebitNoteInput,
} from "../domain/monetary";

export interface ApiClientConfig {
  readonly baseUrl: string;
  readonly bearerToken?: string;
  readonly getBearerToken?: (forceRefresh?: boolean) => Promise<string | null>;
  readonly isOnline?: () => boolean;
  readonly fetchImpl?: typeof fetch;
}

export class BackendNotConfiguredError extends Error {
  readonly code = "BACKEND_NOT_CONFIGURED";
  constructor() {
    super("VITE_MIZAN_API_BASE_URL is not configured. Fail-closed: no fabricated financial data.");
    this.name = "BackendNotConfiguredError";
  }
}

export interface ApiHttpResult<T> {
  readonly ok: boolean;
  readonly status: number;
  readonly data?: T;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface TrialBalanceRow {
  readonly account_id: string;
  readonly account_code: string;
  readonly account_name: string;
  readonly normal_side: string;
  readonly total_debit_minor: string;
  readonly total_credit_minor: string;
  readonly net_minor: string;
}

export interface SubledgerReconciliationRow {
  readonly subledger_code: "AR" | "AP" | "INVENTORY" | "CASH";
  readonly control_account_mapped: boolean;
  readonly subledger_minor: string;
  readonly gl_minor: string;
  readonly variance_minor: string;
  readonly reconciled: boolean;
  readonly fail_closed_reason: string | null;
}

export interface SubledgerReconciliationReport {
  readonly accounting_entity_id: string;
  readonly generated_at_utc: string;
  readonly overall_status: "RECONCILED" | "UNRECONCILED_FAIL_CLOSED";
  readonly rows: readonly SubledgerReconciliationRow[];
}

export interface RbacCatalogResponse {
  readonly canonical_count: number;
  readonly core_count: number;
  readonly media_identity_count: number;
  readonly permissions: readonly {
    readonly key: string;
    readonly resource: string;
    readonly moduleCode: string;
    readonly category: "core" | "media_identity";
  }[];
}

export interface AuditEventRecord {
  readonly id: string;
  readonly action_type: string;
  readonly target_table: string;
  readonly target_id: string;
  readonly actor_user_id: string;
  readonly created_at: string;
}

// =============================================================================
// P1 V1.0 O2C Authoritative Contracts (1:1 with backend-core/src/contracts/o2c-schemas.ts)
// =============================================================================

export interface EntityContextData {
  readonly accounting_entity_id: string;
  readonly accounting_entity_name: string;
  readonly workspace_id: string;
  readonly legal_entity_id: string | null;
  readonly legal_entity_name: string | null;
  readonly country_code: string | null;
  readonly base_currency: {
    readonly code: string;
    readonly name: string;
    readonly minor_unit_scale: number;
  } | null;
  readonly currencies: readonly {
    readonly code: string;
    readonly name: string;
    readonly minor_unit_scale: number;
    readonly is_base: boolean;
  }[];
  readonly sites: readonly {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly is_active: boolean;
  }[];
  readonly fiscal_periods: readonly {
    readonly id: string;
    readonly period_code: string;
    readonly start_date: string;
    readonly end_date: string;
    readonly status: "open" | "closing" | "closed" | "locked";
  }[];
  readonly tax_rates: readonly {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly rate_bps: number;
    readonly country_code: string | null;
    readonly is_zatca_applicable: boolean;
    readonly is_active: boolean;
  }[];
  readonly ledger_accounts: readonly {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly account_class: "asset" | "liability" | "equity" | "revenue" | "expense";
    readonly currency_code: string;
    readonly is_postable: boolean;
  }[];
  readonly cash_accounts: readonly {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly ledger_account_id: string;
    readonly currency_code: string;
    readonly is_active: boolean;
  }[];
  readonly bank_accounts: readonly {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly bank_name: string;
    readonly ledger_account_id: string;
    readonly currency_code: string;
    readonly is_active: boolean;
  }[];
  readonly uoms: readonly {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly unit_scale: number;
  }[];
  readonly posting_maps: Readonly<Record<string, string>>;
  readonly actor: {
    readonly user_id: string;
    readonly username: string;
    readonly display_name: string;
    readonly role_code: "owner" | "admin" | "accountant" | "operator" | "viewer";
    readonly permissions: readonly string[];
  };
}

export interface O2cCustomer {
  readonly id: string;
  readonly party_identity_id: string;
  readonly accounting_entity_id: string;
  readonly code: string | null;
  readonly display_name: string;
  readonly party_role: "customer" | "supplier" | "both";
  readonly tax_number: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly credit_limit_minor: string;
  readonly payment_terms_days: number;
  readonly ar_account_id: string | null;
  readonly notes: string | null;
  readonly is_active: boolean;
  readonly version: number;
  readonly created_at_utc: string;
  readonly updated_at_utc: string;
}

export interface O2cUom {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly unit_scale: number;
}

export interface O2cItem {
  readonly id: string;
  readonly accounting_entity_id: string;
  readonly sku: string;
  readonly name: string;
  readonly item_type: "stock" | "service";
  readonly uom_id: string;
  readonly uom_code?: string;
  readonly unit_scale?: number;
  readonly valuation_method: "fifo" | "wavg";
  readonly default_unit_price_minor: string;
  readonly inventory_account_id: string | null;
  readonly cogs_account_id: string | null;
  readonly revenue_account_id: string | null;
  readonly is_active: boolean;
  readonly has_stock_movements?: boolean;
  readonly version: number;
  readonly created_at_utc: string;
  readonly updated_at_utc: string;
}

export interface O2cWarehouse {
  readonly id: string;
  readonly accounting_entity_id: string;
  readonly site_id: string | null;
  readonly code: string;
  readonly name: string;
  readonly status: "draft" | "active" | "suspended" | "closed";
  readonly allow_negative_stock: boolean;
  readonly version: number;
  readonly created_at_utc: string;
  readonly updated_at_utc: string;
}

export interface O2cSalesInvoiceLine {
  readonly id: string;
  readonly line_no: number;
  readonly item_id: string | null;
  readonly warehouse_id: string | null;
  readonly description: string;
  readonly quantity_scaled: string;
  readonly unit_scale: number;
  readonly unit_price_minor: string;
  readonly line_gross_minor: string;
  readonly tax_rate_bps: number;
  readonly tax_amount_minor: string;
  readonly unit_cost_minor?: string;
  readonly line_cost_minor?: string;
  readonly returned_qty_scaled?: string;
  readonly remaining_returnable_qty_scaled?: string;
}

export interface O2cSalesInvoice {
  readonly id: string;
  readonly document_number: string;
  readonly status: "draft" | "posted" | "reversed";
  readonly is_validated: boolean;
  readonly validated_at_utc: string | null;
  readonly party_id: string;
  readonly customer_name?: string | null;
  readonly fiscal_period_id: string;
  readonly site_id: string | null;
  readonly issue_date: string;
  readonly due_date: string;
  readonly currency_code: string;
  readonly exchange_rate: string;
  readonly subtotal_minor: string;
  readonly tax_total_minor: string;
  readonly grand_total_minor: string;
  readonly base_amount_minor: string | null;
  readonly returned_total_minor: string;
  readonly allocated_total_minor: string;
  readonly outstanding_minor: string;
  readonly journal_entry_id: string | null;
  readonly version: number;
  readonly notes: string | null;
  readonly total_cost_minor?: string;
  readonly gross_margin_minor?: string;
  readonly lines?: readonly O2cSalesInvoiceLine[];
  readonly created_at_utc: string;
}

export interface O2cSalesReturn {
  readonly id: string;
  readonly document_number: string;
  readonly status: "draft" | "posted" | "reversed";
  readonly sales_invoice_id: string;
  readonly party_id: string;
  readonly fiscal_period_id: string;
  readonly return_date: string;
  readonly currency_code: string;
  readonly exchange_rate: string;
  readonly subtotal_minor: string;
  readonly tax_total_minor: string;
  readonly total_minor: string;
  readonly base_amount_minor: string | null;
  readonly total_cost_minor?: string;
  readonly reason: string;
  readonly journal_entry_id: string | null;
  readonly version: number;
  readonly created_at_utc: string;
}

export interface O2cCashReceipt {
  readonly id: string;
  readonly draft_id: string | null;
  readonly document_number: string;
  readonly status: "draft" | "posted" | "cancelled";
  readonly party_id: string | null;
  readonly fiscal_period_id: string | null;
  readonly receipt_date: string;
  readonly currency_code: string;
  readonly exchange_rate: string;
  readonly amount_minor: string;
  readonly base_amount_minor: string | null;
  readonly allocated_minor: string;
  readonly unallocated_minor: string;
  readonly cash_account_id: string | null;
  readonly bank_account_id: string | null;
  readonly reference: string | null;
  readonly notes: string | null;
  readonly journal_entry_id: string | null;
  readonly version: number;
  readonly created_at_utc: string;
}

export interface O2cAllocation {
  readonly id: string;
  readonly sales_invoice_id: string;
  readonly sales_invoice_number?: string;
  readonly cash_receipt_id: string;
  readonly cash_receipt_number?: string;
  readonly allocated_minor: string;
  readonly base_allocated_minor: string;
  readonly created_by_user_id: string;
  readonly created_at_utc: string;
}

export class MizanWebApiClient {
  private readonly baseUrl: string;
  private readonly staticBearerToken: string;
  private readonly getBearerTokenFn?: (forceRefresh?: boolean) => Promise<string | null>;
  private readonly isOnline: () => boolean;
  private readonly fetchFn: typeof fetch;

  constructor(config: ApiClientConfig) {
    this.baseUrl = config.baseUrl.trim().replace(/\/+$/, "");
    this.staticBearerToken = (config.bearerToken ?? "").trim();
    this.getBearerTokenFn = config.getBearerToken;
    this.isOnline =
      config.isOnline ??
      (() => (typeof navigator !== "undefined" ? navigator.onLine : true));
    this.fetchFn = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  private assertConfigured(): void {
    if (!this.baseUrl) {
      throw new BackendNotConfiguredError();
    }
  }

  private async resolveBearerToken(forceRefresh = false): Promise<string> {
    if (this.getBearerTokenFn) {
      const token = await this.getBearerTokenFn(forceRefresh);
      return (token ?? "").trim();
    }
    return this.staticBearerToken;
  }

  private async buildHeaders(
    extra?: Record<string, string>,
    forceRefreshToken = false
  ): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-Mizan-Client-Platform": "WEB_PWA_ONLINE_ONLY",
      "X-Mizan-Ledger-Mode": "CLOUD_LINKED_ONLINE_CENTRAL",
      ...extra,
    };
    const token = await this.resolveBearerToken(forceRefreshToken);
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  private async executeWithAuthRetry(
    url: string,
    method: "GET" | "POST" | "PATCH",
    extraHeaders: Record<string, string>,
    serializedBody?: string
  ): Promise<Response> {
    const firstResponse = await this.fetchFn(url, {
      method,
      headers: await this.buildHeaders(extraHeaders, false),
      body: serializedBody,
      cache: "no-store",
    });

    if (firstResponse.status === 401 && this.getBearerTokenFn) {
      const refreshedToken = await this.resolveBearerToken(true);
      if (refreshedToken) {
        return this.fetchFn(url, {
          method,
          headers: {
            Accept: "application/json",
            "X-Mizan-Client-Platform": "WEB_PWA_ONLINE_ONLY",
            "X-Mizan-Ledger-Mode": "CLOUD_LINKED_ONLINE_CENTRAL",
            ...extraHeaders,
            Authorization: `Bearer ${refreshedToken}`,
          },
          body: serializedBody,
          cache: "no-store",
        });
      }
    }

    return firstResponse;
  }

  private async requestJson<T>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    options?: {
      readonly accountingEntityId?: string;
      readonly payload?: unknown;
      readonly expectedVersion?: number;
      readonly idempotencyKey?: string;
      readonly wrapCommandEnvelope?: boolean;
    }
  ): Promise<ApiHttpResult<T>> {
    this.assertConfigured();
    assertOnlineForFinancialOperation(this.isOnline());

    const extraHeaders: Record<string, string> = {};
    let serializedBody: string | undefined;

    if (method === "POST" || method === "PATCH") {
      const idemKey = options?.idempotencyKey ?? generateIdempotencyKey();
      const rawPayload = options?.payload ?? {};
      extraHeaders["Content-Type"] = "application/json";
      extraHeaders["Idempotency-Key"] = idemKey;

      if (options?.accountingEntityId) {
        extraHeaders["X-Request-Hash"] = await computeCanonicalRequestHashV1({
          method,
          path,
          accountingEntityId: options.accountingEntityId,
          payload: rawPayload,
          ...(options.expectedVersion !== undefined
            ? { expectedVersion: options.expectedVersion }
            : {}),
        });
      }

      if (options?.wrapCommandEnvelope) {
        const envelope: Record<string, unknown> = {
          command_id: generateIdempotencyKey(),
          execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
          payload: rawPayload,
        };
        if (options.expectedVersion !== undefined) {
          envelope.expected_version = options.expectedVersion;
        }
        serializedBody = JSON.stringify(envelope);
      } else {
        serializedBody = JSON.stringify(rawPayload);
      }
    }

    const response = await this.executeWithAuthRetry(
      `${this.baseUrl}${path}`,
      method,
      extraHeaders,
      serializedBody
    );

    const parsed = await response.json().catch(() => undefined);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        data: parsed as T | undefined,
        errorCode:
          (parsed as { error?: { code?: string } } | undefined)?.error?.code ??
          `HTTP_${response.status}`,
        errorMessage:
          (parsed as { error?: { message?: string } } | undefined)?.error?.message ??
          response.statusText,
      };
    }

    const unwrapped =
      parsed !== null &&
      typeof parsed === "object" &&
      "ok" in (parsed as Record<string, unknown>) &&
      "data" in (parsed as Record<string, unknown>)
        ? ((parsed as { data: T }).data)
        : (parsed as T);

    return {
      ok: true,
      status: response.status,
      data: unwrapped,
    };
  }

  // ===========================================================================
  // Core Entity Context, Ledger, Reconciliation & Governance
  // ===========================================================================

  getEntityContext(aeId: string) {
    return this.requestJson<EntityContextData>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/context`
    );
  }

  getRbacCatalog(aeId: string) {
    return this.requestJson<RbacCatalogResponse>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/rbac/catalog`
    );
  }

  getTrialBalance(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; rows: TrialBalanceRow[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/reports/trial-balance`
    );
  }

  getSubledgerReconciliation(aeId: string, strict = false) {
    const query = strict ? "?strict=true" : "";
    return this.requestJson<SubledgerReconciliationReport>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/reconciliation/subledger-to-gl${query}`
    );
  }

  getAuditEvents(aeId: string, limit = 50) {
    return this.requestJson<{ events: AuditEventRecord[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/audit-events?limit=${limit}`
    );
  }

  postJournalEntry(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/journal-entries`,
      {
        accountingEntityId: aeId,
        payload,
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  postDebitNote(
    aeId: string,
    rawPayload: PureFinancialDebitNoteInput & Record<string, unknown>,
    idempotencyKey?: string
  ) {
    const validated = validatePureFinancialDebitNotePayload(rawPayload);
    if (!validated.ok) {
      return Promise.resolve<ApiHttpResult<Record<string, unknown>>>({
        ok: false,
        status: 422,
        errorCode: validated.errors[0],
        errorMessage: `Pure Financial Debit Note validation failed: ${validated.errors.join(", ")}`,
      });
    }
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/debit-notes`,
      {
        accountingEntityId: aeId,
        payload: validated.payload,
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  checkIdempotencyKey(aeId: string, key: string) {
    return this.requestJson<Record<string, unknown>>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/idempotency/${encodeURIComponent(key)}`
    );
  }

  // ===========================================================================
  // P1 V1.0 O2C — Customers
  // ===========================================================================

  listCustomers(aeId: string, includeInactive = false) {
    const q = includeInactive ? "?include_inactive=true" : "";
    return this.requestJson<{ accounting_entity_id: string; items: O2cCustomer[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/customers${q}`
    );
  }

  createCustomer(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<O2cCustomer>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/customers`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  updateCustomer(
    aeId: string,
    customerId: string,
    expectedVersion: number,
    payload: Record<string, unknown>,
    idempotencyKey?: string
  ) {
    return this.requestJson<O2cCustomer>(
      "PATCH",
      `/api/v1/entities/${encodeURIComponent(aeId)}/customers/${encodeURIComponent(customerId)}`,
      {
        accountingEntityId: aeId,
        payload,
        expectedVersion,
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  archiveCustomer(aeId: string, customerId: string, reason?: string, idempotencyKey?: string) {
    return this.requestJson<O2cCustomer>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/customers/${encodeURIComponent(customerId)}/archive`,
      {
        accountingEntityId: aeId,
        payload: reason ? { reason } : {},
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  activateCustomer(aeId: string, customerId: string, reason?: string, idempotencyKey?: string) {
    return this.requestJson<O2cCustomer>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/customers/${encodeURIComponent(customerId)}/activate`,
      {
        accountingEntityId: aeId,
        payload: reason ? { reason } : {},
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  // ===========================================================================
  // P1 V1.0 O2C — UOMs, Items & Warehouses
  // ===========================================================================

  listUoms(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; items: O2cUom[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/uoms`
    );
  }

  createUom(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<O2cUom>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/uoms`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listItems(aeId: string, includeInactive = false) {
    const q = includeInactive ? "?include_inactive=true" : "";
    return this.requestJson<{ accounting_entity_id: string; items: O2cItem[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/items${q}`
    );
  }

  createItem(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<O2cItem>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/items`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  updateItem(
    aeId: string,
    itemId: string,
    expectedVersion: number,
    payload: Record<string, unknown>,
    idempotencyKey?: string
  ) {
    return this.requestJson<O2cItem>(
      "PATCH",
      `/api/v1/entities/${encodeURIComponent(aeId)}/items/${encodeURIComponent(itemId)}`,
      {
        accountingEntityId: aeId,
        payload,
        expectedVersion,
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  deactivateItem(aeId: string, itemId: string, reason?: string, idempotencyKey?: string) {
    return this.requestJson<O2cItem>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/items/${encodeURIComponent(itemId)}/deactivate`,
      {
        accountingEntityId: aeId,
        payload: reason ? { reason } : {},
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  listWarehouses(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; items: O2cWarehouse[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/warehouses`
    );
  }

  createWarehouse(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<O2cWarehouse>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/warehouses`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  updateWarehouse(
    aeId: string,
    warehouseId: string,
    expectedVersion: number,
    payload: Record<string, unknown>,
    idempotencyKey?: string
  ) {
    return this.requestJson<O2cWarehouse>(
      "PATCH",
      `/api/v1/entities/${encodeURIComponent(aeId)}/warehouses/${encodeURIComponent(warehouseId)}`,
      {
        accountingEntityId: aeId,
        payload,
        expectedVersion,
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  transitionWarehouseLifecycle(
    aeId: string,
    warehouseId: string,
    targetStatus: "active" | "suspended" | "closed",
    reason?: string,
    idempotencyKey?: string
  ) {
    return this.requestJson<O2cWarehouse>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/warehouses/${encodeURIComponent(warehouseId)}/lifecycle`,
      {
        accountingEntityId: aeId,
        payload: reason ? { target_status: targetStatus, reason } : { target_status: targetStatus },
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  // ===========================================================================
  // P1 V1.0 O2C — Sales Invoices
  // ===========================================================================

  listSalesInvoices(aeId: string, status?: "draft" | "posted" | "reversed") {
    const q = status ? `?status=${encodeURIComponent(status)}` : "";
    return this.requestJson<{ accounting_entity_id: string; items: O2cSalesInvoice[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/sales-invoices${q}`
    );
  }

  getSalesInvoice(aeId: string, invoiceId: string) {
    return this.requestJson<O2cSalesInvoice>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/sales-invoices/${encodeURIComponent(invoiceId)}`
    );
  }

  createSalesInvoiceDraft(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/sales-invoices`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  updateSalesInvoiceDraft(
    aeId: string,
    invoiceId: string,
    expectedVersion: number,
    payload: Record<string, unknown>,
    idempotencyKey?: string
  ) {
    return this.requestJson<O2cSalesInvoice>(
      "PATCH",
      `/api/v1/entities/${encodeURIComponent(aeId)}/sales-invoices/${encodeURIComponent(invoiceId)}`,
      {
        accountingEntityId: aeId,
        payload,
        expectedVersion,
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  validateSalesInvoice(aeId: string, invoiceId: string, idempotencyKey?: string) {
    return this.requestJson<O2cSalesInvoice>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/sales-invoices/${encodeURIComponent(invoiceId)}/validate`,
      {
        accountingEntityId: aeId,
        payload: { confirm: true },
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  postSalesInvoice(
    aeId: string,
    invoiceId: string,
    payload: Record<string, unknown> = { confirm_post: true },
    idempotencyKey?: string
  ) {
    return this.requestJson<O2cSalesInvoice>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/sales-invoices/${encodeURIComponent(invoiceId)}/post`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  // ===========================================================================
  // P1 V1.0 O2C — Sales Returns
  // ===========================================================================

  listSalesReturns(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; items: O2cSalesReturn[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/sales-returns`
    );
  }

  createSalesReturnDraft(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<O2cSalesReturn>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/sales-returns`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  postSalesReturn(aeId: string, returnId: string, idempotencyKey?: string) {
    return this.requestJson<O2cSalesReturn>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/sales-returns/${encodeURIComponent(returnId)}/post`,
      {
        accountingEntityId: aeId,
        payload: { confirm_post: true },
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  // ===========================================================================
  // P1 V1.0 O2C — Cash Receipts & Allocations
  // ===========================================================================

  listCashReceipts(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; items: O2cCashReceipt[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/cash-receipts`
    );
  }

  createCashReceiptDraft(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<O2cCashReceipt>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/cash-receipts`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  updateCashReceiptDraft(
    aeId: string,
    receiptId: string,
    expectedVersion: number,
    payload: Record<string, unknown>,
    idempotencyKey?: string
  ) {
    return this.requestJson<O2cCashReceipt>(
      "PATCH",
      `/api/v1/entities/${encodeURIComponent(aeId)}/cash-receipts/${encodeURIComponent(receiptId)}`,
      {
        accountingEntityId: aeId,
        payload,
        expectedVersion,
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  postCashReceipt(aeId: string, receiptId: string, idempotencyKey?: string) {
    return this.requestJson<O2cCashReceipt>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/cash-receipts/${encodeURIComponent(receiptId)}/post`,
      {
        accountingEntityId: aeId,
        payload: { confirm_post: true },
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  listAllocations(aeId: string, filter?: { salesInvoiceId?: string; cashReceiptId?: string }) {
    const params = new URLSearchParams();
    if (filter?.salesInvoiceId) params.set("sales_invoice_id", filter.salesInvoiceId);
    if (filter?.cashReceiptId) params.set("cash_receipt_id", filter.cashReceiptId);
    const q = params.toString() ? `?${params.toString()}` : "";
    return this.requestJson<{ accounting_entity_id: string; items: O2cAllocation[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/allocations${q}`
    );
  }

  applyAllocations(
    aeId: string,
    payload: {
      readonly cash_receipt_id: string;
      readonly allocations: readonly {
        readonly sales_invoice_id: string;
        readonly allocated_minor: string;
      }[];
    },
    idempotencyKey?: string
  ) {
    return this.requestJson<{
      readonly cash_receipt_id: string;
      readonly receipt_unallocated_minor: string;
      readonly allocations: readonly O2cAllocation[];
    }>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/allocations`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }
}
