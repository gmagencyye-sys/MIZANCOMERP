import { z } from "zod";
import { V1_0_THIRTY_THREE_MODULES, type V1ModuleDescriptor } from "./v1-module-schemas.js";
import { CurrencyCodeSchema, IsoDateSchema, PositiveBigIntMinorStringSchema } from "./domain-schemas.js";

/**
 * MIZAN ERP — Phase 2-I & 2-J Enterprise Module Registry (V1.1 -> V1.2 -> V2.0)
 * Completes the authoritative 60-module catalog (M01..M60 = 33 V1.0 + 27 Enterprise).
 */

export type ReleaseWave = "V1.0" | "V1.1" | "V1.2" | "V2.0";

export interface EnterpriseModuleDescriptor {
  readonly code: string;
  readonly releaseWave: ReleaseWave;
  readonly priority: string;
  readonly nameEn: string;
  readonly nameAr: string;
  readonly canonicalPath: string;
  readonly requiredReadPermission: string;
}

export const V1_1_TO_V2_0_TWENTY_SEVEN_MODULES: readonly EnterpriseModuleDescriptor[] = Object.freeze([
  // --- V1.1 (8 Modules) ---
  { code: "M07", releaseWave: "V1.1", priority: "V1.1", nameEn: "Quotations & Price Lists", nameAr: "عروض الأسعار وقوائم التسعير", canonicalPath: "/quotations", requiredReadPermission: "sales_invoice.read" },
  { code: "M08", releaseWave: "V1.1", priority: "V1.1", nameEn: "Sales Orders", nameAr: "أوامر البيع", canonicalPath: "/sales-orders", requiredReadPermission: "sales_invoice.read" },
  { code: "M09", releaseWave: "V1.1", priority: "V1.1", nameEn: "POS Sessions & Retail Checkout", nameAr: "نقاط البيع وجلسات الصندوق", canonicalPath: "/pos/sessions", requiredReadPermission: "sales_invoice.read" },
  { code: "M13", releaseWave: "V1.1", priority: "V1.1", nameEn: "Recurring Billing & Installments", nameAr: "الفوترة الدورية والأقساط", canonicalPath: "/recurring-templates", requiredReadPermission: "sales_invoice.read" },
  { code: "M14", releaseWave: "V1.1", priority: "V1.1", nameEn: "Purchase Orders", nameAr: "أوامر الشراء", canonicalPath: "/purchase-orders", requiredReadPermission: "supplier_invoice.read" },
  { code: "M24", releaseWave: "V1.1", priority: "V1.1", nameEn: "Barcodes & Multi-Tier Pricing", nameAr: "الباركود وشرائح التسعير", canonicalPath: "/items/barcodes", requiredReadPermission: "item.read" },
  { code: "M49", releaseWave: "V1.1", priority: "V1.1", nameEn: "Document Attachments & Private Media", nameAr: "المرفقات ومخزن الوسائط الخاص", canonicalPath: "/attachments", requiredReadPermission: "attachment.read" },
  { code: "M50", releaseWave: "V1.1", priority: "V1.1", nameEn: "Multi-Step Approval Workflows", nameAr: "سلاسل الاعتماد متعددة المراحل", canonicalPath: "/approval-workflows", requiredReadPermission: "approval.read" },

  // --- V1.2 (9 Modules) ---
  { code: "M30", releaseWave: "V1.2", priority: "V1.2", nameEn: "AR/AP Allocations & Aging", nameAr: "تخصيص الدفعات وأعمار الذمم", canonicalPath: "/allocations", requiredReadPermission: "allocation.read" },
  { code: "M31", releaseWave: "V1.2", priority: "V1.2", nameEn: "Multi-Currency FX Revaluation", nameAr: "إعادة تقييم فروقات العملات", canonicalPath: "/fx-revaluation", requiredReadPermission: "exchange_rate.read" },
  { code: "M35", releaseWave: "V1.2", priority: "V1.2", nameEn: "Cost Centers & Dimensions", nameAr: "مراكز التكلفة والأبعاد التحليلية", canonicalPath: "/cost-centers", requiredReadPermission: "account.read" },
  { code: "M36", releaseWave: "V1.2", priority: "V1.2", nameEn: "Budgets & Variance Control", nameAr: "الموازنات التقديرية والانحرافات", canonicalPath: "/budgets", requiredReadPermission: "report.financial.read" },
  { code: "M37", releaseWave: "V1.2", priority: "V1.2", nameEn: "Employees & HR Directory", nameAr: "الموظفون وشؤون العاملين", canonicalPath: "/employees", requiredReadPermission: "entity.members.read" },
  { code: "M38", releaseWave: "V1.2", priority: "V1.2", nameEn: "Payroll Runs & Disbursement", nameAr: "مسيرات الرواتب والأجور", canonicalPath: "/payroll-runs", requiredReadPermission: "expense_claim.read" },
  { code: "M39", releaseWave: "V1.2", priority: "V1.2", nameEn: "Asset & Property Rental Leases", nameAr: "إدارة الإيجارات وعقود الأصول", canonicalPath: "/rentals/contracts", requiredReadPermission: "fixed_asset.read" },
  { code: "M47", releaseWave: "V1.2", priority: "V1.2", nameEn: "Multi-Branch & Site Operations", nameAr: "إدارة الفروع والمواقع", canonicalPath: "/sites", requiredReadPermission: "site.read" },
  { code: "M59", releaseWave: "V1.2", priority: "V1.2", nameEn: "Entity Quotas & Metering (CON-12)", nameAr: "حصص المنشأة والقياس (CON-12)", canonicalPath: "/quotas/status", requiredReadPermission: "entity.settings.manage" },

  // --- V2.0 (10 Modules) ---
  { code: "M40", releaseWave: "V2.0", priority: "V2.0", nameEn: "Projects & Time Tracking", nameAr: "المشاريع وسجل ساعات العمل", canonicalPath: "/projects", requiredReadPermission: "entity.read" },
  { code: "M41", releaseWave: "V2.0", priority: "V2.0", nameEn: "Work Orders & Maintenance", nameAr: "أوامر العمل والصيانة", canonicalPath: "/work-orders", requiredReadPermission: "entity.read" },
  { code: "M42", releaseWave: "V2.0", priority: "V2.0", nameEn: "Bill of Materials (BOM)", nameAr: "قوائم مكونات التصنيع (BOM)", canonicalPath: "/boms", requiredReadPermission: "item.read" },
  { code: "M43", releaseWave: "V2.0", priority: "V2.0", nameEn: "Production & Manufacturing Orders", nameAr: "أوامر الإنتاج والتصنيع", canonicalPath: "/production-orders", requiredReadPermission: "item.read" },
  { code: "M44", releaseWave: "V2.0", priority: "V2.0", nameEn: "Resource Bookings & Scheduling", nameAr: "حجوزات الموارد والجدولة", canonicalPath: "/bookings", requiredReadPermission: "entity.read" },
  { code: "M46", releaseWave: "V2.0", priority: "V2.0", nameEn: "CRM Leads & Opportunities", nameAr: "علاقات العملاء والفرص البيعية", canonicalPath: "/crm/leads", requiredReadPermission: "party_identity.read" },
  { code: "M51", releaseWave: "V2.0", priority: "V2.0", nameEn: "Notifications & Escalations", nameAr: "التنبيهات والتصعيد الإداري", canonicalPath: "/notifications", requiredReadPermission: "entity.read" },
  { code: "M53", releaseWave: "V2.0", priority: "V2.0", nameEn: "Custom Financial Report Builder", nameAr: "منشئ التقارير المالية المخصصة", canonicalPath: "/custom-reports", requiredReadPermission: "report.financial.read" },
  { code: "M54", releaseWave: "V2.0", priority: "V2.0", nameEn: "Regional E-Invoicing Plugins (Opt-In)", nameAr: "إضافات الفوترة الإلكترونية الإقليمية", canonicalPath: "/tax-plugins", requiredReadPermission: "tax_policy.read" },
  { code: "M60", releaseWave: "V2.0", priority: "V2.0", nameEn: "Server-Only AI Advisory Gateway (CON-07)", nameAr: "بوابة الذكاء الاصطناعي عبر الخادم", canonicalPath: "/ai/financial-advisor", requiredReadPermission: "ai.advisor.read" },
]);

export const FULL_60_MODULE_CATALOG: readonly EnterpriseModuleDescriptor[] = Object.freeze([
  ...V1_0_THIRTY_THREE_MODULES.map((m: V1ModuleDescriptor): EnterpriseModuleDescriptor => ({
    code: m.code,
    releaseWave: "V1.0",
    priority: m.priority,
    nameEn: m.nameEn,
    nameAr: m.nameAr,
    canonicalPath: m.canonicalPath,
    requiredReadPermission: m.requiredReadPermission,
  })),
  ...V1_1_TO_V2_0_TWENTY_SEVEN_MODULES,
]);

// --- Strict Zod Schemas for Enterprise Endpoints ---

export const CreatePosSessionPayloadSchema = z.strictObject({
  site_id: z.string().uuid().optional(),
  cash_account_id: z.string().uuid(),
  session_code: z.string().min(2).max(60),
  currency_code: CurrencyCodeSchema,
  opening_float_minor: z.string().regex(/^\d+$/),
});

export const CreateRentalContractPayloadSchema = z.strictObject({
  rental_asset_id: z.string().uuid(),
  party_link_id: z.string().uuid(),
  contract_number: z.string().min(2).max(80),
  start_date: IsoDateSchema,
  end_date: IsoDateSchema,
  currency_code: CurrencyCodeSchema,
  periodic_rent_minor: PositiveBigIntMinorStringSchema,
  security_deposit_minor: z.string().regex(/^\d+$/).default("0"),
});

export const EntityQuotaStatusSchema = z.strictObject({
  accounting_entity_id: z.string().uuid(),
  plan_code: z.string(),
  max_users: z.number().int().min(1),
  max_sites: z.number().int().min(1),
  max_monthly_journal_entries: z.number().int().min(100),
  max_storage_bytes: z.string().regex(/^\d+$/),
  used_storage_bytes: z.string().regex(/^\d+$/),
  billing_cycle_start: IsoDateSchema,
  billing_cycle_end: IsoDateSchema,
});
