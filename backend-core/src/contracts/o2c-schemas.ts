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
 * MIZAN ERP — P1 V1.0 O2C Strict Zod Contract Schemas
 *
 * - Zero floats (BIGINT minor-unit strings & NUMERIC(18,6) strings only)
 * - `z.strictObject` everywhere (additionalProperties: false)
 * - Zero client-supplied attribution fields
 * - Global-neutral: zero hardcoded currency, country, or tax defaults (CON-13)
 */

// --- Entity Context Bootstrap (Replaces any client-side USD / tax / period defaults) ---

export const EntityContextOutputSchema = z.strictObject({
  accounting_entity_id: z.string().uuid(),
  accounting_entity_name: z.string(),
  workspace_id: z.string().uuid(),
  legal_entity_id: z.string().uuid().nullable(),
  legal_entity_name: z.string().nullable(),
  country_code: z.string().nullable(),
  base_currency: z
    .strictObject({
      code: CurrencyCodeSchema,
      name: z.string(),
      minor_unit_scale: z.number().int().min(0).max(6),
    })
    .nullable(),
  currencies: z.array(
    z.strictObject({
      code: CurrencyCodeSchema,
      name: z.string(),
      minor_unit_scale: z.number().int().min(0).max(6),
      is_base: z.boolean(),
    })
  ),
  sites: z.array(
    z.strictObject({
      id: z.string().uuid(),
      code: z.string(),
      name: z.string(),
      is_active: z.boolean(),
    })
  ),
  fiscal_periods: z.array(
    z.strictObject({
      id: z.string().uuid(),
      period_code: z.string(),
      start_date: IsoDateSchema,
      end_date: IsoDateSchema,
      status: z.enum(["open", "closing", "closed", "locked"]),
    })
  ),
  tax_rates: z.array(
    z.strictObject({
      id: z.string().uuid(),
      code: z.string(),
      name: z.string(),
      rate_bps: z.number().int().min(0).max(100_000),
      country_code: z.string().nullable(),
      is_zatca_applicable: z.boolean(),
      is_active: z.boolean(),
    })
  ),
  ledger_accounts: z.array(
    z.strictObject({
      id: z.string().uuid(),
      code: z.string(),
      name: z.string(),
      account_class: z.enum(["asset", "liability", "equity", "revenue", "expense", "fx_position"]),
      currency_code: CurrencyCodeSchema,
      is_postable: z.boolean(),
    })
  ),
  cash_accounts: z.array(
    z.strictObject({
      id: z.string().uuid(),
      code: z.string(),
      name: z.string(),
      ledger_account_id: z.string().uuid(),
      currency_code: CurrencyCodeSchema,
      is_active: z.boolean(),
    })
  ),
  bank_accounts: z.array(
    z.strictObject({
      id: z.string().uuid(),
      code: z.string(),
      name: z.string(),
      bank_name: z.string(),
      ledger_account_id: z.string().uuid(),
      currency_code: CurrencyCodeSchema,
      is_active: z.boolean(),
    })
  ),
  uoms: z.array(
    z.strictObject({
      id: z.string().uuid(),
      code: z.string(),
      name: z.string(),
      unit_scale: z.number().int().min(0).max(6),
    })
  ),
  posting_maps: z.record(z.string(), z.string().uuid()),
  actor: z.strictObject({
    user_id: z.string().uuid(),
    username: z.string(),
    display_name: z.string(),
    role_code: z.enum(["owner", "admin", "accountant", "operator", "viewer"]),
    permissions: z.array(z.string()),
  }),
});

// --- Customers (Workspace Party Identity + Accounting Entity Party Link) ---

export const CreateCustomerPayloadSchema = z.strictObject({
  party_identity_id: z.string().uuid().optional(),
  code: z.string().trim().min(1).max(64),
  display_name: z.string().trim().min(1).max(200),
  party_role: z.enum(["customer", "both"]).default("customer"),
  tax_number: z.string().trim().max(64).nullable().optional(),
  phone: z.string().trim().max(64).nullable().optional(),
  email: z.string().trim().email().max(200).nullable().optional(),
  credit_limit_minor: BigIntMinorStringSchema.default("0"),
  payment_terms_days: z.number().int().min(0).max(3650).default(0),
  ar_account_id: z.string().uuid().nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

export const UpdateCustomerPayloadSchema = z.strictObject({
  code: z.string().trim().min(1).max(64).optional(),
  display_name: z.string().trim().min(1).max(200).optional(),
  tax_number: z.string().trim().max(64).nullable().optional(),
  phone: z.string().trim().max(64).nullable().optional(),
  email: z.string().trim().email().max(200).nullable().optional(),
  credit_limit_minor: BigIntMinorStringSchema.optional(),
  payment_terms_days: z.number().int().min(0).max(3650).optional(),
  ar_account_id: z.string().uuid().nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

export const CustomerLifecyclePayloadSchema = z.strictObject({
  reason: z.string().trim().min(2).max(300).optional(),
});

export const CustomerOutputSchema = z.strictObject({
  id: z.string().uuid(),
  party_identity_id: z.string().uuid(),
  accounting_entity_id: z.string().uuid(),
  code: z.string().nullable(),
  display_name: z.string(),
  party_role: z.enum(["customer", "supplier", "both"]),
  tax_number: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  credit_limit_minor: BigIntMinorStringSchema,
  payment_terms_days: z.number().int().min(0),
  ar_account_id: z.string().uuid().nullable(),
  notes: z.string().nullable(),
  is_active: z.boolean(),
  version: z.number().int().min(1),
  created_at_utc: IsoUtcTimestampSchema,
  updated_at_utc: IsoUtcTimestampSchema,
});

// --- Units of Measure & Items ---

export const CreateUomPayloadSchema = z.strictObject({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  unit_scale: z.number().int().min(0).max(6).default(2),
});

export const CreateItemPayloadSchema = z.strictObject({
  sku: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(200),
  item_type: z.enum(["stock", "service"]).default("stock"),
  uom_id: z.string().uuid(),
  valuation_method: z.enum(["fifo", "wavg"]).default("fifo"),
  default_unit_price_minor: BigIntMinorStringSchema.default("0"),
  inventory_account_id: z.string().uuid().nullable().optional(),
  cogs_account_id: z.string().uuid().nullable().optional(),
  revenue_account_id: z.string().uuid(),
});

export const UpdateItemPayloadSchema = z.strictObject({
  sku: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  item_type: z.enum(["stock", "service"]).optional(),
  uom_id: z.string().uuid().optional(),
  valuation_method: z.enum(["fifo", "wavg"]).optional(),
  default_unit_price_minor: BigIntMinorStringSchema.optional(),
  inventory_account_id: z.string().uuid().nullable().optional(),
  cogs_account_id: z.string().uuid().nullable().optional(),
  revenue_account_id: z.string().uuid().optional(),
});

export const ItemLifecyclePayloadSchema = z.strictObject({
  reason: z.string().trim().min(2).max(300).optional(),
});

export const ItemOutputSchema = z.strictObject({
  id: z.string().uuid(),
  accounting_entity_id: z.string().uuid(),
  sku: z.string(),
  name: z.string(),
  item_type: z.enum(["stock", "service"]),
  uom_id: z.string().uuid(),
  uom_code: z.string().optional(),
  unit_scale: z.number().int().min(0).max(6).optional(),
  valuation_method: z.enum(["fifo", "wavg"]),
  default_unit_price_minor: BigIntMinorStringSchema,
  inventory_account_id: z.string().uuid().nullable(),
  cogs_account_id: z.string().uuid().nullable(),
  revenue_account_id: z.string().uuid().nullable(),
  is_active: z.boolean(),
  has_stock_movements: z.boolean().optional(),
  version: z.number().int().min(1),
  created_at_utc: IsoUtcTimestampSchema,
  updated_at_utc: IsoUtcTimestampSchema,
});

// --- Warehouses (CON-05 lifecycle) ---

export const CreateWarehousePayloadSchema = z.strictObject({
  code: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(200),
  site_id: z.string().uuid().nullable().optional(),
  status: z.enum(["draft", "active"]).default("active"),
  allow_negative_stock: z.boolean().default(false),
});

export const UpdateWarehousePayloadSchema = z.strictObject({
  code: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  site_id: z.string().uuid().nullable().optional(),
  allow_negative_stock: z.boolean().optional(),
});

export const WarehouseLifecyclePayloadSchema = z.strictObject({
  target_status: z.enum(["active", "suspended", "closed"]),
  reason: z.string().trim().min(2).max(300).optional(),
});

export const WarehouseOutputSchema = z.strictObject({
  id: z.string().uuid(),
  accounting_entity_id: z.string().uuid(),
  site_id: z.string().uuid().nullable(),
  code: z.string(),
  name: z.string(),
  status: z.enum(["draft", "active", "suspended", "closed"]),
  allow_negative_stock: z.boolean(),
  version: z.number().int().min(1),
  created_at_utc: IsoUtcTimestampSchema,
  updated_at_utc: IsoUtcTimestampSchema,
});

// --- Sales Invoices (Draft -> Validated -> Posted, Update Draft, Detail) ---

export const UpdateSalesInvoiceDraftPayloadSchema = z.strictObject({
  party_id: z.string().uuid().optional(),
  fiscal_period_id: z.string().uuid().optional(),
  site_id: z.string().uuid().nullable().optional(),
  issue_date: IsoDateSchema.optional(),
  due_date: IsoDateSchema.optional(),
  currency_code: CurrencyCodeSchema.optional(),
  exchange_rate: PositiveFxRateStringSchema.optional(),
  notes: z.string().max(1000).nullable().optional(),
  lines: z
    .array(
      z.strictObject({
        item_id: z.string().uuid().optional(),
        warehouse_id: z.string().uuid().optional(),
        description: z.string().min(1).max(300),
        quantity_scaled: PositiveBigIntMinorStringSchema,
        unit_scale: z.number().int().min(0).max(6).default(2),
        unit_price_minor: PositiveBigIntMinorStringSchema,
        unit_cost_minor: BigIntMinorStringSchema.optional(),
        tax_rate_bps: z.number().int().min(0).max(100_000).default(0),
      })
    )
    .min(1)
    .optional(),
});

export const ValidateSalesInvoicePayloadSchema = z.strictObject({
  confirm: z.literal(true).default(true),
});

export const PostSalesInvoicePayloadSchema = z.strictObject({
  confirm_post: z.literal(true).default(true),
  ar_account_id: z.string().uuid().optional(),
  revenue_account_id: z.string().uuid().optional(),
  tax_output_account_id: z.string().uuid().optional(),
  cogs_account_id: z.string().uuid().optional(),
  inventory_account_id: z.string().uuid().optional(),
});

export const SalesInvoiceLineDetailSchema = z.strictObject({
  id: z.string().uuid(),
  line_no: z.number().int().min(1),
  item_id: z.string().uuid().nullable(),
  warehouse_id: z.string().uuid().nullable(),
  description: z.string(),
  quantity_scaled: PositiveBigIntMinorStringSchema,
  unit_scale: z.number().int().min(0).max(6),
  unit_price_minor: BigIntMinorStringSchema,
  line_gross_minor: BigIntMinorStringSchema,
  tax_rate_bps: z.number().int().min(0).max(100_000),
  tax_amount_minor: BigIntMinorStringSchema,
  unit_cost_minor: BigIntMinorStringSchema.optional(),
  line_cost_minor: BigIntMinorStringSchema.optional(),
  returned_qty_scaled: BigIntMinorStringSchema.optional(),
  remaining_returnable_qty_scaled: BigIntMinorStringSchema.optional(),
});

export const SalesInvoiceDetailOutputSchema = z.strictObject({
  id: z.string().uuid(),
  document_number: z.string().min(3),
  status: z.enum(["draft", "posted", "reversed"]),
  is_validated: z.boolean(),
  validated_at_utc: IsoUtcTimestampSchema.nullable(),
  party_id: z.string().uuid(),
  customer_name: z.string().nullable().optional(),
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().nullable(),
  issue_date: IsoDateSchema,
  due_date: IsoDateSchema,
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema,
  subtotal_minor: BigIntMinorStringSchema,
  tax_total_minor: BigIntMinorStringSchema,
  grand_total_minor: BigIntMinorStringSchema,
  base_amount_minor: BigIntMinorStringSchema.nullable(),
  returned_total_minor: BigIntMinorStringSchema,
  allocated_total_minor: BigIntMinorStringSchema,
  outstanding_minor: BigIntMinorStringSchema,
  journal_entry_id: z.string().uuid().nullable(),
  version: z.number().int().min(1),
  notes: z.string().nullable(),
  total_cost_minor: BigIntMinorStringSchema.optional(),
  gross_margin_minor: BigIntMinorStringSchema.optional(),
  lines: z.array(SalesInvoiceLineDetailSchema),
  attribution: DocumentAttributionSchema,
  created_at_utc: IsoUtcTimestampSchema,
});

// --- Sales Returns (Draft -> Update -> Post) ---

export const SalesReturnLineInputSchema = z.strictObject({
  sales_invoice_line_id: z.string().uuid(),
  quantity_scaled: PositiveBigIntMinorStringSchema,
  warehouse_id: z.string().uuid().optional(),
});

export const CreateSalesReturnPayloadSchema = z.strictObject({
  sales_invoice_id: z.string().uuid(),
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().optional(),
  return_date: IsoDateSchema,
  reason: z.string().trim().min(3).max(500),
  lines: z.array(SalesReturnLineInputSchema).min(1),
});

export const UpdateSalesReturnDraftPayloadSchema = z.strictObject({
  fiscal_period_id: z.string().uuid().optional(),
  return_date: IsoDateSchema.optional(),
  reason: z.string().trim().min(3).max(500).optional(),
  lines: z.array(SalesReturnLineInputSchema).min(1).optional(),
});

export const PostSalesReturnPayloadSchema = z.strictObject({
  confirm_post: z.literal(true).default(true),
});

export const SalesReturnOutputSchema = z.strictObject({
  id: z.string().uuid(),
  document_number: z.string().min(3),
  status: z.enum(["draft", "posted", "reversed"]),
  sales_invoice_id: z.string().uuid(),
  party_id: z.string().uuid(),
  fiscal_period_id: z.string().uuid(),
  return_date: IsoDateSchema,
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema,
  subtotal_minor: BigIntMinorStringSchema,
  tax_total_minor: BigIntMinorStringSchema,
  total_minor: BigIntMinorStringSchema,
  base_amount_minor: BigIntMinorStringSchema.nullable(),
  total_cost_minor: BigIntMinorStringSchema.optional(),
  reason: z.string(),
  journal_entry_id: z.string().uuid().nullable(),
  version: z.number().int().min(1),
  lines: z.array(
    z.strictObject({
      id: z.string().uuid(),
      sales_invoice_line_id: z.string().uuid(),
      line_no: z.number().int().min(1),
      item_id: z.string().uuid().nullable(),
      warehouse_id: z.string().uuid().nullable(),
      description: z.string(),
      quantity_scaled: PositiveBigIntMinorStringSchema,
      unit_scale: z.number().int().min(0).max(6),
      unit_price_minor: BigIntMinorStringSchema,
      line_gross_minor: BigIntMinorStringSchema,
      tax_rate_bps: z.number().int().min(0).max(100_000),
      tax_amount_minor: BigIntMinorStringSchema,
      line_cost_minor: BigIntMinorStringSchema.optional(),
    })
  ),
  attribution: DocumentAttributionSchema,
  created_at_utc: IsoUtcTimestampSchema,
});

// --- Cash Receipts (Draft -> Update -> Post) ---

export const CreateCashReceiptDraftPayloadSchema = z
  .strictObject({
    party_id: z.string().uuid(),
    fiscal_period_id: z.string().uuid(),
    site_id: z.string().uuid().optional(),
    receipt_date: IsoDateSchema,
    currency_code: CurrencyCodeSchema,
    exchange_rate: PositiveFxRateStringSchema,
    amount_minor: PositiveBigIntMinorStringSchema,
    cash_account_id: z.string().uuid().nullable().optional(),
    bank_account_id: z.string().uuid().nullable().optional(),
    reference: z.string().trim().max(120).nullable().optional(),
    notes: z.string().max(1000).nullable().optional(),
  })
  .refine(
    (v) =>
      (Boolean(v.cash_account_id) && !v.bank_account_id) ||
      (!v.cash_account_id && Boolean(v.bank_account_id)),
    {
      path: ["cash_account_id"],
      message: "Specify exactly one of cash_account_id or bank_account_id.",
    }
  );

export const UpdateCashReceiptDraftPayloadSchema = z.strictObject({
  party_id: z.string().uuid().optional(),
  fiscal_period_id: z.string().uuid().optional(),
  receipt_date: IsoDateSchema.optional(),
  currency_code: CurrencyCodeSchema.optional(),
  exchange_rate: PositiveFxRateStringSchema.optional(),
  amount_minor: PositiveBigIntMinorStringSchema.optional(),
  cash_account_id: z.string().uuid().nullable().optional(),
  bank_account_id: z.string().uuid().nullable().optional(),
  reference: z.string().trim().max(120).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

export const PostCashReceiptPayloadSchema = z.strictObject({
  confirm_post: z.literal(true).default(true),
});

export const CashReceiptOutputSchema = z.strictObject({
  id: z.string().uuid(),
  draft_id: z.string().uuid().nullable(),
  document_number: z.string().min(3),
  status: z.enum(["draft", "posted", "cancelled"]),
  party_id: z.string().uuid().nullable(),
  fiscal_period_id: z.string().uuid().nullable(),
  receipt_date: IsoDateSchema,
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema,
  amount_minor: PositiveBigIntMinorStringSchema,
  base_amount_minor: BigIntMinorStringSchema.nullable(),
  allocated_minor: BigIntMinorStringSchema,
  unallocated_minor: BigIntMinorStringSchema,
  cash_account_id: z.string().uuid().nullable(),
  bank_account_id: z.string().uuid().nullable(),
  reference: z.string().nullable(),
  notes: z.string().nullable(),
  journal_entry_id: z.string().uuid().nullable(),
  version: z.number().int().min(1),
  attribution: DocumentAttributionSchema,
  created_at_utc: IsoUtcTimestampSchema,
});

// --- Receipt Allocations (Atomic Partial / Multi-Invoice) ---

export const ApplyAllocationsPayloadSchema = z.strictObject({
  cash_receipt_id: z.string().uuid(),
  allocations: z
    .array(
      z.strictObject({
        sales_invoice_id: z.string().uuid(),
        allocated_minor: PositiveBigIntMinorStringSchema,
      })
    )
    .min(1),
});

export const AllocationOutputSchema = z.strictObject({
  id: z.string().uuid(),
  sales_invoice_id: z.string().uuid(),
  sales_invoice_number: z.string().optional(),
  cash_receipt_id: z.string().uuid(),
  cash_receipt_number: z.string().optional(),
  allocated_minor: PositiveBigIntMinorStringSchema,
  base_allocated_minor: BigIntMinorStringSchema,
  created_by_user_id: z.string().uuid(),
  created_at_utc: IsoUtcTimestampSchema,
});
