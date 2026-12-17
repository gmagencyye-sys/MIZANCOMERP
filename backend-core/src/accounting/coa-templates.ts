/**
 * MIZAN ERP — 3-Mode Onboarding Profiles, Feature Flags & Chart of Accounts Templates
 *
 * Strictly neutral (CON-13): zero country/tax-rate fabrication.
 * Cumulative tiered CoA so upgrading PERSONAL -> SMALL_BUSINESS -> ENTERPRISE
 * adds missing ledger accounts & posting maps idempotently via ON CONFLICT DO NOTHING.
 */

export type EntityProfileMode = "PERSONAL" | "SMALL_BUSINESS" | "ENTERPRISE";

export interface CoaTemplateAccount {
  readonly code: string;
  readonly name: string;
  readonly accountClass: "asset" | "liability" | "equity" | "revenue" | "expense" | "fx_position";
  readonly normalSide: "debit" | "credit";
  readonly isPostable: boolean;
  readonly isFxPosition?: boolean;
  readonly postingMapKeys?: readonly string[];
}

export interface ProfileModePreset {
  readonly mode: EntityProfileMode;
  readonly entityType: "personal" | "business";
  readonly workspaceType: "personal" | "organization";
  readonly featureFlags: Readonly<Record<string, unknown>>;
  readonly accounts: readonly CoaTemplateAccount[];
}

const PERSONAL_ACCOUNTS: readonly CoaTemplateAccount[] = [
  {
    code: "1010",
    name: "Cash on Hand",
    accountClass: "asset",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["cash_control"],
  },
  {
    code: "1020",
    name: "Bank Account",
    accountClass: "asset",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["bank_control"],
  },
  {
    code: "1200",
    name: "Receivables & Advances",
    accountClass: "asset",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["ar_control"],
  },
  {
    code: "2010",
    name: "Payables & Cards",
    accountClass: "liability",
    normalSide: "credit",
    isPostable: true,
    postingMapKeys: ["ap_control", "expense_payable"],
  },
  {
    code: "3010",
    name: "Owner Capital",
    accountClass: "equity",
    normalSide: "credit",
    isPostable: true,
  },
  {
    code: "3200",
    name: "Retained Earnings",
    accountClass: "equity",
    normalSide: "credit",
    isPostable: true,
    postingMapKeys: ["retained_earnings"],
  },
  {
    code: "4010",
    name: "Primary Income & Revenue",
    accountClass: "revenue",
    normalSide: "credit",
    isPostable: true,
    postingMapKeys: ["sales_revenue"],
  },
  {
    code: "4800",
    name: "Interest & Other Income",
    accountClass: "revenue",
    normalSide: "credit",
    isPostable: true,
    postingMapKeys: ["interest_income"],
  },
  {
    code: "5010",
    name: "General Expenses",
    accountClass: "expense",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["purchase_expense"],
  },
  {
    code: "5110",
    name: "Housing & Utilities",
    accountClass: "expense",
    normalSide: "debit",
    isPostable: true,
  },
  {
    code: "5120",
    name: "Transport & Travel",
    accountClass: "expense",
    normalSide: "debit",
    isPostable: true,
  },
  {
    code: "5130",
    name: "Food & Household",
    accountClass: "expense",
    normalSide: "debit",
    isPostable: true,
  },
];

const SMALL_BUSINESS_EXTRA_ACCOUNTS: readonly CoaTemplateAccount[] = [
  {
    code: "1300",
    name: "Inventory Asset",
    accountClass: "asset",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["inventory_control"],
  },
  {
    code: "1400",
    name: "Input Tax Recoverable",
    accountClass: "asset",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["tax_input"],
  },
  {
    code: "1500",
    name: "Property & Equipment",
    accountClass: "asset",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["fixed_asset_control"],
  },
  {
    code: "1590",
    name: "Accumulated Depreciation",
    accountClass: "asset",
    normalSide: "credit",
    isPostable: true,
    postingMapKeys: ["accumulated_depreciation"],
  },
  {
    code: "2100",
    name: "Goods Received Not Invoiced (GRNI)",
    accountClass: "liability",
    normalSide: "credit",
    isPostable: true,
    postingMapKeys: ["grni_control"],
  },
  {
    code: "2200",
    name: "Output Tax Payable",
    accountClass: "liability",
    normalSide: "credit",
    isPostable: true,
    postingMapKeys: ["tax_output"],
  },
  {
    code: "4100",
    name: "Sales Returns & Allowances",
    accountClass: "revenue",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["sales_returns"],
  },
  {
    code: "4200",
    name: "Inventory Gain",
    accountClass: "revenue",
    normalSide: "credit",
    isPostable: true,
    postingMapKeys: ["inventory_gain"],
  },
  {
    code: "5020",
    name: "Cost of Goods Sold",
    accountClass: "expense",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["cogs"],
  },
  {
    code: "5200",
    name: "Salaries & Operating Payroll",
    accountClass: "expense",
    normalSide: "debit",
    isPostable: true,
  },
  {
    code: "5300",
    name: "Depreciation Expense",
    accountClass: "expense",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["depreciation_expense"],
  },
  {
    code: "5400",
    name: "Inventory Variance & Shrinkage",
    accountClass: "expense",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["inventory_variance", "inventory_loss"],
  },
  {
    code: "5500",
    name: "Bank & Finance Charges",
    accountClass: "expense",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["bank_charges"],
  },
];

const ENTERPRISE_EXTRA_ACCOUNTS: readonly CoaTemplateAccount[] = [
  {
    code: "1030",
    name: "Treasury FX Clearing",
    accountClass: "asset",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["fx_clearing"],
  },
  {
    code: "1600",
    name: "Capital Work in Progress (CIP)",
    accountClass: "asset",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["cip_control"],
  },
  {
    code: "2300",
    name: "Accrued Enterprise Liabilities",
    accountClass: "liability",
    normalSide: "credit",
    isPostable: true,
  },
  {
    code: "3100",
    name: "Statutory & Legal Reserves",
    accountClass: "equity",
    normalSide: "credit",
    isPostable: true,
  },
  {
    code: "4900",
    name: "Foreign Exchange Gain / Loss",
    accountClass: "revenue",
    normalSide: "credit",
    isPostable: true,
    postingMapKeys: ["fx_gain_loss", "realized_fx_gain_loss", "unrealized_fx_gain_loss"],
  },
  {
    code: "4950",
    name: "Asset Disposal Gain / Loss",
    accountClass: "revenue",
    normalSide: "credit",
    isPostable: true,
    postingMapKeys: ["asset_disposal_gain_loss"],
  },
  {
    code: "5030",
    name: "Purchase Allowances & Rebates",
    accountClass: "expense",
    normalSide: "credit",
    isPostable: true,
    postingMapKeys: ["purchase_allowance"],
  },
  {
    code: "5040",
    name: "Purchase Price Variance",
    accountClass: "expense",
    normalSide: "debit",
    isPostable: true,
    postingMapKeys: ["purchase_price_variance"],
  },
  {
    code: "6010",
    name: "Multi-Currency FX Position",
    accountClass: "fx_position",
    normalSide: "debit",
    isPostable: true,
    isFxPosition: true,
  },
];

const SMALL_BUSINESS_ACCOUNTS: readonly CoaTemplateAccount[] = [
  ...PERSONAL_ACCOUNTS,
  ...SMALL_BUSINESS_EXTRA_ACCOUNTS,
];

const ENTERPRISE_ACCOUNTS: readonly CoaTemplateAccount[] = [
  ...SMALL_BUSINESS_ACCOUNTS,
  ...ENTERPRISE_EXTRA_ACCOUNTS,
];

export function getProfileModePreset(mode: EntityProfileMode): ProfileModePreset {
  switch (mode) {
    case "PERSONAL":
      return {
        mode: "PERSONAL",
        entityType: "personal",
        workspaceType: "personal",
        featureFlags: {
          mode: "PERSONAL",
          modules_tier: "personal",
          inventory_enabled: false,
          multi_branch_enabled: false,
          fixed_assets_enabled: false,
          approval_workflows_enabled: false,
          payroll_enabled: false,
        },
        accounts: PERSONAL_ACCOUNTS,
      };
    case "SMALL_BUSINESS":
      return {
        mode: "SMALL_BUSINESS",
        entityType: "business",
        workspaceType: "organization",
        featureFlags: {
          mode: "SMALL_BUSINESS",
          modules_tier: "small_business",
          inventory_enabled: true,
          multi_branch_enabled: false,
          fixed_assets_enabled: true,
          approval_workflows_enabled: false,
          payroll_enabled: false,
        },
        accounts: SMALL_BUSINESS_ACCOUNTS,
      };
    case "ENTERPRISE":
      return {
        mode: "ENTERPRISE",
        entityType: "business",
        workspaceType: "organization",
        featureFlags: {
          mode: "ENTERPRISE",
          modules_tier: "enterprise",
          inventory_enabled: true,
          multi_branch_enabled: true,
          fixed_assets_enabled: true,
          approval_workflows_enabled: true,
          payroll_enabled: true,
        },
        accounts: ENTERPRISE_ACCOUNTS,
      };
  }
}
