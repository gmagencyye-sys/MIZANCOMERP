import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { Pool, type PoolClient } from "pg";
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
  withTenantAppTransaction,
  type PgSessionRunner,
} from "../src/db/pg-repository.js";
import { createMizanBackendApp } from "../src/http/app.js";
import type { TokenVerifier } from "../src/security/trusted-context.js";

/**
 * MIZAN ERP — Batch 2 V1.0 P2P & Inventory Full PostgreSQL + Concurrency Integration Suite
 *
 * Runs against:
 *  - Real PostgreSQL 16 & 17 (`DATABASE_URL` in CI, including genuine multi-connection parallel races)
 *  - Local embedded PostgreSQL (`PGlite`) when `DATABASE_URL` is unset
 *
 * Proves every Batch 2 functional, accounting, costing, RBAC, RLS, Maker-Checker,
 * and Subledger-to-GL Reconciliation (`AP = 0`, `INVENTORY = 0`, `CASH = 0`) invariant.
 */

interface IsolatedDb {
  readonly mode: "tcp-pg-pool" | "embedded-pglite";
  readonly adminExec: SqlExecutor;
  readonly runner: PgSessionRunner;
  close(): Promise<void>;
}

async function createIsolatedDb(label: string): Promise<IsolatedDb> {
  const dbUrl = process.env["DATABASE_URL"]?.trim();
  if (dbUrl) {
    const parsed = new URL(dbUrl);
    const tempDbName = `mizan_b2_${label}_${randomBytes(4).toString("hex")}`.toLowerCase();
    const maintUrl = new URL(dbUrl);
    maintUrl.pathname = "/postgres";

    let isClosing = false;
    const liveMaint = new Set<PoolClient>();
    const livePool = new Set<PoolClient>();

    const maintPool = new Pool({ connectionString: maintUrl.toString(), max: 2 });
    maintPool.on("connect", (c) => liveMaint.add(c));
    maintPool.on("remove", (c) => liveMaint.delete(c));
    maintPool.on("error", () => undefined);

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
    pool.on("connect", (c) => livePool.add(c));
    pool.on("remove", (c) => livePool.delete(c));
    pool.on("error", () => undefined);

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
      async close() {
        isClosing = true;
        await pool.end();
        const deadline = Date.now() + 4000;
        let rem = -1;
        while (Date.now() < deadline) {
          const r = await maintPool.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
            [tempDbName]
          );
          rem = r.rows[0]?.cnt ?? 0;
          if (rem === 0) break;
          await new Promise((res) => setTimeout(res, 50));
        }
        try {
          if (rem === 0) await maintPool.query(`DROP DATABASE IF EXISTS ${tempDbName}`);
          else await maintPool.query(`DROP DATABASE IF EXISTS ${tempDbName} WITH (FORCE)`);
        } finally {
          await maintPool.end();
        }
        void isClosing;
        void liveMaint;
        void livePool;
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

interface SeededFixture {
  readonly wsId: string;
  readonly aeA: string;
  readonly aeB: string;
  readonly siteA: string;
  readonly openPeriodId: string;
  readonly closedPeriodId: string;
  readonly cashAccountId: string;
  readonly bankAccountId: string;
  readonly arAccId: string;
  readonly apAccId: string;
  readonly invAccId: string;
  readonly grniAccId: string;
  readonly expAccId: string;
  readonly ppvAccId: string;
  readonly gainAccId: string;
  readonly lossAccId: string;
  readonly taxInputAccId: string;
  readonly recTaxRateId: string;
  readonly nonRecTaxRateId: string;
  readonly uomEaId: string;
  readonly itemFifoId: string;
  readonly itemWavgId: string;
  readonly whMainId: string;
  readonly whBranchId: string;
  readonly tokens: {
    readonly owner: string;
    readonly admin: string;
    readonly accountant: string;
    readonly operator: string;
    readonly viewer: string;
    readonly entityBOwner: string;
  };
  readonly verifier: TokenVerifier;
}

async function seedEntityFixture(adminExec: SqlExecutor): Promise<SeededFixture> {
  const wsId = randomUUID();
  const aeA = randomUUID();
  const aeB = randomUUID();
  const siteA = randomUUID();
  const openPeriodId = randomUUID();
  const closedPeriodId = randomUUID();

  const pOwner = randomUUID();
  const pAdmin = randomUUID();
  const pAccountant = randomUUID();
  const pOperator = randomUUID();
  const pViewer = randomUUID();
  const pEntityBOwner = randomUUID();

  const users = [
    { id: pOwner, uid: "uid-owner", u: "owner_a", name: "Owner Alpha", role: "owner", ae: aeA },
    { id: pAdmin, uid: "uid-admin", u: "admin_a", name: "Admin Checker", role: "admin", ae: aeA },
    { id: pAccountant, uid: "uid-acct", u: "acct_a", name: "Accountant Maker", role: "accountant", ae: aeA },
    { id: pOperator, uid: "uid-oper", u: "oper_a", name: "Warehouse Operator", role: "operator", ae: aeA },
    { id: pViewer, uid: "uid-view", u: "viewer_a", name: "Readonly Viewer", role: "viewer", ae: aeA },
    { id: pEntityBOwner, uid: "uid-owner-b", u: "owner_b", name: "Owner Beta", role: "owner", ae: aeB },
  ];
  for (const usr of users) {
    await adminExec.query(
      `INSERT INTO public.principals (id, firebase_uid, username, display_name, email, status)
       VALUES ($1, $2, $3, $4, $5, 'active')`,
      [usr.id, usr.uid, usr.u, usr.name, `${usr.u}@mizan.test`]
    );
  }

  await adminExec.query(
    `INSERT INTO public.workspaces (
       id, workspace_type, display_name,
       created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES ($1, 'organization', 'Mizan Test Workspace', $2, 'Owner Alpha', $2, 'Owner Alpha')`,
    [wsId, pOwner]
  );

  await adminExec.query(
    `INSERT INTO public.accounting_entities (
       id, workspace_id, entity_type, display_name, setup_state, base_currency_code, entity_timezone,
       created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES
       ($1, $3, 'business', 'Entity Alpha', 'configured', 'USD', 'UTC', $4, 'Owner Alpha', $4, 'Owner Alpha'),
       ($2, $3, 'business', 'Entity Beta', 'configured', 'USD', 'UTC', $5, 'Owner Beta', $5, 'Owner Beta')`,
    [aeA, aeB, wsId, pOwner, pEntityBOwner]
  );

  await adminExec.query(
    `INSERT INTO public.sites (id, accounting_entity_id, code, display_name, is_main, is_active)
     VALUES ($1, $2, 'HQ', 'Headquarters', true, true)`,
    [siteA, aeA]
  );

  for (const usr of users) {
    await adminExec.query(
      `INSERT INTO public.accounting_entity_memberships (accounting_entity_id, principal_id, role_code, status)
       VALUES ($1, $2, $3, 'active')`,
      [usr.ae, usr.id, usr.role]
    );
  }

  // Test currency USD (explicitly configured in test fixture; ZERO hardcoded default in app)
  await adminExec.query(
    `INSERT INTO public.currencies (accounting_entity_id, code, name, symbol, minor_unit_scale, display_scale, is_base)
     VALUES ($1, 'USD', 'US Dollar', '$', 2, 2, true),
            ($2, 'USD', 'US Dollar', '$', 2, 2, true)`,
    [aeA, aeB]
  );

  await adminExec.query(
    `INSERT INTO public.fiscal_periods (id, accounting_entity_id, code, name, start_date, end_date, status)
     VALUES ($1, $3, '2026-01', 'January 2026', '2026-01-01', '2026-01-31', 'closed'),
            ($2, $3, '2026-12', 'December 2026', '2026-12-01', '2026-12-31', 'open')`,
    [closedPeriodId, openPeriodId, aeA]
  );

  const cashGlAccId = randomUUID();
  const bankGlAccId = randomUUID();
  const arAccId = randomUUID();
  const apAccId = randomUUID();
  const invAccId = randomUUID();
  const grniAccId = randomUUID();
  const expAccId = randomUUID();
  const ppvAccId = randomUUID();
  const gainAccId = randomUUID();
  const lossAccId = randomUUID();
  const taxInputAccId = randomUUID();
  const salesRevAccId = randomUUID();
  const cogsAccId = randomUUID();

  const accounts: [string, string, string, string, string][] = [
    [cashGlAccId, "1010", "Main Cash", "asset", "debit"],
    [bankGlAccId, "1020", "Operating Bank", "asset", "debit"],
    [arAccId, "1200", "AR Control", "asset", "debit"],
    [invAccId, "1300", "Inventory Control", "asset", "debit"],
    [taxInputAccId, "1410", "Recoverable Input Tax", "asset", "debit"],
    [apAccId, "2100", "AP Control", "liability", "credit"],
    [grniAccId, "2150", "GRNI Control", "liability", "credit"],
    [salesRevAccId, "4000", "Sales Revenue", "revenue", "credit"],
    [gainAccId, "4910", "Inventory Gain", "revenue", "credit"],
    [cogsAccId, "5000", "COGS", "expense", "debit"],
    [expAccId, "5100", "Purchase Expense", "expense", "debit"],
    [ppvAccId, "5120", "Purchase Price Variance", "expense", "debit"],
    [lossAccId, "5130", "Inventory Loss", "expense", "debit"],
  ];
  for (const [id, code, name, cls, normalSide] of accounts) {
    await adminExec.query(
      `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, 'USD', true, true)`,
      [id, aeA, code, name, cls, normalSide]
    );
  }

  const maps: [string, string][] = [
    ["cash_control", cashGlAccId],
    ["bank_control", bankGlAccId],
    ["ar_control", arAccId],
    ["ap_control", apAccId],
    ["inventory_control", invAccId],
    ["grni_control", grniAccId],
    ["purchase_expense", expAccId],
    ["purchase_price_variance", ppvAccId],
    ["inventory_gain", gainAccId],
    ["inventory_loss", lossAccId],
    ["tax_input", taxInputAccId],
    ["sales_revenue", salesRevAccId],
    ["cogs", cogsAccId],
  ];
  for (const [k, accId] of maps) {
    await adminExec.query(
      `INSERT INTO public.posting_maps (accounting_entity_id, mapping_key, account_id, is_active, updated_by_user_id)
       VALUES ($1, $2, $3, true, $4)`,
      [aeA, k, accId, pOwner]
    );
  }

  // Seed cash & bank treasury accounts (linked to GL accounts)
  const cashAccountId = randomUUID();
  const bankAccountId = randomUUID();
  await adminExec.query(
    `INSERT INTO public.cash_accounts (id, accounting_entity_id, code, name, currency_code, ledger_account_id, is_active)
     VALUES ($1, $2, 'CSH-1', 'Main Cash Drawer', 'USD', $3, true)`,
    [cashAccountId, aeA, cashGlAccId]
  );
  await adminExec.query(
    `INSERT INTO public.bank_accounts (id, accounting_entity_id, code, name, bank_name, currency_code, ledger_account_id, is_active)
     VALUES ($1, $2, 'BNK-1', 'Operating Bank', 'First Global Bank', 'USD', $3, true)`,
    [bankAccountId, aeA, bankGlAccId]
  );

  // Seed tax rates: 1 recoverable (10% = 1000 bps) + 1 non-recoverable (5% = 500 bps) — CON-13
  const recTaxRateId = randomUUID();
  const nonRecTaxRateId = randomUUID();
  await adminExec.query(
    `INSERT INTO public.tax_rates (id, accounting_entity_id, code, name, rate_bps, is_input_recoverable, is_active, created_by_user_id)
     VALUES ($1, $3, 'IN-REC-10', 'Recoverable Input Tax 10%', 1000, true, true, $4),
            ($2, $3, 'IN-NONREC-5', 'Non-Recoverable Levy 5%', 500, false, true, $4)`,
    [recTaxRateId, nonRecTaxRateId, aeA, pOwner]
  );

  const uomEaId = randomUUID();
  await adminExec.query(
    `INSERT INTO public.units_of_measure (id, accounting_entity_id, code, name, unit_scale)
     VALUES ($1, $2, 'EA', 'Each', 0)`,
    [uomEaId, aeA]
  );

  const itemFifoId = randomUUID();
  const itemWavgId = randomUUID();
  await adminExec.query(
    `INSERT INTO public.items (id, accounting_entity_id, sku, name, uom_id, valuation_method, inventory_account_id, cogs_account_id, revenue_account_id, is_active)
     VALUES ($1, $3, 'SKU-FIFO-01', 'Industrial Valve FIFO', $4, 'fifo', $5, $6, $7, true),
            ($2, $3, 'SKU-WAVG-01', 'Copper Wire WAVG', $4, 'wavg', $5, $6, $7, true)`,
    [itemFifoId, itemWavgId, aeA, uomEaId, invAccId, cogsAccId, salesRevAccId]
  );

  const whMainId = randomUUID();
  const whBranchId = randomUUID();
  await adminExec.query(
    `INSERT INTO public.warehouses (id, accounting_entity_id, site_id, code, name, status, created_by_user_id, created_by_name, updated_by_user_id, updated_by_name)
     VALUES ($1, $3, $4, 'WH-MAIN', 'Main Warehouse', 'active', $5, 'Owner Alpha', $5, 'Owner Alpha'),
            ($2, $3, $4, 'WH-BR', 'Branch Warehouse', 'active', $5, 'Owner Alpha', $5, 'Owner Alpha')`,
    [whMainId, whBranchId, aeA, siteA, pOwner]
  );

  const tokenMap = new Map<string, { uid: string; email: string }>([
    ["tok-b2-owner-a", { uid: "uid-owner", email: "owner_a@mizan.test" }],
    ["tok-b2-admin-a", { uid: "uid-admin", email: "admin_a@mizan.test" }],
    ["tok-b2-acct-a", { uid: "uid-acct", email: "acct_a@mizan.test" }],
    ["tok-b2-oper-a", { uid: "uid-oper", email: "oper_a@mizan.test" }],
    ["tok-b2-view-a", { uid: "uid-view", email: "viewer_a@mizan.test" }],
    ["tok-b2-owner-b", { uid: "uid-owner-b", email: "owner_b@mizan.test" }],
  ]);

  const verifier: TokenVerifier = {
    async verifyBearerToken(token: string) {
      const hit = tokenMap.get(token);
      if (!hit) throw new Error("Invalid test token");
      return {
        firebaseUid: hit.uid,
        email: hit.email,
        signInProvider: "password",
      };
    },
  };

  return {
    wsId,
    aeA,
    aeB,
    siteA,
    openPeriodId,
    closedPeriodId,
    cashAccountId,
    bankAccountId,
    arAccId,
    apAccId,
    invAccId,
    grniAccId,
    expAccId,
    ppvAccId,
    gainAccId,
    lossAccId,
    taxInputAccId,
    recTaxRateId,
    nonRecTaxRateId,
    uomEaId,
    itemFifoId,
    itemWavgId,
    whMainId,
    whBranchId,
    tokens: {
      owner: "tok-b2-owner-a",
      admin: "tok-b2-admin-a",
      accountant: "tok-b2-acct-a",
      operator: "tok-b2-oper-a",
      viewer: "tok-b2-view-a",
      entityBOwner: "tok-b2-owner-b",
    },
    verifier,
  };
}

async function sendCommand(params: {
  app: ReturnType<typeof createMizanBackendApp>;
  method: "POST" | "PATCH" | "PUT";
  path: string;
  aeId: string;
  token: string;
  payload: Record<string, unknown>;
  idempotencyKey?: string;
  expectedVersion?: number;
  executionMode?: string;
}): Promise<{ status: number; json: Record<string, unknown> }> {
  const idem = params.idempotencyKey ?? `idem-${randomUUID()}`;
  const { requestHash } = computeCanonicalRequestHash({
    method: params.method,
    path: params.path,
    accountingEntityId: params.aeId,
    payload: params.payload,
    ...(params.expectedVersion !== undefined ? { expectedVersion: params.expectedVersion } : {}),
  });
  const envelope = {
    command_id: randomUUID(),
    execution_mode: params.executionMode ?? "CLOUD_LINKED_ONLINE_CENTRAL",
    schema_version: 1,
    ...(params.expectedVersion !== undefined ? { expected_version: params.expectedVersion } : {}),
    payload: params.payload,
  };
  const res = await params.app.request(params.path, {
    method: params.method,
    headers: {
      Authorization: `Bearer ${params.token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": idem,
      "X-Request-Hash": requestHash,
    },
    body: JSON.stringify(envelope),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

async function sendGet(
  app: ReturnType<typeof createMizanBackendApp>,
  path: string,
  token: string
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await app.request(path, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

describe("Batch 2 V1.0 — P2P & Inventory End-to-End PostgreSQL + Concurrency Suite", () => {
  it("runs clean 0001..0014 forward-only upgrade, idempotent re-run, and executes full P2P + Inventory cycle with AP/Inventory/Cash variance_minor = 0", async () => {
    const db = await createIsolatedDb("full_cycle");
    try {
      // 1. Clean upgrade 0001..0020 + idempotent re-run
      const firstRun = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(firstRun.length, 20, "Expected all 20 forward-only migrations to apply cleanly");
      assert.equal(firstRun.filter((m) => m.newlyApplied).length, 20);
      assert.ok(firstRun.some((m) => m.filename === "0014_p2p_and_inventory_operational_cycle.sql" && m.newlyApplied));

      const secondRun = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(secondRun.length, 20);
      assert.equal(secondRun.filter((m) => m.newlyApplied).length, 0, "Idempotent re-run must apply 0 migrations");

      // Verify ENABLE + FORCE RLS on all 9 new Batch 2 tables
      const rlsRes = await db.adminExec.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname IN (
             'supplier_remittance_change_requests', 'p2p_matching_tolerances',
             'goods_receipt_lines', 'supplier_invoice_disputes',
             'purchase_return_lines', 'supplier_payable_allocations',
             'stock_transfer_lines', 'stock_adjustments', 'stock_adjustment_lines'
           )`
      );
      assert.equal(rlsRes.rows.length, 9);
      for (const r of rlsRes.rows) {
        assert.equal(r.relrowsecurity, true, `${r.relname} must have ENABLE RLS`);
        assert.equal(r.relforcerowsecurity, true, `${r.relname} must have FORCE RLS`);
      }

      const fx = await seedEntityFixture(db.adminExec);
      const app = createMizanBackendApp({
        tokenVerifier: fx.verifier,
        membershipStore: createPgMembershipStore(db.runner),
        persistence: createPgPersistencePort(db.runner),
        allowedOrigins: ["http://127.0.0.1:4173"],
      });

      // =====================================================================
      // A. SUPPLIERS: Unified Party + Dual Role + Masking + Maker-Checker + Duplicate Tax Flag
      // =====================================================================
      const createSupRes = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/suppliers`,
        aeId: fx.aeA,
        token: fx.tokens.owner,
        payload: {
          code: "SUP-001",
          display_name: "Global Valves Supply LLC",
          party_role: "both",
          tax_number: "VAT-99887766",
          payment_terms_days: 30,
          preferred_currency_code: "USD",
          remittance_bank_name: "First Commercial Bank",
          remittance_iban: "AE440011223344556677889",
          remittance_account_number: "ACC-88776655",
          remittance_beneficiary_name: "Global Valves Supply LLC",
        },
      });
      assert.equal(createSupRes.status, 201, `Create supplier failed: ${JSON.stringify(createSupRes.json)}`);
      const supData = createSupRes.json["data"] as Record<string, unknown>;
      const supplierId = String(supData["id"]);
      assert.equal(supData["party_kind"], "both", "Unified Party supports dual customer+supplier role");
      assert.ok(String(supData["remittance_iban_masked"] ?? "").endsWith("7889"));

      // Viewer must receive masked/redacted remittance details (field-level masking)
      const viewerSupRes = await sendGet(app, `/api/v1/entities/${fx.aeA}/suppliers/${supplierId}`, fx.tokens.viewer);
      assert.equal(viewerSupRes.status, 200);
      const viewerSup = viewerSupRes.json["data"] as Record<string, unknown>;
      assert.notEqual(viewerSup["remittance_iban_masked"], "AE440011223344556677889");

      // Cross-AE denial (Entity B owner cannot access Entity A supplier -> 404 anti-enumeration)
      const crossAeRes = await sendGet(app, `/api/v1/entities/${fx.aeA}/suppliers/${supplierId}`, fx.tokens.entityBOwner);
      assert.equal(crossAeRes.status, 404);

      // Duplicate Tax ID creates flagged supplier for review instead of silent merge
      const dupTaxSupRes = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/suppliers`,
        aeId: fx.aeA,
        token: fx.tokens.owner,
        payload: {
          code: "SUP-002",
          display_name: "Global Valves Secondary",
          tax_number: "VAT-99887766",
          preferred_currency_code: "USD",
        },
      });
      assert.equal(dupTaxSupRes.status, 201, `Dup tax supplier failed: ${JSON.stringify(dupTaxSupRes.json)}`);
      const sup2Data = dupTaxSupRes.json["data"] as Record<string, unknown>;
      assert.equal(sup2Data["duplicate_tax_review_flag"], true);
      assert.notEqual(sup2Data["workspace_party_id"], supData["workspace_party_id"]);

      // Remittance Maker-Checker: Owner requests change -> Owner self-approval FORBIDDEN -> Admin approves
      const remReqRes = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/suppliers/${supplierId}/remittance-change-requests`,
        aeId: fx.aeA,
        token: fx.tokens.owner,
        payload: {
          proposed_bank_name: "Premier Bank",
          proposed_account_number: "ACC-99008877",
          proposed_iban: "AE990099887766554433221",
          proposed_beneficiary_name: "Global Valves Supply LLC",
          reason: "Verified supplier bank account migration",
        },
      });
      assert.equal(remReqRes.status, 201, `Remittance change request failed: ${JSON.stringify(remReqRes.json)}`);
      const remReqId = String((remReqRes.json["data"] as Record<string, unknown>)["id"]);

      const selfApproveRem = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/suppliers/remittance-change-requests/${remReqId}/review`,
        aeId: fx.aeA,
        token: fx.tokens.owner,
        payload: { decision: "approve", review_note: "Self try" },
      });
      assert.equal(selfApproveRem.status, 403, "Maker-Checker must forbid self-approval of remittance change");

      const adminApproveRem = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/suppliers/remittance-change-requests/${remReqId}/review`,
        aeId: fx.aeA,
        token: fx.tokens.admin,
        payload: { decision: "approve", review_note: "Verified bank letter" },
      });
      assert.equal(adminApproveRem.status, 200, `Admin approve remittance failed: ${JSON.stringify(adminApproveRem.json)}`);

      // =====================================================================
      // B. GOODS RECEIPTS (Inspect -> Partially Accept / Quarantine -> Post GRNI -> Replay -> Reverse)
      // =====================================================================
      const grIdemKey = `gr-create-${randomUUID()}`;
      const grCreateRes = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/goods-receipts`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        idempotencyKey: grIdemKey,
        payload: {
          party_link_id: supplierId,
          warehouse_id: fx.whMainId,
          site_id: fx.siteA,
          fiscal_period_id: fx.openPeriodId,
          receipt_date: "2026-12-10",
          currency_code: "USD",
          external_po_reference: "EXT-PO-2026-01",
          notes: "DN-8899",
          lines: [
            {
              item_id: fx.itemFifoId,
              uom_id: fx.uomEaId,
              received_qty_scaled: "10",
              unit_cost_minor: "1000",
            },
          ],
        },
      });
      assert.equal(grCreateRes.status, 201, `GR create failed: ${JSON.stringify(grCreateRes.json)}`);
      const grData = grCreateRes.json["data"] as Record<string, unknown>;
      const grId = String(grData["id"]);
      const grLineId = String(((grData["lines"] as Record<string, unknown>[])[0])!["id"]);

      // Duplicate Goods Receipt create with same Idempotency-Key replays cleanly
      const grReplay = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/goods-receipts`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        idempotencyKey: grIdemKey,
        payload: {
          party_link_id: supplierId,
          warehouse_id: fx.whMainId,
          site_id: fx.siteA,
          fiscal_period_id: fx.openPeriodId,
          receipt_date: "2026-12-10",
          currency_code: "USD",
          external_po_reference: "EXT-PO-2026-01",
          notes: "DN-8899",
          lines: [
            {
              item_id: fx.itemFifoId,
              uom_id: fx.uomEaId,
              received_qty_scaled: "10",
              unit_cost_minor: "1000",
            },
          ],
        },
      });
      assert.equal(grReplay.status, 200);
      assert.equal((grReplay.json["data"] as Record<string, unknown>)["id"], grId);

      // Inspect: 8 accepted, 2 rejected (quarantined)
      const grInspectRes = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/goods-receipts/${grId}/inspect`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        expectedVersion: 1,
        payload: {
          lines: [
            {
              line_id: grLineId,
              accepted_qty_scaled: "8",
              rejected_qty_scaled: "2",
              rejection_reason: "Damaged seal on 2 units",
            },
          ],
          notes: "QC inspected with 2 quarantine units",
        },
      });
      assert.equal(grInspectRes.status, 200);
      assert.equal((grInspectRes.json["data"] as Record<string, unknown>)["workflow_status"], "inspected");

      // Decide by independent approver (Admin) -> partially_accepted
      const grDecideRes = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/goods-receipts/${grId}/decide`,
        aeId: fx.aeA,
        token: fx.tokens.admin,
        expectedVersion: 2,
        payload: { decision: "accept", notes: "Approved 8 units; 2 quarantined" },
      });
      assert.equal(grDecideRes.status, 200);
      assert.equal((grDecideRes.json["data"] as Record<string, unknown>)["workflow_status"], "partially_accepted");

      // Post Goods Receipt -> Dr Inventory 8000 / Cr GRNI 8000 (2 quarantined units excluded!)
      const grPostKey = `gr-post-${randomUUID()}`;
      const grPostRes = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/goods-receipts/${grId}/post`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        idempotencyKey: grPostKey,
        expectedVersion: 3,
        payload: { notes: "Post accepted stock" },
      });
      assert.equal(grPostRes.status, 200, `GR post failed: ${JSON.stringify(grPostRes.json)}`);
      const grPostData = grPostRes.json["data"] as Record<string, unknown>;
      assert.equal(grPostData["total_accepted_base_minor"], "8000");

      // Verify stock = 8 (quarantine 2 NOT in available stock or cost layers)
      const stockAfterGr = await sendGet(app, `/api/v1/entities/${fx.aeA}/stock?warehouse_id=${fx.whMainId}`, fx.tokens.owner);
      assert.equal(stockAfterGr.status, 200);
      const balancesAfterGr = (stockAfterGr.json["data"] as Record<string, unknown>)["balances"] as Record<string, unknown>[];
      const fifoBal = balancesAfterGr.find((b) => b["item_id"] === fx.itemFifoId);
      assert.equal(fifoBal?.["on_hand_qty_scaled"], "8");

      // Also test Goods Receipt Reversal on a second small GR
      const grRevTarget = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/goods-receipts`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId,
          warehouse_id: fx.whMainId,
          fiscal_period_id: fx.openPeriodId,
          receipt_date: "2026-12-10",
          currency_code: "USD",
          lines: [
            {
              item_id: fx.itemFifoId,
              uom_id: fx.uomEaId,
              received_qty_scaled: "2",
              unit_cost_minor: "1000",
            },
          ],
        },
      });
      assert.equal(grRevTarget.status, 201, `GR2 create failed: ${JSON.stringify(grRevTarget.json)}`);
      const gr2Id = String((grRevTarget.json["data"] as Record<string, unknown>)["id"]);
      const gr2LineId = String((((grRevTarget.json["data"] as Record<string, unknown>)["lines"] as Record<string, unknown>[])[0])!["id"]);
      assert.equal((await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts/${gr2Id}/inspect`, aeId: fx.aeA, token: fx.tokens.accountant,
        payload: { lines: [{ line_id: gr2LineId, accepted_qty_scaled: "2", rejected_qty_scaled: "0" }] },
      })).status, 200);
      assert.equal((await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts/${gr2Id}/decide`, aeId: fx.aeA, token: fx.tokens.admin,
        payload: { decision: "accept" },
      })).status, 200);
      assert.equal((await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts/${gr2Id}/post`, aeId: fx.aeA, token: fx.tokens.accountant,
        payload: {},
      })).status, 200);
      const gr2RevRes = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/goods-receipts/${gr2Id}/reverse`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          fiscal_period_id: fx.openPeriodId,
          reversal_date: "2026-12-11",
          reason: "Duplicate delivery returned before invoicing",
        },
      });
      assert.equal(gr2RevRes.status, 201);
      assert.equal((gr2RevRes.json["data"] as Record<string, unknown>)["reversal_of_id"], gr2Id);

      // =====================================================================
      // C. CONFIGURABLE MATCHING TOLERANCES (CON-13) + SUPPLIER INVOICES
      // =====================================================================
      const unconfTol = await sendGet(app, `/api/v1/entities/${fx.aeA}/matching-tolerances`, fx.tokens.owner);
      assert.equal(unconfTol.status, 200);
      assert.equal((unconfTol.json["data"] as Record<string, unknown>)["configured"], false, "CON-13: zero hardcoded tolerances");

      const setTol = await sendCommand({
        app,
        method: "PUT",
        path: `/api/v1/entities/${fx.aeA}/matching-tolerances`,
        aeId: fx.aeA,
        token: fx.tokens.owner,
        payload: {
          qty_tolerance_bps: 0,
          price_tolerance_bps: 100, // 1%
          tax_tolerance_minor: "50",
          require_maker_checker_above_minor: "1000",
          block_payment_on_hold: true,
        },
      });
      assert.equal(setTol.status, 200, `Set tolerances failed: ${JSON.stringify(setTol.json)}`);

      // Create Supplier Invoice linked to GR line with 10% price variance (1100 vs 1000) + Recoverable Tax 10%
      const inv1Res = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/supplier-invoices`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId,
          fiscal_period_id: fx.openPeriodId,
          supplier_reference: "INV-2026-001",
          supplier_invoice_date: "2026-12-11",
          issue_date: "2026-12-11",
          due_date: "2027-01-10",
          currency_code: "USD",
          exchange_rate: "1.000000",
          lines: [
            {
              line_kind: "stock",
              goods_receipt_line_id: grLineId,
              item_id: fx.itemFifoId,
              uom_id: fx.uomEaId,
              unit_scale: 0,
              description: "Industrial Valve FIFO (8 accepted)",
              quantity_scaled: "8",
              unit_cost_minor: "1100", // +10% variance over GR unit_cost 1000
              tax_rate_id: fx.recTaxRateId,
            },
          ],
        },
      });
      assert.equal(inv1Res.status, 201, `Inv1 create failed: ${JSON.stringify(inv1Res.json)}`);
      const inv1Id = String((inv1Res.json["data"] as Record<string, unknown>)["id"]);

      // Normalized duplicate supplier reference MUST be rejected (409)
      const dupInvRef = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/supplier-invoices`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId,
          fiscal_period_id: fx.openPeriodId,
          supplier_reference: "  inv - 2026 - 001 ",
          supplier_invoice_date: "2026-12-11",
          issue_date: "2026-12-11",
          due_date: "2027-01-10",
          currency_code: "USD",
          lines: [
            {
              line_kind: "service",
              description: "Duplicate ref check",
              quantity_scaled: "1",
              unit_scale: 0,
              unit_cost_minor: "500",
            },
          ],
        },
      });
      assert.equal(dupInvRef.status, 409, "Normalized duplicate supplier invoice reference must fail with 409");

      // Match invoice -> detects PRICE_VARIANCE exception!
      const matchRes = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/supplier-invoices/${inv1Id}/match`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {},
      });
      assert.equal(matchRes.status, 200, `Match inv1 failed: ${JSON.stringify(matchRes.json)}`);
      const matchData = matchRes.json["data"] as Record<string, unknown>;
      assert.equal(matchData["workflow_status"], "exception");
      const exceptions = matchData["match_exceptions"] as Record<string, unknown>[];
      assert.ok(exceptions.some((e) => e["code"] === "PRICE_TOLERANCE_EXCEEDED"));

      // Posting exception invoice before override approval MUST fail (409)
      const postBeforeApprove = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/supplier-invoices/${inv1Id}/post`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {},
      });
      assert.equal(postBeforeApprove.status, 409);

      // Maker-Checker: Admin (independent from Accountant maker) approves variance override
      const approveInv1 = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/supplier-invoices/${inv1Id}/approve`,
        aeId: fx.aeA,
        token: fx.tokens.admin,
        payload: { approval_note: "Approved contracted price uplift" },
      });
      assert.equal(approveInv1.status, 200, `Approve inv1 failed: ${JSON.stringify(approveInv1.json)}`);

      // Post Supplier Invoice #1 -> Dr GRNI 8000, Dr PPV 800, Dr Input Tax 880, Cr AP Control 9680
      const postInv1Key = `inv1-post-${randomUUID()}`;
      const postInv1 = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/supplier-invoices/${inv1Id}/post`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        idempotencyKey: postInv1Key,
        payload: {},
      });
      assert.equal(postInv1.status, 200, `Post inv1 failed: ${JSON.stringify(postInv1.json)}`);

      // Second invoice: Non-recoverable tax service invoice (CON-13: tax goes into expense, NOT tax_input)
      const inv2Res = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/supplier-invoices`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId,
          fiscal_period_id: fx.openPeriodId,
          supplier_reference: "SRV-2026-002",
          supplier_invoice_date: "2026-12-12",
          issue_date: "2026-12-12",
          due_date: "2027-01-11",
          currency_code: "USD",
          lines: [
            {
              line_kind: "service",
              description: "Freight & Customs Handling",
              quantity_scaled: "1",
              unit_scale: 0,
              unit_cost_minor: "2000",
              tax_rate_id: fx.nonRecTaxRateId, // 5% non-recoverable -> 100 absorbed into expense
            },
          ],
        },
      });
      assert.equal(inv2Res.status, 201, `Inv2 create failed: ${JSON.stringify(inv2Res.json)}`);
      const inv2Id = String((inv2Res.json["data"] as Record<string, unknown>)["id"]);
      assert.equal((await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/supplier-invoices/${inv2Id}/match`, aeId: fx.aeA, token: fx.tokens.accountant, payload: {},
      })).status, 200);
      assert.equal((await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/supplier-invoices/${inv2Id}/approve`, aeId: fx.aeA, token: fx.tokens.admin, payload: {},
      })).status, 200);
      assert.equal((await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/supplier-invoices/${inv2Id}/post`, aeId: fx.aeA, token: fx.tokens.accountant, payload: {},
      })).status, 200);

      // Verify zero duplicate stock movement after invoice posting (still 8 on hand)
      const stockAfterInv = await sendGet(app, `/api/v1/entities/${fx.aeA}/stock?warehouse_id=${fx.whMainId}`, fx.tokens.owner);
      const balAfterInv = ((stockAfterInv.json["data"] as Record<string, unknown>)["balances"] as Record<string, unknown>[]).find(
        (b) => b["item_id"] === fx.itemFifoId
      );
      assert.equal(balAfterInv?.["on_hand_qty_scaled"], "8");

      // =====================================================================
      // D. PURCHASE RETURNS (Partial + Over-Return Rejection + WAVG + Valuation Immutability)
      // =====================================================================
      const pr1Res = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/purchase-returns`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId,
          goods_receipt_id: grId,
          supplier_invoice_id: inv1Id,
          fiscal_period_id: fx.openPeriodId,
          return_date: "2026-12-12",
          currency_code: "USD",
          goods_condition: "defective",
          reason: "2 valves failed pressure bench test",
          lines: [
            {
              goods_receipt_line_id: grLineId,
              item_id: fx.itemFifoId,
              warehouse_id: fx.whMainId,
              unit_scale: 0,
              quantity_scaled: "2",
            },
          ],
        },
      });
      assert.equal(pr1Res.status, 201, `PR1 create failed: ${JSON.stringify(pr1Res.json)}`);
      const pr1Id = String((pr1Res.json["data"] as Record<string, unknown>)["id"]);

      for (const [target_status, tok] of [
        ["requested", fx.tokens.accountant],
        ["approved", fx.tokens.admin],
        ["dispatched", fx.tokens.accountant],
        ["received", fx.tokens.accountant],
      ] as const) {
        const tr = await sendCommand({
          app,
          method: "POST",
          path: `/api/v1/entities/${fx.aeA}/purchase-returns/${pr1Id}/transition`,
          aeId: fx.aeA,
          token: tok,
          payload: { target_status },
        });
        assert.equal(tr.status, 200, `Purchase return transition to ${target_status} failed: ${JSON.stringify(tr.json)}`);
      }

      const pr1Post = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/purchase-returns/${pr1Id}/post`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: { supplier_note_reference: "SUP-CN-2026-01" },
      });
      assert.equal(pr1Post.status, 200, `PR1 post failed: ${JSON.stringify(pr1Post.json)}`);

      // Over-return rejection (7 > remaining 6 accepted units)
      const overRet = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/purchase-returns`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId,
          goods_receipt_id: grId,
          supplier_invoice_id: inv1Id,
          fiscal_period_id: fx.openPeriodId,
          return_date: "2026-12-12",
          currency_code: "USD",
          goods_condition: "defective",
          reason: "Over return test",
          lines: [
            {
              goods_receipt_line_id: grLineId,
              item_id: fx.itemFifoId,
              warehouse_id: fx.whMainId,
              unit_scale: 0,
              quantity_scaled: "7",
            },
          ],
        },
      });
      assert.equal(overRet.status, 409, "Over-return exceeding remaining accepted quantity must be rejected");

      // WAVG costing test: 2 GRs at 1000 and 2000 -> WAVG 1500
      const wavgGr1 = await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts`, aeId: fx.aeA, token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId, warehouse_id: fx.whMainId, fiscal_period_id: fx.openPeriodId, receipt_date: "2026-12-10", currency_code: "USD",
          lines: [{ item_id: fx.itemWavgId, uom_id: fx.uomEaId, received_qty_scaled: "10", unit_cost_minor: "1000" }],
        },
      });
      assert.equal(wavgGr1.status, 201);
      const wGr1Id = String((wavgGr1.json["data"] as Record<string, unknown>)["id"]);
      const wGr1LineId = String((((wavgGr1.json["data"] as Record<string, unknown>)["lines"] as Record<string, unknown>[])[0])!["id"]);
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts/${wGr1Id}/inspect`, aeId: fx.aeA, token: fx.tokens.accountant, payload: { lines: [{ line_id: wGr1LineId, accepted_qty_scaled: "10", rejected_qty_scaled: "0" }] } });
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts/${wGr1Id}/decide`, aeId: fx.aeA, token: fx.tokens.admin, payload: { decision: "accept" } });
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts/${wGr1Id}/post`, aeId: fx.aeA, token: fx.tokens.accountant, payload: {} });

      const wavgGr2 = await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts`, aeId: fx.aeA, token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId, warehouse_id: fx.whMainId, fiscal_period_id: fx.openPeriodId, receipt_date: "2026-12-11", currency_code: "USD",
          lines: [{ item_id: fx.itemWavgId, uom_id: fx.uomEaId, received_qty_scaled: "10", unit_cost_minor: "2000" }],
        },
      });
      assert.equal(wavgGr2.status, 201);
      const wGr2Id = String((wavgGr2.json["data"] as Record<string, unknown>)["id"]);
      const wGr2LineId = String((((wavgGr2.json["data"] as Record<string, unknown>)["lines"] as Record<string, unknown>[])[0])!["id"]);
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts/${wGr2Id}/inspect`, aeId: fx.aeA, token: fx.tokens.accountant, payload: { lines: [{ line_id: wGr2LineId, accepted_qty_scaled: "10", rejected_qty_scaled: "0" }] } });
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts/${wGr2Id}/decide`, aeId: fx.aeA, token: fx.tokens.admin, payload: { decision: "accept" } });
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts/${wGr2Id}/post`, aeId: fx.aeA, token: fx.tokens.accountant, payload: {} });

      // Negative stock rejection (adjust out 50 when only 20 exist)
      const negAdj = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/adjustments`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          warehouse_id: fx.whMainId,
          fiscal_period_id: fx.openPeriodId,
          adjustment_date: "2026-12-12",
          reason: "Negative stock guard test",
          lines: [{ item_id: fx.itemWavgId, quantity_delta_scaled: "-50" }],
        },
      });
      assert.equal(negAdj.status, 409, "Negative stock must be rejected (OD-05)");

      // Valuation method immutability after stock movement (enforced by 0013 trigger)
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, fx.aeA, async (tx) => {
            await tx.query(
              `UPDATE public.items SET valuation_method = 'fifo' WHERE accounting_entity_id = $1 AND id = $2`,
              [fx.aeA, fx.itemWavgId]
            );
          }),
        /ITEM_IMMUTABLE_AFTER_STOCK_MOVEMENT/
      );

      // =====================================================================
      // E. SUPPLIER DEBIT NOTES (Double-Application Guard + Zero Stock Movement)
      // =====================================================================
      const dblDn = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/supplier-debit-notes`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId,
          supplier_invoice_id: inv1Id,
          purchase_return_id: pr1Id,
          fiscal_period_id: fx.openPeriodId,
          issue_date: "2026-12-12",
          currency_code: "USD",
          debit_note_kind: "return_linked",
          amount_minor: "2200",
          reason: "Attempt double AP reduction for already posted return",
        },
      });
      assert.equal(dblDn.status, 409, "Must reject debit note double-application on an already posted purchase return");

      // Legitimate price-variance supplier debit note (reduces AP by 500 + 50 tax = 550; ZERO stock movement)
      const sdnRes = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/supplier-debit-notes`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId,
          supplier_invoice_id: inv1Id,
          fiscal_period_id: fx.openPeriodId,
          issue_date: "2026-12-12",
          currency_code: "USD",
          debit_note_kind: "price_variance",
          amount_minor: "500",
          tax_minor: "50",
          is_tax_recoverable: true,
          reason: "Supplier agreed 5.00 unit rebate",
        },
      });
      assert.equal(sdnRes.status, 201, `SDN create failed: ${JSON.stringify(sdnRes.json)}`);

      // =====================================================================
      // F. SUPPLIER PAYMENTS, ON-HOLD GUARD, MULTI-INVOICE ALLOCATION & OVER-ALLOCATION REJECTION
      // =====================================================================
      // Put supplier on_hold -> payment creation MUST be blocked
      assert.equal((await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/suppliers/${supplierId}/lifecycle`, aeId: fx.aeA, token: fx.tokens.admin,
        payload: { target_status: "on_hold", reason: "Compliance hold test" },
      })).status, 200);

      const blockedPay = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/payments`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId,
          fiscal_period_id: fx.openPeriodId,
          payment_date: "2026-12-13",
          payment_method: "bank_transfer",
          bank_account_id: fx.bankAccountId,
          currency_code: "USD",
          amount_minor: "1000",
        },
      });
      assert.equal(blockedPay.status, 409, "Payment to on_hold supplier must be blocked");

      // Reactivate supplier
      assert.equal((await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/suppliers/${supplierId}/lifecycle`, aeId: fx.aeA, token: fx.tokens.admin,
        payload: { target_status: "active", reason: "Hold cleared" },
      })).status, 200);

      // Create & approve & post supplier payment of 5000 minor covering both inv1 and inv2
      const payCreate = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/payments`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId,
          fiscal_period_id: fx.openPeriodId,
          payment_date: "2026-12-13",
          payment_method: "bank_transfer",
          bank_account_id: fx.bankAccountId,
          external_reference: "WIRE-2026-771",
          currency_code: "USD",
          amount_minor: "5000",
        },
      });
      assert.equal(payCreate.status, 201, `Payment create failed: ${JSON.stringify(payCreate.json)}`);
      const paymentId = String((payCreate.json["data"] as Record<string, unknown>)["id"]);

      assert.equal((await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/payments/${paymentId}/approve`, aeId: fx.aeA, token: fx.tokens.admin, payload: {},
      })).status, 200);

      const payPostKey = `pay-post-${randomUUID()}`;
      const payPost = await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/payments/${paymentId}/post`, aeId: fx.aeA, token: fx.tokens.accountant, idempotencyKey: payPostKey, payload: {},
      });
      assert.equal(payPost.status, 200, `Payment post failed: ${JSON.stringify(payPost.json)}`);

      // Replay payment post -> 200 idempotent replay
      const payReplay = await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/payments/${paymentId}/post`, aeId: fx.aeA, token: fx.tokens.accountant, idempotencyKey: payPostKey, payload: {},
      });
      assert.equal(payReplay.status, 200);

      // Count JE rows before allocation so we prove allocation creates ZERO duplicate cash GL entries
      const jeCountBeforeAlloc = Number(
        (await db.adminExec.query<{ c: string }>(`SELECT count(*)::text AS c FROM public.journal_entries WHERE accounting_entity_id = $1`, [fx.aeA])).rows[0]!.c
      );

      // Preview FIFO allocation
      const previewRes = await app.request(`/api/v1/entities/${fx.aeA}/payable-allocations/preview`, {
        method: "POST",
        headers: { Authorization: `Bearer ${fx.tokens.accountant}`, "Content-Type": "application/json" },
        body: JSON.stringify({ party_link_id: supplierId, currency_code: "USD", amount_minor: "5000", strategy: "fifo" }),
      });
      assert.equal(previewRes.status, 200);

      // Over-allocation rejection (6000 > payment 5000)
      const overAlloc = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/payable-allocations`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          payment_id: paymentId,
          allocations: [{ supplier_invoice_id: inv1Id, allocated_minor: "6000" }],
        },
      });
      assert.equal(overAlloc.status, 409, "Over-allocation exceeding payment amount must fail with 409");

      // Multi-invoice allocation: 3500 to inv1 + 1500 to inv2 = 5000
      const applyAlloc = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/payable-allocations`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          payment_id: paymentId,
          allocations: [
            { supplier_invoice_id: inv1Id, allocated_minor: "3500" },
            { supplier_invoice_id: inv2Id, allocated_minor: "1500" },
          ],
        },
      });
      assert.equal(applyAlloc.status, 201, `Apply alloc failed: ${JSON.stringify(applyAlloc.json)}`);

      const jeCountAfterAlloc = Number(
        (await db.adminExec.query<{ c: string }>(`SELECT count(*)::text AS c FROM public.journal_entries WHERE accounting_entity_id = $1`, [fx.aeA])).rows[0]!.c
      );
      assert.equal(jeCountAfterAlloc, jeCountBeforeAlloc, "Payable allocation must NOT post duplicate cash/bank GL entry");

      // =====================================================================
      // G. STOCK TRANSFERS (Partial Receive + Duplicate Receive Block + Value Conservation)
      // =====================================================================
      const jeCountBeforeTrn = jeCountAfterAlloc;
      const trnCreate = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/transfers`,
        aeId: fx.aeA,
        token: fx.tokens.operator,
        payload: {
          from_warehouse_id: fx.whMainId,
          to_warehouse_id: fx.whBranchId,
          transfer_date: "2026-12-13",
          in_transit_location_code: "TRUCK-01",
          lines: [{ item_id: fx.itemFifoId, uom_id: fx.uomEaId, requested_qty_scaled: "4" }],
        },
      });
      assert.equal(trnCreate.status, 201);
      const trnId = String((trnCreate.json["data"] as Record<string, unknown>)["id"]);
      const trnLineId = String((((trnCreate.json["data"] as Record<string, unknown>)["lines"] as Record<string, unknown>[])[0])!["id"]);

      assert.equal((await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/transfers/${trnId}/approve`, aeId: fx.aeA, token: fx.tokens.admin, payload: { reserve_stock: true },
      })).status, 200);
      assert.equal((await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/transfers/${trnId}/dispatch`, aeId: fx.aeA, token: fx.tokens.owner, payload: {},
      })).status, 200);

      // Partial receive 2 of 4
      const rcvPart = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/transfers/${trnId}/receive`,
        aeId: fx.aeA,
        token: fx.tokens.owner,
        payload: { lines: [{ line_id: trnLineId, receive_qty_scaled: "2" }], close_transfer: false },
      });
      assert.equal(rcvPart.status, 200);
      assert.equal((rcvPart.json["data"] as Record<string, unknown>)["workflow_status"], "partially_received");

      // Receive remaining 2 of 4 -> closed
      const rcvRest = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/transfers/${trnId}/receive`,
        aeId: fx.aeA,
        token: fx.tokens.owner,
        payload: { lines: [{ line_id: trnLineId, receive_qty_scaled: "2" }], close_transfer: true },
      });
      assert.equal(rcvRest.status, 200);
      assert.equal((rcvRest.json["data"] as Record<string, unknown>)["workflow_status"], "closed");

      // Duplicate receive attempt MUST fail (409)
      const dupRcv = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/transfers/${trnId}/receive`,
        aeId: fx.aeA,
        token: fx.tokens.owner,
        payload: { lines: [{ line_id: trnLineId, receive_qty_scaled: "1" }] },
      });
      assert.equal(dupRcv.status, 409, "Duplicate transfer receive must be blocked");

      const jeCountAfterTrn = Number(
        (await db.adminExec.query<{ c: string }>(`SELECT count(*)::text AS c FROM public.journal_entries WHERE accounting_entity_id = $1`, [fx.aeA])).rows[0]!.c
      );
      assert.equal(jeCountAfterTrn, jeCountBeforeTrn, "Normal single-AE transfer must create ZERO unwarranted GL entries");

      // =====================================================================
      // H. STOCK COUNTS (Stale Snapshot -> Recount Required -> Maker-Checker -> Adjustment GL)
      // =====================================================================
      const cntCreate = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/counts`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          warehouse_id: fx.whBranchId,
          fiscal_period_id: fx.openPeriodId,
          count_date: "2026-12-14",
          item_ids: [fx.itemFifoId],
        },
      });
      assert.equal(cntCreate.status, 201);
      const countId = String((cntCreate.json["data"] as Record<string, unknown>)["id"]);

      // First count records 4
      assert.equal((await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/counts/${countId}/lines`,
        aeId: fx.aeA,
        token: fx.tokens.operator,
        payload: { pass: "first", lines: [{ item_id: fx.itemFifoId, counted_qty_scaled: "4" }] },
      })).status, 200);

      // Introduce an intervening movement on WH-BRANCH (+1 EA via direct adjustment) to make snapshot stale!
      const interveningAdj = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/adjustments`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: {
          warehouse_id: fx.whBranchId,
          fiscal_period_id: fx.openPeriodId,
          adjustment_date: "2026-12-14",
          reason: "Found extra unit before count close",
          lines: [{ item_id: fx.itemFifoId, quantity_delta_scaled: "1", unit_cost_minor: "1000" }],
        },
      });
      assert.equal(interveningAdj.status, 201, `Intervening adj failed: ${JSON.stringify(interveningAdj.json)}`);

      // Reviewing count detects stale snapshot -> transitions to recount_required!
      const staleReview = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/counts/${countId}/review`,
        aeId: fx.aeA,
        token: fx.tokens.accountant,
        payload: { decision: "review" },
      });
      assert.equal(staleReview.status, 200, `Stale review failed: ${JSON.stringify(staleReview.json)}`);
      assert.equal((staleReview.json["data"] as Record<string, unknown>)["workflow_status"], "recount_required");

      // Approval blocked while recount_required
      const blockedApprove = await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/counts/${countId}/review`,
        aeId: fx.aeA,
        token: fx.tokens.admin,
        payload: { decision: "approve" },
      });
      assert.equal(blockedApprove.status, 409, "Cannot approve stock count with stale snapshot");

      // Recount with refresh_snapshot_if_recount=true: refreshed system qty = 5, counted = 6 -> +1 gain
      assert.equal((await sendCommand({
        app,
        method: "POST",
        path: `/api/v1/entities/${fx.aeA}/counts/${countId}/lines`,
        aeId: fx.aeA,
        token: fx.tokens.operator,
        payload: {
          pass: "recount",
          refresh_snapshot_if_recount: true,
          lines: [{ item_id: fx.itemFifoId, counted_qty_scaled: "6", reason: "Recount confirmed +1 unit" }],
        },
      })).status, 200);

      assert.equal((await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/counts/${countId}/review`, aeId: fx.aeA, token: fx.tokens.accountant, payload: { decision: "review" },
      })).status, 200);

      // Maker-Checker: Admin (independent from Accountant creator & Operator counter) approves
      assert.equal((await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/counts/${countId}/review`, aeId: fx.aeA, token: fx.tokens.admin, payload: { decision: "approve" },
      })).status, 200);

      // Post variance -> creates Append-Only Stock Adjustment + balanced Inventory Gain GL
      const cntPost = await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/counts/${countId}/post`, aeId: fx.aeA, token: fx.tokens.accountant, payload: { reason: "Post verified count variance" },
      });
      assert.equal(cntPost.status, 200, `Count post failed: ${JSON.stringify(cntPost.json)}`);

      // =====================================================================
      // REPORTS & FAIL-CLOSED RECONCILIATION (AP = 0, INVENTORY = 0, CASH = 0)
      // =====================================================================
      const agingRes = await sendGet(app, `/api/v1/entities/${fx.aeA}/payables?as_of_date=2026-12-15`, fx.tokens.owner);
      assert.equal(agingRes.status, 200);
      assert.ok(BigInt(String((agingRes.json["data"] as Record<string, unknown>)["total_open_payable_minor"])) > 0n);

      const stmtRes = await sendGet(app, `/api/v1/entities/${fx.aeA}/suppliers/${supplierId}/statement`, fx.tokens.owner);
      assert.equal(stmtRes.status, 200);

      const valRes = await sendGet(app, `/api/v1/entities/${fx.aeA}/valuation`, fx.tokens.owner);
      assert.equal(valRes.status, 200);
      const valData = valRes.json["data"] as Record<string, unknown>;
      assert.equal(valData["cost_visible"], true);

      // Viewer must NOT see cost figures in valuation
      const viewerVal = await sendGet(app, `/api/v1/entities/${fx.aeA}/valuation`, fx.tokens.viewer);
      assert.equal(viewerVal.status, 200);
      assert.equal((viewerVal.json["data"] as Record<string, unknown>)["cost_visible"], false);

      // Strict Fail-Closed Subledger-to-GL Reconciliation Gate
      const reconRes = await sendGet(
        app,
        `/api/v1/entities/${fx.aeA}/reconciliation/subledger-to-gl?strict=true`,
        fx.tokens.owner
      );
      assert.equal(reconRes.status, 200, `Strict reconciliation failed: ${JSON.stringify(reconRes.json)}`);
      const reconData = reconRes.json["data"] as {
        overall_status: string;
        rows: { subledger_code: string; variance_minor: string; reconciled: boolean; subledger_minor: string; gl_minor: string }[];
      };
      assert.equal(reconData.overall_status, "RECONCILED");
      for (const code of ["AR", "AP", "INVENTORY", "CASH"]) {
        const row = reconData.rows.find((r) => r.subledger_code === code);
        assert.ok(row, `Missing reconciliation row for ${code}`);
        assert.equal(row.reconciled, true, `${code} must be reconciled`);
        assert.equal(row.variance_minor, "0", `${code} variance_minor must be 0 (sub=${row.subledger_minor}, gl=${row.gl_minor})`);
      }
    } finally {
      await db.close();
    }
  });

  it("enforces concurrent dispatch, duplicate receipt race, and concurrent payment allocation invariants (2+ real PG connections on DATABASE_URL)", async () => {
    const db = await createIsolatedDb("concurrency");
    try {
      await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      const fx = await seedEntityFixture(db.adminExec);
      const app = createMizanBackendApp({
        tokenVerifier: fx.verifier,
        membershipStore: createPgMembershipStore(db.runner),
        persistence: createPgPersistencePort(db.runner),
      });

      const supRes = await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/suppliers`, aeId: fx.aeA, token: fx.tokens.owner,
        payload: { code: "SUP-RACE", display_name: "Concurrency Supplier", preferred_currency_code: "USD" },
      });
      assert.equal(supRes.status, 201, `Race supplier failed: ${JSON.stringify(supRes.json)}`);
      const supplierId = String((supRes.json["data"] as Record<string, unknown>)["id"]);

      // 1. Concurrent same Idempotency-Key Goods Receipt race -> single GR created
      const sharedGrKey = `race-gr-${randomUUID()}`;
      const grPayload = {
        party_link_id: supplierId,
        warehouse_id: fx.whMainId,
        fiscal_period_id: fx.openPeriodId,
        receipt_date: "2026-12-10",
        currency_code: "USD",
        lines: [{ item_id: fx.itemFifoId, uom_id: fx.uomEaId, received_qty_scaled: "5", unit_cost_minor: "1000" }],
      };
      const [grRace1, grRace2] = await Promise.all([
        sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts`, aeId: fx.aeA, token: fx.tokens.accountant, idempotencyKey: sharedGrKey, payload: grPayload }),
        sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts`, aeId: fx.aeA, token: fx.tokens.accountant, idempotencyKey: sharedGrKey, payload: grPayload }),
      ]);
      assert.ok([200, 201, 409].includes(grRace1.status));
      assert.ok([200, 201, 409].includes(grRace2.status));
      const grRows = await db.adminExec.query<{ id: string }>(
        `SELECT id FROM public.goods_receipts WHERE accounting_entity_id = $1`,
        [fx.aeA]
      );
      assert.equal(grRows.rows.length, 1, "Concurrent duplicate GR race must create exactly 1 goods_receipt row");

      // Post the 5 units so we can race two transfers of 4 units each (total 8 > 5 available!)
      const grId = grRows.rows[0]!.id;
      const grDetail = await sendGet(app, `/api/v1/entities/${fx.aeA}/goods-receipts/${grId}`, fx.tokens.owner);
      const grLineId = String((((grDetail.json["data"] as Record<string, unknown>)["lines"] as Record<string, unknown>[])[0])!["id"]);
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts/${grId}/inspect`, aeId: fx.aeA, token: fx.tokens.accountant, payload: { lines: [{ line_id: grLineId, accepted_qty_scaled: "5", rejected_qty_scaled: "0" }] } });
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts/${grId}/decide`, aeId: fx.aeA, token: fx.tokens.admin, payload: { decision: "accept" } });
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/goods-receipts/${grId}/post`, aeId: fx.aeA, token: fx.tokens.accountant, payload: {} });

      // 2. Concurrent Stock Transfer dispatch race (2 transfers each requesting 4 of 5 available units)
      const t1 = await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/transfers`, aeId: fx.aeA, token: fx.tokens.operator,
        payload: { from_warehouse_id: fx.whMainId, to_warehouse_id: fx.whBranchId, transfer_date: "2026-12-11", lines: [{ item_id: fx.itemFifoId, uom_id: fx.uomEaId, requested_qty_scaled: "4" }] },
      });
      const t2 = await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/transfers`, aeId: fx.aeA, token: fx.tokens.operator,
        payload: { from_warehouse_id: fx.whMainId, to_warehouse_id: fx.whBranchId, transfer_date: "2026-12-11", lines: [{ item_id: fx.itemFifoId, uom_id: fx.uomEaId, requested_qty_scaled: "4" }] },
      });
      const t1Id = String((t1.json["data"] as Record<string, unknown>)["id"]);
      const t2Id = String((t2.json["data"] as Record<string, unknown>)["id"]);
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/transfers/${t1Id}/approve`, aeId: fx.aeA, token: fx.tokens.admin, payload: { reserve_stock: false } });
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/transfers/${t2Id}/approve`, aeId: fx.aeA, token: fx.tokens.admin, payload: { reserve_stock: false } });

      const [d1, d2] = await Promise.all([
        sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/transfers/${t1Id}/dispatch`, aeId: fx.aeA, token: fx.tokens.owner, payload: {} }),
        sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/transfers/${t2Id}/dispatch`, aeId: fx.aeA, token: fx.tokens.owner, payload: {} }),
      ]);
      const dispatchSuccesses = [d1.status, d2.status].filter((s) => s === 200).length;
      const dispatchConflicts = [d1.status, d2.status].filter((s) => s === 409).length;
      assert.equal(dispatchSuccesses, 1, `Exactly 1 concurrent dispatch must succeed (got ${d1.status}, ${d2.status})`);
      assert.equal(dispatchConflicts, 1, `Second concurrent dispatch must fail closed with 409 (got ${d1.status}, ${d2.status})`);

      // 3. Concurrent supplier payment allocation race (2 parallel allocations each attempting 1000 from a 1000 payment)
      await sendCommand({
        app, method: "PUT", path: `/api/v1/entities/${fx.aeA}/matching-tolerances`, aeId: fx.aeA, token: fx.tokens.owner,
        payload: { qty_tolerance_bps: 0, price_tolerance_bps: 0, tax_tolerance_minor: "0", require_maker_checker_above_minor: "100000" },
      });
      const invRes = await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/supplier-invoices`, aeId: fx.aeA, token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId, fiscal_period_id: fx.openPeriodId, supplier_reference: "RACE-INV-1",
          supplier_invoice_date: "2026-12-12", issue_date: "2026-12-12", due_date: "2027-01-12", currency_code: "USD",
          lines: [{ line_kind: "service", description: "Race service", quantity_scaled: "1", unit_scale: 0, unit_cost_minor: "2000" }],
        },
      });
      assert.equal(invRes.status, 201, `Race inv failed: ${JSON.stringify(invRes.json)}`);
      const invId = String((invRes.json["data"] as Record<string, unknown>)["id"]);
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/supplier-invoices/${invId}/match`, aeId: fx.aeA, token: fx.tokens.accountant, payload: {} });
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/supplier-invoices/${invId}/approve`, aeId: fx.aeA, token: fx.tokens.admin, payload: {} });

      // Concurrent invoice posting race (2 different Idempotency-Keys trying to post the same draft invoice!)
      const [postA, postB] = await Promise.all([
        sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/supplier-invoices/${invId}/post`, aeId: fx.aeA, token: fx.tokens.accountant, payload: {} }),
        sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/supplier-invoices/${invId}/post`, aeId: fx.aeA, token: fx.tokens.accountant, payload: {} }),
      ]);
      assert.equal([postA.status, postB.status].filter((s) => s === 200).length, 1, `Only 1 concurrent invoice post may succeed (got ${postA.status}, ${postB.status})`);
      assert.equal([postA.status, postB.status].filter((s) => s === 409).length, 1, `Second concurrent invoice post must fail with 409 (got ${postA.status}, ${postB.status})`);

      const payRes = await sendCommand({
        app, method: "POST", path: `/api/v1/entities/${fx.aeA}/payments`, aeId: fx.aeA, token: fx.tokens.accountant,
        payload: {
          party_link_id: supplierId, fiscal_period_id: fx.openPeriodId, payment_date: "2026-12-12",
          payment_method: "cash", cash_account_id: fx.cashAccountId, currency_code: "USD", amount_minor: "1000",
        },
      });
      assert.equal(payRes.status, 201, `Race pay failed: ${JSON.stringify(payRes.json)}`);
      const payId = String((payRes.json["data"] as Record<string, unknown>)["id"]);
      await sendCommand({ app, method: "POST", path: `/api/v1/entities/${fx.aeA}/payments/${payId}/post`, aeId: fx.aeA, token: fx.tokens.accountant, payload: {} });

      const [a1, a2] = await Promise.all([
        sendCommand({
          app, method: "POST", path: `/api/v1/entities/${fx.aeA}/payable-allocations`, aeId: fx.aeA, token: fx.tokens.accountant,
          payload: { payment_id: payId, allocations: [{ supplier_invoice_id: invId, allocated_minor: "1000" }] },
        }),
        sendCommand({
          app, method: "POST", path: `/api/v1/entities/${fx.aeA}/payable-allocations`, aeId: fx.aeA, token: fx.tokens.accountant,
          payload: { payment_id: payId, allocations: [{ supplier_invoice_id: invId, allocated_minor: "1000" }] },
        }),
      ]);
      assert.equal([a1.status, a2.status].filter((s) => s === 201).length, 1, "Only 1 concurrent payable allocation may succeed");
      assert.equal([a1.status, a2.status].filter((s) => s === 409).length, 1, "Second concurrent payable allocation must fail with 409");
    } finally {
      await db.close();
    }
  });
});
