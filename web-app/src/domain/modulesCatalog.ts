/**
 * MIZAN ERP — Authoritative V1.0 33-Module Catalog (Parity with backend-core/src/contracts/v1-module-schemas.ts)
 */

export type ModulePriority = "P0" | "P1" | "P2A" | "P2B" | "P2C";

export type WorkspaceSectionId =
  | "overview"
  | "ledger"
  | "commercial"
  | "reconciliation"
  | "inventory"
  | "treasury"
  | "expenses"
  | "assets"
  | "fx"
  | "period_close"
  | "reports"
  | "governance"
  | "operations"
  | "onboarding"
  | "batches"
  | "notifications";

export interface WebV1ModuleDescriptor {
  readonly code: string;
  readonly priority: ModulePriority;
  readonly nameEn: string;
  readonly nameAr: string;
  readonly canonicalPath: string;
  readonly requiredReadPermission: string;
  readonly section: WorkspaceSectionId;
}

export const WEB_V1_0_THIRTY_THREE_MODULES: readonly WebV1ModuleDescriptor[] = Object.freeze([
  // P0 (4)
  { code: "M01", priority: "P0", nameEn: "General Ledger", nameAr: "الأستاذ العام والقيود", canonicalPath: "/journal-entries", requiredReadPermission: "ledger.read", section: "ledger" },
  { code: "M02", priority: "P0", nameEn: "Chart of Accounts & Posting Maps", nameAr: "شجرة الحسابات وخرائط الترحيل", canonicalPath: "/accounts", requiredReadPermission: "account.read", section: "ledger" },
  { code: "M03", priority: "P0", nameEn: "Journals & Fiscal Periods", nameAr: "اليوميات والفترات المالية", canonicalPath: "/fiscal-periods", requiredReadPermission: "fiscal_period.read", section: "ledger" },
  { code: "M55", priority: "P0", nameEn: "Audit & Compliance Log", nameAr: "سجل التدقيق والامتثال", canonicalPath: "/audit-events", requiredReadPermission: "audit_event.read", section: "governance" },
  // P1 (6)
  { code: "M45", priority: "P1", nameEn: "Maker-Checker Approvals", nameAr: "الاعتمادات والموافقات", canonicalPath: "/approvals", requiredReadPermission: "approval.read", section: "operations" },
  { code: "M48", priority: "P1", nameEn: "Roles & 187 Permissions", nameAr: "الأدوار والصلاحيات (187)", canonicalPath: "/rbac/catalog", requiredReadPermission: "role.read", section: "governance" },
  { code: "M52", priority: "P1", nameEn: "Core Financial Reports & Reconciliation", nameAr: "التقارير المالية والمطابقة", canonicalPath: "/reports/trial-balance", requiredReadPermission: "report.financial.read", section: "reconciliation" },
  { code: "M56", priority: "P1", nameEn: "Encrypted Backup & Restore", nameAr: "النسخ الاحتياطي والاستعادة", canonicalPath: "/backup-jobs", requiredReadPermission: "export.backup.export", section: "operations" },
  { code: "M57", priority: "P1", nameEn: "Idempotency & Sync Contracts", nameAr: "عقود منع التكرار والمزامنة", canonicalPath: "/idempotency", requiredReadPermission: "entity.read", section: "operations" },
  { code: "M58", priority: "P1", nameEn: "Safe CSV/PDF Export", nameAr: "التصدير الآمن CSV/PDF", canonicalPath: "/exports", requiredReadPermission: "export.csv", section: "ledger" },
  // P2A (9)
  { code: "M04", priority: "P2A", nameEn: "Customers", nameAr: "العملاء", canonicalPath: "/parties?role=customer", requiredReadPermission: "party_link.read", section: "commercial" },
  { code: "M05", priority: "P2A", nameEn: "Suppliers", nameAr: "الموردون", canonicalPath: "/parties?role=supplier", requiredReadPermission: "party_link.read", section: "commercial" },
  { code: "M06", priority: "P2A", nameEn: "Unified Parties", nameAr: "دليل الأطراف الموحّد", canonicalPath: "/parties", requiredReadPermission: "party_identity.read", section: "commercial" },
  { code: "M18", priority: "P2A", nameEn: "Inventory & Items", nameAr: "المخزون والأصناف", canonicalPath: "/items", requiredReadPermission: "item.read", section: "inventory" },
  { code: "M19", priority: "P2A", nameEn: "Warehouses (CON-05)", nameAr: "المستودعات (حراس CON-05)", canonicalPath: "/warehouses", requiredReadPermission: "warehouse.read", section: "inventory" },
  { code: "M20", priority: "P2A", nameEn: "Stock Transfers", nameAr: "التحويلات المخزنية", canonicalPath: "/stock-transfers", requiredReadPermission: "stock_transfer.read", section: "inventory" },
  { code: "M21", priority: "P2A", nameEn: "Stock Counts & Adjustments", nameAr: "الجرد والتسويات المخزنية", canonicalPath: "/stock-counts", requiredReadPermission: "stock_count.read", section: "inventory" },
  { code: "M22", priority: "P2A", nameEn: "Units of Measure", nameAr: "وحدات القياس", canonicalPath: "/units-of-measure", requiredReadPermission: "uom.read", section: "inventory" },
  { code: "M23", priority: "P2A", nameEn: "Inventory Valuation (FIFO)", nameAr: "تقييم المخزون FIFO", canonicalPath: "/fifo-layers", requiredReadPermission: "fifo_layer.read", section: "inventory" },
  // P2B (11)
  { code: "M10", priority: "P2B", nameEn: "Sales Invoices", nameAr: "فواتير المبيعات", canonicalPath: "/sales-invoices", requiredReadPermission: "sales_invoice.read", section: "commercial" },
  { code: "M11", priority: "P2B", nameEn: "Sales Delivery", nameAr: "تسليم المبيعات", canonicalPath: "/stock-movements", requiredReadPermission: "stock_movement.read", section: "inventory" },
  { code: "M12", priority: "P2B", nameEn: "Sales Returns", nameAr: "مرتجعات المبيعات", canonicalPath: "/sales-returns", requiredReadPermission: "sales_return.read", section: "commercial" },
  { code: "M15", priority: "P2B", nameEn: "Goods Receiving", nameAr: "استلام المشتريات", canonicalPath: "/goods-receipts", requiredReadPermission: "stock_movement.read", section: "inventory" },
  { code: "M16", priority: "P2B", nameEn: "Supplier Invoices", nameAr: "فواتير المشتريات", canonicalPath: "/supplier-invoices", requiredReadPermission: "supplier_invoice.read", section: "commercial" },
  { code: "M17", priority: "P2B", nameEn: "Purchase Returns & Debit Notes", nameAr: "مرتجعات المشتريات وإشعارات المدين", canonicalPath: "/debit-notes", requiredReadPermission: "purchase_return.read", section: "commercial" },
  { code: "M25", priority: "P2B", nameEn: "Cash Management", nameAr: "إدارة النقدية", canonicalPath: "/cash-accounts", requiredReadPermission: "cash_account.read", section: "operations" },
  { code: "M26", priority: "P2B", nameEn: "Treasury Transfers", nameAr: "تحويلات الخزينة", canonicalPath: "/treasury-transfers", requiredReadPermission: "treasury_transfer.read", section: "operations" },
  { code: "M27", priority: "P2B", nameEn: "Bank Accounts", nameAr: "الحسابات البنكية", canonicalPath: "/bank-accounts", requiredReadPermission: "bank_account.read", section: "operations" },
  { code: "M28", priority: "P2B", nameEn: "Cash Receipts & Payments", nameAr: "سندات القبض والصرف", canonicalPath: "/cash-receipts", requiredReadPermission: "cash_receipt.read", section: "operations" },
  { code: "M29", priority: "P2B", nameEn: "Bank Reconciliation & AR/AP Control", nameAr: "التسوية البنكية ومطابقة الذمم", canonicalPath: "/reconciliation/subledger-to-gl", requiredReadPermission: "bank_reconciliation.read", section: "reconciliation" },
  // P2C (3)
  { code: "M32", priority: "P2C", nameEn: "Fixed Assets", nameAr: "الأصول الثابتة", canonicalPath: "/fixed-assets", requiredReadPermission: "fixed_asset.read", section: "operations" },
  { code: "M33", priority: "P2C", nameEn: "Depreciation Runs", nameAr: "الإهلاك الدوري", canonicalPath: "/depreciation-runs", requiredReadPermission: "depreciation.read", section: "operations" },
  { code: "M34", priority: "P2C", nameEn: "Operational Expenses", nameAr: "المصروفات التشغيلية", canonicalPath: "/expenses", requiredReadPermission: "expense_claim.read", section: "operations" },
]);

/**
 * UI Presentation Filter ONLY.
 * Authoritative RBAC & Tenant Isolation are enforced strictly inside PostgreSQL + backend-core.
 */
export function filterModulesByPermissions(
  modules: readonly WebV1ModuleDescriptor[],
  grantedPermissions: ReadonlySet<string> | null
): readonly WebV1ModuleDescriptor[] {
  if (!grantedPermissions) {
    return modules;
  }
  return modules.filter((m) => grantedPermissions.has(m.requiredReadPermission));
}
