import { z } from "zod";
import { DocumentAttributionSchema, IsoUtcTimestampSchema } from "./attribution.js";
import {
  BigIntMinorStringSchema,
  CurrencyCodeSchema,
  IsoDateSchema,
  PositiveBigIntMinorStringSchema,
  PositiveFxRateStringSchema,
} from "./domain-schemas.js";

/**
 * MIZAN ERP — Batch 2 V1.0 P2P & Inventory Strict Zod Contract Schemas
 *
 * - Zero floats (BIGINT minor-unit strings & scaled integer strings only)
 * - `z.strictObject` everywhere (additionalProperties: false)
 * - Zero client-supplied attribution fields
 * - Global-neutral: zero hardcoded currency, country, tax, or tolerance defaults (CON-13)
 */

export const NonNegativeScaledQtyStringSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,17})$/, "Scaled quantity must be a non-negative base-10 integer string.");

export const PositiveScaledQtyStringSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,17}$/, "Scaled quantity must be a strictly positive base-10 integer string.");

export const SignedScaledQtyStringSchema = z
  .string()
  .regex(/^-?[1-9][0-9]{0,17}$/, "Signed scaled quantity must be a non-zero base-10 integer string.");

// =============================================================================
// A. Suppliers (Unified Party + Accounting Entity Party Link + Remittance Maker-Checker)
// =============================================================================

export const CreateSupplierPayloadSchema = z.strictObject({
  party_identity_id: z.string().uuid().optional(),
  code: z.string().trim().min(1).max(64),
  display_name: z.string().trim().min(1).max(200),
  party_role: z.enum(["supplier", "both"]).default("supplier"),
  tax_number: z.string().trim().max(64).nullable().optional(),
  phone: z.string().trim().max(64).nullable().optional(),
  email: z.string().trim().email().max(200).nullable().optional(),
  address_text: z.string().trim().max(500).nullable().optional(),
  preferred_currency_code: CurrencyCodeSchema.optional(),
  payment_terms_days: z.number().int().min(0).max(3650).default(0),
  ap_account_id: z.string().uuid().nullable().optional(),
  remittance_bank_name: z.string().trim().max(120).nullable().optional(),
  remittance_account_number: z.string().trim().max(64).nullable().optional(),
  remittance_iban: z.string().trim().max(64).nullable().optional(),
  remittance_beneficiary_name: z.string().trim().max(200).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

export const UpdateSupplierPayloadSchema = z.strictObject({
  code: z.string().trim().min(1).max(64).optional(),
  display_name: z.string().trim().min(1).max(200).optional(),
  party_role: z.enum(["supplier", "both"]).optional(),
  tax_number: z.string().trim().max(64).nullable().optional(),
  phone: z.string().trim().max(64).nullable().optional(),
  email: z.string().trim().email().max(200).nullable().optional(),
  address_text: z.string().trim().max(500).nullable().optional(),
  preferred_currency_code: CurrencyCodeSchema.optional(),
  payment_terms_days: z.number().int().min(0).max(3650).optional(),
  ap_account_id: z.string().uuid().nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

export const SupplierLifecyclePayloadSchema = z.strictObject({
  target_status: z.enum(["active", "suspended", "on_hold", "closed"]),
  reason: z.string().trim().min(2).max(500).optional(),
});

export const RequestSupplierRemittanceChangePayloadSchema = z.strictObject({
  proposed_bank_name: z.string().trim().min(1).max(120),
  proposed_account_number: z.string().trim().min(4).max(64),
  proposed_iban: z.string().trim().min(4).max(64).nullable().optional(),
  proposed_beneficiary_name: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(3).max(500),
});

export const ReviewSupplierRemittanceChangePayloadSchema = z.strictObject({
  decision: z.enum(["approve", "reject"]),
  review_note: z.string().trim().min(2).max(500),
});

export const SupplierOutputSchema = z.strictObject({
  id: z.string().uuid(),
  workspace_party_id: z.string().uuid(),
  accounting_entity_id: z.string().uuid(),
  code: z.string(),
  display_name: z.string(),
  party_kind: z.enum(["customer", "supplier", "both"]),
  supplier_status: z.enum(["active", "suspended", "on_hold", "closed"]),
  is_active: z.boolean(),
  tax_number: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  address_text: z.string().nullable(),
  currency_code: CurrencyCodeSchema,
  payment_terms_days: z.number().int().min(0),
  ap_account_id: z.string().uuid().nullable(),
  control_account_id: z.string().uuid(),
  remittance_bank_name: z.string().nullable().optional(),
  remittance_account_masked: z.string().nullable().optional(),
  remittance_iban_masked: z.string().nullable().optional(),
  remittance_beneficiary_name: z.string().nullable().optional(),
  duplicate_tax_review_flag: z.boolean(),
  duplicate_tax_review_note: z.string().nullable(),
  open_payable_minor: BigIntMinorStringSchema,
  open_invoice_count: z.number().int().min(0),
  notes: z.string().nullable(),
  version: z.number().int().positive(),
  created_at_utc: IsoUtcTimestampSchema,
  updated_at_utc: IsoUtcTimestampSchema,
});

// =============================================================================
// B. P2P Matching Tolerances & Policy Configuration (Global-Neutral CON-13)
// =============================================================================

export const UpsertP2pMatchingTolerancesPayloadSchema = z.strictObject({
  qty_tolerance_bps: z.number().int().min(0).max(100_000),
  price_tolerance_bps: z.number().int().min(0).max(100_000),
  tax_tolerance_minor: BigIntMinorStringSchema,
  require_maker_checker_above_minor: BigIntMinorStringSchema.default("0"),
  block_payment_on_hold: z.boolean().default(true),
  allow_unallocated_supplier_advance: z.boolean().default(false),
});

export const P2pMatchingTolerancesOutputSchema = z.strictObject({
  accounting_entity_id: z.string().uuid(),
  configured: z.boolean(),
  qty_tolerance_bps: z.number().int().min(0).max(100_000).nullable(),
  price_tolerance_bps: z.number().int().min(0).max(100_000).nullable(),
  tax_tolerance_minor: BigIntMinorStringSchema.nullable(),
  require_maker_checker_above_minor: BigIntMinorStringSchema.nullable(),
  block_payment_on_hold: z.boolean(),
  allow_unallocated_supplier_advance: z.boolean(),
  updated_at_utc: IsoUtcTimestampSchema.nullable(),
});

// =============================================================================
// C. Goods Receipts (draft -> inspected -> accepted/partially_accepted/rejected -> posted/reversed)
// =============================================================================

export const GoodsReceiptLineInputSchema = z.strictObject({
  item_id: z.string().uuid(),
  uom_id: z.string().uuid(),
  received_qty_scaled: PositiveScaledQtyStringSchema,
  unit_cost_minor: BigIntMinorStringSchema,
  notes: z.string().max(300).nullable().optional(),
});

export const CreateGoodsReceiptPayloadSchema = z.strictObject({
  party_link_id: z.string().uuid(),
  warehouse_id: z.string().uuid(),
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().nullable().optional(),
  receipt_date: IsoDateSchema,
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema.default("1.000000"),
  external_po_reference: z.string().trim().max(120).nullable().optional(),
  warehouse_location_code: z.string().trim().max(64).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  lines: z.array(GoodsReceiptLineInputSchema).min(1).max(200),
});

export const InspectGoodsReceiptLineSchema = z.strictObject({
  line_id: z.string().uuid(),
  accepted_qty_scaled: NonNegativeScaledQtyStringSchema,
  rejected_qty_scaled: NonNegativeScaledQtyStringSchema,
  rejection_reason: z.string().trim().max(500).nullable().optional(),
});

export const InspectGoodsReceiptPayloadSchema = z.strictObject({
  lines: z.array(InspectGoodsReceiptLineSchema).min(1).max(200),
  notes: z.string().max(1000).nullable().optional(),
});

export const DecideGoodsReceiptPayloadSchema = z.strictObject({
  decision: z.enum(["accept", "reject"]),
  rejection_reason: z.string().trim().max(500).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

export const PostGoodsReceiptPayloadSchema = z.strictObject({
  notes: z.string().max(1000).nullable().optional(),
});

export const ReverseGoodsReceiptPayloadSchema = z.strictObject({
  fiscal_period_id: z.string().uuid(),
  reversal_date: IsoDateSchema,
  reason: z.string().trim().min(3).max(500),
});

// =============================================================================
// D. Supplier Invoices (Match, Exception Approval, Post, Dispute, Void)
// =============================================================================

export const SupplierInvoiceLineInputSchema = z.strictObject({
  line_kind: z.enum(["stock", "service", "expense", "asset"]).default("stock"),
  goods_receipt_line_id: z.string().uuid().nullable().optional(),
  item_id: z.string().uuid().nullable().optional(),
  warehouse_id: z.string().uuid().nullable().optional(),
  uom_id: z.string().uuid().nullable().optional(),
  expense_account_id: z.string().uuid().nullable().optional(),
  description: z.string().trim().min(1).max(400),
  quantity_scaled: PositiveScaledQtyStringSchema,
  unit_scale: z.number().int().min(0).max(6).default(2),
  unit_cost_minor: BigIntMinorStringSchema,
  discount_minor: BigIntMinorStringSchema.default("0"),
  charges_minor: BigIntMinorStringSchema.default("0"),
  tax_rate_id: z.string().uuid().nullable().optional(),
  tax_rate_bps: z.number().int().min(0).max(100_000).optional(),
  is_tax_recoverable: z.boolean().optional(),
});

export const CreateSupplierInvoicePayloadSchema = z.strictObject({
  party_link_id: z.string().uuid(),
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().nullable().optional(),
  supplier_reference: z.string().trim().min(1).max(120),
  supplier_invoice_date: IsoDateSchema,
  issue_date: IsoDateSchema,
  due_date: IsoDateSchema,
  payment_terms_days: z.number().int().min(0).max(3650).default(0),
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema.default("1.000000"),
  discount_minor: BigIntMinorStringSchema.default("0"),
  charges_minor: BigIntMinorStringSchema.default("0"),
  notes: z.string().max(1000).nullable().optional(),
  lines: z.array(SupplierInvoiceLineInputSchema).min(1).max(200),
});

export const UpdateSupplierInvoiceDraftPayloadSchema = z.strictObject({
  supplier_reference: z.string().trim().min(1).max(120).optional(),
  supplier_invoice_date: IsoDateSchema.optional(),
  issue_date: IsoDateSchema.optional(),
  due_date: IsoDateSchema.optional(),
  payment_terms_days: z.number().int().min(0).max(3650).optional(),
  exchange_rate: PositiveFxRateStringSchema.optional(),
  discount_minor: BigIntMinorStringSchema.optional(),
  charges_minor: BigIntMinorStringSchema.optional(),
  notes: z.string().max(1000).nullable().optional(),
  lines: z.array(SupplierInvoiceLineInputSchema).min(1).max(200).optional(),
});

export const MatchSupplierInvoicePayloadSchema = z.strictObject({
  notes: z.string().max(1000).nullable().optional(),
});

export const ApproveSupplierInvoicePayloadSchema = z.strictObject({
  approval_note: z.string().trim().min(2).max(500).optional(),
});

export const PostSupplierInvoicePayloadSchema = z.strictObject({
  notes: z.string().max(1000).nullable().optional(),
});

export const DisputeOrVoidSupplierInvoicePayloadSchema = z.strictObject({
  action: z.enum(["dispute", "resolve_dispute", "void"]),
  reason: z.string().trim().min(3).max(500),
  fiscal_period_id: z.string().uuid().optional(),
  reversal_date: IsoDateSchema.optional(),
});

// =============================================================================
// E. Purchase Returns & Supplier Debit Notes
// =============================================================================

export const PurchaseReturnLineInputSchema = z.strictObject({
  goods_receipt_line_id: z.string().uuid().nullable().optional(),
  supplier_invoice_line_id: z.string().uuid().nullable().optional(),
  item_id: z.string().uuid(),
  warehouse_id: z.string().uuid(),
  quantity_scaled: PositiveScaledQtyStringSchema,
  unit_scale: z.number().int().min(0).max(6).default(2),
  tax_amount_minor: BigIntMinorStringSchema.default("0"),
  is_tax_recoverable: z.boolean().default(false),
});

export const CreatePurchaseReturnPayloadSchema = z.strictObject({
  party_link_id: z.string().uuid(),
  goods_receipt_id: z.string().uuid().nullable().optional(),
  supplier_invoice_id: z.string().uuid().nullable().optional(),
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().nullable().optional(),
  return_date: IsoDateSchema,
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema.default("1.000000"),
  goods_condition: z.enum(["defective", "damaged", "excess", "wrong_item", "expired"]).default("defective"),
  supplier_note_reference: z.string().trim().max(120).nullable().optional(),
  reason: z.string().trim().min(3).max(500),
  lines: z.array(PurchaseReturnLineInputSchema).min(1).max(200),
});

export const TransitionPurchaseReturnPayloadSchema = z.strictObject({
  target_status: z.enum(["requested", "approved", "dispatched", "received", "rejected", "cancelled"]),
  note: z.string().trim().max(500).optional(),
});

export const PostPurchaseReturnPayloadSchema = z.strictObject({
  supplier_note_reference: z.string().trim().max(120).nullable().optional(),
  notes: z.string().max(500).optional(),
});

export const CreateSupplierDebitNotePayloadSchema = z.strictObject({
  party_link_id: z.string().uuid(),
  supplier_invoice_id: z.string().uuid().nullable().optional(),
  goods_receipt_id: z.string().uuid().nullable().optional(),
  purchase_return_id: z.string().uuid().nullable().optional(),
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().nullable().optional(),
  debit_note_kind: z.enum(["return_linked", "price_variance", "tax_variance", "qty_variance"]),
  issue_date: IsoDateSchema,
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema.default("1.000000"),
  amount_minor: PositiveBigIntMinorStringSchema,
  tax_minor: BigIntMinorStringSchema.default("0"),
  is_tax_recoverable: z.boolean().default(false),
  reason: z.string().trim().min(3).max(500),
});

// =============================================================================
// F. Supplier Payments & Payable Allocations (Separate from O2C /allocations)
// =============================================================================

export const CreateSupplierPaymentPayloadSchema = z.strictObject({
  party_link_id: z.string().uuid(),
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().nullable().optional(),
  payment_date: IsoDateSchema,
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema.default("1.000000"),
  amount_minor: PositiveBigIntMinorStringSchema,
  payment_method: z.enum(["cash", "bank_transfer", "cheque", "card", "other"]),
  cash_account_id: z.string().uuid().nullable().optional(),
  bank_account_id: z.string().uuid().nullable().optional(),
  external_reference: z.string().trim().max(120).nullable().optional(),
  provider_confirmation_status: z
    .enum(["not_applicable", "pending_confirmation", "confirmed", "failed"])
    .default("not_applicable"),
  notes: z.string().max(1000).nullable().optional(),
});

export const ApproveSupplierPaymentPayloadSchema = z.strictObject({
  approval_note: z.string().trim().min(2).max(500).optional(),
});

export const PostSupplierPaymentPayloadSchema = z.strictObject({
  provider_confirmation_status: z
    .enum(["not_applicable", "pending_confirmation", "confirmed", "failed"])
    .optional(),
  notes: z.string().max(500).optional(),
});

export const PreviewPayableAllocationPayloadSchema = z.strictObject({
  party_link_id: z.string().uuid(),
  currency_code: CurrencyCodeSchema,
  amount_minor: PositiveBigIntMinorStringSchema,
  strategy: z.enum(["fifo"]).default("fifo"),
});

export const ApplyPayableAllocationsPayloadSchema = z.strictObject({
  payment_id: z.string().uuid(),
  allocations: z
    .array(
      z.strictObject({
        supplier_invoice_id: z.string().uuid(),
        allocated_minor: PositiveBigIntMinorStringSchema,
      })
    )
    .min(1)
    .max(200),
});

// =============================================================================
// G. Stock Transfers (draft -> approved -> reserved -> in_transit -> received -> closed / cancelled)
// =============================================================================

export const StockTransferLineInputSchema = z.strictObject({
  item_id: z.string().uuid(),
  uom_id: z.string().uuid(),
  requested_qty_scaled: PositiveScaledQtyStringSchema,
});

export const CreateStockTransferPayloadSchema = z.strictObject({
  from_warehouse_id: z.string().uuid(),
  to_warehouse_id: z.string().uuid(),
  transfer_date: IsoDateSchema,
  in_transit_location_code: z.string().trim().max(64).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  lines: z.array(StockTransferLineInputSchema).min(1).max(200),
});

export const ApproveStockTransferPayloadSchema = z.strictObject({
  reserve_stock: z.boolean().default(true),
  note: z.string().max(500).optional(),
});

export const DispatchStockTransferPayloadSchema = z.strictObject({
  lines: z
    .array(
      z.strictObject({
        line_id: z.string().uuid(),
        dispatch_qty_scaled: PositiveScaledQtyStringSchema,
      })
    )
    .min(1)
    .max(200)
    .optional(),
  notes: z.string().max(500).optional(),
});

export const ReceiveStockTransferPayloadSchema = z.strictObject({
  lines: z
    .array(
      z.strictObject({
        line_id: z.string().uuid(),
        receive_qty_scaled: NonNegativeScaledQtyStringSchema,
        discrepancy_qty_scaled: NonNegativeScaledQtyStringSchema.default("0"),
        discrepancy_reason: z.string().trim().max(500).nullable().optional(),
      })
    )
    .min(1)
    .max(200),
  close_transfer: z.boolean().default(false),
  notes: z.string().max(500).optional(),
});

export const CancelStockTransferPayloadSchema = z.strictObject({
  reason: z.string().trim().min(3).max(500),
});

// =============================================================================
// H. Stock Counts & Stock Adjustments (Snapshot, Stale Recount, Maker-Checker, GL)
// =============================================================================

export const CreateStockCountPayloadSchema = z.strictObject({
  warehouse_id: z.string().uuid(),
  fiscal_period_id: z.string().uuid(),
  count_date: IsoDateSchema,
  cutoff_at_utc: IsoUtcTimestampSchema.optional(),
  item_ids: z.array(z.string().uuid()).max(500).optional(),
  notes: z.string().max(1000).nullable().optional(),
});

export const RecordStockCountLinesPayloadSchema = z.strictObject({
  pass: z.enum(["first", "second", "recount"]).default("first"),
  refresh_snapshot_if_recount: z.boolean().default(false),
  lines: z
    .array(
      z.strictObject({
        item_id: z.string().uuid(),
        counted_qty_scaled: NonNegativeScaledQtyStringSchema,
        reason: z.string().trim().max(500).nullable().optional(),
      })
    )
    .min(1)
    .max(500),
  notes: z.string().max(1000).nullable().optional(),
});

export const ReviewOrApproveStockCountPayloadSchema = z.strictObject({
  decision: z.enum(["review", "require_recount", "approve", "cancel"]),
  note: z.string().trim().min(2).max(500).optional(),
});

export const PostStockCountPayloadSchema = z.strictObject({
  reason: z.string().trim().min(3).max(500),
});

export const CreateStockAdjustmentPayloadSchema = z.strictObject({
  warehouse_id: z.string().uuid(),
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().nullable().optional(),
  adjustment_date: IsoDateSchema,
  reason: z.string().trim().min(3).max(500),
  lines: z
    .array(
      z.strictObject({
        item_id: z.string().uuid(),
        quantity_delta_scaled: SignedScaledQtyStringSchema,
        unit_cost_minor: BigIntMinorStringSchema.optional(),
        reason: z.string().trim().max(500).nullable().optional(),
      })
    )
    .min(1)
    .max(200),
});

export const StockAdjustmentAttributionSchema = DocumentAttributionSchema;
