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
 * MIZAN ERP — Phase 2-D V1.0 Module Contracts (33 Modules, Pure Financial Debit Note,
 * Fail-Closed Subledger-to-GL Reconciliation & Operational Read/Write Contracts)
 */

// --- Pure Financial Debit Note (NO item_id allowed — reduces AP strictly) ---

export const CreateDebitNotePayloadSchema = z.strictObject({
  party_link_id: z.string().uuid(),
  supplier_invoice_id: z.string().uuid().optional(),
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().optional(),
  issue_date: IsoDateSchema,
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema,
  amount_minor: PositiveBigIntMinorStringSchema,
  ap_account_id: z.string().uuid(),
  offset_account_id: z.string().uuid(),
  reason: z.string().min(3).max(500),
});

export type CreateDebitNotePayload = z.infer<typeof CreateDebitNotePayloadSchema>;

export const DebitNoteOutputSchema = z.strictObject({
  id: z.string().uuid(),
  document_number: z.string().min(3),
  party_link_id: z.string().uuid(),
  supplier_invoice_id: z.string().uuid().nullable(),
  fiscal_period_id: z.string().uuid(),
  issue_date: IsoDateSchema,
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema,
  amount_minor: PositiveBigIntMinorStringSchema,
  base_amount_minor: PositiveBigIntMinorStringSchema,
  status: z.enum(["draft", "posted", "reversed"]),
  reason: z.string(),
  journal_entry_id: z.string().uuid(),
  replayed: z.boolean(),
  attribution: DocumentAttributionSchema,
});

// --- Supplier Invoice (M16) ---

export const SupplierInvoiceLineInputSchema = z.strictObject({
  item_id: z.string().uuid().optional(),
  warehouse_id: z.string().uuid().optional(),
  description: z.string().min(1).max(300),
  quantity_scaled: PositiveBigIntMinorStringSchema,
  unit_scale: z.number().int().min(0).max(6).default(2),
  unit_cost_minor: PositiveBigIntMinorStringSchema,
  tax_rate_bps: z.number().int().min(0).max(100_000).default(0),
});

export const CreateSupplierInvoicePayloadSchema = z.strictObject({
  party_link_id: z.string().uuid(),
  fiscal_period_id: z.string().uuid(),
  site_id: z.string().uuid().optional(),
  supplier_reference: z.string().max(120).optional(),
  issue_date: IsoDateSchema,
  due_date: IsoDateSchema,
  currency_code: CurrencyCodeSchema,
  exchange_rate: PositiveFxRateStringSchema,
  ap_account_id: z.string().uuid().optional(),
  expense_or_inventory_account_id: z.string().uuid().optional(),
  post_immediately: z.boolean().default(false),
  lines: z.array(SupplierInvoiceLineInputSchema).min(1),
});

export type CreateSupplierInvoicePayload = z.infer<typeof CreateSupplierInvoicePayloadSchema>;

// --- Fail-Closed Subledger-to-GL Reconciliation ---

export const SubledgerReconciliationRowSchema = z.strictObject({
  subledger_code: z.enum(["AR", "AP", "INVENTORY", "CASH"]),
  control_account_mapped: z.boolean(),
  subledger_minor: BigIntMinorStringSchema,
  gl_minor: BigIntMinorStringSchema,
  variance_minor: BigIntMinorStringSchema,
  reconciled: z.boolean(),
  fail_closed_reason: z.string().nullable(),
});

export const SubledgerReconciliationReportSchema = z.strictObject({
  accounting_entity_id: z.string().uuid(),
  generated_at_utc: IsoUtcTimestampSchema,
  overall_status: z.enum(["RECONCILED", "UNRECONCILED_FAIL_CLOSED"]),
  rows: z.array(SubledgerReconciliationRowSchema).length(4),
});

export type SubledgerReconciliationReport = z.infer<typeof SubledgerReconciliationReportSchema>;

// --- V1.0 33-Module Authoritative Manifest ---

export interface V1ModuleDescriptor {
  readonly code: string;
  readonly priority: "P0" | "P1" | "P2A" | "P2B" | "P2C";
  readonly nameEn: string;
  readonly nameAr: string;
  readonly canonicalPath: string;
  readonly requiredReadPermission: string;
}

export const V1_0_THIRTY_THREE_MODULES: readonly V1ModuleDescriptor[] = Object.freeze([
  // P0 (4)
  { code: "M01", priority: "P0", nameEn: "General Ledger", nameAr: "الأستاذ العام والقيود", canonicalPath: "/journal-entries", requiredReadPermission: "ledger.read" },
  { code: "M02", priority: "P0", nameEn: "Chart of Accounts & Posting Maps", nameAr: "شجرة الحسابات وخرائط الترحيل", canonicalPath: "/accounts", requiredReadPermission: "account.read" },
  { code: "M03", priority: "P0", nameEn: "Journals & Fiscal Periods", nameAr: "اليوميات والفترات المالية", canonicalPath: "/fiscal-periods", requiredReadPermission: "fiscal_period.read" },
  { code: "M55", priority: "P0", nameEn: "Audit & Compliance Log", nameAr: "سجل التدقيق والامتثال", canonicalPath: "/audit-events", requiredReadPermission: "audit_event.read" },
  // P1 (6)
  { code: "M45", priority: "P1", nameEn: "Maker-Checker Approvals", nameAr: "الاعتمادات والموافقات", canonicalPath: "/approvals", requiredReadPermission: "approval.read" },
  { code: "M48", priority: "P1", nameEn: "Roles & 187 Permissions", nameAr: "الأدوار والصلاحيات (187)", canonicalPath: "/rbac/catalog", requiredReadPermission: "role.read" },
  { code: "M52", priority: "P1", nameEn: "Core Financial Reports & Reconciliation", nameAr: "التقارير المالية والمطابقة", canonicalPath: "/reports/trial-balance", requiredReadPermission: "report.financial.read" },
  { code: "M56", priority: "P1", nameEn: "Encrypted Backup & Restore", nameAr: "النسخ الاحتياطي والاستعادة", canonicalPath: "/backup-jobs", requiredReadPermission: "export.backup.export" },
  { code: "M57", priority: "P1", nameEn: "Idempotency & Sync Contracts", nameAr: "عقود منع التكرار والمزامنة", canonicalPath: "/idempotency", requiredReadPermission: "entity.read" },
  { code: "M58", priority: "P1", nameEn: "Safe CSV/PDF Export", nameAr: "التصدير الآمن CSV/PDF", canonicalPath: "/exports", requiredReadPermission: "export.csv" },
  // P2A (9)
  { code: "M04", priority: "P2A", nameEn: "Customers", nameAr: "العملاء", canonicalPath: "/parties?role=customer", requiredReadPermission: "party_link.read" },
  { code: "M05", priority: "P2A", nameEn: "Suppliers", nameAr: "الموردون", canonicalPath: "/parties?role=supplier", requiredReadPermission: "party_link.read" },
  { code: "M06", priority: "P2A", nameEn: "Unified Parties", nameAr: "دليل الأطراف الموحّد", canonicalPath: "/parties", requiredReadPermission: "party_identity.read" },
  { code: "M18", priority: "P2A", nameEn: "Inventory & Items", nameAr: "المخزون والأصناف", canonicalPath: "/items", requiredReadPermission: "item.read" },
  { code: "M19", priority: "P2A", nameEn: "Warehouses (CON-05)", nameAr: "المستودعات (حراس CON-05)", canonicalPath: "/warehouses", requiredReadPermission: "warehouse.read" },
  { code: "M20", priority: "P2A", nameEn: "Stock Transfers", nameAr: "التحويلات المخزنية", canonicalPath: "/stock-transfers", requiredReadPermission: "stock_transfer.read" },
  { code: "M21", priority: "P2A", nameEn: "Stock Counts & Adjustments", nameAr: "الجرد والتسويات المخزنية", canonicalPath: "/stock-counts", requiredReadPermission: "stock_count.read" },
  { code: "M22", priority: "P2A", nameEn: "Units of Measure", nameAr: "وحدات القياس", canonicalPath: "/units-of-measure", requiredReadPermission: "uom.read" },
  { code: "M23", priority: "P2A", nameEn: "Inventory Valuation (FIFO)", nameAr: "تقييم المخزون FIFO", canonicalPath: "/fifo-layers", requiredReadPermission: "fifo_layer.read" },
  // P2B (11)
  { code: "M10", priority: "P2B", nameEn: "Sales Invoices", nameAr: "فواتير المبيعات", canonicalPath: "/sales-invoices", requiredReadPermission: "sales_invoice.read" },
  { code: "M11", priority: "P2B", nameEn: "Sales Delivery", nameAr: "تسليم المبيعات", canonicalPath: "/stock-movements", requiredReadPermission: "stock_movement.read" },
  { code: "M12", priority: "P2B", nameEn: "Sales Returns", nameAr: "مرتجعات المبيعات", canonicalPath: "/sales-returns", requiredReadPermission: "sales_return.read" },
  { code: "M15", priority: "P2B", nameEn: "Goods Receiving", nameAr: "استلام المشتريات", canonicalPath: "/goods-receipts", requiredReadPermission: "stock_movement.read" },
  { code: "M16", priority: "P2B", nameEn: "Supplier Invoices", nameAr: "فواتير المشتريات", canonicalPath: "/supplier-invoices", requiredReadPermission: "supplier_invoice.read" },
  { code: "M17", priority: "P2B", nameEn: "Purchase Returns & Debit Notes", nameAr: "مرتجعات المشتريات وإشعارات المدين", canonicalPath: "/debit-notes", requiredReadPermission: "purchase_return.read" },
  { code: "M25", priority: "P2B", nameEn: "Cash Management", nameAr: "إدارة النقدية", canonicalPath: "/cash-accounts", requiredReadPermission: "cash_account.read" },
  { code: "M26", priority: "P2B", nameEn: "Treasury Transfers", nameAr: "تحويلات الخزينة", canonicalPath: "/treasury-transfers", requiredReadPermission: "treasury_transfer.read" },
  { code: "M27", priority: "P2B", nameEn: "Bank Accounts", nameAr: "الحسابات البنكية", canonicalPath: "/bank-accounts", requiredReadPermission: "bank_account.read" },
  { code: "M28", priority: "P2B", nameEn: "Cash Receipts & Payments", nameAr: "سندات القبض والصرف", canonicalPath: "/cash-receipts", requiredReadPermission: "cash_receipt.read" },
  { code: "M29", priority: "P2B", nameEn: "Bank Reconciliation & AR/AP Control", nameAr: "التسوية البنكية ومطابقة الذمم", canonicalPath: "/reconciliation/subledger-to-gl", requiredReadPermission: "bank_reconciliation.read" },
  // P2C (3)
  { code: "M32", priority: "P2C", nameEn: "Fixed Assets", nameAr: "الأصول الثابتة", canonicalPath: "/fixed-assets", requiredReadPermission: "fixed_asset.read" },
  { code: "M33", priority: "P2C", nameEn: "Depreciation Runs", nameAr: "الإهلاك الدوري", canonicalPath: "/depreciation-runs", requiredReadPermission: "depreciation.read" },
  { code: "M34", priority: "P2C", nameEn: "Operational Expenses", nameAr: "المصروفات التشغيلية", canonicalPath: "/expenses", requiredReadPermission: "expense_claim.read" },
]);
