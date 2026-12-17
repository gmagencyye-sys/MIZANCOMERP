import { z } from "zod";
import { DocumentAttributionSchema, IsoUtcTimestampSchema } from "./attribution.js";

/**
 * MIZAN ERP — Strict Domain Zod Schemas (Input & Output Dual Validation)
 *
 * - All monetary amounts are strictly canonical decimal integer strings (`^-?\d+$`).
 * - All exchange rates are strictly positive NUMERIC(18,6) strings.
 * - All objects use `z.strictObject` (additionalProperties: false).
 * - Client input schemas NEVER accept server-owned attribution fields.
 */

export const BigIntMinorStringSchema = z
  .string()
  .regex(/^-?\d+$/, "Monetary amount must be a signed 64-bit integer string (no floats).");

export const PositiveBigIntMinorStringSchema = z
  .string()
  .regex(/^[1-9]\d*$/, "Amount must be a strictly positive integer minor-unit string.");

export const NonZeroBigIntMinorStringSchema = z
  .string()
  .regex(/^-?[1-9]\d*$/, "Posting amount must be a non-zero integer minor-unit string.");

export const PositiveFxRateStringSchema = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,6})?$/, "Exchange rate must be a positive NUMERIC(18,6) string.")
  .refine((val) => {
    const [w = "0", f = ""] = val.split(".");
    return BigInt(`${w}${f.padEnd(6, "0").slice(0, 6)}`) > 0n;
  }, "Exchange rate must be strictly greater than 0.");

export const IsoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD.");

export const CurrencyCodeSchema = z
  .string()
  .regex(/^[A-Z]{3,10}$/, "Currency code must be uppercase 3..10 ASCII letters.");

// --- Exchange Rates (Owner Decision 1: Append-Only, NO update/delete input schema) ---

export const AppendExchangeRatePayloadSchema = z
  .strictObject({
    from_currency: CurrencyCodeSchema,
    to_currency: CurrencyCodeSchema,
    effective_date: IsoDateSchema,
    rate: PositiveFxRateStringSchema,
    source: z.string().min(1).max(64),
    reason: z.string().max(300).optional(),
  })
  .refine((v) => v.from_currency !== v.to_currency, {
    path: ["to_currency"],
    message: "from_currency and to_currency must differ.",
  });

export const ExchangeRateOutputSchema = z.strictObject({
  id: z.string().uuid(),
  from_currency: CurrencyCodeSchema,
  to_currency: CurrencyCodeSchema,
  effective_date: IsoDateSchema,
  rate: PositiveFxRateStringSchema,
  source: z.string(),
  revision: z.number().int().min(1),
  supersedes_id: z.string().uuid().nullable(),
  attribution: DocumentAttributionSchema,
});

// --- Journal Entries & Reversals (Append-Only Double-Entry) ---

export const JournalEntryLineInputSchema = z.strictObject({
  account_id: z.string().uuid(),
  currency_code: CurrencyCodeSchema,
  amount_minor: NonZeroBigIntMinorStringSchema,
  exchange_rate: PositiveFxRateStringSchema,
  memo: z.string().max(300).optional(),
});

export const PostJournalEntryPayloadSchema = z.strictObject({
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().optional(),
  entry_date: IsoDateSchema,
  description: z.string().min(2).max(500),
  lines: z.array(JournalEntryLineInputSchema).min(2),
});

export const ReverseJournalEntryPayloadSchema = z.strictObject({
  fiscal_period_id: z.string().uuid(),
  reversal_date: IsoDateSchema,
  reason: z.string().min(3).max(500),
});

export const JournalEntryOutputSchema = z.strictObject({
  id: z.string().uuid(),
  document_number: z.string().min(3),
  entry_number: z.number().int().min(1),
  fiscal_period_id: z.string().uuid(),
  entry_date: IsoDateSchema,
  description: z.string(),
  reversal_of_id: z.string().uuid().nullable(),
  replayed: z.boolean(),
  lines: z.array(
    z.strictObject({
      line_no: z.number().int().min(1),
      account_id: z.string().uuid(),
      currency_code: CurrencyCodeSchema,
      amount_minor: NonZeroBigIntMinorStringSchema,
      exchange_rate: PositiveFxRateStringSchema,
      base_amount_minor: NonZeroBigIntMinorStringSchema,
      memo: z.string(),
    })
  ),
  attribution: DocumentAttributionSchema,
});

// --- Sales Invoices (CON-08 Canonical: /sales-invoices + Owner Decision 3 Attribution) ---

export const SalesInvoiceLineInputSchema = z.strictObject({
  item_id: z.string().uuid().optional(),
  warehouse_id: z.string().uuid().optional(),
  description: z.string().min(1).max(300),
  quantity_scaled: PositiveBigIntMinorStringSchema,
  unit_scale: z.number().int().min(0).max(6).default(2),
  unit_price_minor: PositiveBigIntMinorStringSchema,
  unit_cost_minor: BigIntMinorStringSchema.optional(),
  tax_rate_bps: z.number().int().min(0).max(100_000).default(0),
});

export const CreateSalesInvoicePayloadSchema = z.strictObject({
  party_id: z.string().uuid(),
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().optional(),
  issue_date: IsoDateSchema,
  due_date: IsoDateSchema,
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema,
  lines: z.array(SalesInvoiceLineInputSchema).min(1),
  notes: z.string().max(1000).optional(),
});

export const SalesInvoiceOutputSchema = z.strictObject({
  id: z.string().uuid(),
  document_number: z.string().min(3),
  status: z.enum(["draft", "posted"]),
  party_id: z.string().uuid(),
  issue_date: IsoDateSchema,
  due_date: IsoDateSchema,
  currency_code: CurrencyCodeSchema,
  subtotal_minor: BigIntMinorStringSchema,
  tax_total_minor: BigIntMinorStringSchema,
  grand_total_minor: BigIntMinorStringSchema,
  // Sensitive fields — projected (omitted) for roles without cost/margin read permission
  total_cost_minor: BigIntMinorStringSchema.optional(),
  gross_margin_minor: BigIntMinorStringSchema.optional(),
  attribution: DocumentAttributionSchema,
  created_at_utc: IsoUtcTimestampSchema,
});

// --- Server-Only AI Gateway (CON-07: Draft/Read-Only, Auto-Posting Strictly Forbidden) ---

export const AiFinancialAdvisorPayloadSchema = z.strictObject({
  question: z.string().min(3).max(2000),
  period_from: IsoDateSchema.optional(),
  period_to: IsoDateSchema.optional(),
  context_summary: z.string().max(8000).optional(),
});

export const AiInvoiceDraftExtractPayloadSchema = z.strictObject({
  document_text: z.string().min(5).max(16_000),
  currency_hint: CurrencyCodeSchema.optional(),
  // Explicitly disallow any attempt to request automated ledger posting
  auto_post: z.literal(false).optional(),
});

// --- Device Integration & User Media Services (OD-2026-12-13-04) ---

export const AllowedMediaMimeTypeSchema = z.enum(["image/jpeg", "image/png", "image/webp"]);

export const UploadMediaImagePayloadSchema = z.strictObject({
  mime_type: AllowedMediaMimeTypeSchema,
  content_base64: z.string().min(16).max(7_000_000),
  sha256_hex: z
    .string()
    .regex(/^[a-fA-F0-9]{64}$/, "sha256_hex must be a 64-character hex digest.")
    .optional(),
  width_px: z.number().int().min(1).max(8192).optional(),
  height_px: z.number().int().min(1).max(8192).optional(),
});

export const UploadEntityLogoPayloadSchema = z.strictObject({
  target_scope: z.enum(["entity_logo", "legal_entity_logo", "site_logo"]).default("entity_logo"),
  site_id: z.string().uuid().optional(),
  mime_type: AllowedMediaMimeTypeSchema,
  content_base64: z.string().min(16).max(7_000_000),
  sha256_hex: z
    .string()
    .regex(/^[a-fA-F0-9]{64}$/, "sha256_hex must be a 64-character hex digest.")
    .optional(),
  width_px: z.number().int().min(1).max(8192).optional(),
  height_px: z.number().int().min(1).max(8192).optional(),
});

export const MediaAssetOutputSchema = z.strictObject({
  id: z.string().uuid(),
  scope_type: z.enum(["user_avatar", "entity_logo", "legal_entity_logo", "site_logo"]),
  accounting_entity_id: z.string().uuid().nullable(),
  owner_principal_id: z.string().uuid(),
  mime_type: AllowedMediaMimeTypeSchema,
  size_bytes: z.number().int().min(1).max(5_242_880),
  sha256_hex: z.string().regex(/^[a-f0-9]{64}$/),
  width_px: z.number().int().nullable(),
  height_px: z.number().int().nullable(),
  private_download_path: z.string().startsWith("/api/v1/"),
  created_at_utc: IsoUtcTimestampSchema,
});

