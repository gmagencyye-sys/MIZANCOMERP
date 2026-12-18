import { z } from "zod";
import { IsoDateSchema } from "./domain-schemas.js";

/**
 * MIZAN ERP — Wave 2B-1.1 Zod Schemas
 *
 * Covers:
 *  - Multi-Barcode & Packaging Unit Conversions (M18/M22)
 *  - Batch / Lot Tracking, Provenance, Expiry Policies & FEFO Allocation Preview (M18/M23)
 *  - M51 Notification Preferences & Notification Feed (12 canonical categories, 4 channels)
 *
 * Strict Objects (z.strictObject -> additionalProperties: false).
 * Zero Floating-Point SQL / Wire Values.
 */

export const CANONICAL_NOTIFICATION_CATEGORIES = [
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

export const NotificationCategorySchema = z.enum(CANONICAL_NOTIFICATION_CATEGORIES);
export type NotificationCategory = z.infer<typeof NotificationCategorySchema>;

export const CANONICAL_NOTIFICATION_CHANNELS = ["in_app", "email", "sms", "browser_push"] as const;
export const NotificationChannelSchema = z.enum(CANONICAL_NOTIFICATION_CHANNELS);
export type NotificationChannel = z.infer<typeof NotificationChannelSchema>;

export const NotificationSeveritySchema = z.enum(["INFO", "WARNING", "CRITICAL"]);
export type NotificationSeverity = z.infer<typeof NotificationSeveritySchema>;

export const NotificationStatusSchema = z.enum(["unread", "read", "dismissed"]);
export type NotificationStatus = z.infer<typeof NotificationStatusSchema>;

export const BatchStatusSchema = z.enum(["ACTIVE", "EXPIRED", "DEPLETED", "QUARANTINED"]);
export type BatchStatus = z.infer<typeof BatchStatusSchema>;

export const ExpiryPolicySchema = z.enum(["ALLOW", "WARN", "BLOCK"]);
export type ExpiryPolicy = z.infer<typeof ExpiryPolicySchema>;

// --- Barcodes ---

export const CreateItemBarcodePayloadSchema = z.strictObject({
  barcode: z.string().trim().min(1).max(64),
  barcode_format: z.string().trim().min(1).max(32).default("EAN13"),
  is_primary: z.boolean().default(false),
  package_name: z.string().trim().min(1).max(120).optional().nullable(),
  uom_id: z.string().uuid().optional().nullable(),
  conversion_numerator: z
    .union([z.string().regex(/^[1-9][0-9]{0,18}$/), z.number().int().positive().transform(String)])
    .default("1"),
  conversion_denominator: z
    .union([z.string().regex(/^[1-9][0-9]{0,18}$/), z.number().int().positive().transform(String)])
    .default("1"),
  unit_price_minor: z
    .string()
    .regex(/^[0-9]{1,18}$/)
    .optional()
    .nullable(),
  unit_cost_minor: z
    .string()
    .regex(/^[0-9]{1,18}$/)
    .optional()
    .nullable(),
  is_active: z.boolean().default(true),
});
export type CreateItemBarcodePayload = z.infer<typeof CreateItemBarcodePayloadSchema>;

export const ItemBarcodeOutputSchema = z.strictObject({
  id: z.string().uuid(),
  accounting_entity_id: z.string().uuid(),
  item_id: z.string().uuid(),
  barcode: z.string(),
  barcode_format: z.string(),
  is_primary: z.boolean(),
  package_name: z.string().nullable(),
  uom_id: z.string().uuid().nullable(),
  conversion_numerator: z.string(),
  conversion_denominator: z.string(),
  unit_price_minor: z.string().nullable(),
  unit_cost_minor: z.string().nullable().optional(),
  is_active: z.boolean(),
  created_at_utc: z.string(),
});
export type ItemBarcodeOutput = z.infer<typeof ItemBarcodeOutputSchema>;

export const BarcodeLookupOutputSchema = z.strictObject({
  barcode: ItemBarcodeOutputSchema,
  item: z.strictObject({
    id: z.string().uuid(),
    accounting_entity_id: z.string().uuid(),
    sku: z.string(),
    name: z.string(),
    uom_id: z.string().uuid(),
    valuation_method: z.string(),
    track_batches: z.boolean(),
    track_expiry: z.boolean(),
    expiry_policy: ExpiryPolicySchema,
    min_stock_scaled: z.string(),
    is_active: z.boolean(),
  }),
});
export type BarcodeLookupOutput = z.infer<typeof BarcodeLookupOutputSchema>;

// --- Batches ---

export const CreateBatchPayloadSchema = z
  .strictObject({
    item_id: z.string().uuid(),
    warehouse_id: z.string().uuid(),
    lot_number: z.string().trim().min(1).max(128),
    status: BatchStatusSchema.default("ACTIVE"),
    quantity_on_hand_scaled: z.string().regex(/^[0-9]{1,18}$/),
    reserved_quantity_scaled: z
      .string()
      .regex(/^[0-9]{1,18}$/)
      .default("0"),
    unit_scale: z.number().int().min(0).max(6).default(2),
    production_date: IsoDateSchema.optional().nullable(),
    received_date: IsoDateSchema,
    expiry_date: IsoDateSchema.optional().nullable(),
    supplier_party_id: z.string().uuid().optional().nullable(),
    source_document_type: z.string().trim().min(1).max(64).optional().nullable(),
    source_document_id: z.string().uuid().optional().nullable(),
  })
  .refine(
    (v) => !v.production_date || !v.expiry_date || v.expiry_date >= v.production_date,
    {
      message: "expiry_date must be greater than or equal to production_date.",
      path: ["expiry_date"],
    }
  );
export type CreateBatchPayload = z.infer<typeof CreateBatchPayloadSchema>;

export const UpdateBatchPayloadSchema = z
  .strictObject({
    status: BatchStatusSchema.optional(),
    production_date: IsoDateSchema.optional().nullable(),
    expiry_date: IsoDateSchema.optional().nullable(),
    quantity_on_hand_scaled: z.string().regex(/^[0-9]{1,18}$/).optional(),
    reserved_quantity_scaled: z.string().regex(/^[0-9]{1,18}$/).optional(),
    supplier_party_id: z.string().uuid().optional().nullable(),
    source_document_type: z.string().trim().min(1).max(64).optional().nullable(),
    source_document_id: z.string().uuid().optional().nullable(),
  })
  .refine(
    (v) =>
      v.status !== undefined ||
      v.production_date !== undefined ||
      v.expiry_date !== undefined ||
      v.quantity_on_hand_scaled !== undefined ||
      v.reserved_quantity_scaled !== undefined ||
      v.supplier_party_id !== undefined ||
      v.source_document_type !== undefined ||
      v.source_document_id !== undefined,
    { message: "At least one batch field must be provided for update." }
  )
  .refine(
    (v) => !v.production_date || !v.expiry_date || v.expiry_date >= v.production_date,
    {
      message: "expiry_date must be greater than or equal to production_date.",
      path: ["expiry_date"],
    }
  );
export type UpdateBatchPayload = z.infer<typeof UpdateBatchPayloadSchema>;

export const ItemBatchOutputSchema = z.strictObject({
  id: z.string().uuid(),
  accounting_entity_id: z.string().uuid(),
  item_id: z.string().uuid(),
  warehouse_id: z.string().uuid(),
  lot_number: z.string(),
  status: BatchStatusSchema,
  quantity_on_hand_scaled: z.string(),
  reserved_quantity_scaled: z.string(),
  unit_scale: z.number().int(),
  production_date: z.string().nullable(),
  received_date: z.string(),
  expiry_date: z.string().nullable(),
  supplier_party_id: z.string().uuid().nullable(),
  source_document_type: z.string().nullable(),
  source_document_id: z.string().uuid().nullable(),
  created_at_utc: z.string(),
  updated_at_utc: z.string(),
});
export type ItemBatchOutput = z.infer<typeof ItemBatchOutputSchema>;

export const FefoAllocatePreviewPayloadSchema = z.strictObject({
  item_id: z.string().uuid(),
  warehouse_id: z.string().uuid().optional(),
  requested_quantity_scaled: z.string().regex(/^[1-9][0-9]{0,18}$/),
  as_of_date: IsoDateSchema.optional(),
});
export type FefoAllocatePreviewPayload = z.infer<typeof FefoAllocatePreviewPayloadSchema>;

export const FefoAllocationLineSchema = z.strictObject({
  batch_id: z.string().uuid(),
  lot_number: z.string(),
  warehouse_id: z.string().uuid(),
  expiry_date: z.string().nullable(),
  status: BatchStatusSchema,
  available_quantity_scaled: z.string(),
  allocated_quantity_scaled: z.string(),
  is_expired: z.boolean(),
  is_expiring_soon: z.boolean().default(false),
  warning: z.string().nullable(),
});
export type FefoAllocationLine = z.infer<typeof FefoAllocationLineSchema>;

export const FefoAllocatePreviewOutputSchema = z.strictObject({
  item_id: z.string().uuid(),
  requested_quantity_scaled: z.string(),
  allocated_quantity_scaled: z.string(),
  remaining_unallocated_scaled: z.string(),
  allocations: z.array(FefoAllocationLineSchema),
  expiry_policy: ExpiryPolicySchema,
  has_expired_batches: z.boolean(),
  has_near_expiry_batches: z.boolean().default(false),
  blocked: z.boolean(),
  message: z.string(),
});
export type FefoAllocatePreviewOutput = z.infer<typeof FefoAllocatePreviewOutputSchema>;

// --- Notifications ---

const HHMM_REGEX = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export const NotificationPreferencesPayloadSchema = z
  .strictObject({
    accounting_entity_id: z.string().uuid().optional().nullable(),
    global_enabled: z.boolean().optional(),
    expiry_alerts_enabled: z.boolean().optional(),
    expiry_lead_days: z.number().int().min(1).max(3650).optional(),
    lead_days: z.array(z.number().int().min(1).max(3650)).optional(),
    reminder_time_local: z.string().regex(HHMM_REGEX, "Must be HH:MM 24h format").optional(),
    timezone: z.string().trim().min(2).max(64).optional(),
    quiet_hours_start: z.string().regex(HHMM_REGEX, "Must be HH:MM 24h format").optional().nullable(),
    quiet_hours_end: z.string().regex(HHMM_REGEX, "Must be HH:MM 24h format").optional().nullable(),
    categories: z.partialRecord(NotificationCategorySchema, z.boolean()).optional(),
    channels: z.partialRecord(NotificationChannelSchema, z.boolean()).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.categories?.SECURITY_ALERT === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["categories", "SECURITY_ALERT"],
        message: "SECURITY_ALERT notifications cannot be disabled.",
      });
    }
    if (v.channels?.in_app === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["channels", "in_app"],
        message: "in_app delivery channel cannot be disabled.",
      });
    }
  });
export type NotificationPreferencesPayload = z.infer<typeof NotificationPreferencesPayloadSchema>;

export const NotificationPreferencesOutputSchema = z.strictObject({
  principal_id: z.string().uuid(),
  accounting_entity_id: z.string().uuid().nullable(),
  global_enabled: z.boolean(),
  expiry_alerts_enabled: z.boolean(),
  expiry_lead_days: z.number().int(),
  lead_days: z.array(z.number().int()),
  reminder_time_local: z.string(),
  timezone: z.string(),
  quiet_hours_start: z.string().nullable(),
  quiet_hours_end: z.string().nullable(),
  categories: z.record(z.string(), z.boolean()),
  channels: z.record(z.string(), z.boolean()),
  updated_at_utc: z.string(),
});
export type NotificationPreferencesOutput = z.infer<typeof NotificationPreferencesOutputSchema>;

export const NotificationOutputSchema = z.strictObject({
  id: z.string().uuid(),
  principal_id: z.string().uuid(),
  accounting_entity_id: z.string().uuid().nullable(),
  category: NotificationCategorySchema,
  severity: NotificationSeveritySchema,
  title: z.string(),
  body: z.string(),
  dedupe_key: z.string(),
  status: NotificationStatusSchema,
  read_at_utc: z.string().nullable(),
  dismissed_at_utc: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  created_at_utc: z.string(),
});
export type NotificationOutput = z.infer<typeof NotificationOutputSchema>;

export const EvaluateAlertsPayloadSchema = z.strictObject({
  as_of_date: IsoDateSchema.optional(),
  channel_dispatch: z.enum(["in_app_only", "all_configured"]).default("in_app_only"),
});
export type EvaluateAlertsPayload = z.infer<typeof EvaluateAlertsPayloadSchema>;

export const EvaluateAlertsOutputSchema = z.strictObject({
  accounting_entity_id: z.string().uuid(),
  evaluated_at_utc: z.string(),
  alerts_generated_count: z.number().int().min(0),
  alerts: z.array(NotificationOutputSchema),
  channel_results: z.record(
    z.string(),
    z.strictObject({
      attempted: z.boolean(),
      status: z.enum(["DELIVERED", "PROVIDER_NOT_CONFIGURED", "DISABLED"]),
      reason: z.string().optional(),
    })
  ),
});
export type EvaluateAlertsOutput = z.infer<typeof EvaluateAlertsOutputSchema>;
