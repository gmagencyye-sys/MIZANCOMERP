import {
  assertOnlineForFinancialOperation,
  computeCanonicalRequestHashV1,
  generateIdempotencyKey,
} from "../domain/onlineOnlyGuard";
import {
  validatePureFinancialDebitNotePayload,
  type PureFinancialDebitNoteInput,
} from "../domain/monetary";
import {
  validateApiOrigin,
  UntrustedOriginError,
  isLoopbackHost,
  isLoopbackOrigin,
  type OriginValidationOptions,
  type OriginValidationResult,
} from "../security/originGuard";

export {
  validateApiOrigin,
  UntrustedOriginError,
  isLoopbackHost,
  isLoopbackOrigin,
  type OriginValidationOptions,
  type OriginValidationResult,
};

export interface ApiClientConfig {
  readonly baseUrl: string;
  readonly bearerToken?: string;
  readonly getBearerToken?: (forceRefresh?: boolean) => Promise<string | null>;
  readonly isOnline?: () => boolean;
  readonly fetchImpl?: typeof fetch;
  readonly allowedOrigins?: readonly string[];
  readonly windowOrigin?: string;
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
  readonly subledger_code: "AR" | "AP" | "INVENTORY" | "CASH" | "FIXED_ASSETS";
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
    readonly is_input_recoverable?: boolean;
    readonly is_active: boolean;
  }[];
  readonly ledger_accounts: readonly {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly account_class: "asset" | "liability" | "equity" | "revenue" | "expense" | "fx_position";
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

// =============================================================================
// Batch 2 V1.0 P2P & Inventory Authoritative Contracts
// =============================================================================

export interface P2pRemittanceChangeRequest {
  readonly id: string;
  readonly status: "pending" | "approved" | "rejected" | "cancelled";
  readonly proposed_bank_name: string;
  readonly proposed_account_masked: string;
  readonly proposed_iban_protected: string | null;
  readonly proposed_beneficiary_name: string;
  readonly reason: string;
  readonly requested_by_user_id: string;
  readonly requested_by_name: string;
  readonly requested_at_utc: string;
  readonly reviewed_by_user_id: string | null;
  readonly reviewed_by_name: string | null;
  readonly reviewed_at_utc: string | null;
  readonly review_note: string | null;
}

export interface P2pSupplierStatementEntry {
  readonly doc_type: string;
  readonly doc_id: string;
  readonly document_number: string;
  readonly doc_date: string;
  readonly currency_code: string;
  readonly debit_minor: string;
  readonly credit_minor: string;
  readonly running_payable_minor: string;
  readonly reference: string | null;
}

export interface P2pSupplierStatement {
  readonly supplier_id: string;
  readonly supplier_code: string;
  readonly supplier_name: string;
  readonly supplier_status: string;
  readonly currency_code: string;
  readonly closing_payable_minor: string;
  readonly entries: readonly P2pSupplierStatementEntry[];
}

export interface P2pPayableAllocationSuggestion {
  readonly supplier_invoice_id: string;
  readonly document_number: string;
  readonly due_date: string;
  readonly outstanding_minor: string;
  readonly suggested_allocated_minor: string;
}

export interface P2pPayableAllocationPreview {
  readonly party_link_id: string;
  readonly currency_code: string;
  readonly strategy: string;
  readonly requested_amount_minor: string;
  readonly total_suggested_minor: string;
  readonly unallocated_remainder_minor: string;
  readonly allocations: readonly P2pPayableAllocationSuggestion[];
}

export interface P2pSupplier {
  readonly id: string;
  readonly workspace_party_id: string;
  readonly accounting_entity_id: string;
  readonly code: string;
  readonly display_name: string;
  readonly party_kind: "customer" | "supplier" | "both";
  readonly supplier_status: "active" | "suspended" | "on_hold" | "closed";
  readonly is_active: boolean;
  readonly tax_number: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly address_text: string | null;
  readonly currency_code: string;
  readonly payment_terms_days: number;
  readonly ap_account_id: string | null;
  readonly control_account_id: string;
  readonly remittance_bank_name?: string | null;
  readonly remittance_account_masked?: string | null;
  readonly remittance_iban_masked?: string | null;
  readonly remittance_beneficiary_name?: string | null;
  readonly remittance_change_requests?: readonly P2pRemittanceChangeRequest[];
  readonly duplicate_tax_review_flag: boolean;
  readonly duplicate_tax_review_note: string | null;
  readonly open_payable_minor: string;
  readonly open_invoice_count: number;
  readonly notes: string | null;
  readonly version: number;
  readonly created_at_utc: string;
  readonly updated_at_utc: string;
}

export interface P2pMatchingTolerances {
  readonly accounting_entity_id: string;
  readonly configured: boolean;
  readonly qty_tolerance_bps: number | null;
  readonly price_tolerance_bps: number | null;
  readonly tax_tolerance_minor: string | null;
  readonly require_maker_checker_above_minor: string | null;
  readonly block_payment_on_hold: boolean;
  readonly allow_unallocated_supplier_advance: boolean;
  readonly updated_at_utc: string | null;
}

export interface P2pGoodsReceiptLine {
  readonly id: string;
  readonly line_no: number;
  readonly item_id: string;
  readonly sku?: string;
  readonly item_name?: string;
  readonly uom_id: string;
  readonly unit_scale: number;
  readonly received_qty_scaled: string;
  readonly accepted_qty_scaled: string;
  readonly rejected_qty_scaled: string;
  readonly invoiced_qty_scaled?: string;
  readonly returned_qty_scaled?: string;
  readonly unit_cost_minor: string;
  readonly rejection_reason?: string | null;
}

export interface P2pGoodsReceipt {
  readonly id: string;
  readonly document_number: string;
  readonly party_link_id: string;
  readonly supplier_name?: string;
  readonly warehouse_id: string;
  readonly warehouse_code?: string;
  readonly fiscal_period_id: string;
  readonly receipt_date: string;
  readonly currency_code: string;
  readonly status: "draft" | "posted" | "reversed";
  readonly workflow_status: string;
  readonly external_po_reference: string | null;
  readonly total_accepted_base_minor?: string;
  readonly reversal_of_id?: string | null;
  readonly journal_entry_id?: string | null;
  readonly version: number;
  readonly lines?: readonly P2pGoodsReceiptLine[];
  readonly created_at_utc: string;
}

export interface P2pSupplierInvoice {
  readonly id: string;
  readonly document_number: string;
  readonly party_link_id: string;
  readonly supplier_name?: string;
  readonly fiscal_period_id: string;
  readonly supplier_reference: string | null;
  readonly issue_date: string;
  readonly due_date: string;
  readonly currency_code: string;
  readonly subtotal_minor: string;
  readonly tax_total_minor: string;
  readonly grand_total_minor: string;
  readonly outstanding_minor: string;
  readonly status: "draft" | "posted" | "reversed";
  readonly workflow_status: string;
  readonly match_status: string;
  readonly match_exceptions: readonly Record<string, unknown>[];
  readonly journal_entry_id: string | null;
  readonly version: number;
  readonly created_at_utc: string;
}

export interface P2pPurchaseReturn {
  readonly id: string;
  readonly document_number: string;
  readonly party_link_id: string;
  readonly supplier_name?: string;
  readonly goods_receipt_id: string | null;
  readonly supplier_invoice_id: string | null;
  readonly return_date: string;
  readonly currency_code: string;
  readonly total_minor: string;
  readonly status: "draft" | "posted" | "reversed";
  readonly workflow_status: string;
  readonly goods_condition: string;
  readonly reason: string;
  readonly version: number;
  readonly created_at_utc: string;
}

export interface P2pSupplierDebitNote {
  readonly id: string;
  readonly document_number: string;
  readonly party_link_id: string;
  readonly supplier_invoice_id: string | null;
  readonly purchase_return_id: string | null;
  readonly debit_note_kind: string;
  readonly issue_date: string;
  readonly currency_code: string;
  readonly amount_minor: string;
  readonly status: string;
  readonly reason: string;
  readonly created_at_utc: string;
}

export interface P2pSupplierPayment {
  readonly id: string;
  readonly document_number: string;
  readonly party_link_id: string;
  readonly supplier_name?: string;
  readonly payment_date: string;
  readonly currency_code: string;
  readonly amount_minor: string;
  readonly allocated_minor: string;
  readonly unallocated_minor: string;
  readonly payment_method: string;
  readonly status: "draft" | "posted" | "reversed";
  readonly workflow_status: string;
  readonly external_reference: string | null;
  readonly version: number;
  readonly created_at_utc: string;
}

export interface P2pPayablesAgingReport {
  readonly accounting_entity_id: string;
  readonly as_of_date: string;
  readonly total_open_payable_minor: string;
  readonly buckets: {
    readonly current: string;
    readonly days_1_30: string;
    readonly days_31_60: string;
    readonly days_61_90: string;
    readonly days_90_plus: string;
  };
  readonly items: readonly {
    readonly supplier_invoice_id: string;
    readonly document_number: string;
    readonly supplier_reference: string | null;
    readonly supplier_name: string;
    readonly due_date: string;
    readonly currency_code: string;
    readonly days_past_due: number;
    readonly aging_bucket: string;
    readonly outstanding_minor: string;
  }[];
}

export interface P2pStockTransferLine {
  readonly id: string;
  readonly line_no: number;
  readonly item_id: string;
  readonly sku?: string;
  readonly item_name?: string;
  readonly requested_qty_scaled: string;
  readonly dispatched_qty_scaled: string;
  readonly received_qty_scaled: string;
}

export interface P2pStockTransfer {
  readonly id: string;
  readonly document_number: string;
  readonly from_warehouse_id: string;
  readonly from_warehouse_code?: string;
  readonly to_warehouse_id: string;
  readonly to_warehouse_code?: string;
  readonly transfer_date: string;
  readonly status: string;
  readonly workflow_status: string;
  readonly in_transit_location_code: string | null;
  readonly version: number;
  readonly lines?: readonly P2pStockTransferLine[];
  readonly created_at_utc: string;
}

export interface P2pStockCountLine {
  readonly id: string;
  readonly item_id: string;
  readonly sku?: string;
  readonly item_name?: string;
  readonly expected_qty_scaled: string;
  readonly counted_qty_scaled: string;
  readonly first_counted_qty_scaled: string | null;
  readonly second_counted_qty_scaled: string | null;
  readonly recount_count: number;
  readonly variance_qty_scaled: string;
  readonly unit_scale: number;
  readonly reason: string | null;
  readonly unit_cost_minor?: string;
  readonly variance_value_minor?: string;
}

export interface P2pStockCount {
  readonly id: string;
  readonly document_number: string;
  readonly warehouse_id: string;
  readonly warehouse_code?: string;
  readonly fiscal_period_id: string;
  readonly count_date: string;
  readonly status: string;
  readonly workflow_status: string;
  readonly snapshot_taken_at_utc: string;
  readonly snapshot_stale?: boolean;
  readonly version: number;
  readonly lines?: readonly P2pStockCountLine[];
  readonly created_at_utc: string;
}

export interface P2pStockCardReport {
  readonly accounting_entity_id: string;
  readonly balances: readonly {
    readonly warehouse_id: string;
    readonly warehouse_code: string;
    readonly warehouse_name: string;
    readonly item_id: string;
    readonly sku: string;
    readonly item_name: string;
    readonly valuation_method: string;
    readonly uom_code: string;
    readonly unit_scale: number;
    readonly on_hand_qty_scaled: string;
    readonly reserved_qty_scaled: string;
    readonly available_qty_scaled: string;
  }[];
  readonly movements: readonly Record<string, unknown>[];
}

export interface P2pInventoryValuationReport {
  readonly accounting_entity_id: string;
  readonly cost_visible: boolean;
  readonly total_valuation_minor?: string;
  readonly reconciliation: {
    readonly subledger_minor: string | null;
    readonly gl_minor: string | null;
    readonly variance_minor: string;
    readonly reconciled: boolean;
  } | null;
  readonly layers: readonly {
    readonly id: string;
    readonly warehouse_code: string;
    readonly sku: string;
    readonly item_name: string;
    readonly valuation_method: string;
    readonly received_at_utc: string;
    readonly remaining_qty_scaled: string;
    readonly unit_cost_minor?: string;
    readonly layer_value_minor?: string;
  }[];
}

// =============================================================================
// Batch 3 Final V1.0 Authoritative Contracts (Treasury, Expenses, Assets, FX, Close, Reports)
// =============================================================================

export interface Batch3CashAccount {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly ledger_account_id: string;
  readonly ledger_account_code?: string;
  readonly ledger_account_name?: string;
  readonly currency_code: string;
  readonly site_id: string | null;
  readonly opening_balance_minor: string;
  readonly current_balance_minor?: string;
  readonly is_active: boolean;
  readonly version: string;
}

export interface Batch3BankAccount {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly bank_name: string;
  readonly iban_masked: string | null;
  readonly ledger_account_id: string;
  readonly ledger_account_code?: string;
  readonly ledger_account_name?: string;
  readonly currency_code: string;
  readonly site_id: string | null;
  readonly opening_balance_minor: string;
  readonly current_balance_minor?: string;
  readonly is_active: boolean;
  readonly version: string;
}

export interface Batch3TreasuryTransfer {
  readonly id: string;
  readonly document_number: string;
  readonly fiscal_period_id: string;
  readonly transfer_date: string;
  readonly status: "draft" | "posted";
  readonly from_account_type: "cash" | "bank";
  readonly from_cash_account_id: string | null;
  readonly from_bank_account_id: string | null;
  readonly from_currency_code: string;
  readonly from_amount_minor: string;
  readonly from_exchange_rate: string;
  readonly from_base_amount_minor: string;
  readonly to_account_type: "cash" | "bank";
  readonly to_cash_account_id: string | null;
  readonly to_bank_account_id: string | null;
  readonly to_currency_code: string;
  readonly to_amount_minor: string;
  readonly to_exchange_rate: string;
  readonly to_base_amount_minor: string;
  readonly fx_gain_loss_base_minor: string;
  readonly reference: string | null;
  readonly notes: string | null;
  readonly journal_entry_id: string | null;
  readonly reversal_of_id: string | null;
  readonly version: string;
  readonly created_by_name?: string;
  readonly created_at_utc?: string;
}

export interface Batch3BankStatementImport {
  readonly id: string;
  readonly bank_account_id: string;
  readonly document_number: string;
  readonly file_name: string;
  readonly file_sha256: string;
  readonly line_count: number;
  readonly statement_start_date: string;
  readonly statement_end_date: string;
  readonly imported_by_name: string;
  readonly imported_at_utc: string;
}

export interface Batch3BankReconSession {
  readonly id: string;
  readonly document_number: string;
  readonly bank_account_id: string;
  readonly fiscal_period_id: string;
  readonly status: "open" | "reviewed" | "closed" | "reopened";
  readonly statement_start_date: string;
  readonly statement_end_date: string;
  readonly opening_statement_balance_minor: string;
  readonly closing_statement_balance_minor: string;
  readonly ledger_balance_minor: string;
  readonly unmatched_statement_minor: string;
  readonly unmatched_ledger_minor: string;
  readonly variance_minor: string;
  readonly created_by_name?: string;
  readonly reviewed_by_name?: string | null;
  readonly closed_by_name?: string | null;
  readonly version?: string;
}

export interface Batch3BankReconDetail {
  readonly session: Batch3BankReconSession;
  readonly statement_lines: readonly {
    readonly id: string;
    readonly txn_date: string;
    readonly reference: string | null;
    readonly description: string;
    readonly amount_minor: string;
    readonly matched_minor: string;
  }[];
  readonly ledger_postings: readonly {
    readonly posting_id: string;
    readonly journal_entry_id: string;
    readonly je_document_number: string;
    readonly entry_date: string;
    readonly memo: string;
    readonly amount_minor: string;
    readonly matched_minor: string;
  }[];
  readonly matches: readonly {
    readonly id: string;
    readonly statement_line_id: string;
    readonly journal_entry_id: string;
    readonly posting_id: string;
    readonly matched_amount_minor: string;
    readonly is_active: boolean;
  }[];
  readonly adjustments: readonly {
    readonly id: string;
    readonly document_number: string;
    readonly adjustment_date: string;
    readonly adjustment_type: string;
    readonly amount_minor: string;
    readonly base_amount_minor: string;
    readonly description: string;
    readonly journal_entry_id: string;
  }[];
}

export interface Batch3ExpenseClaim {
  readonly id: string;
  readonly document_number: string;
  readonly fiscal_period_id: string;
  readonly expense_date: string;
  readonly payee_name: string;
  readonly payment_source_type: "cash" | "bank" | "payable";
  readonly currency_code: string;
  readonly exchange_rate: string;
  readonly subtotal_minor: string;
  readonly tax_minor: string;
  readonly recoverable_tax_minor: string;
  readonly total_minor: string;
  readonly total_base_minor: string;
  readonly status: "draft" | "submitted" | "approved" | "rejected" | "posted" | "reimbursed";
  readonly duplicate_warning?: boolean;
  readonly duplicate_candidate_ids?: readonly string[];
  readonly reimbursed_minor?: string;
  readonly journal_entry_id: string | null;
  readonly reversal_of_id: string | null;
  readonly version?: string;
  readonly lines?: readonly Record<string, unknown>[];
}

export interface Batch3FixedAssetCategory {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly default_useful_life_months: number;
  readonly asset_account_id: string;
  readonly accum_depr_account_id: string;
  readonly depr_expense_account_id: string;
  readonly disposal_gain_loss_account_id: string;
}

export interface Batch3FixedAsset {
  readonly id: string;
  readonly asset_code: string;
  readonly name: string;
  readonly category_id: string | null;
  readonly status: "proposed" | "capitalized" | "active" | "impaired" | "suspended" | "disposed";
  readonly acquisition_date: string;
  readonly in_service_date: string | null;
  readonly currency_code: string;
  readonly acquisition_cost_minor: string;
  readonly acquisition_cost_base_minor: string;
  readonly salvage_value_minor: string;
  readonly useful_life_months: number;
  readonly accumulated_depreciation_base_minor: string;
  readonly net_book_value_base_minor?: string;
  readonly source_type: string;
  readonly source_id: string | null;
  readonly capitalization_je_id: string | null;
  readonly version?: string;
}

export interface Batch3FixedAssetsReconReport {
  readonly subledger_code: "FIXED_ASSETS";
  readonly gross_cost_minor: string;
  readonly accum_depr_minor: string;
  readonly subledger_minor: string;
  readonly gl_minor: string;
  readonly variance_minor: string;
  readonly reconciled: boolean;
  readonly fail_closed_reason: string | null;
}

export interface Batch3DepreciationRun {
  readonly id: string;
  readonly document_number: string;
  readonly fiscal_period_id: string;
  readonly run_date: string;
  readonly status: string;
  readonly workflow_status?: "calculated" | "reviewed" | "approved" | "posted" | "closed";
  readonly line_count?: number;
  readonly total_depreciation_minor: string;
  readonly journal_entry_id: string | null;
  readonly reversal_of_id: string | null;
  readonly lines?: readonly {
    readonly id: string;
    readonly fixed_asset_id: string;
    readonly asset_code: string;
    readonly asset_name: string;
    readonly depreciation_minor: string;
    readonly is_pro_rata_or_catchup?: boolean;
  }[];
}

export interface Batch3ExchangeRate {
  readonly id: string;
  readonly document_number: string;
  readonly from_currency: string;
  readonly to_currency: string;
  readonly effective_date: string;
  readonly rate: string;
  readonly source: string;
  readonly revision: number;
  readonly created_by_name?: string;
}

export interface Batch3ExchangeRateProposal {
  readonly id: string;
  readonly document_number: string;
  readonly from_currency: string;
  readonly to_currency: string;
  readonly effective_date: string;
  readonly proposed_rate: string;
  readonly source: string;
  readonly status: "pending" | "approved" | "rejected";
  readonly proposed_by_name: string;
  readonly reviewed_by_name: string | null;
  readonly review_note: string | null;
}

export interface Batch3FxRevaluationBatch {
  readonly id: string;
  readonly document_number: string;
  readonly fiscal_period_id: string;
  readonly revaluation_date: string;
  readonly exchange_rate_date: string;
  readonly status: "calculated" | "preview" | "reviewed" | "approved" | "posted";
  readonly reversal_policy: string;
  readonly total_gain_loss_base_minor: string;
  readonly journal_entry_id: string | null;
  readonly reversal_of_id: string | null;
  readonly lines?: readonly {
    readonly id: string;
    readonly account_id: string;
    readonly account_code: string;
    readonly account_name: string;
    readonly account_class: string;
    readonly currency_code: string;
    readonly foreign_balance_minor: string;
    readonly carrying_base_minor: string;
    readonly closing_rate: string;
    readonly revalued_base_minor: string;
    readonly unrealized_delta_base_minor: string;
  }[];
}

export interface Batch3FiscalPeriodDetail {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly start_date: string;
  readonly end_date: string;
  readonly status: "open" | "closing" | "closed" | "locked";
  readonly close_type: string | null;
  readonly close_version: number;
  readonly closed_at_utc: string | null;
  readonly version: string;
  readonly pending_reopen_requests?: readonly {
    readonly id: string;
    readonly reason: string;
    readonly status: string;
    readonly requested_by_name: string;
    readonly requested_at_utc: string;
  }[] | null;
  readonly reopen_logs?: readonly {
    readonly id: string;
    readonly reason: string;
    readonly approved_by_name: string;
    readonly reopened_at_utc: string;
  }[] | null;
}

export interface Batch3PeriodClosePreview {
  readonly period: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly status: string;
    readonly close_version: number;
  };
  readonly ready_to_close: boolean;
  readonly checklist: {
    readonly unbalanced_entries_count: number;
    readonly trial_balance_balanced: boolean;
    readonly trial_balance_net_minor: string;
    readonly pending_depreciation_assets_count: number;
    readonly foreign_monetary_accounts_count: number;
    readonly fx_revaluation_complete: boolean;
    readonly blocking_documents: readonly { readonly table: string; readonly count: number }[];
    readonly subledger_reconciliations: readonly SubledgerReconciliationRow[];
  };
  readonly variances: readonly Record<string, unknown>[];
}

export interface Batch3ExtendedTrialBalanceReport {
  readonly base_currency_code: string;
  readonly base_currency_scale?: number;
  readonly is_balanced: boolean;
  readonly totals?: {
    readonly opening_debit_minor: string;
    readonly opening_credit_minor: string;
    readonly movement_debit_minor: string;
    readonly movement_credit_minor: string;
    readonly closing_debit_minor: string;
    readonly closing_credit_minor: string;
  };
  readonly rows: readonly {
    readonly account_id: string;
    readonly account_code: string;
    readonly account_name: string;
    readonly account_class: string;
    readonly opening_base_minor?: string;
    readonly period_debit_base_minor?: string;
    readonly period_credit_base_minor?: string;
    readonly closing_base_minor?: string;
    readonly opening_debit_minor?: string;
    readonly opening_credit_minor?: string;
    readonly movement_debit_minor?: string;
    readonly movement_credit_minor?: string;
    readonly closing_debit_minor?: string;
    readonly closing_credit_minor?: string;
  }[];
}

export interface Batch3IncomeStatementReport {
  readonly base_currency_code: string;
  readonly base_currency_scale?: number;
  readonly total_revenue_minor: string;
  readonly total_expense_minor: string;
  readonly net_income_minor: string;
  readonly revenues?: readonly Record<string, unknown>[];
  readonly expenses?: readonly Record<string, unknown>[];
  readonly revenue_accounts?: readonly Record<string, unknown>[];
  readonly expense_accounts?: readonly Record<string, unknown>[];
  readonly unclassified_accounts: readonly Record<string, unknown>[];
}

export interface Batch3BalanceSheetReport {
  readonly base_currency_code: string;
  readonly base_currency_scale?: number;
  readonly as_of_date: string;
  readonly is_balanced: boolean;
  readonly total_assets_minor: string;
  readonly total_liabilities_minor: string;
  readonly total_equity_including_current_pl_minor?: string;
  readonly current_period_earnings_minor?: string;
  readonly current_period_unclosed_earnings_minor?: string;
  readonly total_equity_minor?: string;
  readonly assets: readonly Record<string, unknown>[];
  readonly liabilities: readonly Record<string, unknown>[];
  readonly equity: readonly Record<string, unknown>[];
}

export interface Batch3GeneralLedgerReport {
  readonly base_currency_code: string;
  readonly base_currency_scale?: number;
  readonly opening_balance_minor?: string;
  readonly closing_balance_minor?: string;
  readonly opening_balance_base_minor?: string;
  readonly closing_balance_base_minor?: string;
  readonly lines: readonly {
    readonly entry_date: string;
    readonly document_number?: string;
    readonly je_document_number?: string;
    readonly account_code: string;
    readonly account_name: string;
    readonly memo: string;
    readonly debit_minor?: string;
    readonly credit_minor?: string;
    readonly running_balance_minor?: string;
    readonly debit_base_minor?: string;
    readonly credit_base_minor?: string;
    readonly running_balance_base_minor?: string;
  }[];
}

export interface Batch3CashFlowReport {
  readonly base_currency_code: string;
  readonly base_currency_scale?: number;
  readonly opening_cash_minor: string;
  readonly operating_cash_minor?: string;
  readonly investing_cash_minor?: string;
  readonly financing_cash_minor?: string;
  readonly operating_cash_flow_minor?: string;
  readonly investing_cash_flow_minor?: string;
  readonly financing_cash_flow_minor?: string;
  readonly net_change_cash_minor?: string;
  readonly net_change_in_cash_minor?: string;
  readonly closing_cash_minor: string;
  readonly closing_gl_cash_balance_minor: string;
  readonly is_reconciled_to_gl: boolean;
  readonly internal_transfers_excluded_count: number;
  readonly items?: readonly Record<string, unknown>[];
  readonly lines?: readonly Record<string, unknown>[];
}

export interface Batch3CsvExportResult {
  readonly filename: string;
  readonly csv_content: string;
  readonly row_count: number;
}

export class MizanWebApiClient {
  private readonly baseUrl: string;
  private readonly staticBearerToken: string;
  private readonly getBearerTokenFn?: (forceRefresh?: boolean) => Promise<string | null>;
  private readonly isOnline: () => boolean;
  private readonly fetchFn: typeof fetch;
  private readonly allowedOrigins?: readonly string[];
  private readonly windowOrigin?: string;

  constructor(config: ApiClientConfig) {
    this.baseUrl = config.baseUrl.trim().replace(/\/+$/, "");
    this.staticBearerToken = (config.bearerToken ?? "").trim();
    this.getBearerTokenFn = config.getBearerToken;
    this.isOnline =
      config.isOnline ??
      (() => (typeof navigator !== "undefined" ? navigator.onLine : true));
    this.fetchFn = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.allowedOrigins = config.allowedOrigins;
    this.windowOrigin = config.windowOrigin;
  }

  private assertConfigured(): void {
    if (!this.baseUrl) {
      throw new BackendNotConfiguredError();
    }
    const originCheck = validateApiOrigin(this.baseUrl, {
      windowOrigin: this.windowOrigin,
      configuredAllowedOrigins: this.allowedOrigins,
    });
    if (!originCheck.ok) {
      throw new UntrustedOriginError(originCheck.reason ?? "Untrusted API origin");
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
    // Fail-closed: Validate target origin BEFORE fetching or resolving Bearer Token!
    this.assertConfigured();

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
    method: "GET" | "POST" | "PATCH" | "PUT",
    extraHeaders: Record<string, string>,
    serializedBody?: string
  ): Promise<Response> {
    const firstResponse = await this.fetchFn(url, {
      method,
      headers: await this.buildHeaders(extraHeaders, false),
      body: serializedBody,
      cache: "no-store",
      redirect: "error",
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
          redirect: "error",
        });
      }
    }

    return firstResponse;
  }

  private async requestJson<T>(
    method: "GET" | "POST" | "PATCH" | "PUT",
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

    if (method === "POST" || method === "PATCH" || method === "PUT") {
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
          schema_version: 1,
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

  // ===========================================================================
  // Batch 2 V1.0 — P2P & Inventory (Suppliers, GR, Invoices, Returns, Payments, Transfers, Counts, Valuation)
  // ===========================================================================

  listSuppliers(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; suppliers: P2pSupplier[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/suppliers`
    );
  }

  getSupplier(aeId: string, supplierId: string) {
    return this.requestJson<P2pSupplier>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/suppliers/${encodeURIComponent(supplierId)}`
    );
  }

  createSupplier(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<P2pSupplier>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/suppliers`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  updateSupplier(
    aeId: string,
    supplierId: string,
    payload: Record<string, unknown>,
    expectedVersion?: number,
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pSupplier>(
      "PATCH",
      `/api/v1/entities/${encodeURIComponent(aeId)}/suppliers/${encodeURIComponent(supplierId)}`,
      {
        accountingEntityId: aeId,
        payload,
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  transitionSupplierLifecycle(
    aeId: string,
    supplierId: string,
    targetStatus: "active" | "suspended" | "on_hold" | "closed",
    reason?: string,
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pSupplier>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/suppliers/${encodeURIComponent(supplierId)}/lifecycle`,
      {
        accountingEntityId: aeId,
        payload: reason ? { target_status: targetStatus, reason } : { target_status: targetStatus },
        idempotencyKey,
        wrapCommandEnvelope: true,
      }
    );
  }

  requestSupplierRemittanceChange(
    aeId: string,
    supplierId: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pRemittanceChangeRequest>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/suppliers/${encodeURIComponent(supplierId)}/remittance-change-requests`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  reviewSupplierRemittanceChange(
    aeId: string,
    requestId: string,
    payload: { readonly decision: "approve" | "reject"; readonly review_note: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pRemittanceChangeRequest>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/suppliers/remittance-change-requests/${encodeURIComponent(requestId)}/review`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  getSupplierStatement(aeId: string, supplierId: string) {
    return this.requestJson<P2pSupplierStatement>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/suppliers/${encodeURIComponent(supplierId)}/statement`
    );
  }

  getMatchingTolerances(aeId: string) {
    return this.requestJson<P2pMatchingTolerances>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/matching-tolerances`
    );
  }

  upsertMatchingTolerances(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<P2pMatchingTolerances>(
      "PUT",
      `/api/v1/entities/${encodeURIComponent(aeId)}/matching-tolerances`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listGoodsReceipts(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; goods_receipts: P2pGoodsReceipt[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/goods-receipts`
    );
  }

  getGoodsReceipt(aeId: string, receiptId: string) {
    return this.requestJson<P2pGoodsReceipt>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/goods-receipts/${encodeURIComponent(receiptId)}`
    );
  }

  createGoodsReceipt(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<P2pGoodsReceipt>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/goods-receipts`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  inspectGoodsReceipt(
    aeId: string,
    receiptId: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pGoodsReceipt>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/goods-receipts/${encodeURIComponent(receiptId)}/inspect`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  decideGoodsReceipt(
    aeId: string,
    receiptId: string,
    payload: { readonly decision: "accept" | "reject"; readonly rejection_reason?: string; readonly notes?: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pGoodsReceipt>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/goods-receipts/${encodeURIComponent(receiptId)}/decide`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  postGoodsReceipt(aeId: string, receiptId: string, payload: Record<string, unknown> = {}, idempotencyKey?: string) {
    return this.requestJson<P2pGoodsReceipt>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/goods-receipts/${encodeURIComponent(receiptId)}/post`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  reverseGoodsReceipt(
    aeId: string,
    receiptId: string,
    payload: { readonly fiscal_period_id: string; readonly reversal_date: string; readonly reason: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pGoodsReceipt>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/goods-receipts/${encodeURIComponent(receiptId)}/reverse`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listSupplierInvoices(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; supplier_invoices: P2pSupplierInvoice[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/supplier-invoices`
    );
  }

  createSupplierInvoice(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<P2pSupplierInvoice>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/supplier-invoices`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  matchSupplierInvoice(aeId: string, invoiceId: string, payload: Record<string, unknown> = {}, idempotencyKey?: string) {
    return this.requestJson<P2pSupplierInvoice>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/supplier-invoices/${encodeURIComponent(invoiceId)}/match`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  approveSupplierInvoice(
    aeId: string,
    invoiceId: string,
    payload: { readonly approval_note?: string } = {},
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pSupplierInvoice>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/supplier-invoices/${encodeURIComponent(invoiceId)}/approve`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  postSupplierInvoice(aeId: string, invoiceId: string, payload: Record<string, unknown> = {}, idempotencyKey?: string) {
    return this.requestJson<P2pSupplierInvoice>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/supplier-invoices/${encodeURIComponent(invoiceId)}/post`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  disputeOrVoidSupplierInvoice(
    aeId: string,
    invoiceId: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pSupplierInvoice>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/supplier-invoices/${encodeURIComponent(invoiceId)}/status-action`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listPurchaseReturns(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; purchase_returns: P2pPurchaseReturn[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/purchase-returns`
    );
  }

  createPurchaseReturn(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<P2pPurchaseReturn>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/purchase-returns`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  transitionPurchaseReturn(
    aeId: string,
    returnId: string,
    payload: { readonly target_status: "requested" | "approved" | "dispatched" | "received" | "rejected" | "cancelled"; readonly note?: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pPurchaseReturn>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/purchase-returns/${encodeURIComponent(returnId)}/transition`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  postPurchaseReturn(
    aeId: string,
    returnId: string,
    payload: { readonly supplier_note_reference?: string; readonly notes?: string } = {},
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pPurchaseReturn>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/purchase-returns/${encodeURIComponent(returnId)}/post`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listSupplierDebitNotes(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; supplier_debit_notes: P2pSupplierDebitNote[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/supplier-debit-notes`
    );
  }

  createSupplierDebitNote(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<P2pSupplierDebitNote>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/supplier-debit-notes`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listSupplierPayments(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; payments: P2pSupplierPayment[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/payments`
    );
  }

  createSupplierPayment(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<P2pSupplierPayment>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/payments`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  approveSupplierPayment(
    aeId: string,
    paymentId: string,
    payload: { readonly approval_note?: string } = {},
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pSupplierPayment>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/payments/${encodeURIComponent(paymentId)}/approve`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  postSupplierPayment(aeId: string, paymentId: string, payload: Record<string, unknown> = {}, idempotencyKey?: string) {
    return this.requestJson<P2pSupplierPayment>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/payments/${encodeURIComponent(paymentId)}/post`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  getPayablesAging(aeId: string, asOfDate?: string) {
    const q = asOfDate ? `?as_of_date=${encodeURIComponent(asOfDate)}` : "";
    return this.requestJson<P2pPayablesAgingReport>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/payables${q}`
    );
  }

  listPayableAllocations(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; payable_allocations: Record<string, unknown>[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/payable-allocations`
    );
  }

  previewPayableAllocations(
    aeId: string,
    payload: { readonly party_link_id: string; readonly currency_code: string; readonly amount_minor: string; readonly strategy?: "fifo" }
  ) {
    return this.requestJson<P2pPayableAllocationPreview>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/payable-allocations/preview`,
      { payload, wrapCommandEnvelope: false }
    );
  }

  applyPayableAllocations(
    aeId: string,
    payload: {
      readonly payment_id: string;
      readonly allocations: readonly { readonly supplier_invoice_id: string; readonly allocated_minor: string }[];
    },
    idempotencyKey?: string
  ) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/payable-allocations`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listStockTransfers(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; transfers: P2pStockTransfer[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/transfers`
    );
  }

  getStockTransfer(aeId: string, transferId: string) {
    return this.requestJson<P2pStockTransfer>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/transfers/${encodeURIComponent(transferId)}`
    );
  }

  createStockTransfer(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<P2pStockTransfer>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/transfers`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  approveStockTransfer(
    aeId: string,
    transferId: string,
    payload: { readonly reserve_stock?: boolean; readonly note?: string } = { reserve_stock: true },
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pStockTransfer>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/transfers/${encodeURIComponent(transferId)}/approve`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  dispatchStockTransfer(aeId: string, transferId: string, payload: Record<string, unknown> = {}, idempotencyKey?: string) {
    return this.requestJson<P2pStockTransfer>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/transfers/${encodeURIComponent(transferId)}/dispatch`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  receiveStockTransfer(aeId: string, transferId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<P2pStockTransfer>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/transfers/${encodeURIComponent(transferId)}/receive`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  cancelStockTransfer(aeId: string, transferId: string, reason: string, idempotencyKey?: string) {
    return this.requestJson<P2pStockTransfer>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/transfers/${encodeURIComponent(transferId)}/cancel`,
      { accountingEntityId: aeId, payload: { reason }, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listStockCounts(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; counts: P2pStockCount[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/counts`
    );
  }

  createStockCount(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<P2pStockCount>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/counts`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  recordStockCountLines(aeId: string, countId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<P2pStockCount>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/counts/${encodeURIComponent(countId)}/lines`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  reviewOrApproveStockCount(
    aeId: string,
    countId: string,
    payload: { readonly decision: "review" | "require_recount" | "approve" | "cancel"; readonly note?: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<P2pStockCount>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/counts/${encodeURIComponent(countId)}/review`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  postStockCount(aeId: string, countId: string, reason: string, idempotencyKey?: string) {
    return this.requestJson<P2pStockCount>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/counts/${encodeURIComponent(countId)}/post`,
      { accountingEntityId: aeId, payload: { reason }, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listStockAdjustments(aeId: string) {
    return this.requestJson<{ accounting_entity_id: string; adjustments: Record<string, unknown>[] }>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/adjustments`
    );
  }

  createStockAdjustment(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/adjustments`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  getStockCard(aeId: string, filter?: { warehouseId?: string; itemId?: string }) {
    const params = new URLSearchParams();
    if (filter?.warehouseId) params.set("warehouse_id", filter.warehouseId);
    if (filter?.itemId) params.set("item_id", filter.itemId);
    const q = params.toString() ? `?${params.toString()}` : "";
    return this.requestJson<P2pStockCardReport>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/stock${q}`
    );
  }

  getInventoryValuation(aeId: string, filter?: { warehouseId?: string; itemId?: string }) {
    const params = new URLSearchParams();
    if (filter?.warehouseId) params.set("warehouse_id", filter.warehouseId);
    if (filter?.itemId) params.set("item_id", filter.itemId);
    const q = params.toString() ? `?${params.toString()}` : "";
    return this.requestJson<P2pInventoryValuationReport>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/valuation${q}`
    );
  }

  // ===========================================================================
  // Batch 3 Final V1.0 — Treasury, Bank Recon, Expenses, Fixed Assets, FX, Period Close & Reports
  // ===========================================================================

  listCashAccounts(aeId: string) {
    return this.requestJson<Batch3CashAccount[]>("GET", `/api/v1/entities/${encodeURIComponent(aeId)}/cash-accounts`);
  }

  createCashAccount(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Batch3CashAccount>("POST", `/api/v1/entities/${encodeURIComponent(aeId)}/cash-accounts`, {
      accountingEntityId: aeId,
      payload,
      idempotencyKey,
      wrapCommandEnvelope: true,
    });
  }

  listBankAccounts(aeId: string) {
    return this.requestJson<Batch3BankAccount[]>("GET", `/api/v1/entities/${encodeURIComponent(aeId)}/bank-accounts`);
  }

  createBankAccount(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Batch3BankAccount>("POST", `/api/v1/entities/${encodeURIComponent(aeId)}/bank-accounts`, {
      accountingEntityId: aeId,
      payload,
      idempotencyKey,
      wrapCommandEnvelope: true,
    });
  }

  listTreasuryTransfers(aeId: string) {
    return this.requestJson<Batch3TreasuryTransfer[]>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/treasury-transfers`
    );
  }

  createTreasuryTransfer(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Batch3TreasuryTransfer>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/treasury-transfers`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  postTreasuryTransfer(aeId: string, transferId: string, idempotencyKey?: string) {
    return this.requestJson<Batch3TreasuryTransfer>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/treasury-transfers/${encodeURIComponent(transferId)}/post`,
      { accountingEntityId: aeId, payload: { confirm_post: true }, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  reverseTreasuryTransfer(
    aeId: string,
    transferId: string,
    payload: { readonly reversal_date: string; readonly reason: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<Batch3TreasuryTransfer>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/treasury-transfers/${encodeURIComponent(transferId)}/reverse`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listBankStatementImports(aeId: string, bankAccountId?: string) {
    const q = bankAccountId ? `?bank_account_id=${encodeURIComponent(bankAccountId)}` : "";
    return this.requestJson<Batch3BankStatementImport[]>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/bank-reconciliations/imports${q}`
    );
  }

  importBankStatement(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Batch3BankStatementImport>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/bank-reconciliations/imports`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listBankReconciliations(aeId: string) {
    return this.requestJson<Batch3BankReconSession[]>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/bank-reconciliations`
    );
  }

  createBankReconciliation(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Batch3BankReconSession>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/bank-reconciliations`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  getBankReconciliationDetail(aeId: string, sessionId: string) {
    return this.requestJson<Batch3BankReconDetail>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/bank-reconciliations/${encodeURIComponent(sessionId)}`
    );
  }

  matchBankStatementLine(aeId: string, sessionId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/bank-reconciliations/${encodeURIComponent(sessionId)}/match`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  unmatchBankStatementLine(
    aeId: string,
    sessionId: string,
    payload: { readonly match_id: string; readonly reason: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/bank-reconciliations/${encodeURIComponent(sessionId)}/unmatch`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  createBankReconAdjustment(aeId: string, sessionId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/bank-reconciliations/${encodeURIComponent(sessionId)}/adjustments`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  transitionBankReconciliation(
    aeId: string,
    sessionId: string,
    payload: { readonly action: "review" | "close" | "reopen"; readonly reason?: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<Batch3BankReconSession>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/bank-reconciliations/${encodeURIComponent(sessionId)}/transition`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listExpenses(aeId: string) {
    return this.requestJson<Batch3ExpenseClaim[]>("GET", `/api/v1/entities/${encodeURIComponent(aeId)}/expenses`);
  }

  createExpense(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Batch3ExpenseClaim>("POST", `/api/v1/entities/${encodeURIComponent(aeId)}/expenses`, {
      accountingEntityId: aeId,
      payload,
      idempotencyKey,
      wrapCommandEnvelope: true,
    });
  }

  getExpense(aeId: string, expenseId: string) {
    return this.requestJson<Batch3ExpenseClaim>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/expenses/${encodeURIComponent(expenseId)}`
    );
  }

  transitionExpense(
    aeId: string,
    expenseId: string,
    payload: { readonly action: "submit" | "approve" | "reject" | "post"; readonly reason?: string; readonly confirm_post?: boolean },
    idempotencyKey?: string
  ) {
    return this.requestJson<Batch3ExpenseClaim>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/expenses/${encodeURIComponent(expenseId)}/transition`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  reimburseExpense(aeId: string, expenseId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/expenses/${encodeURIComponent(expenseId)}/reimburse`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  reverseExpense(
    aeId: string,
    expenseId: string,
    payload: { readonly reversal_date: string; readonly reason: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/expenses/${encodeURIComponent(expenseId)}/reverse`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listFixedAssetCategories(aeId: string) {
    return this.requestJson<Batch3FixedAssetCategory[]>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fixed-assets/categories`
    );
  }

  createFixedAssetCategory(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Batch3FixedAssetCategory>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fixed-assets/categories`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listFixedAssets(aeId: string) {
    return this.requestJson<Batch3FixedAsset[]>("GET", `/api/v1/entities/${encodeURIComponent(aeId)}/fixed-assets`);
  }

  createFixedAsset(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Batch3FixedAsset>("POST", `/api/v1/entities/${encodeURIComponent(aeId)}/fixed-assets`, {
      accountingEntityId: aeId,
      payload,
      idempotencyKey,
      wrapCommandEnvelope: true,
    });
  }

  capitalizeFixedAsset(aeId: string, assetId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Batch3FixedAsset>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fixed-assets/${encodeURIComponent(assetId)}/capitalize`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  transitionFixedAssetStatus(aeId: string, assetId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Batch3FixedAsset>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fixed-assets/${encodeURIComponent(assetId)}/status`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  disposeFixedAsset(aeId: string, assetId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fixed-assets/${encodeURIComponent(assetId)}/dispose`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  getFixedAssetsReconciliation(aeId: string) {
    return this.requestJson<Batch3FixedAssetsReconReport>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/reports/fixed-assets-reconciliation`
    );
  }

  listDepreciationRuns(aeId: string) {
    return this.requestJson<Batch3DepreciationRun[]>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/depreciation-runs`
    );
  }

  createDepreciationRun(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Batch3DepreciationRun>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/depreciation-runs`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  getDepreciationRun(aeId: string, runId: string) {
    return this.requestJson<Batch3DepreciationRun>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/depreciation-runs/${encodeURIComponent(runId)}`
    );
  }

  transitionDepreciationRun(
    aeId: string,
    runId: string,
    payload: { readonly action: "review" | "approve" | "post" | "close"; readonly confirm_post?: boolean },
    idempotencyKey?: string
  ) {
    return this.requestJson<Batch3DepreciationRun>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/depreciation-runs/${encodeURIComponent(runId)}/transition`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  reverseDepreciationRun(
    aeId: string,
    runId: string,
    payload: { readonly reversal_date: string; readonly reason: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/depreciation-runs/${encodeURIComponent(runId)}/reverse`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listExchangeRates(aeId: string) {
    return this.requestJson<Batch3ExchangeRate[]>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/exchange-rates`
    );
  }

  listExchangeRateProposals(aeId: string) {
    return this.requestJson<Batch3ExchangeRateProposal[]>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/exchange-rate-proposals`
    );
  }

  proposeExchangeRate(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Batch3ExchangeRateProposal>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/exchange-rate-proposals`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  reviewExchangeRateProposal(
    aeId: string,
    proposalId: string,
    payload: { readonly decision: "approved" | "rejected"; readonly review_note?: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/exchange-rate-proposals/${encodeURIComponent(proposalId)}/review`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listFxRevaluations(aeId: string) {
    return this.requestJson<Batch3FxRevaluationBatch[]>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fx-revaluations`
    );
  }

  createFxRevaluation(aeId: string, payload: Record<string, unknown>, idempotencyKey?: string) {
    return this.requestJson<Batch3FxRevaluationBatch>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fx-revaluations`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  getFxRevaluation(aeId: string, batchId: string) {
    return this.requestJson<Batch3FxRevaluationBatch>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fx-revaluations/${encodeURIComponent(batchId)}`
    );
  }

  transitionFxRevaluation(
    aeId: string,
    batchId: string,
    payload: { readonly action: "review" | "approve" | "post"; readonly confirm_post?: boolean },
    idempotencyKey?: string
  ) {
    return this.requestJson<Batch3FxRevaluationBatch>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fx-revaluations/${encodeURIComponent(batchId)}/transition`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  reverseFxRevaluation(
    aeId: string,
    batchId: string,
    payload: { readonly reversal_date: string; readonly reason: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fx-revaluations/${encodeURIComponent(batchId)}/reverse`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  listFiscalPeriodsDetail(aeId: string) {
    return this.requestJson<Batch3FiscalPeriodDetail[]>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fiscal-periods`
    );
  }

  previewFiscalPeriodClose(aeId: string, periodId: string) {
    return this.requestJson<Batch3PeriodClosePreview>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fiscal-periods/${encodeURIComponent(periodId)}/close-preview`
    );
  }

  closeFiscalPeriod(
    aeId: string,
    periodId: string,
    payload: { readonly exception_override?: { readonly reason: string; readonly expires_at_utc: string } } = {},
    idempotencyKey?: string
  ) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fiscal-periods/${encodeURIComponent(periodId)}/close`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  annualCloseFiscalPeriod(
    aeId: string,
    periodId: string,
    payload: { readonly closing_date: string; readonly description?: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fiscal-periods/${encodeURIComponent(periodId)}/annual-close`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  requestReopenFiscalPeriod(aeId: string, periodId: string, reason: string, idempotencyKey?: string) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fiscal-periods/${encodeURIComponent(periodId)}/reopen-requests`,
      { accountingEntityId: aeId, payload: { reason }, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  reopenFiscalPeriod(
    aeId: string,
    periodId: string,
    payload: { readonly reopen_request_id?: string; readonly reason: string },
    idempotencyKey?: string
  ) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fiscal-periods/${encodeURIComponent(periodId)}/reopen`,
      { accountingEntityId: aeId, payload, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  lockFiscalPeriod(aeId: string, periodId: string, idempotencyKey?: string) {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/fiscal-periods/${encodeURIComponent(periodId)}/lock`,
      { accountingEntityId: aeId, payload: { confirm_lock: true }, idempotencyKey, wrapCommandEnvelope: true }
    );
  }

  getExtendedTrialBalance(aeId: string, params?: { fiscalPeriodId?: string; startDate?: string; endDate?: string; asOfDate?: string }) {
    const q = new URLSearchParams();
    if (params?.fiscalPeriodId) q.set("fiscal_period_id", params.fiscalPeriodId);
    if (params?.startDate) q.set("start_date", params.startDate);
    if (params?.endDate) q.set("end_date", params.endDate);
    if (params?.asOfDate) q.set("as_of_date", params.asOfDate);
    const qs = q.toString() ? `?${q.toString()}` : "";
    return this.requestJson<Batch3ExtendedTrialBalanceReport>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/reports/trial-balance/extended${qs}`
    );
  }

  getIncomeStatement(aeId: string, params?: { fiscalPeriodId?: string; startDate?: string; endDate?: string }) {
    const q = new URLSearchParams();
    if (params?.fiscalPeriodId) q.set("fiscal_period_id", params.fiscalPeriodId);
    if (params?.startDate) q.set("start_date", params.startDate);
    if (params?.endDate) q.set("end_date", params.endDate);
    const qs = q.toString() ? `?${q.toString()}` : "";
    return this.requestJson<Batch3IncomeStatementReport>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/reports/income-statement${qs}`
    );
  }

  getBalanceSheet(aeId: string, params?: { fiscalPeriodId?: string; asOfDate?: string }) {
    const q = new URLSearchParams();
    if (params?.fiscalPeriodId) q.set("fiscal_period_id", params.fiscalPeriodId);
    if (params?.asOfDate) q.set("as_of_date", params.asOfDate);
    const qs = q.toString() ? `?${q.toString()}` : "";
    return this.requestJson<Batch3BalanceSheetReport>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/reports/balance-sheet${qs}`
    );
  }

  getGeneralLedgerStatement(aeId: string, params?: { accountId?: string; startDate?: string; endDate?: string }) {
    const q = new URLSearchParams();
    if (params?.accountId) q.set("account_id", params.accountId);
    if (params?.startDate) q.set("start_date", params.startDate);
    if (params?.endDate) q.set("end_date", params.endDate);
    const qs = q.toString() ? `?${q.toString()}` : "";
    return this.requestJson<Batch3GeneralLedgerReport>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/reports/general-ledger${qs}`
    );
  }

  getCashFlowStatement(aeId: string, params?: { fiscalPeriodId?: string; startDate?: string; endDate?: string }) {
    const q = new URLSearchParams();
    if (params?.fiscalPeriodId) q.set("fiscal_period_id", params.fiscalPeriodId);
    if (params?.startDate) q.set("start_date", params.startDate);
    if (params?.endDate) q.set("end_date", params.endDate);
    const qs = q.toString() ? `?${q.toString()}` : "";
    return this.requestJson<Batch3CashFlowReport>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/reports/cash-flow${qs}`
    );
  }

  exportFinancialReportCsv(
    aeId: string,
    payload: {
      readonly report_type: "trial_balance" | "income_statement" | "balance_sheet" | "general_ledger" | "cash_flow";
      readonly locale: "ar" | "en";
      readonly fiscal_period_id?: string;
      readonly start_date?: string;
      readonly end_date?: string;
      readonly as_of_date?: string;
      readonly account_id?: string;
    }
  ) {
    return this.requestJson<Batch3CsvExportResult>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/reports/export-csv`,
      { accountingEntityId: aeId, payload, wrapCommandEnvelope: false }
    );
  }

  // --- Wave 2A: Onboarding, Workspaces & Invitations ---
  getMeWorkspaces() {
    return this.requestJson<MeWorkspacesResult>("GET", "/api/v1/me/workspaces");
  }

  onboardBootstrap(payload: {
    readonly mode: "FREELANCER_MICRO" | "DISTRIBUTED_RETAIL_ENTERPRISE" | "HOLDING_CONGLOMERATE";
    readonly entity_legal_name: string;
    readonly trade_name?: string;
    readonly base_currency: string;
    readonly initial_fiscal_year_start?: string;
    readonly operating_branches?: readonly { code: string; name: string }[];
  }) {
    return this.requestJson<OnboardBootstrapResult>("POST", "/api/v1/onboarding/bootstrap", {
      payload,
      wrapCommandEnvelope: false,
    });
  }

  switchProfileMode(payload: {
    readonly target_profile_mode: "FREELANCER_MICRO" | "DISTRIBUTED_RETAIL_ENTERPRISE" | "HOLDING_CONGLOMERATE";
    readonly reason?: string;
  }) {
    return this.requestJson<{ readonly updated: boolean; readonly active_profile_mode: string }>(
      "POST",
      "/api/v1/me/profile-mode",
      { payload, wrapCommandEnvelope: false }
    );
  }

  createInvitation(
    aeId: string,
    payload: {
      readonly invited_email: string;
      readonly role_code: "owner" | "admin" | "accountant" | "operator" | "viewer";
      readonly custom_message?: string;
    }
  ) {
    return this.requestJson<EntityInvitationItem>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/invitations`,
      { accountingEntityId: aeId, payload, wrapCommandEnvelope: false }
    );
  }

  listInvitations(aeId: string) {
    return this.requestJson<readonly EntityInvitationItem[]>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/invitations`
    );
  }

  revokeInvitation(aeId: string, invitationId: string) {
    return this.requestJson<EntityInvitationItem>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/invitations/${encodeURIComponent(invitationId)}/revoke`,
      { accountingEntityId: aeId, wrapCommandEnvelope: false }
    );
  }

  acceptInvitation(payload: { readonly invitation_token?: string; readonly invitation_id?: string }) {
    return this.requestJson<{ readonly accepted: boolean; readonly membership_id: string }>(
      "POST",
      "/api/v1/invitations/accept",
      { payload, wrapCommandEnvelope: false }
    );
  }

  listEntityMembers(aeId: string) {
    return this.requestJson<readonly EntityMemberItem[]>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/members`
    );
  }

  updateEntityMember(
    aeId: string,
    membershipId: string,
    payload: {
      readonly role_code?: "owner" | "admin" | "accountant" | "operator" | "viewer";
      readonly status?: "active" | "suspended" | "revoked";
    }
  ) {
    return this.requestJson<EntityMemberItem>(
      "PATCH",
      `/api/v1/entities/${encodeURIComponent(aeId)}/members/${encodeURIComponent(membershipId)}`,
      { accountingEntityId: aeId, payload, wrapCommandEnvelope: false }
    );
  }

  // --- Wave 2B: Barcodes, Batches & Notifications ---
  lookupBarcode(aeId: string, barcode: string) {
    return this.requestJson<BarcodeLookupResult>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/items/by-barcode/${encodeURIComponent(barcode)}`
    );
  }

  createBarcode(
    aeId: string,
    itemId: string,
    payload: {
      readonly barcode: string;
      readonly barcode_format?: string;
      readonly is_primary?: boolean;
      readonly package_name?: string | null;
      readonly uom_id?: string | null;
      readonly conversion_numerator?: string;
      readonly conversion_denominator?: string;
      readonly unit_price_minor?: string | null;
      readonly unit_cost_minor?: string | null;
      readonly is_active?: boolean;
    }
  ) {
    return this.requestJson<WebItemBarcode>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/items/${encodeURIComponent(itemId)}/barcodes`,
      { accountingEntityId: aeId, payload, wrapCommandEnvelope: false }
    );
  }

  listBatches(
    aeId: string,
    filters?: {
      readonly itemId?: string;
      readonly warehouseId?: string;
      readonly status?: string;
    }
  ) {
    const q = new URLSearchParams();
    if (filters?.itemId) q.set("item_id", filters.itemId);
    if (filters?.warehouseId) q.set("warehouse_id", filters.warehouseId);
    if (filters?.status) q.set("status", filters.status);
    const qs = q.toString() ? `?${q.toString()}` : "";
    return this.requestJson<readonly WebItemBatch[]>(
      "GET",
      `/api/v1/entities/${encodeURIComponent(aeId)}/batches${qs}`
    );
  }

  createBatch(
    aeId: string,
    payload: {
      readonly item_id: string;
      readonly warehouse_id: string;
      readonly lot_number: string;
      readonly status?: WebBatchStatus;
      readonly quantity_on_hand_scaled: string;
      readonly reserved_quantity_scaled?: string;
      readonly unit_scale?: number;
      readonly production_date?: string | null;
      readonly received_date: string;
      readonly expiry_date?: string | null;
      readonly supplier_party_id?: string | null;
      readonly source_document_type?: string | null;
      readonly source_document_id?: string | null;
    }
  ) {
    return this.requestJson<WebItemBatch>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/batches`,
      { accountingEntityId: aeId, payload, wrapCommandEnvelope: false }
    );
  }

  updateBatch(
    aeId: string,
    batchId: string,
    payload: {
      readonly status?: WebBatchStatus;
      readonly production_date?: string | null;
      readonly expiry_date?: string | null;
      readonly quantity_on_hand_scaled?: string;
      readonly reserved_quantity_scaled?: string;
      readonly supplier_party_id?: string | null;
      readonly source_document_type?: string | null;
      readonly source_document_id?: string | null;
    }
  ) {
    return this.requestJson<WebItemBatch>(
      "PATCH",
      `/api/v1/entities/${encodeURIComponent(aeId)}/batches/${encodeURIComponent(batchId)}`,
      { accountingEntityId: aeId, payload, wrapCommandEnvelope: false }
    );
  }

  fefoAllocatePreview(
    aeId: string,
    payload: {
      readonly item_id: string;
      readonly warehouse_id?: string;
      readonly requested_quantity_scaled: string;
      readonly as_of_date?: string;
    }
  ) {
    return this.requestJson<FefoAllocatePreviewResult>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/batches/fefo-allocate-preview`,
      { accountingEntityId: aeId, payload, wrapCommandEnvelope: false }
    );
  }

  getMyNotificationPreferences(accountingEntityId?: string | null) {
    const q = new URLSearchParams();
    if (accountingEntityId) q.set("accounting_entity_id", accountingEntityId);
    const qs = q.toString() ? `?${q.toString()}` : "";
    return this.requestJson<WebNotificationPreferences>(
      "GET",
      `/api/v1/me/notification-preferences${qs}`
    );
  }

  updateMyNotificationPreferences(
    payload: WebNotificationPreferencesUpdatePayload | Partial<WebNotificationPreferences>
  ) {
    const wirePayload: Record<string, unknown> = {};
    if (payload.accounting_entity_id !== undefined) {
      wirePayload.accounting_entity_id = payload.accounting_entity_id;
    }
    if (payload.global_enabled !== undefined) wirePayload.global_enabled = payload.global_enabled;
    if (payload.expiry_alerts_enabled !== undefined) {
      wirePayload.expiry_alerts_enabled = payload.expiry_alerts_enabled;
    }
    if (payload.expiry_lead_days !== undefined) {
      wirePayload.expiry_lead_days = payload.expiry_lead_days;
    }
    if (payload.lead_days !== undefined) wirePayload.lead_days = payload.lead_days;
    if (payload.reminder_time_local !== undefined) {
      wirePayload.reminder_time_local = payload.reminder_time_local;
    }
    if (payload.timezone !== undefined) wirePayload.timezone = payload.timezone;
    if (payload.quiet_hours_start !== undefined) {
      wirePayload.quiet_hours_start = payload.quiet_hours_start;
    }
    if (payload.quiet_hours_end !== undefined) {
      wirePayload.quiet_hours_end = payload.quiet_hours_end;
    }
    if (payload.categories !== undefined) wirePayload.categories = payload.categories;
    if (payload.channels !== undefined) wirePayload.channels = payload.channels;

    return this.requestJson<WebNotificationPreferences>(
      "PUT",
      "/api/v1/me/notification-preferences",
      { payload: wirePayload, wrapCommandEnvelope: false }
    );
  }

  listMyNotifications(params?: {
    readonly accountingEntityId?: string | null;
    readonly status?: string;
    readonly limit?: number;
  }) {
    const q = new URLSearchParams();
    if (params?.accountingEntityId) q.set("accounting_entity_id", params.accountingEntityId);
    if (params?.status) q.set("status", params.status);
    if (params?.limit) q.set("limit", String(params.limit));
    const qs = q.toString() ? `?${q.toString()}` : "";
    return this.requestJson<readonly WebNotification[]>("GET", `/api/v1/me/notifications${qs}`);
  }

  markMyNotificationRead(notificationId: string) {
    return this.requestJson<WebNotification>(
      "POST",
      `/api/v1/me/notifications/${encodeURIComponent(notificationId)}/read`,
      { wrapCommandEnvelope: false }
    );
  }

  dismissMyNotification(notificationId: string) {
    return this.requestJson<WebNotification>(
      "POST",
      `/api/v1/me/notifications/${encodeURIComponent(notificationId)}/dismiss`,
      { wrapCommandEnvelope: false }
    );
  }

  markAllMyNotificationsRead() {
    return this.requestJson<{ readonly updated_count: number }>(
      "POST",
      "/api/v1/me/notifications/read-all",
      { wrapCommandEnvelope: false }
    );
  }

  evaluateAlerts(
    aeId: string,
    payload?: {
      readonly as_of_date?: string;
      readonly channel_dispatch?: "in_app_only" | "all_configured";
    }
  ) {
    return this.requestJson<EvaluateAlertsResult>(
      "POST",
      `/api/v1/entities/${encodeURIComponent(aeId)}/notifications/evaluate-alerts`,
      { accountingEntityId: aeId, payload: payload ?? {}, wrapCommandEnvelope: false }
    );
  }
}

export interface WorkspaceItemSummary {
  readonly workspace_id: string;
  readonly workspace_name: string;
  readonly workspace_role: string;
  readonly entities: readonly {
    readonly accounting_entity_id: string;
    readonly entity_code: string;
    readonly legal_name: string;
    readonly entity_role: string;
    readonly base_currency_code: string;
    readonly profile_mode: string;
  }[];
}

export interface MeWorkspacesResult {
  readonly principal: {
    readonly principal_id: string;
    readonly username: string;
    readonly display_name: string;
    readonly email: string | null;
    readonly email_verified: boolean;
    readonly active_role: string;
    readonly profile_mode: string;
    readonly is_active: boolean;
  };
  readonly workspaces: readonly WorkspaceItemSummary[];
  readonly pending_invitations: readonly {
    readonly id: string;
    readonly accounting_entity_id: string;
    readonly entity_name: string;
    readonly invited_email: string;
    readonly role_code: string;
    readonly expires_at_utc: string;
  }[];
}

export interface OnboardBootstrapResult {
  readonly workspace_id: string;
  readonly workspace_name: string;
  readonly accounting_entity_id: string;
  readonly legal_name: string;
  readonly profile_mode: string;
  readonly base_currency: string;
  readonly fiscal_period_id: string;
}

export interface EntityInvitationItem {
  readonly id: string;
  readonly accounting_entity_id: string;
  readonly invited_email: string;
  readonly role_code: string;
  readonly status: "pending" | "accepted" | "revoked" | "expired";
  readonly expires_at_utc: string;
  readonly created_at_utc: string;
}

export interface EntityMemberItem {
  readonly membership_id: string;
  readonly accounting_entity_id: string;
  readonly principal_id: string;
  readonly username: string;
  readonly display_name: string;
  readonly email: string;
  readonly role_code: string;
  readonly status: "active" | "suspended" | "revoked";
  readonly created_at_utc: string;
  readonly updated_at_utc: string;
}

export interface WebItemBarcode {
  readonly id: string;
  readonly accounting_entity_id: string;
  readonly item_id: string;
  readonly barcode: string;
  readonly barcode_format: string;
  readonly is_primary: boolean;
  readonly package_name: string | null;
  readonly uom_id: string | null;
  readonly conversion_numerator: string;
  readonly conversion_denominator: string;
  readonly unit_price_minor: string | null;
  readonly unit_cost_minor?: string | null;
  readonly is_active: boolean;
  readonly created_at_utc: string;
}

export interface BarcodeLookupResult {
  readonly barcode: WebItemBarcode;
  readonly item: {
    readonly id: string;
    readonly sku: string;
    readonly name: string;
    readonly uom_id: string;
    readonly valuation_method: string;
    readonly track_batches: boolean;
    readonly track_expiry: boolean;
    readonly expiry_policy: "ALLOW" | "WARN" | "BLOCK";
    readonly min_stock_scaled: string;
    readonly is_active: boolean;
  };
}

export type WebBatchStatus = "ACTIVE" | "EXPIRED" | "DEPLETED" | "QUARANTINED";

export const CANONICAL_WEB_NOTIFICATION_CATEGORIES = [
  "BATCH_EXPIRING",
  "BATCH_EXPIRED",
  "STOCK_LOW",
  "INSTALLMENT_DUE",
  "AR_INVOICE_OVERDUE",
  "AP_BILL_DUE",
  "APPROVAL_PENDING",
  "TEAM_INVITATION",
  "TEAM_ROLE_CHANGED",
  "FISCAL_PERIOD_CLOSING",
  "RECONCILIATION_ALERT",
  "SECURITY_ALERT",
  "SYSTEM_BACKUP",
] as const;

export type WebNotificationCategory = (typeof CANONICAL_WEB_NOTIFICATION_CATEGORIES)[number];

export const CANONICAL_WEB_NOTIFICATION_CHANNELS = [
  "in_app",
  "email",
  "sms",
  "browser_push",
] as const;

export type WebNotificationChannel = (typeof CANONICAL_WEB_NOTIFICATION_CHANNELS)[number];

export interface WebItemBatch {
  readonly id: string;
  readonly accounting_entity_id: string;
  readonly item_id: string;
  readonly warehouse_id: string;
  readonly lot_number: string;
  readonly status: WebBatchStatus;
  readonly quantity_on_hand_scaled: string;
  readonly reserved_quantity_scaled: string;
  readonly unit_scale: number;
  readonly production_date: string | null;
  readonly received_date: string;
  readonly expiry_date: string | null;
  readonly supplier_party_id: string | null;
  readonly source_document_type: string | null;
  readonly source_document_id: string | null;
  readonly created_at_utc: string;
  readonly updated_at_utc: string;
}

export interface FefoAllocatePreviewResult {
  readonly item_id: string;
  readonly requested_quantity_scaled: string;
  readonly allocated_quantity_scaled: string;
  readonly remaining_unallocated_scaled: string;
  readonly allocations: readonly {
    readonly batch_id: string;
    readonly lot_number: string;
    readonly warehouse_id: string;
    readonly expiry_date: string | null;
    readonly status: WebBatchStatus;
    readonly available_quantity_scaled: string;
    readonly allocated_quantity_scaled: string;
    readonly is_expired: boolean;
    readonly is_expiring_soon?: boolean;
    readonly warning: string | null;
  }[];
  readonly expiry_policy: "ALLOW" | "WARN" | "BLOCK";
  readonly has_expired_batches: boolean;
  readonly has_near_expiry_batches?: boolean;
  readonly blocked: boolean;
  readonly message: string;
}

export interface WebNotificationPreferences {
  readonly principal_id: string;
  readonly accounting_entity_id: string | null;
  readonly global_enabled: boolean;
  readonly expiry_alerts_enabled: boolean;
  readonly expiry_lead_days: number;
  readonly lead_days: readonly number[];
  readonly reminder_time_local: string;
  readonly timezone: string;
  readonly quiet_hours_start: string | null;
  readonly quiet_hours_end: string | null;
  readonly categories: Record<string, boolean>;
  readonly channels: Record<string, boolean>;
  readonly updated_at_utc: string;
}

export interface WebNotificationPreferencesUpdatePayload {
  readonly accounting_entity_id?: string | null;
  readonly global_enabled?: boolean;
  readonly expiry_alerts_enabled?: boolean;
  readonly expiry_lead_days?: number;
  readonly lead_days?: readonly number[];
  readonly reminder_time_local?: string;
  readonly timezone?: string;
  readonly quiet_hours_start?: string | null;
  readonly quiet_hours_end?: string | null;
  readonly categories?: Record<string, boolean>;
  readonly channels?: Record<string, boolean>;
}

export interface WebNotification {
  readonly id: string;
  readonly principal_id: string;
  readonly accounting_entity_id: string | null;
  readonly category: string;
  readonly severity: "INFO" | "WARNING" | "CRITICAL";
  readonly title: string;
  readonly body: string;
  readonly dedupe_key: string;
  readonly status: "unread" | "read" | "dismissed";
  readonly read_at_utc: string | null;
  readonly dismissed_at_utc: string | null;
  readonly metadata: Record<string, unknown>;
  readonly created_at_utc: string;
}

export interface EvaluateAlertsResult {
  readonly accounting_entity_id: string;
  readonly evaluated_at_utc: string;
  readonly alerts_generated_count: number;
  readonly alerts: readonly WebNotification[];
  readonly channel_results: Record<string, { readonly attempted: boolean; readonly status: string; readonly reason?: string }>;
}

