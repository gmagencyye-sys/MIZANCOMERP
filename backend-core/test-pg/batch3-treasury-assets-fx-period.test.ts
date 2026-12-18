import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { Pool } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { computeCanonicalRequestHash } from "../src/contracts/canonical-hash.js";
import {
  DEFAULT_MIGRATIONS_DIR,
  runForwardOnlyMigrations,
  type SqlExecutor,
} from "../src/db/pg-migrator.js";
import {
  createNodePgRunner,
  createPgMembershipStore,
  createPgPersistencePort,
  createSingleExecutorPgRunner,
  type PgSessionRunner,
} from "../src/db/pg-repository.js";
import { createMizanBackendApp } from "../src/http/app.js";
import type { TokenVerifier } from "../src/security/trusted-context.js";

interface IsolatedDb {
  readonly mode: "tcp-pg-pool" | "embedded-pglite";
  readonly adminExec: SqlExecutor;
  readonly runner: PgSessionRunner;
  readonly pool?: Pool;
  close(): Promise<void>;
}

async function createIsolatedDb(label: string): Promise<IsolatedDb> {
  const dbUrl = process.env["DATABASE_URL"]?.trim();
  if (dbUrl) {
    const parsed = new URL(dbUrl);
    const tempDbName = `mizan_b3_${label}_${randomBytes(4).toString("hex")}`.toLowerCase();
    const maintUrl = new URL(dbUrl);
    maintUrl.pathname = "/postgres";
    const maintPool = new Pool({ connectionString: maintUrl.toString(), max: 2 });
    await maintPool.query(`
      DO $$
      BEGIN
        BEGIN CREATE ROLE mizan_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
        BEGIN CREATE ROLE mizan_internal NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
        BEGIN CREATE ROLE mizan_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
      END $$;
    `);
    await maintPool.query(`CREATE DATABASE ${tempDbName}`);
    parsed.pathname = `/${tempDbName}`;
    const pool = new Pool({ connectionString: parsed.toString(), max: 10 });
    const runner = createNodePgRunner(pool);
    const adminExec: SqlExecutor = {
      async query(text, params) {
        const res = await pool.query(text, params ? [...params] : undefined);
        return { rows: res.rows, rowCount: res.rowCount };
      },
      async exec(sql) {
        await pool.query(sql);
      },
    };
    return {
      mode: "tcp-pg-pool",
      adminExec,
      runner,
      pool,
      async close() {
        await pool.end();
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
          const r = await maintPool.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
            [tempDbName]
          );
          if ((r.rows[0]?.cnt ?? 0) === 0) break;
          await new Promise((res) => setTimeout(res, 50));
        }
        try {
          await maintPool.query(`DROP DATABASE IF EXISTS ${tempDbName} WITH (FORCE)`);
        } finally {
          await maintPool.end();
        }
      },
    };
  }

  const pglite = new PGlite({ extensions: { btree_gist } });
  await pglite.waitReady;
  const adminExec: SqlExecutor = {
    async query(text, params) {
      const res = await pglite.query(text, params ? [...params] : undefined);
      return { rows: res.rows as readonly never[], rowCount: res.affectedRows ?? res.rows.length };
    },
    async exec(sql) {
      await pglite.exec(sql);
    },
  };
  await adminExec.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mizan_owner') THEN
        CREATE ROLE mizan_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mizan_internal') THEN
        CREATE ROLE mizan_internal NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mizan_app') THEN
        CREATE ROLE mizan_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
      END IF;
    END $$;
  `);

  return {
    mode: "embedded-pglite",
    adminExec,
    runner: createSingleExecutorPgRunner(adminExec),
    async close() {
      await pglite.close();
    },
  };
}

interface Batch3Seed {
  readonly wsId: string;
  readonly aeA: string;
  readonly siteA: string;
  readonly period1Id: string;
  readonly period2Id: string;
  readonly accounts: {
    readonly cashBase: string;
    readonly bankBase: string;
    readonly bankEur: string;
    readonly fxClearing: string;
    readonly fxGain: string;
    readonly fxLoss: string;
    readonly expAcc: string;
    readonly expPayable: string;
    readonly bankFeeExp: string;
    readonly intIncome: string;
    readonly taxInput: string;
    readonly retainedEarnings: string;
    readonly openingEquity: string;
    readonly faCost: string;
    readonly faAccum: string;
    readonly faDeprExp: string;
    readonly faDispGl: string;
    readonly ar: string;
    readonly ap: string;
    readonly rev: string;
    readonly inv: string;
    readonly cogs: string;
    readonly grni: string;
    readonly taxOut: string;
    readonly suspenseMisc: string;
  };
  readonly recTaxRateId: string;
  readonly nonRecTaxRateId: string;
  readonly tokens: {
    readonly owner: string;
    readonly admin: string;
    readonly accountant: string;
    readonly operator: string;
    readonly viewer: string;
  };
  readonly verifier: TokenVerifier;
}

async function seedBatch3World(adminExec: SqlExecutor): Promise<Batch3Seed> {
  const wsId = randomUUID();
  const aeA = randomUUID();
  const siteA = randomUUID();
  const period1Id = randomUUID();
  const period2Id = randomUUID();

  const pOwner = randomUUID();
  const pAdmin = randomUUID();
  const pAccountant = randomUUID();
  const pOperator = randomUUID();
  const pViewer = randomUUID();

  const users = [
    { id: pOwner, uid: "b3-owner", u: "owner_b3", name: "Owner Batch3", role: "owner" },
    { id: pAdmin, uid: "b3-admin", u: "admin_b3", name: "Admin Checker", role: "admin" },
    { id: pAccountant, uid: "b3-acct", u: "acct_b3", name: "Accountant Maker", role: "accountant" },
    { id: pOperator, uid: "b3-oper", u: "oper_b3", name: "Operator Staff", role: "operator" },
    { id: pViewer, uid: "b3-view", u: "view_b3", name: "Viewer Audit", role: "viewer" },
  ];
  for (const u of users) {
    await adminExec.query(
      `INSERT INTO public.principals (id, firebase_uid, username, display_name, email, status)
       VALUES ($1, $2, $3, $4, $5, 'active')`,
      [u.id, u.uid, u.u, u.name, `${u.u}@mizan.test`]
    );
  }

  await adminExec.query(
    `INSERT INTO public.workspaces (
       id, workspace_type, display_name,
       created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES ($1, 'organization', 'Mizan Batch 3 Org', $2, 'Owner Batch3', $2, 'Owner Batch3')`,
    [wsId, pOwner]
  );

  await adminExec.query(
    `INSERT INTO public.accounting_entities (
       id, workspace_id, entity_type, display_name, setup_state, base_currency_code, entity_timezone,
       created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES ($1, $2, 'business', 'Al-Amal Trading Co', 'configured', 'USD', 'UTC', $3, 'Owner Batch3', $3, 'Owner Batch3')`,
    [aeA, wsId, pOwner]
  );

  await adminExec.query(
    `INSERT INTO public.sites (id, accounting_entity_id, code, display_name, is_main, is_active)
     VALUES ($1, $2, 'HQ', 'Main HQ', true, true)`,
    [siteA, aeA]
  );

  for (const u of users) {
    await adminExec.query(
      `INSERT INTO public.accounting_entity_memberships (accounting_entity_id, principal_id, role_code, status)
       VALUES ($1, $2, $3, 'active')`,
      [aeA, u.id, u.role]
    );
  }

  await adminExec.query(
    `INSERT INTO public.currencies (accounting_entity_id, code, name, symbol, minor_unit_scale, display_scale, is_base)
     VALUES
       ($1, 'USD', 'US Dollar', '$', 2, 2, true),
       ($1, 'EUR', 'Euro', '€', 2, 2, false)`,
    [aeA]
  );

  await adminExec.query(
    `INSERT INTO public.fiscal_periods (id, accounting_entity_id, code, name, start_date, end_date, status)
     VALUES
       ($1, $3, '2026-04', 'April 2026', '2026-04-01', '2026-04-30', 'open'),
       ($2, $3, '2026-05', 'May 2026', '2026-05-01', '2026-05-31', 'open')`,
    [period1Id, period2Id, aeA]
  );

  const accounts = {
    cashBase: randomUUID(),
    bankBase: randomUUID(),
    bankEur: randomUUID(),
    fxClearing: randomUUID(),
    fxGain: randomUUID(),
    fxLoss: randomUUID(),
    expAcc: randomUUID(),
    expPayable: randomUUID(),
    bankFeeExp: randomUUID(),
    intIncome: randomUUID(),
    taxInput: randomUUID(),
    retainedEarnings: randomUUID(),
    openingEquity: randomUUID(),
    faCost: randomUUID(),
    faAccum: randomUUID(),
    faDeprExp: randomUUID(),
    faDispGl: randomUUID(),
    ar: randomUUID(),
    ap: randomUUID(),
    rev: randomUUID(),
    inv: randomUUID(),
    cogs: randomUUID(),
    grni: randomUUID(),
    taxOut: randomUUID(),
    suspenseMisc: randomUUID(),
  };

  const coaRows: Array<[string, string, string, string, string, string]> = [
    [accounts.cashBase, "1010", "Main Safe Cash", "asset", "debit", "USD"],
    [accounts.bankBase, "1020", "Main USD Bank", "asset", "debit", "USD"],
    [accounts.bankEur, "1025", "Euro Operating Bank", "asset", "debit", "EUR"],
    [accounts.fxClearing, "1090", "FX Clearing Transit", "asset", "debit", "USD"],
    [accounts.ar, "1200", "Accounts Receivable", "asset", "debit", "USD"],
    [accounts.inv, "1300", "Merchandise Inventory", "asset", "debit", "USD"],
    [accounts.taxInput, "1410", "Recoverable Input VAT", "asset", "debit", "USD"],
    [accounts.faCost, "1510", "IT Equipment Cost", "asset", "debit", "USD"],
    [accounts.faAccum, "1590", "Accumulated Depreciation IT", "asset", "credit", "USD"],
    [accounts.ap, "2010", "Accounts Payable", "liability", "credit", "USD"],
    [accounts.grni, "2020", "GRNI Clearing", "liability", "credit", "USD"],
    [accounts.expPayable, "2030", "Staff Expense Payable", "liability", "credit", "USD"],
    [accounts.taxOut, "2200", "Output VAT Payable", "liability", "credit", "USD"],
    [accounts.openingEquity, "3010", "Paid-In Capital", "equity", "credit", "USD"],
    [accounts.retainedEarnings, "3100", "Retained Earnings", "equity", "credit", "USD"],
    [accounts.rev, "4010", "Sales Revenue", "revenue", "credit", "USD"],
    [accounts.intIncome, "4200", "Bank Interest Income", "revenue", "credit", "USD"],
    [accounts.fxGain, "4300", "FX Revaluation & Realized Gain", "revenue", "credit", "USD"],
    [accounts.cogs, "5010", "Cost of Goods Sold", "expense", "debit", "USD"],
    [accounts.expAcc, "6010", "Travel & Office Expense", "expense", "debit", "USD"],
    [accounts.bankFeeExp, "6050", "Bank Charges", "expense", "debit", "USD"],
    [accounts.faDeprExp, "6100", "Depreciation Expense", "expense", "debit", "USD"],
    [accounts.faDispGl, "6150", "Asset Disposal Gain/Loss", "expense", "debit", "USD"],
    [accounts.fxLoss, "6300", "FX Revaluation & Realized Loss", "expense", "debit", "USD"],
    [accounts.suspenseMisc, "1999", "Suspense Clearing Unmapped", "asset", "debit", "USD"],
  ];

  for (const [id, code, name, cls, side, curr] of coaRows) {
    await adminExec.query(
      `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable, is_fx_position)
       VALUES ($1, $2, $3, $4, $5, $6, $7, true, false)`,
      [id, aeA, code, name, cls, side, curr]
    );
  }

  const maps: Array<[string, string]> = [
    ["ar_control", accounts.ar],
    ["ap_control", accounts.ap],
    ["inventory_control", accounts.inv],
    ["grni_control", accounts.grni],
    ["cash_control", accounts.cashBase],
    ["sales_revenue", accounts.rev],
    ["cogs", accounts.cogs],
    ["tax_output", accounts.taxOut],
    ["tax_input", accounts.taxInput],
    ["fx_clearing", accounts.fxClearing],
    ["realized_fx_gain_loss", accounts.fxGain],
    ["unrealized_fx_gain_loss", accounts.fxGain],
    ["fx_gain_loss", accounts.fxLoss],
    ["expense_payable", accounts.expPayable],
    ["bank_charges", accounts.bankFeeExp],
    ["interest_income", accounts.intIncome],
    ["retained_earnings", accounts.retainedEarnings],
    ["fixed_asset_control", accounts.faCost],
    ["accumulated_depreciation", accounts.faAccum],
    ["depreciation_expense", accounts.faDeprExp],
    ["asset_disposal_gain_loss", accounts.faDispGl],
  ];
  for (const [k, accId] of maps) {
    await adminExec.query(
      `INSERT INTO public.posting_maps (accounting_entity_id, mapping_key, account_id, is_active, updated_by_user_id)
       VALUES ($1, $2, $3, true, $4)`,
      [aeA, k, accId, pOwner]
    );
  }

  const recTaxRateId = randomUUID();
  const nonRecTaxRateId = randomUUID();
  await adminExec.query(
    `INSERT INTO public.tax_rates (
       id, accounting_entity_id, code, name, rate_bps, is_input_recoverable, is_active, created_by_user_id
     ) VALUES
       ($1, $3, 'VAT15-REC', 'VAT 15% Recoverable', 1500, true, true, $4),
       ($2, $3, 'VAT15-NONREC', 'VAT 15% Non-Recoverable', 1500, false, true, $4)`,
    [recTaxRateId, nonRecTaxRateId, aeA, pOwner]
  );

  // Also seed initial FX rate EUR->USD = 1.100000
  await adminExec.query(
    `INSERT INTO public.exchange_rates (
       id, accounting_entity_id, document_number, from_currency, to_currency, effective_date, rate, source, revision,
       created_by_user_id, created_by_name, created_by_role
     ) VALUES ($1, $2, 'FXR-SEED-000001', 'EUR', 'USD', '2026-04-01', 1.100000, 'Central Bank', 1, $3, 'Owner Batch3', 'owner')`,
    [randomUUID(), aeA, pOwner]
  );

  const tokens = {
    owner: "Bearer tok-b3-owner",
    admin: "Bearer tok-b3-admin",
    accountant: "Bearer tok-b3-acct",
    operator: "Bearer tok-b3-oper",
    viewer: "Bearer tok-b3-view",
  };
  const verifier: TokenVerifier = {
    async verifyBearerToken(token) {
      if (token === "tok-b3-owner") return { firebaseUid: "b3-owner", email: "owner_b3@mizan.test", signInProvider: "password" };
      if (token === "tok-b3-admin") return { firebaseUid: "b3-admin", email: "admin_b3@mizan.test", signInProvider: "password" };
      if (token === "tok-b3-acct") return { firebaseUid: "b3-acct", email: "acct_b3@mizan.test", signInProvider: "password" };
      if (token === "tok-b3-oper") return { firebaseUid: "b3-oper", email: "oper_b3@mizan.test", signInProvider: "password" };
      if (token === "tok-b3-view") return { firebaseUid: "b3-view", email: "view_b3@mizan.test", signInProvider: "password" };
      throw new Error("Invalid test token");
    },
  };

  return { wsId, aeA, siteA, period1Id, period2Id, accounts, recTaxRateId, nonRecTaxRateId, tokens, verifier };
}

async function cmdReq(
  app: ReturnType<typeof createMizanBackendApp>,
  aeId: string,
  method: "POST" | "PUT" | "PATCH",
  path: string,
  token: string,
  payload: unknown
) {
  const fullPath = `/api/v1/entities/${aeId}${path}`;
  const commandId = randomUUID();
  const idemKey = `idem-${randomUUID()}`;
  const { requestHash } = computeCanonicalRequestHash({
    method,
    path: fullPath,
    accountingEntityId: aeId,
    payload,
  });
  const res = await app.request(fullPath, {
    method,
    headers: {
      Authorization: token,
      "Content-Type": "application/json",
      "Idempotency-Key": idemKey,
      "X-Request-Hash": requestHash,
    },
    body: JSON.stringify({
      command_id: commandId,
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
      payload,
    }),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

async function getReq(
  app: ReturnType<typeof createMizanBackendApp>,
  aeId: string,
  path: string,
  token: string
) {
  const res = await app.request(`/api/v1/entities/${aeId}${path}`, {
    method: "GET",
    headers: { Authorization: token },
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

describe("Batch 3 Final V1.0 — Full PostgreSQL Integration & Accounting Integrity Suite", () => {
  it("runs clean 0001..0021 forward-only migrations and completes full Treasury, Bank Recon, Expenses, Fixed Assets, FX Revaluation, Period Close/Reopen & Core Reports with zero reconciliation variance", async () => {
    const db = await createIsolatedDb("e2e");
    try {
      const migs = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(migs.length, 21, "Expected all 21 forward-only migrations");
      assert.ok(migs[14]?.filename.startsWith("0015_") && migs[14]?.newlyApplied === true);
      assert.ok(migs[15]?.filename.startsWith("0016_") && migs[15]?.newlyApplied === true);
      assert.ok(migs[16]?.filename.startsWith("0017_") && migs[16]?.newlyApplied === true);
      assert.ok(migs[17]?.filename.startsWith("0018_") && migs[17]?.newlyApplied === true);
      assert.ok(migs[18]?.filename.startsWith("0019_") && migs[18]?.newlyApplied === true);
      assert.ok(migs[19]?.filename.startsWith("0020_") && migs[19]?.newlyApplied === true);
      assert.ok(migs[20]?.filename.startsWith("0021_") && migs[20]?.newlyApplied === true);

      const secondRun = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(secondRun.length, 21);
      assert.equal(secondRun.filter((m) => m.newlyApplied).length, 0);

      const w = await seedBatch3World(db.adminExec);
      const app = createMizanBackendApp({
        tokenVerifier: w.verifier,
        membershipStore: createPgMembershipStore(db.runner),
        persistence: createPgPersistencePort(db.runner),
        clock: { nowUtcIso: () => "2026-04-15T12:00:00.000Z" },
      });

      // ---------------------------------------------------------------------
      // 1. TREASURY ACCOUNTS, SUBLEDGER CASH FUNDING (O2C) & CROSS-CURRENCY TRANSFER + REVERSAL + BANK RECON
      // ---------------------------------------------------------------------
      const cashAcc = await cmdReq(app, w.aeA, "POST", "/cash-accounts", w.tokens.admin, {
        code: "CA-MAIN",
        name: "Main Safe Cash",
        ledger_account_id: w.accounts.cashBase,
        currency_code: "USD",
        opening_balance_minor: "0",
      });
      assert.equal(cashAcc.status, 201);
      const cashId = (cashAcc.json["data"] as Record<string, unknown>)["id"] as string;

      const bankUsd = await cmdReq(app, w.aeA, "POST", "/bank-accounts", w.tokens.admin, {
        code: "BA-USD",
        name: "Main USD Bank",
        bank_name: "Commercial Bank",
        ledger_account_id: w.accounts.bankBase,
        currency_code: "USD",
        iban_masked: "****4401",
      });
      assert.equal(bankUsd.status, 201);
      const bankUsdId = (bankUsd.json["data"] as Record<string, unknown>)["id"] as string;

      const bankEur = await cmdReq(app, w.aeA, "POST", "/bank-accounts", w.tokens.admin, {
        code: "BA-EUR",
        name: "Euro Bank",
        bank_name: "Euro Trust Bank",
        ledger_account_id: w.accounts.bankEur,
        currency_code: "EUR",
        iban_masked: "****9920",
      });
      assert.equal(bankEur.status, 201);
      const bankEurId = (bankEur.json["data"] as Record<string, unknown>)["id"] as string;

      // Fund cash cleanly via O2C Sales Invoice -> Cash Receipt -> Allocation (keeps AR = 0, CASH = 0)
      const custRes = await cmdReq(app, w.aeA, "POST", "/customers", w.tokens.owner, {
        code: "CUST-B3-01",
        display_name: "Horizon Enterprise",
        party_role: "customer",
        credit_limit_minor: "5000000",
        payment_terms_days: 30,
      });
      assert.equal(custRes.status, 201, `custRes failed: ${JSON.stringify(custRes.json)}`);
      const customerId = custRes.json["resource_id"] as string;

      const uomRes = await cmdReq(app, w.aeA, "POST", "/uoms", w.tokens.owner, {
        code: "SRV",
        name: "Service Unit",
        unit_scale: 2,
      });
      assert.equal(uomRes.status, 201);
      const uomId = uomRes.json["resource_id"] as string;

      const svcItemRes = await cmdReq(app, w.aeA, "POST", "/items", w.tokens.owner, {
        sku: "SRV-ANNUAL-01",
        name: "Annual Managed Hosting",
        item_type: "service",
        uom_id: uomId,
        valuation_method: "fifo",
        default_unit_price_minor: "1665000",
        revenue_account_id: w.accounts.rev,
      });
      assert.equal(svcItemRes.status, 201);
      const svcItemId = svcItemRes.json["resource_id"] as string;

      const sinvRes = await cmdReq(app, w.aeA, "POST", "/sales-invoices", w.tokens.accountant, {
        party_id: customerId,
        fiscal_period_id: w.period1Id,
        site_id: w.siteA,
        issue_date: "2026-04-01",
        due_date: "2026-04-30",
        currency_code: "USD",
        exchange_rate: "1.000000",
        lines: [
          {
            item_id: svcItemId,
            description: "Annual Managed Hosting Contract",
            quantity_scaled: "100",
            unit_scale: 2,
            unit_price_minor: "1665000",
            tax_rate_bps: 0,
          },
        ],
      });
      assert.equal(sinvRes.status, 201);
      const sinvId = sinvRes.json["resource_id"] as string;
      assert.equal((await cmdReq(app, w.aeA, "POST", `/sales-invoices/${sinvId}/post`, w.tokens.accountant, { confirm_post: true })).status, 200);

      const crRes = await cmdReq(app, w.aeA, "POST", "/cash-receipts", w.tokens.accountant, {
        party_id: customerId,
        fiscal_period_id: w.period1Id,
        site_id: w.siteA,
        receipt_date: "2026-04-01",
        currency_code: "USD",
        exchange_rate: "1.000000",
        amount_minor: "1665000",
        cash_account_id: cashId,
        reference: "OPEN-REC-01",
      });
      assert.equal(crRes.status, 201);
      const crDraftId = crRes.json["resource_id"] as string;
      const crPostRes = await cmdReq(app, w.aeA, "POST", `/cash-receipts/${crDraftId}/post`, w.tokens.accountant, { confirm_post: true });
      assert.equal(crPostRes.status, 200);
      const crId = crPostRes.json["resource_id"] as string;

      const allocRes = await cmdReq(app, w.aeA, "POST", "/allocations", w.tokens.accountant, {
        cash_receipt_id: crId,
        allocations: [{ sales_invoice_id: sinvId, allocated_minor: "1665000" }],
      });
      assert.equal(allocRes.status, 201);

      // Transfer 11,650.00 USD from Main Safe Cash to Main USD Bank (leaving 5,000.00 USD in Cash)
      const depositTransfer = await cmdReq(app, w.aeA, "POST", "/treasury-transfers", w.tokens.accountant, {
        fiscal_period_id: w.period1Id,
        transfer_date: "2026-04-01",
        from_account_type: "cash",
        from_account_id: cashId,
        to_account_type: "bank",
        to_account_id: bankUsdId,
        from_amount_minor: "1165000",
        reference: "CASH-DEP-01",
        post_immediately: true,
      });
      assert.equal(depositTransfer.status, 201, `depositTransfer failed: ${JSON.stringify(depositTransfer.json)}`);

      // Fund Euro Bank with 1,500.00 EUR @ 1.100000 (1,650.00 USD) leaving 10,000.00 USD in Main USD Bank
      const fundEurTransfer = await cmdReq(app, w.aeA, "POST", "/treasury-transfers", w.tokens.accountant, {
        fiscal_period_id: w.period1Id,
        transfer_date: "2026-04-02",
        from_account_type: "bank",
        from_account_id: bankUsdId,
        to_account_type: "bank",
        to_account_id: bankEurId,
        from_amount_minor: "165000",
        from_exchange_rate: "1.000000",
        to_amount_minor: "150000",
        to_exchange_rate: "1.100000",
        reference: "WIRE-FUND-EUR",
        post_immediately: true,
      });
      assert.equal(fundEurTransfer.status, 201, `fundEurTransfer failed: ${JSON.stringify(fundEurTransfer.json)}`);

      // Cross-currency transfer: 1,000.00 EUR @ 1.150000 (1,150.00 USD) -> 1,180.00 USD bank (Realized FX gain 30.00 USD!)
      const fxTransfer = await cmdReq(app, w.aeA, "POST", "/treasury-transfers", w.tokens.accountant, {
        fiscal_period_id: w.period1Id,
        transfer_date: "2026-04-05",
        from_account_type: "bank",
        from_account_id: bankEurId,
        to_account_type: "bank",
        to_account_id: bankUsdId,
        from_amount_minor: "100000",
        from_exchange_rate: "1.150000",
        to_amount_minor: "118000",
        to_exchange_rate: "1.000000",
        reference: "WIRE-FX-01",
        post_immediately: true,
      });
      assert.equal(fxTransfer.status, 201, `fxTransfer failed: ${JSON.stringify(fxTransfer.json)}`);
      const fxTrData = fxTransfer.json["data"] as Record<string, unknown>;
      assert.equal(fxTrData["status"], "posted");
      assert.equal(fxTrData["fx_gain_loss_base_minor"], "3000");

      // Second transfer (same-currency Cash -> Bank) and reverse it independently
      const sameTransfer = await cmdReq(app, w.aeA, "POST", "/treasury-transfers", w.tokens.accountant, {
        fiscal_period_id: w.period1Id,
        transfer_date: "2026-04-06",
        from_account_type: "cash",
        from_account_id: cashId,
        to_account_type: "bank",
        to_account_id: bankUsdId,
        from_amount_minor: "50000",
        post_immediately: true,
      });
      assert.equal(sameTransfer.status, 201);
      const sameTrId = (sameTransfer.json["data"] as Record<string, unknown>)["id"] as string;
      const revTransfer = await cmdReq(app, w.aeA, "POST", `/treasury-transfers/${sameTrId}/reverse`, w.tokens.accountant, {
        reversal_date: "2026-04-06",
        reason: "Entered wrong bank deposit slip",
      });
      assert.equal(revTransfer.status, 201);

      // Bank Statement Import (with duplicate SHA-256 rejection) + Session + Match + Unmatch + Rematch + Bank Fee + Maker-Checker Close & Reopen
      const csvText = "txn_date,description,amount_minor,reference\n2026-04-05,FX Wire Deposit,118000,WIRE-FX-01\n2026-04-07,Monthly Bank Service Fee,-2500,FEE-APR\n";
      const imp1 = await cmdReq(app, w.aeA, "POST", "/bank-reconciliations/imports", w.tokens.accountant, {
        bank_account_id: bankUsdId,
        file_name: "apr2026_usd.csv",
        raw_csv_text: csvText,
      });
      assert.equal(imp1.status, 201);

      // Re-importing identical SHA-256 content MUST fail 409
      const dupImp = await cmdReq(app, w.aeA, "POST", "/bank-reconciliations/imports", w.tokens.accountant, {
        bank_account_id: bankUsdId,
        file_name: "apr2026_usd_copy.csv",
        raw_csv_text: csvText,
      });
      assert.equal(dupImp.status, 409);

      const sessionCreate = await cmdReq(app, w.aeA, "POST", "/bank-reconciliations", w.tokens.accountant, {
        bank_account_id: bankUsdId,
        fiscal_period_id: w.period1Id,
        statement_start_date: "2026-04-01",
        statement_end_date: "2026-04-30",
        opening_statement_balance_minor: "1000000",
        closing_statement_balance_minor: "1115500",
      });
      assert.equal(sessionCreate.status, 201);
      const sessionId = (sessionCreate.json["data"] as Record<string, unknown>)["id"] as string;

      // Bank Fee adjustment creates its own balanced GL JE (-2500 Bank / +2500 Bank Fee Exp)
      const feeAdj = await cmdReq(app, w.aeA, "POST", `/bank-reconciliations/${sessionId}/adjustments`, w.tokens.accountant, {
        fiscal_period_id: w.period1Id,
        adjustment_date: "2026-04-07",
        adjustment_type: "bank_fee",
        amount_minor: "2500",
        offset_account_id: w.accounts.bankFeeExp,
        description: "April monthly bank fee",
      });
      assert.equal(feeAdj.status, 201);

      const detailRecon = await getReq(app, w.aeA, `/bank-reconciliations/${sessionId}`, w.tokens.accountant);
      assert.equal(detailRecon.status, 200);
      assert.equal(detailRecon.json["ok"], true);
      assert.ok(detailRecon.json["meta"] && typeof detailRecon.json["meta"] === "object");
      const reconObj = detailRecon.json["data"] as Record<string, unknown>;
      assert.equal("status" in reconObj, false, "Bank recon detail must not flatten session fields at top level");
      const reconSession = reconObj["session"] as Record<string, unknown>;
      assert.ok(reconSession && typeof reconSession === "object", "GET /bank-reconciliations/:sessionId must return data.session");
      assert.equal(reconSession["id"], sessionId);
      assert.equal(reconSession["status"], "open");
      assert.equal(reconSession["bank_account_id"], bankUsdId);
      assert.equal(typeof reconSession["bank_account_code"], "string");
      assert.equal(reconSession["currency_code"], "USD");
      assert.equal(reconSession["statement_start_date"], "2026-04-01");
      assert.equal(reconSession["statement_end_date"], "2026-04-30");
      assert.equal(reconSession["closing_statement_balance_minor"], "1115500");
      assert.equal(reconSession["variance_minor"], "0");
      assert.ok(Array.isArray(reconObj["statement_lines"]));
      assert.ok(Array.isArray(reconObj["ledger_postings"]));
      assert.ok(Array.isArray(reconObj["matches"]));
      assert.ok(Array.isArray(reconObj["adjustments"]) && (reconObj["adjustments"] as unknown[]).length >= 1);
      const stmtLines = reconObj["statement_lines"] as Array<Record<string, unknown>>;
      const bookLines = reconObj["ledger_postings"] as Array<Record<string, unknown>>;
      const wireStmtLine = stmtLines.find((l) => l["amount_minor"] === "118000")!;
      const feeStmtLine = stmtLines.find((l) => l["amount_minor"] === "-2500")!;
      const wireBookLine = bookLines.find((l) => l["amount_minor"] === "118000")!;
      const feeBookLine = bookLines.find((l) => l["amount_minor"] === "-2500")!;

      const matchRes1 = await cmdReq(app, w.aeA, "POST", `/bank-reconciliations/${sessionId}/match`, w.tokens.accountant, {
        statement_line_id: wireStmtLine["id"],
        allocations: [{ journal_entry_id: wireBookLine["journal_entry_id"], posting_id: wireBookLine["posting_id"], matched_amount_minor: "118000" }],
      });
      assert.equal(matchRes1.status, 200, `matchRes1 failed: ${JSON.stringify(matchRes1.json)}`);
      const matchId = ((matchRes1.json["data"] as Record<string, unknown>)["match_ids"] as string[])[0]!;

      // Test Unmatch + Rematch
      const unmatchRes = await cmdReq(app, w.aeA, "POST", `/bank-reconciliations/${sessionId}/unmatch`, w.tokens.accountant, {
        match_id: matchId,
        reason: "Testing clean unmatch",
      });
      assert.equal(unmatchRes.status, 200, `unmatchRes failed: ${JSON.stringify(unmatchRes.json)}`);

      const rematch1 = await cmdReq(app, w.aeA, "POST", `/bank-reconciliations/${sessionId}/match`, w.tokens.accountant, {
        statement_line_id: wireStmtLine["id"],
        allocations: [{ journal_entry_id: wireBookLine["journal_entry_id"], posting_id: wireBookLine["posting_id"], matched_amount_minor: "118000" }],
      });
      assert.equal(rematch1.status, 200, `rematch1 failed: ${JSON.stringify(rematch1.json)}`);

      const matchRes2 = await cmdReq(app, w.aeA, "POST", `/bank-reconciliations/${sessionId}/match`, w.tokens.accountant, {
        statement_line_id: feeStmtLine["id"],
        allocations: [{ journal_entry_id: feeBookLine["journal_entry_id"], posting_id: feeBookLine["posting_id"], matched_amount_minor: "2500" }],
      });
      assert.equal(matchRes2.status, 200, `matchRes2 failed: ${JSON.stringify(matchRes2.json)}`);

      // Maker-Checker on bank recon: accountant (creator) cannot close self-created session; admin reviews & closes!
      const selfClose = await cmdReq(app, w.aeA, "POST", `/bank-reconciliations/${sessionId}/transition`, w.tokens.accountant, {
        action: "close",
      });
      assert.equal(selfClose.status, 403);

      const revRecon = await cmdReq(app, w.aeA, "POST", `/bank-reconciliations/${sessionId}/transition`, w.tokens.admin, {
        action: "review",
      });
      assert.equal(revRecon.status, 200);
      const closeRecon = await cmdReq(app, w.aeA, "POST", `/bank-reconciliations/${sessionId}/transition`, w.tokens.admin, {
        action: "close",
      });
      assert.equal(closeRecon.status, 200);

      // Reopen & Re-close bank recon
      const reopenRecon = await cmdReq(app, w.aeA, "POST", `/bank-reconciliations/${sessionId}/transition`, w.tokens.admin, {
        action: "reopen",
        reason: "Verify audit reopen workflow",
      });
      assert.equal(reopenRecon.status, 200);
      await cmdReq(app, w.aeA, "POST", `/bank-reconciliations/${sessionId}/transition`, w.tokens.admin, { action: "review" });
      await cmdReq(app, w.aeA, "POST", `/bank-reconciliations/${sessionId}/transition`, w.tokens.admin, { action: "close" });

      const closedDetailRecon = await getReq(app, w.aeA, `/bank-reconciliations/${sessionId}`, w.tokens.admin);
      assert.equal(closedDetailRecon.status, 200);
      const closedReconData = closedDetailRecon.json["data"] as Record<string, unknown>;
      const closedSession = closedReconData["session"] as Record<string, unknown>;
      assert.equal(closedSession["id"], sessionId);
      assert.equal(closedSession["status"], "closed");
      assert.equal(closedSession["variance_minor"], "0");
      assert.ok((closedReconData["matches"] as Array<Record<string, unknown>>).filter((m) => m["is_active"] === true).length >= 2);
      assert.ok((closedReconData["adjustments"] as unknown[]).length >= 1);

      // ---------------------------------------------------------------------
      // 2. OPERATING EXPENSES (Duplicate Warning + Maker-Checker + Recoverable/Non-Rec Tax + Reimburse)
      // ---------------------------------------------------------------------
      const expCreate = await cmdReq(app, w.aeA, "POST", "/expenses", w.tokens.operator, {
        fiscal_period_id: w.period1Id,
        expense_date: "2026-04-08",
        payee_name: "City Courier",
        payment_source_type: "payable",
        currency_code: "USD",
        exchange_rate: "1.000000",
        description: "Delivery & courier",
        lines: [
          {
            expense_account_id: w.accounts.expAcc,
            description: "Courier Express (Rec Tax)",
            receipt_reference: "REC-8801",
            amount_minor: "10000",
            tax_rate_id: w.recTaxRateId,
            tax_minor: "1500",
          },
          {
            expense_account_id: w.accounts.expAcc,
            description: "Hospitality (Non-Rec Tax)",
            receipt_reference: "REC-8802",
            amount_minor: "20000",
            tax_rate_id: w.nonRecTaxRateId,
            tax_minor: "3000",
          },
        ],
        submit_immediately: true,
      });
      assert.equal(expCreate.status, 201, `expCreate failed: ${JSON.stringify(expCreate.json)}`);
      const expId = (expCreate.json["data"] as Record<string, unknown>)["id"] as string;
      assert.equal((expCreate.json["data"] as Record<string, unknown>)["total_base_minor"], "34500");

      // Duplicate expense claim with same payee + date + total MUST emit duplicate warning (not silent drop)
      const expDup = await cmdReq(app, w.aeA, "POST", "/expenses", w.tokens.operator, {
        fiscal_period_id: w.period1Id,
        expense_date: "2026-04-08",
        payee_name: "City Courier",
        payment_source_type: "payable",
        currency_code: "USD",
        exchange_rate: "1.000000",
        description: "Duplicate Courier",
        lines: [
          {
            expense_account_id: w.accounts.expAcc,
            description: "Combined",
            amount_minor: "30000",
            tax_minor: "4500",
          },
        ],
      });
      assert.equal(expDup.status, 201);
      assert.equal((expDup.json["data"] as Record<string, unknown>)["duplicate_warning"], true);
      // Reject the duplicate so no unposted draft blocks period close later
      const dupId = (expDup.json["data"] as Record<string, unknown>)["id"] as string;
      await cmdReq(app, w.aeA, "POST", `/expenses/${dupId}/transition`, w.tokens.admin, { action: "submit" }).catch(() => undefined);
      await cmdReq(app, w.aeA, "POST", `/expenses/${dupId}/transition`, w.tokens.admin, { action: "reject", reason: "Duplicate claim" });

      // Operator cannot self-approve own claim (and lacks expense_claim.approve)
      const opApprove = await cmdReq(app, w.aeA, "POST", `/expenses/${expId}/transition`, w.tokens.operator, { action: "approve" });
      assert.equal(opApprove.status, 403);

      // Accountant approves & posts claim
      assert.equal((await cmdReq(app, w.aeA, "POST", `/expenses/${expId}/transition`, w.tokens.accountant, { action: "approve" })).status, 200);
      assert.equal((await cmdReq(app, w.aeA, "POST", `/expenses/${expId}/transition`, w.tokens.accountant, { action: "post", confirm_post: true })).status, 200);

      // Check JE postings: 10000 + (20000+3000 non-rec tax capitalized into expense = 33000 exp) + 1500 Recoverable Input Tax DR / 34500 Payable CR
      const reimb = await cmdReq(app, w.aeA, "POST", `/expenses/${expId}/reimburse`, w.tokens.accountant, {
        fiscal_period_id: w.period1Id,
        reimbursement_date: "2026-04-09",
        payment_source_type: "bank",
        bank_account_id: bankUsdId,
        exchange_rate: "1.000000",
      });
      assert.equal(reimb.status, 201);

      // ---------------------------------------------------------------------
      // 3. FIXED ASSETS, DEDUP CAPITALIZATION, DEPRECIATION RUN & DISPOSAL
      // ---------------------------------------------------------------------
      const catRes = await cmdReq(app, w.aeA, "POST", "/fixed-assets/categories", w.tokens.accountant, {
        code: "IT-EQ",
        name: "IT & Servers",
        default_useful_life_months: 12,
        asset_account_id: w.accounts.faCost,
        accum_depr_account_id: w.accounts.faAccum,
        depr_expense_account_id: w.accounts.faDeprExp,
        disposal_gain_loss_account_id: w.accounts.faDispGl,
      });
      assert.equal(catRes.status, 201);
      const catId = (catRes.json["data"] as Record<string, unknown>)["id"] as string;

      // Asset 1: Cost 12,000.00 (1200000), Salvage 0, Life 12 months => 1,000.00/mo (100000)
      const fa1 = await cmdReq(app, w.aeA, "POST", "/fixed-assets", w.tokens.accountant, {
        asset_code: "FA-SRV-01",
        name: "Primary Database Server",
        category_id: catId,
        acquisition_date: "2026-04-01",
        in_service_date: "2026-04-01",
        currency_code: "USD",
        exchange_rate: "1.000000",
        acquisition_cost_minor: "120000",
        salvage_value_minor: "0",
        useful_life_months: 12,
        depreciation_method: "straight_line",
        source_type: "supplier_invoice_line",
        source_id: "PINV-LINE-100",
      });
      assert.equal(fa1.status, 201);
      const fa1Id = (fa1.json["data"] as Record<string, unknown>)["id"] as string;

      // Duplicate capitalization source MUST fail 409!
      const dupFa = await cmdReq(app, w.aeA, "POST", "/fixed-assets", w.tokens.accountant, {
        asset_code: "FA-SRV-DUP",
        name: "Duplicate Server",
        category_id: catId,
        acquisition_date: "2026-04-01",
        in_service_date: "2026-04-01",
        currency_code: "USD",
        exchange_rate: "1.000000",
        acquisition_cost_minor: "120000",
        salvage_value_minor: "0",
        useful_life_months: 12,
        depreciation_method: "straight_line",
        source_type: "supplier_invoice_line",
        source_id: "PINV-LINE-100",
      });
      assert.equal(dupFa.status, 409);

      // Capitalize Asset 1 from cash
      const cap1 = await cmdReq(app, w.aeA, "POST", `/fixed-assets/${fa1Id}/capitalize`, w.tokens.accountant, {
        fiscal_period_id: w.period1Id,
        capitalization_date: "2026-04-02",
        in_service_date: "2026-04-02",
        payment_source: "cash",
        cash_account_id: cashId,
      });
      assert.equal(cap1.status, 200);

      // Asset 2: In-service in May (2026-05-05) MUST be excluded from April depreciation run!
      const fa2 = await cmdReq(app, w.aeA, "POST", "/fixed-assets", w.tokens.accountant, {
        asset_code: "FA-MAY-02",
        name: "May Rack Unit",
        category_id: catId,
        acquisition_date: "2026-05-05",
        in_service_date: "2026-05-05",
        currency_code: "USD",
        exchange_rate: "1.000000",
        acquisition_cost_minor: "60000",
        salvage_value_minor: "0",
        useful_life_months: 12,
        depreciation_method: "straight_line",
        source_type: "opening",
        source_id: "OPEN-MAY-02",
      });
      assert.equal(fa2.status, 201);
      const fa2Id = (fa2.json["data"] as Record<string, unknown>)["id"] as string;
      await cmdReq(app, w.aeA, "POST", `/fixed-assets/${fa2Id}/capitalize`, w.tokens.accountant, {
        fiscal_period_id: w.period2Id,
        capitalization_date: "2026-05-05",
        in_service_date: "2026-05-05",
        payment_source: "opening",
        offset_account_id: w.accounts.openingEquity,
      });

      // Run April 2026 Depreciation (only fa1 eligible => 120000 / 12 = 10000)
      const depRun = await cmdReq(app, w.aeA, "POST", "/depreciation-runs", w.tokens.accountant, {
        fiscal_period_id: w.period1Id,
        run_date: "2026-04-30",
      });
      assert.equal(depRun.status, 201, `depRun failed: ${JSON.stringify(depRun.json)}`);
      const depRunData = depRun.json["data"] as Record<string, unknown>;
      assert.equal(depRunData["line_count"], 1);
      assert.equal(depRunData["total_depreciation_minor"], "10000");
      const depRunId = depRunData["id"] as string;

      // Maker-Checker: accountant cannot approve own run, admin reviews & approves, accountant posts
      assert.equal((await cmdReq(app, w.aeA, "POST", `/depreciation-runs/${depRunId}/transition`, w.tokens.accountant, { action: "approve" })).status, 403);
      assert.equal((await cmdReq(app, w.aeA, "POST", `/depreciation-runs/${depRunId}/transition`, w.tokens.admin, { action: "review" })).status, 200);
      assert.equal((await cmdReq(app, w.aeA, "POST", `/depreciation-runs/${depRunId}/transition`, w.tokens.admin, { action: "approve" })).status, 200);
      assert.equal((await cmdReq(app, w.aeA, "POST", `/depreciation-runs/${depRunId}/transition`, w.tokens.accountant, { action: "post", confirm_post: true })).status, 200);

      // Duplicate period run MUST fail 409
      const dupDepRun = await cmdReq(app, w.aeA, "POST", "/depreciation-runs", w.tokens.accountant, {
        fiscal_period_id: w.period1Id,
        run_date: "2026-04-30",
      });
      assert.equal(dupDepRun.status, 409);

      // Fixed Assets Reconciliation MUST match GL with variance = 0
      const faRecon = await getReq(app, w.aeA, "/reports/fixed-assets-reconciliation", w.tokens.accountant);
      assert.equal(faRecon.status, 200);
      assert.equal((faRecon.json["data"] as Record<string, unknown>)["variance_minor"], "0");
      assert.equal((faRecon.json["data"] as Record<string, unknown>)["reconciled"], true);

      // ---------------------------------------------------------------------
      // 4. FX PROPOSAL (Maker-Checker) & MONETARY-ONLY FX REVALUATION
      // ---------------------------------------------------------------------
      const fxProp = await cmdReq(app, w.aeA, "POST", "/exchange-rate-proposals", w.tokens.accountant, {
        from_currency: "EUR",
        to_currency: "USD",
        effective_date: "2026-04-30",
        proposed_rate: "1.200000",
        source: "Month-End Spot Rate",
      });
      assert.equal(fxProp.status, 201);
      const fxPropId = (fxProp.json["data"] as Record<string, unknown>)["id"] as string;

      // Admin (Checker) approves -> appends Append-Only exchange_rate revision 2
      const fxRev = await cmdReq(app, w.aeA, "POST", `/exchange-rate-proposals/${fxPropId}/review`, w.tokens.admin, {
        decision: "approved",
        review_note: "Verified closing spot",
      });
      assert.equal(fxRev.status, 200);

      // FX Revaluation Batch for April 2026 (500.00 EUR remaining in Euro Bank @ 1.100000 -> revalued to 1.200000 => +50.00 USD)

      const fxBatch = await cmdReq(app, w.aeA, "POST", "/fx-revaluations", w.tokens.accountant, {
        fiscal_period_id: w.period1Id,
        revaluation_date: "2026-04-30",
        exchange_rate_date: "2026-04-30",
        reversal_policy: "manual_or_explicit",
      });
      assert.equal(fxBatch.status, 201, `fxBatch failed: ${JSON.stringify(fxBatch.json)}`);
      const fxBatchData = fxBatch.json["data"] as Record<string, unknown>;
      const fxLines = fxBatchData["lines"] as Array<Record<string, unknown>>;
      assert.equal(fxLines.length, 1, "Only monetary foreign-currency asset/liability account (Euro Bank) should revalue; never inventory/FA/equity");
      assert.equal(fxBatchData["total_gain_loss_base_minor"], "10000"); // 500 EUR revalued @ 1.20 = 60000 vs carrying 50000 => +10000 base minor
      const fxBatchId = fxBatchData["id"] as string;

      assert.equal((await cmdReq(app, w.aeA, "POST", `/fx-revaluations/${fxBatchId}/transition`, w.tokens.admin, { action: "review" })).status, 200);
      assert.equal((await cmdReq(app, w.aeA, "POST", `/fx-revaluations/${fxBatchId}/transition`, w.tokens.admin, { action: "approve" })).status, 200);
      assert.equal((await cmdReq(app, w.aeA, "POST", `/fx-revaluations/${fxBatchId}/transition`, w.tokens.accountant, { action: "post", confirm_post: true })).status, 200);

      // ---------------------------------------------------------------------
      // 5. FISCAL PERIOD CLOSE -> CHECKLIST PASS -> REOPEN REQUEST -> REOPEN -> RE-CLOSE -> LOCK
      // ---------------------------------------------------------------------
      const previewRes = await getReq(app, w.aeA, `/fiscal-periods/${w.period1Id}/close-preview`, w.tokens.accountant);
      assert.equal(previewRes.status, 200);
      const preview = previewRes.json["data"] as Record<string, unknown>;
      assert.equal(preview["ready_to_close"], true, `Expected April checklist ready, got variances=${JSON.stringify(preview["variances"])} checklist=${JSON.stringify(preview["checklist"])}`);

      const closePeriod = await cmdReq(app, w.aeA, "POST", `/fiscal-periods/${w.period1Id}/close`, w.tokens.accountant, {});
      assert.equal(closePeriod.status, 201, `closePeriod failed: ${JSON.stringify(closePeriod.json)}`);
      assert.equal((closePeriod.json["data"] as Record<string, unknown>)["status"], "closed");

      // Posting into closed period MUST fail with PERIOD_CLOSED (409)
      const postClosed = await cmdReq(app, w.aeA, "POST", "/journal-entries", w.tokens.accountant, {
        fiscal_period_id: w.period1Id,
        entry_date: "2026-04-15",
        description: "Late blocked entry",
        lines: [
          { account_id: w.accounts.cashBase, currency_code: "USD", amount_minor: "100", exchange_rate: "1.000000" },
          { account_id: w.accounts.rev, currency_code: "USD", amount_minor: "-100", exchange_rate: "1.000000" },
        ],
      });
      assert.equal(postClosed.status, 409);

      // Audited Reopen (Maker-Checker: accountant requests, admin reopens)
      const reqReopen = await cmdReq(app, w.aeA, "POST", `/fiscal-periods/${w.period1Id}/reopen-requests`, w.tokens.accountant, {
        reason: "Forgot to dispose obsolete server or check May asset",
      });
      assert.equal(reqReopen.status, 201);
      const reopenReqId = (reqReopen.json["data"] as Record<string, unknown>)["id"] as string;

      const doReopen = await cmdReq(app, w.aeA, "POST", `/fiscal-periods/${w.period1Id}/reopen`, w.tokens.admin, {
        reopen_request_id: reopenReqId,
        reason: "Approved late adjustment",
      });
      assert.equal(doReopen.status, 200);
      assert.equal((doReopen.json["data"] as Record<string, unknown>)["status"], "open");

      // Re-close then Owner Lock (blocks reopen)
      assert.equal((await cmdReq(app, w.aeA, "POST", `/fiscal-periods/${w.period1Id}/close`, w.tokens.accountant, {})).status, 201);

      // Reopen briefly in May to test asset disposal in Period 2 (2026-05)
      const disp = await cmdReq(app, w.aeA, "POST", `/fixed-assets/${fa1Id}/dispose`, w.tokens.accountant, {
        fiscal_period_id: w.period2Id,
        disposal_date: "2026-05-10",
        disposal_type: "sale",
        currency_code: "USD",
        exchange_rate: "1.000000",
        proceeds_minor: "120000",
        proceeds_account_type: "bank",
        bank_account_id: bankUsdId,
        reason: "Upgraded to cloud cluster",
      });
      assert.equal(disp.status, 201, `disp failed: ${JSON.stringify(disp.json)}`);
      // Cost 120000 - Accum Depr 10000 = NBV 110000; Proceeds 120000 => Gain = 10000
      assert.equal((disp.json["data"] as Record<string, unknown>)["nbv_base_minor"], "110000");
      assert.equal((disp.json["data"] as Record<string, unknown>)["gain_loss_base_minor"], "10000");

      // Double disposal MUST fail 409!
      const dupDisp = await cmdReq(app, w.aeA, "POST", `/fixed-assets/${fa1Id}/dispose`, w.tokens.accountant, {
        fiscal_period_id: w.period2Id,
        disposal_date: "2026-05-11",
        disposal_type: "scrap",
        currency_code: "USD",
        exchange_rate: "1.000000",
        proceeds_minor: "0",
      });
      assert.equal(dupDisp.status, 409);

      // Annual Close in period2 (after closing period2) & Owner Lock on period1
      const lockNonOwner = await cmdReq(app, w.aeA, "POST", `/fiscal-periods/${w.period1Id}/lock`, w.tokens.admin, { confirm_lock: true });
      assert.equal(lockNonOwner.status, 403);
      const lockOwner = await cmdReq(app, w.aeA, "POST", `/fiscal-periods/${w.period1Id}/lock`, w.tokens.owner, { confirm_lock: true });
      assert.equal(lockOwner.status, 200);
      assert.equal((lockOwner.json["data"] as Record<string, unknown>)["status"], "locked");

      // Locked period cannot be reopened even by Owner
      const reopenLocked = await cmdReq(app, w.aeA, "POST", `/fiscal-periods/${w.period1Id}/reopen`, w.tokens.owner, {
        reason: "Attempting locked reopen",
      });
      assert.equal(reopenLocked.status, 409);

      // ---------------------------------------------------------------------
      // 6. CORE FINANCIAL REPORTS, ZERO-VARIANCE RECONCILIATION & SAFE CSV
      // ---------------------------------------------------------------------
      const extTb = await getReq(app, w.aeA, `/reports/trial-balance/extended?fiscal_period_id=${w.period1Id}`, w.tokens.viewer);
      assert.equal(extTb.status, 200);
      assert.equal((extTb.json["data"] as Record<string, unknown>)["is_balanced"], true);

      const pl = await getReq(app, w.aeA, `/reports/income-statement?start_date=2026-04-01&end_date=2026-05-31`, w.tokens.viewer);
      assert.equal(pl.status, 200);
      assert.deepEqual((pl.json["data"] as Record<string, unknown>)["unclassified_accounts"], []);

      const bs = await getReq(app, w.aeA, `/reports/balance-sheet?as_of_date=2026-05-31`, w.tokens.viewer);
      assert.equal(bs.status, 200);
      assert.equal((bs.json["data"] as Record<string, unknown>)["is_balanced"], true);

      const gl = await getReq(app, w.aeA, `/reports/general-ledger?account_id=${w.accounts.bankBase}&start_date=2026-04-01&end_date=2026-05-31`, w.tokens.viewer);
      assert.equal(gl.status, 200);
      const glData = gl.json["data"] as Record<string, unknown>;
      assert.ok((glData["lines"] as unknown[]).length >= 4);

      // Cash Flow Statement excludes internal treasury transfers & proves Opening + Net = Closing === GL Cash!
      const cf = await getReq(app, w.aeA, `/reports/cash-flow?start_date=2026-04-01&end_date=2026-05-31`, w.tokens.viewer);
      assert.equal(cf.status, 200);
      const cfData = cf.json["data"] as Record<string, unknown>;
      assert.equal(cfData["is_reconciled_to_gl"], true);
      assert.equal(cfData["closing_cash_minor"], cfData["closing_gl_cash_balance_minor"]);
      assert.ok(Number(cfData["internal_transfers_excluded_count"]) >= 1);

      // Subledger-to-GL Reconciliation: AR=0, AP=0, INVENTORY=0, CASH=0
      const subRecon = await getReq(app, w.aeA, `/reconciliation/subledger-to-gl?strict=true`, w.tokens.accountant);
      assert.equal(subRecon.status, 200);
      assert.equal((subRecon.json["data"] as Record<string, unknown>)["overall_status"], "RECONCILED");

      // Fixed Assets Reconciliation after disposal still variance_minor = 0!
      const faReconFinal = await getReq(app, w.aeA, `/reports/fixed-assets-reconciliation`, w.tokens.viewer);
      assert.equal(faReconFinal.status, 200);
      assert.equal((faReconFinal.json["data"] as Record<string, unknown>)["variance_minor"], "0");

      // CSV Export + Audit Log verification
      const csvRes = await app.request(`/api/v1/entities/${w.aeA}/reports/export-csv`, {
        method: "POST",
        headers: { Authorization: w.tokens.accountant, "Content-Type": "application/json" },
        body: JSON.stringify({ report_type: "balance_sheet", locale: "ar", as_of_date: "2026-05-31" }),
      });
      assert.equal(csvRes.status, 200);
      const csvJson = (await csvRes.json()) as Record<string, unknown>;
      const csvContent = (csvJson["data"] as Record<string, unknown>)["csv_content"] as string;
      assert.ok(csvContent.startsWith("\uFEFF"));

      // Annual Close on May period (after running May depreciation & May FX revaluation)
      const mayDepr = await cmdReq(app, w.aeA, "POST", "/depreciation-runs", w.tokens.accountant, {
        fiscal_period_id: w.period2Id,
        run_date: "2026-05-31",
      });
      assert.equal(mayDepr.status, 201);
      const mayDeprId = (mayDepr.json["data"] as Record<string, unknown>)["id"] as string;
      assert.equal((await cmdReq(app, w.aeA, "POST", `/depreciation-runs/${mayDeprId}/transition`, w.tokens.admin, { action: "review" })).status, 200);
      assert.equal((await cmdReq(app, w.aeA, "POST", `/depreciation-runs/${mayDeprId}/transition`, w.tokens.admin, { action: "approve" })).status, 200);
      assert.equal((await cmdReq(app, w.aeA, "POST", `/depreciation-runs/${mayDeprId}/transition`, w.tokens.accountant, { action: "post", confirm_post: true })).status, 200);

      const mayFxProp = await cmdReq(app, w.aeA, "POST", "/exchange-rate-proposals", w.tokens.accountant, {
        from_currency: "EUR",
        to_currency: "USD",
        effective_date: "2026-05-31",
        proposed_rate: "1.220000",
        source: "May Closing Spot",
      });
      assert.equal(mayFxProp.status, 201);
      const mayFxPropId = (mayFxProp.json["data"] as Record<string, unknown>)["id"] as string;
      assert.equal((await cmdReq(app, w.aeA, "POST", `/exchange-rate-proposals/${mayFxPropId}/review`, w.tokens.admin, { decision: "approved", review_note: "Approved May spot" })).status, 200);

      const mayFxBatch = await cmdReq(app, w.aeA, "POST", "/fx-revaluations", w.tokens.accountant, {
        fiscal_period_id: w.period2Id,
        revaluation_date: "2026-05-31",
        exchange_rate_date: "2026-05-31",
        reversal_policy: "manual_or_explicit",
      });
      assert.equal(mayFxBatch.status, 201);
      const mayFxId = (mayFxBatch.json["data"] as Record<string, unknown>)["id"] as string;
      assert.equal((await cmdReq(app, w.aeA, "POST", `/fx-revaluations/${mayFxId}/transition`, w.tokens.admin, { action: "review" })).status, 200);
      assert.equal((await cmdReq(app, w.aeA, "POST", `/fx-revaluations/${mayFxId}/transition`, w.tokens.admin, { action: "approve" })).status, 200);
      assert.equal((await cmdReq(app, w.aeA, "POST", `/fx-revaluations/${mayFxId}/transition`, w.tokens.accountant, { action: "post", confirm_post: true })).status, 200);

      const annualClose = await cmdReq(app, w.aeA, "POST", `/fiscal-periods/${w.period2Id}/annual-close`, w.tokens.accountant, {
        closing_date: "2026-05-31",
        description: "Year-End Retained Earnings Closing",
      });
      assert.equal(annualClose.status, 201, `annualClose failed: ${JSON.stringify(annualClose.json)}`);

      const auditRes = await getReq(app, w.aeA, `/audit-events?limit=30`, w.tokens.accountant);
      assert.equal(auditRes.status, 200);
      const events = ((auditRes.json["data"] as Record<string, unknown>)["events"] as Array<Record<string, unknown>>);
      assert.ok(events.some((e) => e["action"] === "export.csv"));
      assert.ok(events.some((e) => e["action"] === "fiscal_period.lock"));
      assert.ok(events.some((e) => e["action"] === "fiscal_period.annual_close"));
    } finally {
      await db.close();
    }
  });

  it("enforces live 2-connection PostgreSQL FOR UPDATE period close serialization against concurrent JE posting (skips when DATABASE_URL is unset)", async (t) => {
    if (!process.env["DATABASE_URL"]) {
      t.skip("Multi-connection FOR UPDATE lock test runs under real TCP PostgreSQL (DATABASE_URL).");
      return;
    }
    const db = await createIsolatedDb("lock_race");
    try {
      await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      const w = await seedBatch3World(db.adminExec);
      const pool = db.pool!;

      const c1 = await pool.connect();
      const c2 = await pool.connect();
      try {
        // Transaction 1 locks period1 FOR UPDATE and closes it
        await c1.query("BEGIN");
        await c1.query("SET LOCAL ROLE mizan_app");
        await c1.query("SELECT set_config('app.accounting_entity_id', $1, true)", [w.aeA]);
        await c1.query(`SELECT status FROM public.fiscal_periods WHERE id = $1 FOR UPDATE`, [w.period1Id]);

        // Transaction 2 tries to post a JE into period1 while c1 holds FOR UPDATE -> MUST block until c1 updates/commits, then fail PERIOD_CLOSED!
        await c2.query("BEGIN");
        await c2.query("SET LOCAL ROLE mizan_app");
        await c2.query("SELECT set_config('app.accounting_entity_id', $1, true)", [w.aeA]);
        const jeId = randomUUID();
        const tx2Promise = c2.query(
          `INSERT INTO public.journal_entries (
             id, accounting_entity_id, site_id, document_number, entry_number,
             fiscal_period_id, entry_date, description, idempotency_key, request_hash,
             entity_name_snapshot, created_by_user_id, created_by_name, created_by_role,
             updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'JE-RACE-01',99,$4,'2026-04-10','Race Test','idem-race-1',repeat('a',64),'Alpha',$5,'Owner','owner',$5,'Owner')`,
          [jeId, w.aeA, w.siteA, w.period1Id, randomUUID()]
        );
        // Attach handler synchronously before any await so Node never observes an unhandledRejection while awaiting c1
        let tx2SettledBeforeCommit = false;
        const tx2Outcome = tx2Promise.then(
          (value) => {
            tx2SettledBeforeCommit = true;
            return { ok: true as const, value };
          },
          (reason: unknown) => {
            tx2SettledBeforeCommit = true;
            return { ok: false as const, reason };
          }
        );

        await new Promise((res) => setTimeout(res, 120));
        assert.equal(
          tx2SettledBeforeCommit,
          false,
          "Transaction 2 must remain blocked on Transaction 1 FOR UPDATE lock prior to COMMIT"
        );
        await c1.query(`UPDATE public.fiscal_periods SET status = 'closed' WHERE id = $1`, [w.period1Id]);
        assert.equal(
          tx2SettledBeforeCommit,
          false,
          "Transaction 2 must still block until Transaction 1 COMMIT releases the FOR UPDATE lock"
        );
        await c1.query("COMMIT");

        const tx2Result = await tx2Outcome;
        assert.equal(tx2Result.ok, false, "Transaction 2 must reject with PERIOD_CLOSED once Transaction 1 commits");
        assert.match(
          String((tx2Result.reason as { message?: string })?.message ?? tx2Result.reason),
          /PERIOD_CLOSED/
        );
        await c2.query("ROLLBACK").catch(() => undefined);
      } finally {
        c1.release();
        c2.release();
      }
    } finally {
      await db.close();
    }
  });
});
