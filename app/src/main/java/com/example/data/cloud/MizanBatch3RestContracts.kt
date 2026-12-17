package com.example.data.cloud

import kotlinx.serialization.Serializable

/**
 * Batch 3 Final V1.0 REST Payload Contracts for MizanBackendRestClient.
 *
 * Strictly aligned 1:1 with `backend-core/src/contracts/batch3-schemas.ts` (`z.strictObject`).
 * All monetary values (`*_minor`) and FX rates (`*rate*`) are serialized strictly as decimal integer / numeric strings.
 * Room v8 remains frozen (CON-11 / TD-06).
 */

// --- 1. Treasury & Bank Reconciliation ---

@Serializable
data class RestCreateCashAccountPayload(
    val code: String,
    val name: String,
    val ledger_account_id: String,
    val currency_code: String,
    val site_id: String? = null,
    val opening_balance_minor: String = "0"
)

@Serializable
data class RestCreateBankAccountPayload(
    val code: String,
    val name: String,
    val bank_name: String,
    val ledger_account_id: String,
    val currency_code: String,
    val iban_masked: String? = null,
    val site_id: String? = null,
    val opening_balance_minor: String = "0"
)

@Serializable
data class RestCreateTreasuryTransferPayload(
    val fiscal_period_id: String,
    val site_id: String? = null,
    val transfer_date: String,
    val from_account_type: String, // "cash" | "bank"
    val from_account_id: String,
    val to_account_type: String, // "cash" | "bank"
    val to_account_id: String,
    val from_amount_minor: String,
    val from_exchange_rate: String? = null,
    val to_amount_minor: String? = null,
    val to_exchange_rate: String? = null,
    val reference: String? = null,
    val notes: String? = null,
    val post_immediately: Boolean = false
)

@Serializable
data class RestReverseTreasuryTransferPayload(
    val reversal_date: String,
    val reason: String
)

@Serializable
data class RestBankStatementImportLineInput(
    val txn_date: String,
    val value_date: String? = null,
    val reference: String? = null,
    val description: String,
    val amount_minor: String,
    val running_balance_minor: String? = null
)

@Serializable
data class RestImportBankStatementPayload(
    val bank_account_id: String,
    val file_name: String,
    val raw_csv_text: String? = null,
    val lines: List<RestBankStatementImportLineInput>? = null
)

@Serializable
data class RestCreateBankReconciliationSessionPayload(
    val bank_account_id: String,
    val fiscal_period_id: String,
    val site_id: String? = null,
    val statement_start_date: String,
    val statement_end_date: String,
    val opening_statement_balance_minor: String,
    val closing_statement_balance_minor: String,
    val notes: String? = null
)

@Serializable
data class RestMatchBankAllocationInput(
    val journal_entry_id: String,
    val posting_id: String,
    val matched_amount_minor: String
)

@Serializable
data class RestMatchBankStatementLinePayload(
    val statement_line_id: String,
    val allocations: List<RestMatchBankAllocationInput>
)

@Serializable
data class RestUnmatchBankStatementPayload(
    val match_id: String,
    val reason: String
)

@Serializable
data class RestCreateBankReconAdjustmentPayload(
    val fiscal_period_id: String,
    val statement_line_id: String? = null,
    val adjustment_date: String,
    val adjustment_type: String, // "bank_fee" | "interest_income" | "other_bank_charge"
    val amount_minor: String,
    val exchange_rate: String? = null,
    val offset_account_id: String,
    val description: String
)

@Serializable
data class RestTransitionBankReconPayload(
    val action: String, // "review" | "close" | "reopen"
    val reason: String? = null
)

// --- 2. Operating Expenses ---

@Serializable
data class RestExpenseClaimLineInput(
    val expense_account_id: String,
    val description: String,
    val receipt_reference: String? = null,
    val amount_minor: String,
    val tax_rate_id: String? = null,
    val tax_minor: String = "0"
)

@Serializable
data class RestCreateExpenseClaimPayload(
    val fiscal_period_id: String,
    val site_id: String? = null,
    val expense_date: String,
    val payee_name: String,
    val payment_source_type: String, // "cash" | "bank" | "payable"
    val cash_account_id: String? = null,
    val bank_account_id: String? = null,
    val currency_code: String,
    val exchange_rate: String,
    val description: String,
    val lines: List<RestExpenseClaimLineInput>,
    val submit_immediately: Boolean = false
)

@Serializable
data class RestTransitionExpenseClaimPayload(
    val action: String, // "submit" | "approve" | "reject" | "post"
    val reason: String? = null,
    val confirm_post: Boolean? = null
)

@Serializable
data class RestReimburseExpenseClaimPayload(
    val fiscal_period_id: String,
    val reimbursement_date: String,
    val payment_source_type: String, // "cash" | "bank"
    val cash_account_id: String? = null,
    val bank_account_id: String? = null,
    val exchange_rate: String
)

@Serializable
data class RestReverseExpenseClaimPayload(
    val reversal_date: String,
    val reason: String
)

// --- 3. Fixed Assets & Depreciation ---

@Serializable
data class RestFixedAssetComponentInput(
    val component_code: String,
    val name: String,
    val cost_minor: String,
    val salvage_value_minor: String = "0",
    val useful_life_months: Int
)

@Serializable
data class RestCreateFixedAssetCategoryPayload(
    val code: String,
    val name: String,
    val default_useful_life_months: Int,
    val asset_account_id: String,
    val accum_depr_account_id: String,
    val depr_expense_account_id: String,
    val disposal_gain_loss_account_id: String
)

@Serializable
data class RestCreateFixedAssetPayload(
    val asset_code: String,
    val name: String,
    val category_id: String? = null,
    val site_id: String? = null,
    val acquisition_date: String,
    val in_service_date: String? = null,
    val currency_code: String,
    val exchange_rate: String,
    val acquisition_cost_minor: String,
    val salvage_value_minor: String = "0",
    val useful_life_months: Int,
    val depreciation_method: String = "straight_line",
    val source_type: String, // "manual_cash" | "manual_bank" | "supplier_invoice_line" | "cip" | "opening"
    val source_id: String? = null,
    val asset_account_id: String? = null,
    val accum_depr_account_id: String? = null,
    val depr_expense_account_id: String? = null,
    val disposal_gain_loss_account_id: String? = null,
    val components: List<RestFixedAssetComponentInput>? = null
)

@Serializable
data class RestCapitalizeFixedAssetPayload(
    val fiscal_period_id: String,
    val capitalization_date: String,
    val in_service_date: String,
    val payment_source: String, // "cash" | "bank" | "ap_or_cip" | "opening"
    val cash_account_id: String? = null,
    val bank_account_id: String? = null,
    val offset_account_id: String? = null
)

@Serializable
data class RestTransitionFixedAssetStatusPayload(
    val status: String, // "active" | "impaired" | "suspended"
    val impairment_minor: String? = null,
    val reason: String? = null
)

@Serializable
data class RestCreateDepreciationRunPayload(
    val fiscal_period_id: String,
    val run_date: String
)

@Serializable
data class RestTransitionDepreciationRunPayload(
    val action: String, // "review" | "approve" | "post" | "close"
    val confirm_post: Boolean? = null
)

@Serializable
data class RestReverseDepreciationRunPayload(
    val reversal_date: String,
    val reason: String
)

@Serializable
data class RestDisposeFixedAssetPayload(
    val fiscal_period_id: String,
    val disposal_date: String,
    val disposal_type: String, // "sale" | "scrap" | "write_off"
    val currency_code: String,
    val exchange_rate: String,
    val proceeds_minor: String = "0",
    val proceeds_account_type: String? = null, // "cash" | "bank" | "receivable"
    val cash_account_id: String? = null,
    val bank_account_id: String? = null,
    val proceeds_ledger_account_id: String? = null,
    val reason: String? = null
)

// --- 4. FX Proposals & Revaluation ---

@Serializable
data class RestProposeExchangeRatePayload(
    val from_currency: String,
    val to_currency: String,
    val effective_date: String,
    val proposed_rate: String,
    val source: String
)

@Serializable
data class RestReviewExchangeRateProposalPayload(
    val decision: String, // "approved" | "rejected"
    val review_note: String? = null
)

@Serializable
data class RestCreateFxRevaluationBatchPayload(
    val fiscal_period_id: String,
    val revaluation_date: String,
    val exchange_rate_date: String,
    val reversal_policy: String = "manual_or_explicit" // "manual_or_explicit" | "next_period_auto_reverse"
)

@Serializable
data class RestTransitionFxRevaluationBatchPayload(
    val action: String, // "review" | "approve" | "post"
    val confirm_post: Boolean? = null
)

@Serializable
data class RestReverseFxRevaluationBatchPayload(
    val reversal_date: String,
    val reason: String
)

// --- 5. Fiscal Period Close, Annual Close & Audited Reopen ---

@Serializable
data class RestPeriodExceptionOverrideInput(
    val reason: String,
    val expires_at_utc: String
)

@Serializable
data class RestCloseFiscalPeriodPayload(
    val exception_override: RestPeriodExceptionOverrideInput? = null
)

@Serializable
data class RestAnnualCloseFiscalPeriodPayload(
    val closing_date: String,
    val description: String? = null
)

@Serializable
data class RestRequestReopenFiscalPeriodPayload(
    val reason: String
)

@Serializable
data class RestReopenFiscalPeriodPayload(
    val reopen_request_id: String? = null,
    val reason: String
)

@Serializable
data class RestLockFiscalPeriodPayload(
    val confirm_lock: Boolean = true
)

// --- 6. Financial Reports & CSV Export ---

@Serializable
data class RestFinancialReportExportCsvPayload(
    val report_type: String, // "trial_balance" | "income_statement" | "balance_sheet" | "general_ledger" | "cash_flow"
    val locale: String = "en",
    val fiscal_period_id: String? = null,
    val start_date: String? = null,
    val end_date: String? = null,
    val as_of_date: String? = null,
    val account_id: String? = null
)

// --- UI Projection Models ---

data class RestBatch3ItemSummary(
    val id: String,
    val code: String,
    val title: String,
    val status: String,
    val date: String = "",
    val amountMinor: String = "0",
    val currencyCode: String = "",
    val subtitle: String = ""
)

data class RestBatch3PeriodSummary(
    val id: String,
    val periodCode: String,
    val startDate: String,
    val endDate: String,
    val status: String,
    val closeVersion: Int = 0
)

data class RestBatch3FixedAssetsReconSummary(
    val subledgerNetBookMinor: String,
    val glNetBookMinor: String,
    val varianceMinor: String,
    val reconciled: Boolean
)

data class RestBatch3CsvExportResult(
    val filename: String,
    val rowCount: Int,
    val csvContent: String
)
