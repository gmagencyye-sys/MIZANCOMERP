import {
  bigint,
  boolean,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * MIZAN ERP — Drizzle ORM PostgreSQL Schema (ADR-023 + CON-01..CON-15 + OD-2026-12-13)
 *
 * STRICT INVARIANTS:
 * - ZERO `real` / `doublePrecision` / floating-point columns anywhere.
 * - All monetary amounts use `bigint({ mode: "bigint" })`.
 * - All exchange rates use `numeric({ precision: 18, scale: 6 })`.
 * - All timestamps use `timestamp({ withTimezone: true })` (UTC).
 * - Mirrors Forward-Only SQL migrations 0001..0005 1:1.
 */

export const principals = pgTable("principals", {
  id: uuid("id").defaultRandom().primaryKey(),
  firebaseUid: text("firebase_uid").notNull().unique(),
  username: text("username").notNull(),
  displayName: text("display_name").notNull(),
  email: text("email").notNull(),
  status: text("status").notNull().default("active"),
  preferredTimezone: text("preferred_timezone").notNull().default("UTC"),
  createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  updatedAtUtc: timestamp("updated_at_utc", { withTimezone: true }).notNull().defaultNow(),
});

export const workspaces = pgTable("workspaces", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceType: text("workspace_type").notNull(),
  displayName: text("display_name").notNull(),
  status: text("status").notNull().default("active"),
  version: bigint("version", { mode: "bigint" }).notNull().default(1n),
  createdByUserId: uuid("created_by_user_id")
    .notNull()
    .references(() => principals.id),
  createdByName: text("created_by_name").notNull(),
  createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  updatedByUserId: uuid("updated_by_user_id")
    .notNull()
    .references(() => principals.id),
  updatedByName: text("updated_by_name").notNull(),
  updatedAtUtc: timestamp("updated_at_utc", { withTimezone: true }).notNull().defaultNow(),
});

export const accountingEntities = pgTable(
  "accounting_entities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    entityType: text("entity_type").notNull(),
    displayName: text("display_name").notNull(),
    status: text("status").notNull().default("active"),
    setupState: text("setup_state").notNull().default("pending"),
    baseCurrencyCode: text("base_currency_code"),
    entityTimezone: text("entity_timezone").notNull().default("UTC"),
    entityProfileMode: text("entity_profile_mode").notNull().default("ENTERPRISE"),
    featureFlags: jsonb("feature_flags").notNull().default({}),
    firstPostedAtUtc: timestamp("first_posted_at_utc", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" }).notNull().default(1n),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => principals.id),
    createdByName: text("created_by_name").notNull(),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
    updatedByUserId: uuid("updated_by_user_id")
      .notNull()
      .references(() => principals.id),
    updatedByName: text("updated_by_name").notNull(),
    updatedAtUtc: timestamp("updated_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_ae_workspace_id").on(t.workspaceId, t.id)]
);

export const currencies = pgTable(
  "currencies",
  {
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    symbol: text("symbol").notNull(),
    minorUnitScale: smallint("minor_unit_scale").notNull(),
    displayScale: smallint("display_scale").notNull(),
    isBase: boolean("is_base").notNull().default(false),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.accountingEntityId, t.code] })]
);

export const exchangeRates = pgTable(
  "exchange_rates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    documentNumber: text("document_number").notNull(),
    fromCurrency: text("from_currency").notNull(),
    toCurrency: text("to_currency").notNull(),
    effectiveDate: date("effective_date").notNull(),
    rate: numeric("rate", { precision: 18, scale: 6 }).notNull(),
    source: text("source").notNull(),
    revision: integer("revision").notNull(),
    supersedesId: uuid("supersedes_id"),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => principals.id),
    createdByName: text("created_by_name").notNull(),
    createdByRole: text("created_by_role").notNull(),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_fx_doc_num").on(t.accountingEntityId, t.documentNumber),
    unique("uq_fx_revision").on(
      t.accountingEntityId,
      t.fromCurrency,
      t.toCurrency,
      t.effectiveDate,
      t.revision
    ),
  ]
);

export const ledgerAccounts = pgTable(
  "ledger_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    accountClass: text("account_class").notNull(),
    normalSide: text("normal_side").notNull(),
    currencyCode: text("currency_code").notNull(),
    parentId: uuid("parent_id"),
    isPostable: boolean("is_postable").notNull().default(true),
    isFxPosition: boolean("is_fx_position").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    version: bigint("version", { mode: "bigint" }).notNull().default(1n),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_acc_code").on(t.accountingEntityId, t.code)]
);

export const fiscalPeriods = pgTable(
  "fiscal_periods",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    status: text("status").notNull().default("open"),
    closedAtUtc: timestamp("closed_at_utc", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" }).notNull().default(1n),
  },
  (t) => [unique("uq_fp_code").on(t.accountingEntityId, t.code)]
);

export const journalEntries = pgTable(
  "journal_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    siteId: uuid("site_id"),
    documentNumber: text("document_number").notNull(),
    entryNumber: bigint("entry_number", { mode: "bigint" }).notNull(),
    fiscalPeriodId: uuid("fiscal_period_id").notNull(),
    entryDate: date("entry_date").notNull(),
    description: text("description").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    requestHashVersion: smallint("request_hash_version").notNull().default(1),
    reversalOfId: uuid("reversal_of_id"),
    entityNameSnapshot: text("entity_name_snapshot").notNull(),
    legalEntityId: uuid("legal_entity_id"),
    legalEntityNameSnapshot: text("legal_entity_name_snapshot"),
    siteCodeSnapshot: text("site_code_snapshot"),
    siteNameSnapshot: text("site_name_snapshot"),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => principals.id),
    createdByName: text("created_by_name").notNull(),
    createdByRole: text("created_by_role").notNull(),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
    updatedByUserId: uuid("updated_by_user_id")
      .notNull()
      .references(() => principals.id),
    updatedByName: text("updated_by_name").notNull(),
    updatedAtUtc: timestamp("updated_at_utc", { withTimezone: true }).notNull().defaultNow(),
    approvedByUserId: uuid("approved_by_user_id").references(() => principals.id),
    approvedByName: text("approved_by_name"),
    approvedAtUtc: timestamp("approved_at_utc", { withTimezone: true }),
  },
  (t) => [
    unique("uq_je_doc_num").on(t.accountingEntityId, t.documentNumber),
    unique("uq_je_entry_num").on(t.accountingEntityId, t.entryNumber),
    unique("uq_je_idem").on(t.accountingEntityId, t.idempotencyKey),
    unique("uq_je_rev").on(t.accountingEntityId, t.reversalOfId),
  ]
);

export const postings = pgTable(
  "postings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    journalEntryId: uuid("journal_entry_id").notNull(),
    lineNo: integer("line_no").notNull(),
    accountId: uuid("account_id").notNull(),
    currencyCode: text("currency_code").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    exchangeRate: numeric("exchange_rate", { precision: 18, scale: 6 }).notNull(),
    exchangeRateRevisionId: uuid("exchange_rate_revision_id"),
    baseAmountMinor: bigint("base_amount_minor", { mode: "bigint" }).notNull(),
    memo: text("memo").notNull().default(""),
  },
  (t) => [unique("uq_posting_line").on(t.accountingEntityId, t.journalEntryId, t.lineNo)]
);

export const salesInvoices = pgTable(
  "sales_invoices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    siteId: uuid("site_id"),
    documentNumber: text("document_number").notNull(),
    status: text("status").notNull().default("draft"),
    partyLinkId: uuid("party_link_id").notNull(),
    fiscalPeriodId: uuid("fiscal_period_id").notNull(),
    issueDate: date("issue_date").notNull(),
    dueDate: date("due_date").notNull(),
    currencyCode: text("currency_code").notNull(),
    exchangeRate: numeric("exchange_rate", { precision: 18, scale: 6 }).notNull(),
    subtotalMinor: bigint("subtotal_minor", { mode: "bigint" }).notNull(),
    taxTotalMinor: bigint("tax_total_minor", { mode: "bigint" }).notNull().default(0n),
    grandTotalMinor: bigint("grand_total_minor", { mode: "bigint" }).notNull(),
    baseAmountMinor: bigint("base_amount_minor", { mode: "bigint" }),
    totalCostMinor: bigint("total_cost_minor", { mode: "bigint" }).notNull().default(0n),
    journalEntryId: uuid("journal_entry_id"),
    reversalOfId: uuid("reversal_of_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    version: bigint("version", { mode: "bigint" }).notNull().default(1n),
    entityNameSnapshot: text("entity_name_snapshot").notNull(),
    legalEntityId: uuid("legal_entity_id"),
    legalEntityNameSnapshot: text("legal_entity_name_snapshot"),
    siteCodeSnapshot: text("site_code_snapshot"),
    siteNameSnapshot: text("site_name_snapshot"),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => principals.id),
    createdByName: text("created_by_name").notNull(),
    createdByRole: text("created_by_role").notNull(),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
    updatedByUserId: uuid("updated_by_user_id")
      .notNull()
      .references(() => principals.id),
    updatedByName: text("updated_by_name").notNull(),
    updatedAtUtc: timestamp("updated_at_utc", { withTimezone: true }).notNull().defaultNow(),
    approvedByUserId: uuid("approved_by_user_id").references(() => principals.id),
    approvedByName: text("approved_by_name"),
    approvedAtUtc: timestamp("approved_at_utc", { withTimezone: true }),
  },
  (t) => [
    unique("uq_sinv_doc_num").on(t.accountingEntityId, t.documentNumber),
    unique("uq_sinv_idem").on(t.accountingEntityId, t.idempotencyKey),
  ]
);

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountingEntityId: uuid("accounting_entity_id")
    .notNull()
    .references(() => accountingEntities.id),
  siteId: uuid("site_id"),
  actorUserId: uuid("actor_user_id")
    .notNull()
    .references(() => principals.id),
  actorName: text("actor_name").notNull(),
  actorRole: text("actor_role").notNull(),
  action: text("action").notNull(),
  entityTable: text("entity_table").notNull(),
  entityId: uuid("entity_id").notNull(),
  documentNumber: text("document_number"),
  summary: text("summary").notNull(),
  requestId: text("request_id").notNull(),
  createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
});

// --- Phase 2-D: V1.0 Module Tables (Migration 0008 — ZERO FLOAT / REAL / DOUBLE) ---

export const postingMaps = pgTable(
  "posting_maps",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    mappingKey: text("mapping_key").notNull(),
    accountId: uuid("account_id").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    updatedByUserId: uuid("updated_by_user_id")
      .notNull()
      .references(() => principals.id),
    updatedAtUtc: timestamp("updated_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_posting_map_key").on(t.accountingEntityId, t.mappingKey)]
);

export const taxRates = pgTable(
  "tax_rates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    rateBps: integer("rate_bps").notNull(),
    countryCode: text("country_code"),
    isZatcaApplicable: boolean("is_zatca_applicable").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => principals.id),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_tax_rate_code").on(t.accountingEntityId, t.code)]
);

export const supplierInvoices = pgTable(
  "supplier_invoices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    siteId: uuid("site_id"),
    documentNumber: text("document_number").notNull(),
    supplierReference: text("supplier_reference"),
    status: text("status").notNull().default("draft"),
    partyLinkId: uuid("party_link_id").notNull(),
    fiscalPeriodId: uuid("fiscal_period_id").notNull(),
    issueDate: date("issue_date").notNull(),
    dueDate: date("due_date").notNull(),
    currencyCode: text("currency_code").notNull(),
    exchangeRate: numeric("exchange_rate", { precision: 18, scale: 6 }).notNull(),
    subtotalMinor: bigint("subtotal_minor", { mode: "bigint" }).notNull(),
    taxTotalMinor: bigint("tax_total_minor", { mode: "bigint" }).notNull().default(0n),
    grandTotalMinor: bigint("grand_total_minor", { mode: "bigint" }).notNull(),
    baseAmountMinor: bigint("base_amount_minor", { mode: "bigint" }),
    journalEntryId: uuid("journal_entry_id"),
    reversalOfId: uuid("reversal_of_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    version: bigint("version", { mode: "bigint" }).notNull().default(1n),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => principals.id),
    createdByName: text("created_by_name").notNull(),
    createdByRole: text("created_by_role").notNull(),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_supinv_doc_num").on(t.accountingEntityId, t.documentNumber),
    unique("uq_supinv_idem").on(t.accountingEntityId, t.idempotencyKey),
  ]
);

// Pure Financial Debit Note (AP Reduction — STRICTLY NO item_id column!)
export const debitNotes = pgTable(
  "debit_notes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    siteId: uuid("site_id"),
    documentNumber: text("document_number").notNull(),
    partyLinkId: uuid("party_link_id").notNull(),
    supplierInvoiceId: uuid("supplier_invoice_id"),
    fiscalPeriodId: uuid("fiscal_period_id").notNull(),
    issueDate: date("issue_date").notNull(),
    currencyCode: text("currency_code").notNull(),
    exchangeRate: numeric("exchange_rate", { precision: 18, scale: 6 }).notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    baseAmountMinor: bigint("base_amount_minor", { mode: "bigint" }).notNull(),
    status: text("status").notNull().default("posted"),
    reason: text("reason").notNull(),
    journalEntryId: uuid("journal_entry_id").notNull(),
    reversalOfId: uuid("reversal_of_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => principals.id),
    createdByName: text("created_by_name").notNull(),
    createdByRole: text("created_by_role").notNull(),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_dn_doc_num").on(t.accountingEntityId, t.documentNumber),
    unique("uq_dn_idem").on(t.accountingEntityId, t.idempotencyKey),
  ]
);

export const inventoryFifoLayers = pgTable("inventory_fifo_layers", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountingEntityId: uuid("accounting_entity_id")
    .notNull()
    .references(() => accountingEntities.id),
  warehouseId: uuid("warehouse_id").notNull(),
  itemId: uuid("item_id").notNull(),
  receivedAtUtc: timestamp("received_at_utc", { withTimezone: true }).notNull().defaultNow(),
  initialQtyScaled: bigint("initial_qty_scaled", { mode: "bigint" }).notNull(),
  remainingQtyScaled: bigint("remaining_qty_scaled", { mode: "bigint" }).notNull(),
  unitScale: smallint("unit_scale").notNull().default(2),
  unitCostMinor: bigint("unit_cost_minor", { mode: "bigint" }).notNull(),
});

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    documentNumber: text("document_number").notNull(),
    partyLinkId: uuid("party_link_id"),
    paymentDate: date("payment_date").notNull(),
    currencyCode: text("currency_code").notNull(),
    exchangeRate: numeric("exchange_rate", { precision: 18, scale: 6 }).notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    baseAmountMinor: bigint("base_amount_minor", { mode: "bigint" }),
    status: text("status").notNull().default("posted"),
    journalEntryId: uuid("journal_entry_id"),
    reversalOfId: uuid("reversal_of_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => principals.id),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_payment_doc_num").on(t.accountingEntityId, t.documentNumber),
    unique("uq_payment_idem").on(t.accountingEntityId, t.idempotencyKey),
  ]
);

export const fixedAssets = pgTable(
  "fixed_assets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    assetCode: text("asset_code").notNull(),
    name: text("name").notNull(),
    acquisitionDate: date("acquisition_date").notNull(),
    currencyCode: text("currency_code").notNull(),
    acquisitionCostMinor: bigint("acquisition_cost_minor", { mode: "bigint" }).notNull(),
    salvageValueMinor: bigint("salvage_value_minor", { mode: "bigint" }).notNull().default(0n),
    usefulLifeMonths: integer("useful_life_months").notNull(),
    status: text("status").notNull().default("active"),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => principals.id),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_fa_code").on(t.accountingEntityId, t.assetCode)]
);

export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    documentNumber: text("document_number").notNull(),
    fiscalPeriodId: uuid("fiscal_period_id").notNull(),
    expenseDate: date("expense_date").notNull(),
    expenseAccountId: uuid("expense_account_id").notNull(),
    currencyCode: text("currency_code").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    taxMinor: bigint("tax_minor", { mode: "bigint" }).notNull().default(0n),
    status: text("status").notNull().default("draft"),
    description: text("description").notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => principals.id),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_exp_doc_num").on(t.accountingEntityId, t.documentNumber)]
);

// --- Phase 2-I & 2-J: V1.1 -> V1.2 -> V2.0 Enterprise Tables (Migration 0009 — ZERO FLOAT) ---

export const posSessions = pgTable(
  "pos_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    siteId: uuid("site_id"),
    cashAccountId: uuid("cash_account_id").notNull(),
    sessionCode: text("session_code").notNull(),
    currencyCode: text("currency_code").notNull(),
    openingFloatMinor: bigint("opening_float_minor", { mode: "bigint" }).notNull().default(0n),
    closingCountedMinor: bigint("closing_counted_minor", { mode: "bigint" }),
    varianceMinor: bigint("variance_minor", { mode: "bigint" }),
    status: text("status").notNull().default("open"),
    openedByUserId: uuid("opened_by_user_id")
      .notNull()
      .references(() => principals.id),
    openedAtUtc: timestamp("opened_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_pos_session_code").on(t.accountingEntityId, t.sessionCode)]
);

export const rentalContracts = pgTable(
  "rental_contracts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    rentalAssetId: uuid("rental_asset_id").notNull(),
    partyLinkId: uuid("party_link_id").notNull(),
    contractNumber: text("contract_number").notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    currencyCode: text("currency_code").notNull(),
    periodicRentMinor: bigint("periodic_rent_minor", { mode: "bigint" }).notNull(),
    securityDepositMinor: bigint("security_deposit_minor", { mode: "bigint" }).notNull().default(0n),
    status: text("status").notNull().default("active"),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => principals.id),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_rental_contract_num").on(t.accountingEntityId, t.contractNumber)]
);

export const entityQuotas = pgTable(
  "entity_quotas",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    planCode: text("plan_code").notNull(),
    maxUsers: integer("max_users").notNull(),
    maxSites: integer("max_sites").notNull(),
    maxMonthlyJournalEntries: integer("max_monthly_journal_entries").notNull(),
    maxStorageBytes: bigint("max_storage_bytes", { mode: "bigint" }).notNull(),
    usedStorageBytes: bigint("used_storage_bytes", { mode: "bigint" }).notNull().default(0n),
    billingCycleStart: date("billing_cycle_start").notNull(),
    billingCycleEnd: date("billing_cycle_end").notNull(),
    updatedAtUtc: timestamp("updated_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_entity_quotas_ae").on(t.accountingEntityId)]
);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    projectCode: text("project_code").notNull(),
    name: text("name").notNull(),
    currencyCode: text("currency_code").notNull(),
    budgetMinor: bigint("budget_minor", { mode: "bigint" }).notNull().default(0n),
    status: text("status").notNull().default("active"),
  },
  (t) => [unique("uq_project_code").on(t.accountingEntityId, t.projectCode)]
);

export const bomHeaders = pgTable(
  "bom_headers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    bomCode: text("bom_code").notNull(),
    finishedItemId: uuid("finished_item_id").notNull(),
    outputQtyScaled: bigint("output_qty_scaled", { mode: "bigint" }).notNull(),
    unitScale: smallint("unit_scale").notNull().default(2),
    isActive: boolean("is_active").notNull().default(true),
  },
  (t) => [unique("uq_bom_code").on(t.accountingEntityId, t.bomCode)]
);

export const crmLeads = pgTable(
  "crm_leads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    leadCode: text("lead_code").notNull(),
    contactName: text("contact_name").notNull(),
    organizationName: text("organization_name"),
    stage: text("stage").notNull().default("new"),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => principals.id),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_crm_lead_code").on(t.accountingEntityId, t.leadCode)]
);

// --- Batch 3 Final V1.0 Tables (Migration 0015 — ZERO FLOAT) ---

export const treasuryTransfers = pgTable(
  "treasury_transfers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    documentNumber: text("document_number").notNull(),
    fiscalPeriodId: uuid("fiscal_period_id").notNull(),
    transferDate: date("transfer_date").notNull(),
    status: text("status").notNull().default("draft"),
    fromAccountType: text("from_account_type").notNull(),
    fromCurrencyCode: text("from_currency_code").notNull(),
    fromAmountMinor: bigint("from_amount_minor", { mode: "bigint" }).notNull(),
    fromExchangeRate: numeric("from_exchange_rate", { precision: 18, scale: 6 }).notNull(),
    fromBaseAmountMinor: bigint("from_base_amount_minor", { mode: "bigint" }).notNull(),
    toAccountType: text("to_account_type").notNull(),
    toCurrencyCode: text("to_currency_code").notNull(),
    toAmountMinor: bigint("to_amount_minor", { mode: "bigint" }).notNull(),
    toExchangeRate: numeric("to_exchange_rate", { precision: 18, scale: 6 }).notNull(),
    toBaseAmountMinor: bigint("to_base_amount_minor", { mode: "bigint" }).notNull(),
    fxGainLossBaseMinor: bigint("fx_gain_loss_base_minor", { mode: "bigint" }).notNull().default(0n),
    journalEntryId: uuid("journal_entry_id"),
    reversalOfId: uuid("reversal_of_id"),
    version: bigint("version", { mode: "bigint" }).notNull().default(1n),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_tt_doc_num").on(t.accountingEntityId, t.documentNumber)]
);

export const bankReconciliationSessions = pgTable(
  "bank_reconciliation_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    documentNumber: text("document_number").notNull(),
    bankAccountId: uuid("bank_account_id").notNull(),
    fiscalPeriodId: uuid("fiscal_period_id").notNull(),
    statementStartDate: date("statement_start_date").notNull(),
    statementEndDate: date("statement_end_date").notNull(),
    openingStatementBalanceMinor: bigint("opening_statement_balance_minor", { mode: "bigint" }).notNull(),
    closingStatementBalanceMinor: bigint("closing_statement_balance_minor", { mode: "bigint" }).notNull(),
    ledgerBalanceMinor: bigint("ledger_balance_minor", { mode: "bigint" }).notNull().default(0n),
    varianceMinor: bigint("variance_minor", { mode: "bigint" }).notNull().default(0n),
    status: text("status").notNull().default("open"),
    version: bigint("version", { mode: "bigint" }).notNull().default(1n),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_brs_doc_num").on(t.accountingEntityId, t.documentNumber)]
);

export const fxRevaluationBatches = pgTable(
  "fx_revaluation_batches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    documentNumber: text("document_number").notNull(),
    fiscalPeriodId: uuid("fiscal_period_id").notNull(),
    revaluationDate: date("revaluation_date").notNull(),
    exchangeRateDate: date("exchange_rate_date").notNull(),
    status: text("status").notNull().default("calculated"),
    totalGainLossBaseMinor: bigint("total_gain_loss_base_minor", { mode: "bigint" }).notNull().default(0n),
    journalEntryId: uuid("journal_entry_id"),
    reversalOfId: uuid("reversal_of_id"),
    version: bigint("version", { mode: "bigint" }).notNull().default(1n),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_fx_batch_doc_num").on(t.accountingEntityId, t.documentNumber)]
);

export const fiscalPeriodCloseRuns = pgTable(
  "fiscal_period_close_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    fiscalPeriodId: uuid("fiscal_period_id").notNull(),
    documentNumber: text("document_number").notNull(),
    closeType: text("close_type").notNull(),
    closeVersion: integer("close_version").notNull(),
    status: text("status").notNull(),
    closedAtUtc: timestamp("closed_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_fpc_doc_num").on(t.accountingEntityId, t.documentNumber)]
);

export const workspaceInvitations = pgTable(
  "workspace_invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    invitedEmail: text("invited_email").notNull(),
    roleCode: text("role_code").notNull(),
    status: text("status").notNull().default("PENDING"),
    tokenHash: text("token_hash").notNull(),
    invitedByPrincipalId: uuid("invited_by_principal_id")
      .notNull()
      .references(() => principals.id),
    acceptedByPrincipalId: uuid("accepted_by_principal_id").references(() => principals.id),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_workspace_invitations_token_hash").on(t.tokenHash)]
);

export const onboardingIdempotencyRecords = pgTable(
  "onboarding_idempotency_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    firebaseUid: text("firebase_uid").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    requestHashVersion: smallint("request_hash_version").notNull().default(1),
    responseStatus: smallint("response_status").notNull(),
    responseBody: jsonb("response_body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_onboarding_idem_uid_key").on(t.firebaseUid, t.idempotencyKey)]
);

export const items = pgTable(
  "items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    sku: text("sku").notNull(),
    name: text("name").notNull(),
    uomId: uuid("uom_id").notNull(),
    valuationMethod: text("valuation_method").notNull(),
    inventoryAccountId: uuid("inventory_account_id").notNull(),
    cogsAccountId: uuid("cogs_account_id").notNull(),
    revenueAccountId: uuid("revenue_account_id").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    trackBatches: boolean("track_batches").notNull().default(false),
    trackExpiry: boolean("track_expiry").notNull().default(false),
    expiryPolicy: text("expiry_policy").notNull().default("WARN"),
    minStockScaled: bigint("min_stock_scaled", { mode: "bigint" }).notNull().default(0n),
    version: bigint("version", { mode: "bigint" }).notNull().default(1n),
  },
  (t) => [
    unique("uq_items_sku").on(t.accountingEntityId, t.sku),
    unique("uq_items_id").on(t.accountingEntityId, t.id),
  ]
);

export const itemBarcodes = pgTable(
  "item_barcodes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    barcode: text("barcode").notNull(),
    barcodeFormat: text("barcode_format").notNull().default("EAN13"),
    isPrimary: boolean("is_primary").notNull().default(false),
    packageName: text("package_name"),
    uomId: uuid("uom_id"),
    conversionNumerator: bigint("conversion_numerator", { mode: "bigint" }).notNull().default(1n),
    conversionDenominator: bigint("conversion_denominator", { mode: "bigint" }).notNull().default(1n),
    unitPriceMinor: bigint("unit_price_minor", { mode: "bigint" }),
    unitCostMinor: bigint("unit_cost_minor", { mode: "bigint" }),
    isActive: boolean("is_active").notNull().default(true),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_item_barcodes_ae_barcode").on(t.accountingEntityId, t.barcode)]
);

export const itemBatches = pgTable(
  "item_batches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountingEntityId: uuid("accounting_entity_id")
      .notNull()
      .references(() => accountingEntities.id),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    warehouseId: uuid("warehouse_id").notNull(),
    lotNumber: text("lot_number").notNull(),
    status: text("status").notNull().default("ACTIVE"),
    quantityOnHandScaled: bigint("quantity_on_hand_scaled", { mode: "bigint" }).notNull().default(0n),
    reservedQuantityScaled: bigint("reserved_quantity_scaled", { mode: "bigint" }).notNull().default(0n),
    unitScale: smallint("unit_scale").notNull().default(2),
    productionDate: date("production_date"),
    receivedDate: date("received_date").notNull(),
    expiryDate: date("expiry_date"),
    supplierPartyId: uuid("supplier_party_id"),
    sourceDocumentType: text("source_document_type"),
    sourceDocumentId: uuid("source_document_id"),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
    updatedAtUtc: timestamp("updated_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_item_batches_ae_id").on(t.accountingEntityId, t.id),
    unique("uq_item_batches_ae_item_wh_lot").on(
      t.accountingEntityId,
      t.itemId,
      t.warehouseId,
      t.lotNumber
    ),
  ]
);

export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id),
    accountingEntityId: uuid("accounting_entity_id").references(() => accountingEntities.id),
    globalEnabled: boolean("global_enabled").notNull().default(true),
    expiryAlertsEnabled: boolean("expiry_alerts_enabled").notNull().default(true),
    expiryLeadDays: integer("expiry_lead_days").notNull().default(30),
    leadDaysJson: jsonb("lead_days_json").notNull(),
    reminderTimeLocal: text("reminder_time_local").notNull().default("09:00"),
    timezone: text("timezone").notNull().default("UTC"),
    quietHoursStart: text("quiet_hours_start"),
    quietHoursEnd: text("quiet_hours_end"),
    categoriesJson: jsonb("categories_json").notNull(),
    channelsJson: jsonb("channels_json").notNull(),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
    updatedAtUtc: timestamp("updated_at_utc", { withTimezone: true }).notNull().defaultNow(),
  }
);

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id),
    accountingEntityId: uuid("accounting_entity_id").references(() => accountingEntities.id),
    category: text("category").notNull(),
    severity: text("severity").notNull().default("INFO"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    status: text("status").notNull().default("unread"),
    readAtUtc: timestamp("read_at_utc", { withTimezone: true }),
    dismissedAtUtc: timestamp("dismissed_at_utc", { withTimezone: true }),
    metadataJson: jsonb("metadata_json").notNull(),
    createdAtUtc: timestamp("created_at_utc", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("uq_notifications_principal_dedupe").on(t.principalId, t.dedupeKey)]
);

