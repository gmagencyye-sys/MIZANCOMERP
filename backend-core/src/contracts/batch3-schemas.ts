import { z } from "zod";
import {
  BigIntMinorStringSchema,
  CurrencyCodeSchema,
  IsoDateSchema,
  PositiveBigIntMinorStringSchema,
  PositiveFxRateStringSchema,
} from "./domain-schemas.js";

export const NonNegativeBigIntMinorStringSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)$/, "Amount must be a non-negative integer minor-unit string.");

/**
 * MIZAN ERP — Batch 3 Final V1.0 Zod Contracts (Strict Minor-Unit Strings & NUMERIC(18,6) FX)
 * Zero floating-point types anywhere.
 */

// --- 1. Treasury & Bank Reconciliation ---

export const CreateCashAccountPayloadSchema = z.strictObject({
  code: z.string().min(2).max(40),
  name: z.string().min(2).max(160),
  ledger_account_id: z.string().uuid(),
  currency_code: CurrencyCodeSchema,
  site_id: z.string().uuid().optional(),
  opening_balance_minor: NonNegativeBigIntMinorStringSchema.default("0"),
});

export const CreateBankAccountPayloadSchema = z.strictObject({
  code: z.string().min(2).max(40),
  name: z.string().min(2).max(160),
  bank_name: z.string().min(2).max(160),
  ledger_account_id: z.string().uuid(),
  currency_code: CurrencyCodeSchema,
  iban_masked: z.string().max(64).optional(),
  site_id: z.string().uuid().optional(),
  opening_balance_minor: NonNegativeBigIntMinorStringSchema.default("0"),
});

export const TreasuryAccountRefSchema = z.strictObject({
  account_type: z.enum(["cash", "bank"]),
  account_id: z.string().uuid(),
});

export const CreateTreasuryTransferPayloadSchema = z.strictObject({
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().optional(),
  transfer_date: IsoDateSchema,
  from_account_type: z.enum(["cash", "bank"]),
  from_account_id: z.string().uuid(),
  to_account_type: z.enum(["cash", "bank"]),
  to_account_id: z.string().uuid(),
  from_amount_minor: PositiveBigIntMinorStringSchema,
  from_exchange_rate: PositiveFxRateStringSchema.optional(),
  to_amount_minor: PositiveBigIntMinorStringSchema.optional(),
  to_exchange_rate: PositiveFxRateStringSchema.optional(),
  reference: z.string().max(120).optional(),
  notes: z.string().max(500).optional(),
  post_immediately: z.boolean().default(false),
});

export const PostTreasuryTransferPayloadSchema = z.strictObject({
  confirm_post: z.literal(true),
});

export const ReverseTreasuryTransferPayloadSchema = z.strictObject({
  reversal_date: IsoDateSchema,
  reason: z.string().min(3).max(500),
});

export const BankStatementImportLineInputSchema = z.strictObject({
  txn_date: IsoDateSchema,
  value_date: IsoDateSchema.optional(),
  reference: z.string().max(120).optional(),
  description: z.string().min(1).max(300),
  amount_minor: BigIntMinorStringSchema.refine((v) => v !== "0", "Amount cannot be zero"),
  running_balance_minor: BigIntMinorStringSchema.optional(),
});

export const ImportBankStatementPayloadSchema = z.strictObject({
  bank_account_id: z.string().uuid(),
  file_name: z.string().min(1).max(200),
  raw_csv_text: z.string().min(1).max(500_000).optional(),
  lines: z.array(BankStatementImportLineInputSchema).min(1).max(2000).optional(),
});

export const CreateBankReconciliationSessionPayloadSchema = z.strictObject({
  bank_account_id: z.string().uuid(),
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().optional(),
  statement_start_date: IsoDateSchema,
  statement_end_date: IsoDateSchema,
  opening_statement_balance_minor: BigIntMinorStringSchema,
  closing_statement_balance_minor: BigIntMinorStringSchema,
  notes: z.string().max(500).optional(),
});

export const MatchBankStatementLinePayloadSchema = z.strictObject({
  statement_line_id: z.string().uuid(),
  allocations: z
    .array(
      z.strictObject({
        journal_entry_id: z.string().uuid(),
        posting_id: z.string().uuid(),
        matched_amount_minor: PositiveBigIntMinorStringSchema,
      })
    )
    .min(1),
});

export const UnmatchBankStatementPayloadSchema = z.strictObject({
  match_id: z.string().uuid(),
  reason: z.string().min(3).max(300),
});

export const CreateBankReconciliationAdjustmentPayloadSchema = z.strictObject({
  fiscal_period_id: z.string().uuid(),
  statement_line_id: z.string().uuid().optional(),
  adjustment_date: IsoDateSchema,
  adjustment_type: z.enum(["bank_fee", "interest_income", "other_bank_charge"]),
  amount_minor: PositiveBigIntMinorStringSchema,
  exchange_rate: PositiveFxRateStringSchema.optional(),
  offset_account_id: z.string().uuid(),
  description: z.string().min(3).max(300),
});

export const TransitionBankReconciliationPayloadSchema = z.strictObject({
  action: z.enum(["review", "close", "reopen"]),
  reason: z.string().max(500).optional(),
});

// --- 2. Operating Expenses ---

export const ExpenseClaimLineInputSchema = z.strictObject({
  expense_account_id: z.string().uuid(),
  description: z.string().min(1).max(300),
  receipt_reference: z.string().max(120).optional(),
  amount_minor: PositiveBigIntMinorStringSchema,
  tax_rate_id: z.string().uuid().optional(),
  tax_minor: NonNegativeBigIntMinorStringSchema.default("0"),
});

export const CreateExpenseClaimPayloadSchema = z.strictObject({
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().optional(),
  expense_date: IsoDateSchema,
  payee_name: z.string().min(1).max(160),
  payment_source_type: z.enum(["cash", "bank", "payable"]),
  cash_account_id: z.string().uuid().optional(),
  bank_account_id: z.string().uuid().optional(),
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema,
  description: z.string().min(3).max(500),
  lines: z.array(ExpenseClaimLineInputSchema).min(1).max(100),
  submit_immediately: z.boolean().default(false),
});

export const TransitionExpenseClaimPayloadSchema = z.strictObject({
  action: z.enum(["submit", "approve", "reject", "post"]),
  reason: z.string().max(500).optional(),
  confirm_post: z.boolean().optional(),
});

export const ReimburseExpenseClaimPayloadSchema = z.strictObject({
  fiscal_period_id: z.string().uuid(),
  reimbursement_date: IsoDateSchema,
  payment_source_type: z.enum(["cash", "bank"]),
  cash_account_id: z.string().uuid().optional(),
  bank_account_id: z.string().uuid().optional(),
  exchange_rate: PositiveFxRateStringSchema,
});

export const ReverseExpenseClaimPayloadSchema = z.strictObject({
  reversal_date: IsoDateSchema,
  reason: z.string().min(3).max(500),
});

// --- 3. Fixed Assets & Depreciation ---

export const CreateFixedAssetCategoryPayloadSchema = z.strictObject({
  code: z.string().min(2).max(40),
  name: z.string().min(2).max(160),
  default_useful_life_months: z.number().int().min(1).max(1200),
  asset_account_id: z.string().uuid(),
  accum_depr_account_id: z.string().uuid(),
  depr_expense_account_id: z.string().uuid(),
  disposal_gain_loss_account_id: z.string().uuid(),
});

export const CreateFixedAssetPayloadSchema = z.strictObject({
  asset_code: z.string().min(2).max(60),
  name: z.string().min(2).max(200),
  category_id: z.string().uuid().optional(),
  site_id: z.string().uuid().optional(),
  acquisition_date: IsoDateSchema,
  in_service_date: IsoDateSchema.optional(),
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema,
  acquisition_cost_minor: PositiveBigIntMinorStringSchema,
  salvage_value_minor: NonNegativeBigIntMinorStringSchema.default("0"),
  useful_life_months: z.number().int().min(1).max(1200),
  depreciation_method: z.literal("straight_line").default("straight_line"),
  source_type: z.enum(["manual_cash", "manual_bank", "supplier_invoice_line", "cip", "opening"]),
  source_id: z.string().min(1).max(120).optional(),
  asset_account_id: z.string().uuid().optional(),
  accum_depr_account_id: z.string().uuid().optional(),
  depr_expense_account_id: z.string().uuid().optional(),
  disposal_gain_loss_account_id: z.string().uuid().optional(),
  components: z
    .array(
      z.strictObject({
        component_code: z.string().min(1).max(40),
        name: z.string().min(1).max(160),
        cost_minor: PositiveBigIntMinorStringSchema,
        salvage_value_minor: NonNegativeBigIntMinorStringSchema.default("0"),
        useful_life_months: z.number().int().min(1).max(1200),
      })
    )
    .optional(),
});

export const CapitalizeFixedAssetPayloadSchema = z.strictObject({
  fiscal_period_id: z.string().uuid(),
  capitalization_date: IsoDateSchema,
  in_service_date: IsoDateSchema,
  payment_source: z.enum(["cash", "bank", "ap_or_cip", "opening"]),
  cash_account_id: z.string().uuid().optional(),
  bank_account_id: z.string().uuid().optional(),
  offset_account_id: z.string().uuid().optional(),
});

export const TransitionFixedAssetStatusPayloadSchema = z.strictObject({
  status: z.enum(["active", "impaired", "suspended"]),
  impairment_minor: NonNegativeBigIntMinorStringSchema.optional(),
  reason: z.string().min(3).max(500).optional(),
});

export const CreateDepreciationRunPayloadSchema = z.strictObject({
  fiscal_period_id: z.string().uuid(),
  run_date: IsoDateSchema,
});

export const TransitionDepreciationRunPayloadSchema = z.strictObject({
  action: z.enum(["review", "approve", "post", "close"]),
  confirm_post: z.boolean().optional(),
});

export const ReverseDepreciationRunPayloadSchema = z.strictObject({
  reversal_date: IsoDateSchema,
  reason: z.string().min(3).max(500),
});

export const DisposeFixedAssetPayloadSchema = z.strictObject({
  fiscal_period_id: z.string().uuid(),
  disposal_date: IsoDateSchema,
  disposal_type: z.enum(["sale", "scrap", "write_off"]),
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema,
  proceeds_minor: NonNegativeBigIntMinorStringSchema.default("0"),
  proceeds_account_type: z.enum(["cash", "bank", "receivable"]).optional(),
  cash_account_id: z.string().uuid().optional(),
  bank_account_id: z.string().uuid().optional(),
  proceeds_ledger_account_id: z.string().uuid().optional(),
  reason: z.string().min(3).max(500).optional(),
});

// --- 4. FX Proposals & Revaluation ---

export const ProposeExchangeRatePayloadSchema = z.strictObject({
  from_currency: CurrencyCodeSchema,
  to_currency: CurrencyCodeSchema,
  effective_date: IsoDateSchema,
  proposed_rate: PositiveFxRateStringSchema,
  source: z.string().min(2).max(120),
});

export const ReviewExchangeRateProposalPayloadSchema = z.strictObject({
  decision: z.enum(["approved", "rejected"]),
  review_note: z.string().max(500).optional(),
});

export const CreateFxRevaluationBatchPayloadSchema = z.strictObject({
  fiscal_period_id: z.string().uuid(),
  revaluation_date: IsoDateSchema,
  exchange_rate_date: IsoDateSchema,
  reversal_policy: z.enum(["manual_or_explicit", "next_period_auto_reverse"]).default("manual_or_explicit"),
});

export const TransitionFxRevaluationBatchPayloadSchema = z.strictObject({
  action: z.enum(["review", "approve", "post"]),
  confirm_post: z.boolean().optional(),
});

export const ReverseFxRevaluationBatchPayloadSchema = z.strictObject({
  reversal_date: IsoDateSchema,
  reason: z.string().min(3).max(500),
});

// --- 5. Fiscal Period Close, Annual Close, Lock & Audited Reopen ---

export const CloseFiscalPeriodPayloadSchema = z.strictObject({
  exception_override: z
    .strictObject({
      reason: z.string().min(5).max(500),
      expires_at_utc: z.string().datetime({ offset: true }),
    })
    .optional(),
});

export const AnnualCloseFiscalPeriodPayloadSchema = z.strictObject({
  closing_date: IsoDateSchema,
  description: z.string().min(3).max(300).optional(),
});

export const RequestReopenFiscalPeriodPayloadSchema = z.strictObject({
  reason: z.string().min(5).max(500),
});

export const ReopenFiscalPeriodPayloadSchema = z.strictObject({
  reopen_request_id: z.string().uuid().optional(),
  reason: z.string().min(5).max(500),
});

export const LockFiscalPeriodPayloadSchema = z.strictObject({
  confirm_lock: z.literal(true),
});

// --- 6. Core Financial Reports & Safe CSV Export ---

export const FinancialReportExportCsvPayloadSchema = z.strictObject({
  report_type: z.enum([
    "trial_balance",
    "income_statement",
    "balance_sheet",
    "general_ledger",
    "cash_flow",
  ]),
  locale: z.enum(["ar", "en"]).default("en"),
  fiscal_period_id: z.string().uuid().optional(),
  start_date: IsoDateSchema.optional(),
  end_date: IsoDateSchema.optional(),
  as_of_date: IsoDateSchema.optional(),
  account_id: z.string().uuid().optional(),
});
