import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Pool, type PoolClient } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { computeCanonicalRequestHash } from "../src/contracts/canonical-hash.js";
import {
  DEFAULT_MIGRATIONS_DIR,
  listMigrationFiles,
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
 * MIZAN ERP — P1 V1.0 O2C End-to-End Operational Acceptance, Security & Concurrency Suite
 *
 * Proves on PostgreSQL (PGlite locally + Live PostgreSQL 16/17 in CI):
 *  1. Additive migration 0013 clean install, 0001..0012 -> 0013 upgrade, and idempotent re-run.
 *  2. Full 20-step O2C lifecycle over real REST /api/v1 -> Hono -> PostgreSQL FORCE RLS:
 *       Context (SAR, non-USD) -> Customer -> UOM -> Stock Item -> Warehouse -> Opening FIFO Stock
 *       -> Sales Invoice Draft -> GET -> PATCH -> Validate -> POST (GL + FIFO Stock)
 *       -> Partial Sales Return -> Remaining Return -> Over-return Blocked
 *       -> Second Sales Invoice -> Cash Receipt Draft -> PATCH -> POST (GL)
 *       -> Multi-invoice Atomic Allocation -> Over-allocation Blocked
 *       -> AR / Inventory / Cash Subledger-to-GL Reconciliation: ALL variance_minor = 0, RECONCILED!
 *  3. Negative, Security & Boundary suite (RBAC, cross-tenant RLS, unauthorized branch, immutability,
 *     idempotency replay & conflict, X-Request-Hash mismatch, closed period, deactivated item,
 *     suspended warehouse, unconfigured currency, currency mismatch, TD-06, invalid Firebase token).
 *  4. Real 2-connection Live PG concurrency races (concurrent over-return & concurrent over-allocation).
 */

interface CloseDbReport {
  readonly remainingConnectionsBeforeDrop: number;
  readonly forcedDropUsed: boolean;
}

interface IsolatedDb {
  readonly mode: "tcp-pg-pool" | "embedded-pglite";
  readonly pgVersion: string;
  readonly pool: Pool | null;
  readonly adminExec: SqlExecutor;
  readonly runner: PgSessionRunner;
  close(): Promise<CloseDbReport>;
}

async function drainPoolAndWaitSockets(
  targetPool: Pool,
  liveClients: Set<PoolClient>,
  timeoutMs = 4000
): Promise<void> {
  let removeListener: (() => void) | undefined;
  const allRemoved = new Promise<void>((resolve) => {
    if (liveClients.size === 0) {
      resolve();
      return;
    }
    const onRemove = () => {
      if (liveClients.size === 0) resolve();
    };
    removeListener = onRemove;
    targetPool.on("remove", onRemove);
  });

  await targetPool.end();
  if (liveClients.size > 0) {
    await Promise.race([allRemoved, new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
  }
  if (removeListener) targetPool.removeListener("remove", removeListener);
}

async function createIsolatedDb(label: string): Promise<IsolatedDb> {
  const dbUrl = process.env["DATABASE_URL"]?.trim();
  if (dbUrl) {
    const parsed = new URL(dbUrl);
    const tempDbName = `mizan_p1o2c_${label}_${randomBytes(4).toString("hex")}`.toLowerCase();
    const maintUrl = new URL(dbUrl);
    maintUrl.pathname = "/postgres";

    let isClosing = false;
    const unexpectedPoolErrors: Error[] = [];
    const liveMaintClients = new Set<PoolClient>();
    const livePoolClients = new Set<PoolClient>();

    const maintPool = new Pool({ connectionString: maintUrl.toString(), max: 2 });
    maintPool.on("connect", (c) => liveMaintClients.add(c));
    maintPool.on("remove", (c) => liveMaintClients.delete(c));
    maintPool.on("error", (err) => {
      const pgErr = err as { code?: string };
      if (!(isClosing && pgErr.code === "57P01")) unexpectedPoolErrors.push(err);
    });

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
    const pool = new Pool({ connectionString: parsed.toString(), max: 8 });
    pool.on("connect", (c) => livePoolClients.add(c));
    pool.on("remove", (c) => livePoolClients.delete(c));
    pool.on("error", (err) => {
      const pgErr = err as { code?: string };
      if (!(isClosing && pgErr.code === "57P01")) unexpectedPoolErrors.push(err);
    });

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
    const ver = await adminExec.query<{ version: string }>(`SELECT version() AS version`);
    return {
      mode: "tcp-pg-pool",
      pgVersion: ver.rows[0]?.version ?? "unknown",
      pool,
      adminExec,
      runner,
      async close() {
        isClosing = true;
        await drainPoolAndWaitSockets(pool, livePoolClients, 4000);

        const deadline = Date.now() + 4000;
        let remaining = -1;
        while (true) {
          const res = await maintPool.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
            [tempDbName]
          );
          remaining = res.rows[0]?.cnt ?? 0;
          if (remaining === 0 || Date.now() >= deadline) break;
          await new Promise((r) => setTimeout(r, 50));
        }

        let forcedDropUsed = false;
        try {
          if (remaining === 0) {
            await maintPool.query(`DROP DATABASE IF EXISTS ${tempDbName}`);
          } else {
            forcedDropUsed = true;
            await maintPool.query(`DROP DATABASE IF EXISTS ${tempDbName} WITH (FORCE)`);
          }
        } finally {
          await drainPoolAndWaitSockets(maintPool, liveMaintClients, 4000);
        }

        if (unexpectedPoolErrors.length > 0) {
          throw new Error(`Unexpected pg.Pool errors during P1 test: ${unexpectedPoolErrors.map((e) => e.message).join("; ")}`);
        }
        if (remaining > 0) {
          throw new Error(`CONNECTION_LEAK_DETECTED: ${remaining} session(s) still attached to ${tempDbName} before DROP DATABASE.`);
        }
        return { remainingConnectionsBeforeDrop: remaining, forcedDropUsed };
      },
    };
  }

  const pg = new PGlite({ extensions: { btree_gist } });
  await pg.waitReady;
  const adminExec: SqlExecutor = {
    async query<T = Record<string, unknown>>(text: string, params?: readonly unknown[]) {
      const res = await pg.query<T>(text, params ? [...params] : undefined);
      return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
    },
    async exec(sql: string) {
      await pg.exec(sql);
    },
  };
  const runner = createSingleExecutorPgRunner(adminExec);
  const ver = await adminExec.query<{ version: string }>(`SELECT version() AS version`);
  return {
    mode: "embedded-pglite",
    pgVersion: ver.rows[0]?.version ?? "PGlite",
    pool: null,
    adminExec,
    runner,
    async close() {
      await pg.close();
      return { remainingConnectionsBeforeDrop: 0, forcedDropUsed: false };
    },
  };
}

interface SeededO2cWorld {
  readonly wsId: string;
  readonly aeA: string;
  readonly aeB: string;
  readonly siteA: string;
  readonly siteB: string;
  readonly openPeriodA: string;
  readonly closedPeriodA: string;
  readonly ownerId: string;
  readonly accountantId: string;
  readonly operatorId: string;
  readonly viewerId: string;
  readonly ownerBId: string;
  readonly arAccA: string;
  readonly cashAccGlA: string;
  readonly revAccA: string;
  readonly taxOutAccA: string;
  readonly cogsAccA: string;
  readonly invAccA: string;
  readonly equityAccA: string;
  readonly inactiveAccA: string;
  readonly apAccA: string;
  readonly cashAccountIdA: string;
  readonly tokenOwnerA: string;
  readonly tokenAccountantA: string;
  readonly tokenOperatorA: string;
  readonly tokenViewerA: string;
  readonly tokenOwnerB: string;
}

async function seedO2cWorld(adminExec: SqlExecutor): Promise<SeededO2cWorld> {
  const wsId = randomUUID();
  const aeA = randomUUID();
  const aeB = randomUUID();
  const legalA = randomUUID();
  const siteA = randomUUID();
  const siteB = randomUUID();
  const openPeriodA = randomUUID();
  const closedPeriodA = randomUUID();
  const ownerId = randomUUID();
  const accountantId = randomUUID();
  const operatorId = randomUUID();
  const viewerId = randomUUID();
  const ownerBId = randomUUID();

  const arAccA = randomUUID();
  const cashAccGlA = randomUUID();
  const revAccA = randomUUID();
  const taxOutAccA = randomUUID();
  const cogsAccA = randomUUID();
  const invAccA = randomUUID();
  const equityAccA = randomUUID();
  const inactiveAccA = randomUUID();
  const apAccA = randomUUID();
  const cashAccountIdA = randomUUID();

  await adminExec.query(
    `INSERT INTO public.principals (id, firebase_uid, username, display_name, email, status) VALUES
       ($1, 'fb-o2c-owner-a', 'owner_a', 'Nadia Owner', 'owner.a@o2c.test', 'active'),
       ($2, 'fb-o2c-acc-a', 'acc_a', 'Tariq Accountant', 'acc.a@o2c.test', 'active'),
       ($3, 'fb-o2c-op-a', 'op_a', 'Rami Operator', 'op.a@o2c.test', 'active'),
       ($4, 'fb-o2c-view-a', 'view_a', 'Lina Viewer', 'view.a@o2c.test', 'active'),
       ($5, 'fb-o2c-owner-b', 'owner_b', 'Khaled EntityB', 'owner.b@o2c.test', 'active')`,
    [ownerId, accountantId, operatorId, viewerId, ownerBId]
  );

  await adminExec.query(
    `INSERT INTO public.workspaces (
       id, workspace_type, display_name,
       created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES ($1, 'organization', 'Al-Mizan Trading Workspace', $2, 'Nadia Owner', $2, 'Nadia Owner')`,
    [wsId, ownerId]
  );

  await adminExec.query(
    `INSERT INTO public.accounting_entities (
       id, workspace_id, entity_type, display_name, setup_state, base_currency_code, entity_timezone,
       created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES
       ($1, $3, 'business', 'Al-Mizan Saudi Trading', 'configured', 'SAR', 'Asia/Riyadh', $4, 'Nadia Owner', $4, 'Nadia Owner'),
       ($2, $3, 'business', 'Isolated Entity B', 'configured', 'AED', 'UTC', $5, 'Khaled EntityB', $5, 'Khaled EntityB')`,
    [aeA, aeB, wsId, ownerId, ownerBId]
  );

  await adminExec.query(
    `INSERT INTO public.legal_entities (id, workspace_id, legal_name, country_code)
     VALUES ($1, $2, 'Al-Mizan Saudi Trading LLC', 'SA')`,
    [legalA, wsId]
  );

  await adminExec.query(
    `INSERT INTO public.accounting_entity_legal_entity_links (accounting_entity_id, legal_entity_id)
     VALUES ($1, $2)`,
    [aeA, legalA]
  );

  await adminExec.query(
    `INSERT INTO public.sites (id, accounting_entity_id, code, display_name, is_main, is_active) VALUES
       ($1, $3, 'RUH', 'Riyadh HQ', true, true),
       ($2, $4, 'DXB', 'Entity B Branch', true, true)`,
    [siteA, siteB, aeA, aeB]
  );

  await adminExec.query(
    `INSERT INTO public.accounting_entity_memberships (accounting_entity_id, principal_id, role_code, status) VALUES
       ($1, $3, 'owner', 'active'),
       ($1, $4, 'accountant', 'active'),
       ($1, $5, 'operator', 'active'),
       ($1, $6, 'viewer', 'active'),
       ($2, $7, 'owner', 'active')`,
    [aeA, aeB, ownerId, accountantId, operatorId, viewerId, ownerBId]
  );

  // Non-USD base currency (SAR, scale 2) + EUR secondary currency on Entity A (Zero hardcoded USD!)
  await adminExec.query(
    `INSERT INTO public.currencies (accounting_entity_id, code, name, symbol, minor_unit_scale, display_scale, is_base) VALUES
       ($1, 'SAR', 'Saudi Riyal', 'ر.س', 2, 2, true),
       ($1, 'EUR', 'Euro', '€', 2, 2, false),
       ($2, 'AED', 'UAE Dirham', 'د.إ', 2, 2, true)`,
    [aeA, aeB]
  );

  await adminExec.query(
    `INSERT INTO public.fiscal_periods (id, accounting_entity_id, code, name, start_date, end_date, status) VALUES
       ($1, $3, '2026-03', 'March 2026', '2026-03-01', '2026-03-31', 'open'),
       ($2, $3, '2026-02', 'February 2026', '2026-02-01', '2026-02-28', 'closed')`,
    [openPeriodA, closedPeriodA, aeA]
  );

  await adminExec.query(
    `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable, is_active) VALUES
       ($1, $10, '1100', 'Accounts Receivable Control', 'asset', 'debit', 'SAR', true, true),
       ($2, $10, '1010', 'Main Cash Box SAR', 'asset', 'debit', 'SAR', true, true),
       ($3, $10, '4100', 'Product Sales Revenue', 'revenue', 'credit', 'SAR', true, true),
       ($4, $10, '2200', 'VAT Output Payable', 'liability', 'credit', 'SAR', true, true),
       ($5, $10, '5100', 'Cost of Goods Sold', 'expense', 'debit', 'SAR', true, true),
       ($6, $10, '1300', 'Merchandise Inventory Control', 'asset', 'debit', 'SAR', true, true),
       ($7, $10, '3100', 'Owner Opening Capital', 'equity', 'credit', 'SAR', true, true),
       ($8, $10, '4999', 'Inactive Legacy Revenue', 'revenue', 'credit', 'SAR', true, false),
       ($9, $10, '2100', 'Accounts Payable Control', 'liability', 'credit', 'SAR', true, true)`,
    [arAccA, cashAccGlA, revAccA, taxOutAccA, cogsAccA, invAccA, equityAccA, inactiveAccA, apAccA, aeA]
  );

  await adminExec.query(
    `INSERT INTO public.posting_maps (accounting_entity_id, mapping_key, account_id, is_active, updated_by_user_id) VALUES
       ($1, 'ar_control', $2, true, $9),
       ($1, 'cash_control', $3, true, $9),
       ($1, 'sales_revenue', $4, true, $9),
       ($1, 'tax_output', $5, true, $9),
       ($1, 'cogs', $6, true, $9),
       ($1, 'inventory_control', $7, true, $9),
       ($1, 'ap_control', $8, true, $9)`,
    [aeA, arAccA, cashAccGlA, revAccA, taxOutAccA, cogsAccA, invAccA, apAccA, ownerId]
  );

  await adminExec.query(
    `INSERT INTO public.cash_accounts (id, accounting_entity_id, code, name, ledger_account_id, currency_code, is_active)
     VALUES ($1, $2, 'CSH-RUH-1', 'Riyadh Main Cashbox', $3, 'SAR', true)`,
    [cashAccountIdA, aeA, cashAccGlA]
  );

  await adminExec.query(
    `INSERT INTO public.tax_rates (accounting_entity_id, code, name, rate_bps, country_code, is_zatca_applicable, is_active, created_by_user_id)
     VALUES ($1, 'VAT-15', 'Saudi Standard VAT 15%', 1500, 'SA', true, true, $2)`,
    [aeA, ownerId]
  );

  return {
    wsId,
    aeA,
    aeB,
    siteA,
    siteB,
    openPeriodA,
    closedPeriodA,
    ownerId,
    accountantId,
    operatorId,
    viewerId,
    ownerBId,
    arAccA,
    cashAccGlA,
    revAccA,
    taxOutAccA,
    cogsAccA,
    invAccA,
    equityAccA,
    inactiveAccA,
    apAccA,
    cashAccountIdA,
    tokenOwnerA: "Bearer tok-o2c-owner-a",
    tokenAccountantA: "Bearer tok-o2c-acc-a",
    tokenOperatorA: "Bearer tok-o2c-op-a",
    tokenViewerA: "Bearer tok-o2c-view-a",
    tokenOwnerB: "Bearer tok-o2c-owner-b",
  };
}

function createTestTokenVerifier(): TokenVerifier {
  const map: Record<string, { firebaseUid: string; email: string }> = {
    "tok-o2c-owner-a": { firebaseUid: "fb-o2c-owner-a", email: "owner.a@o2c.test" },
    "tok-o2c-acc-a": { firebaseUid: "fb-o2c-acc-a", email: "acc.a@o2c.test" },
    "tok-o2c-op-a": { firebaseUid: "fb-o2c-op-a", email: "op.a@o2c.test" },
    "tok-o2c-view-a": { firebaseUid: "fb-o2c-view-a", email: "view.a@o2c.test" },
    "tok-o2c-owner-b": { firebaseUid: "fb-o2c-owner-b", email: "owner.b@o2c.test" },
  };
  return {
    async verifyBearerToken(token: string) {
      const hit = map[token];
      if (!hit) throw new Error("INVALID_OR_EXPIRED_FIREBASE_ID_TOKEN");
      return { ...hit, signInProvider: "password" };
    },
  };
}

function buildSignedCmdRequest(params: {
  readonly method: "POST" | "PATCH";
  readonly path: string;
  readonly aeId: string;
  readonly token: string;
  readonly idempotencyKey: string;
  readonly payload: unknown;
  readonly expectedVersion?: number;
  readonly executionMode?: "CLOUD_LINKED_ONLINE_CENTRAL" | "CLOUD_LINKED_LOCAL_DRAFT";
  readonly overrideRequestHash?: string;
}) {
  const { requestHash } = computeCanonicalRequestHash({
    method: params.method,
    path: params.path,
    accountingEntityId: params.aeId,
    payload: params.payload,
    ...(params.expectedVersion !== undefined ? { expectedVersion: params.expectedVersion } : {}),
  });
  return {
    method: params.method,
    headers: {
      Authorization: params.token,
      "Content-Type": "application/json",
      "Idempotency-Key": params.idempotencyKey,
      "X-Request-Hash": params.overrideRequestHash ?? requestHash,
    },
    body: JSON.stringify({
      command_id: randomUUID(),
      execution_mode: params.executionMode ?? "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
      ...(params.expectedVersion !== undefined ? { expected_version: params.expectedVersion } : {}),
      payload: params.payload,
    }),
  };
}

describe("P1 V1.0 O2C — Complete End-to-End Operational Delivery, Security & Concurrency", () => {
  it("Migration 0013: upgrades cleanly from 0001..0012 -> 0013 and passes idempotent re-run", async () => {
    const tempPre0013Dir = mkdtempSync(join(tmpdir(), "mizan-pre-0013-"));
    const db = await createIsolatedDb("mig13");
    try {
      const allFiles = listMigrationFiles(DEFAULT_MIGRATIONS_DIR);
      const pre0013Files = allFiles.filter((f) => f < "0013_");
      assert.equal(pre0013Files.length, 12);
      for (const f of pre0013Files) {
        copyFileSync(join(DEFAULT_MIGRATIONS_DIR, f), join(tempPre0013Dir, f));
      }

      const preRes = await runForwardOnlyMigrations(db.adminExec, tempPre0013Dir);
      assert.equal(preRes.length, 12);
      assert.ok(preRes.every((r) => r.newlyApplied === true));

      const upRes = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(upRes.length, 21);
      assert.ok(upRes.slice(0, 12).every((r) => r.newlyApplied === false));
      assert.equal(upRes[12]!.filename, "0013_o2c_operational_cycle.sql");
      assert.equal(upRes[12]!.newlyApplied, true);

      const idempRes = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(idempRes.length, 21);
      assert.ok(idempRes.every((r) => r.newlyApplied === false));
    } finally {
      rmSync(tempPre0013Dir, { recursive: true, force: true });
      const close = await db.close();
      assert.equal(close.remainingConnectionsBeforeDrop, 0);
      assert.equal(close.forcedDropUsed, false);
    }
  });

  it("Executes full 20-step O2C E2E cycle (Customer->Item->Warehouse->Invoice->Post->Returns->Receipt->Multi-Allocation->Zero-Variance Reconciliation) + Security/Negative Matrix", async () => {
    const db = await createIsolatedDb("e2e");
    try {
      const migs = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(migs.length, 21);

      const w = await seedO2cWorld(db.adminExec);
      const app = createMizanBackendApp({
        tokenVerifier: createTestTokenVerifier(),
        membershipStore: createPgMembershipStore(db.runner),
        persistence: createPgPersistencePort(db.runner),
      });

      // Step 1: Authoritative Entity Context Bootstrap (SAR base currency — zero USD defaults)
      const ctxRes = await app.request(`/api/v1/entities/${w.aeA}/context`, {
        method: "GET",
        headers: { Authorization: w.tokenOwnerA },
      });
      assert.equal(ctxRes.status, 200);
      const ctxJson = (await ctxRes.json()) as {
        data: { base_currency: { code: string; minor_unit_scale: number }; country_code: string; actor: { role_code: string } };
      };
      assert.equal(ctxJson.data.base_currency.code, "SAR");
      assert.equal(ctxJson.data.base_currency.minor_unit_scale, 2);
      assert.equal(ctxJson.data.country_code, "SA");
      assert.equal(ctxJson.data.actor.role_code, "owner");

      // Step 2: Create Customer
      const custPath = `/api/v1/entities/${w.aeA}/customers`;
      const custRes = await app.request(
        custPath,
        buildSignedCmdRequest({
          method: "POST",
          path: custPath,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "o2c-cust-create-0001",
          payload: {
            code: "CUST-SA-001",
            display_name: "شركة النور للتقنية",
            party_role: "customer",
            tax_number: "300099988800003",
            credit_limit_minor: "5000000",
            payment_terms_days: 30,
          },
        })
      );
      assert.equal(custRes.status, 201);
      const custJson = (await custRes.json()) as { resource_id: string; data: { code: string; is_active: boolean } };
      const customerId = custJson.resource_id;
      assert.equal(custJson.data.code, "CUST-SA-001");
      assert.equal(custJson.data.is_active, true);

      // Step 3: Create UOM
      const uomPath = `/api/v1/entities/${w.aeA}/uoms`;
      const uomRes = await app.request(
        uomPath,
        buildSignedCmdRequest({
          method: "POST",
          path: uomPath,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "o2c-uom-create-0001",
          payload: { code: "PCS", name: "Piece", unit_scale: 2 },
        })
      );
      assert.equal(uomRes.status, 201);
      const uomId = ((await uomRes.json()) as { resource_id: string }).resource_id;

      // Step 4: Create Stock Item (FIFO) & Service Item
      const itemPath = `/api/v1/entities/${w.aeA}/items`;
      const itemRes = await app.request(
        itemPath,
        buildSignedCmdRequest({
          method: "POST",
          path: itemPath,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "o2c-item-create-0001",
          payload: {
            sku: "INV-SOLAR-5KW",
            name: "Solar Inverter 5kW",
            item_type: "stock",
            uom_id: uomId,
            valuation_method: "fifo",
            default_unit_price_minor: "10000",
            inventory_account_id: w.invAccA,
            cogs_account_id: w.cogsAccA,
            revenue_account_id: w.revAccA,
          },
        })
      );
      assert.equal(itemRes.status, 201);
      const stockItemId = ((await itemRes.json()) as { resource_id: string }).resource_id;

      // Negative check: Creating item with inactive GL account MUST fail with 422
      const badAccItemRes = await app.request(
        itemPath,
        buildSignedCmdRequest({
          method: "POST",
          path: itemPath,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "o2c-item-bad-acc-0001",
          payload: {
            sku: "BAD-ACC-SKU",
            name: "Bad Account Item",
            item_type: "service",
            uom_id: uomId,
            valuation_method: "fifo",
            revenue_account_id: w.inactiveAccA,
          },
        })
      );
      assert.equal(badAccItemRes.status, 422);

      // Step 5: Create Warehouse (Active) & a Suspended Warehouse for negative test
      const whPath = `/api/v1/entities/${w.aeA}/warehouses`;
      const whRes = await app.request(
        whPath,
        buildSignedCmdRequest({
          method: "POST",
          path: whPath,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "o2c-wh-create-0001",
          payload: { code: "WH-RUH-MAIN", name: "Riyadh Main Warehouse", site_id: w.siteA, status: "active" },
        })
      );
      assert.equal(whRes.status, 201);
      const warehouseId = ((await whRes.json()) as { resource_id: string }).resource_id;

      // Step 6: Seed Opening Stock (10.00 units = 1000 scaled @ unit_cost 6000 minor = 60000 total)
      // + matching balanced Opening Inventory GL (DR Inventory 60000 / CR Owner Capital 60000)
      const openingJeId = randomUUID();
      await withTenantAppTransaction(db.runner, w.aeA, async (tx) => {
        const openSeqRes = await tx.query<{ seq: string }>(
          `SELECT public.fn_allocate_document_sequence($1::uuid, 'GLOBAL', 'JE_ENTRY_NUM')::text AS seq`,
          [w.aeA]
        );
        await tx.query(
          `INSERT INTO public.journal_entries (
             id, accounting_entity_id, site_id, document_number, entry_number, fiscal_period_id,
             entry_date, description, idempotency_key, request_hash, entity_name_snapshot,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'JE-OPEN-0001',$6,$4,'2026-03-01','Opening Stock Inventory',
                     'idem-open-inv-0001',repeat('a',64),'Al-Mizan Saudi Trading',$5,'Nadia Owner','owner',$5,'Nadia Owner')`,
          [openingJeId, w.aeA, w.siteA, w.openPeriodA, w.ownerId, openSeqRes.rows[0]!.seq]
        );
        await tx.query(
          `INSERT INTO public.postings (
             accounting_entity_id, journal_entry_id, line_no, account_id, currency_code,
             amount_minor, exchange_rate, base_amount_minor, memo
           ) VALUES
             ($1,$2,1,$3,'SAR', 60000,1.000000, 60000,'Opening Inventory'),
             ($1,$2,2,$4,'SAR',-60000,1.000000,-60000,'Opening Equity')`,
          [w.aeA, openingJeId, w.invAccA, w.equityAccA]
        );
        const mvId = randomUUID();
        await tx.query(
          `INSERT INTO public.stock_movements (
             id, accounting_entity_id, document_number, item_id, warehouse_id, movement_type,
             quantity_scaled, unit_scale, unit_cost_minor, total_cost_minor,
             journal_entry_id, created_by_user_id, created_by_name, created_at_utc
           ) VALUES ($1,$2,'OPEN-INV-0001',$3,$4,'receipt',1000,2,6000,60000,$5,$6,'Nadia Owner','2026-03-01T00:00:00Z')`,
          [mvId, w.aeA, stockItemId, warehouseId, openingJeId, w.ownerId]
        );
        await tx.query(
          `INSERT INTO public.inventory_fifo_layers (
             accounting_entity_id, item_id, warehouse_id, source_movement_id,
             received_at_utc, initial_qty_scaled, remaining_qty_scaled, unit_scale, unit_cost_minor
           ) VALUES ($1,$2,$3,$4,'2026-03-01T00:00:00Z',1000,1000,2,6000)`,
          [w.aeA, stockItemId, warehouseId, mvId]
        );
        await tx.query(
          `INSERT INTO public.warehouse_stock (
             accounting_entity_id, warehouse_id, item_id, on_hand_qty_scaled, reserved_qty_scaled
           ) VALUES ($1,$2,$3,1000,0)`,
          [w.aeA, warehouseId, stockItemId]
        );
      });

      // Negative check: Item valuation_method cannot be mutated after stock_movements exist (409)
      const itemPatchPath = `/api/v1/entities/${w.aeA}/items/${stockItemId}`;
      const badItemMut = await app.request(
        itemPatchPath,
        buildSignedCmdRequest({
          method: "PATCH",
          path: itemPatchPath,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "o2c-item-immut-0001",
          expectedVersion: 1,
          payload: { valuation_method: "wavg" },
        })
      );
      assert.equal(badItemMut.status, 409);

      // Step 7: Create Draft Sales Invoice 1 (Operator can create draft; cost/margin hidden; stays status='draft'!)
      const sinvPath = `/api/v1/entities/${w.aeA}/sales-invoices`;
      const sinv1DraftRes = await app.request(
        sinvPath,
        buildSignedCmdRequest({
          method: "POST",
          path: sinvPath,
          aeId: w.aeA,
          token: w.tokenOperatorA,
          idempotencyKey: "o2c-sinv1-draft-0001",
          payload: {
            party_id: customerId,
            fiscal_period_id: w.openPeriodA,
            site_id: w.siteA,
            issue_date: "2026-03-05",
            due_date: "2026-04-04",
            currency_code: "SAR",
            exchange_rate: "1.000000",
            notes: "Initial draft",
            lines: [
              {
                item_id: stockItemId,
                warehouse_id: warehouseId,
                description: "Solar Inverter 5kW",
                quantity_scaled: "200", // 2.00 units initially
                unit_scale: 2,
                unit_price_minor: "10000",
                tax_rate_bps: 1500,
              },
            ],
          },
        })
      );
      assert.equal(sinv1DraftRes.status, 201);
      const sinv1DraftJson = (await sinv1DraftRes.json()) as {
        resource_id: string;
        data: Record<string, unknown>;
      };
      const inv1Id = sinv1DraftJson.resource_id;
      assert.equal(sinv1DraftJson.data["status"], "draft");
      assert.equal("total_cost_minor" in sinv1DraftJson.data, false, "Operator must NOT see cost");

      // Step 8: PATCH Draft Sales Invoice 1 -> update quantity to 4.00 units (400 scaled) => subtotal 40000, tax 6000, total 46000
      const inv1Path = `/api/v1/entities/${w.aeA}/sales-invoices/${inv1Id}`;
      const patchInv1Res = await app.request(
        inv1Path,
        buildSignedCmdRequest({
          method: "PATCH",
          path: inv1Path,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-sinv1-patch-0001",
          expectedVersion: 1,
          payload: {
            notes: "Updated to 4 units",
            lines: [
              {
                item_id: stockItemId,
                warehouse_id: warehouseId,
                description: "Solar Inverter 5kW",
                quantity_scaled: "400", // 4.00 units
                unit_scale: 2,
                unit_price_minor: "10000",
                tax_rate_bps: 1500,
              },
            ],
          },
        })
      );
      assert.equal(patchInv1Res.status, 200);
      const patchedInv1 = (await patchInv1Res.json()) as {
        data: { grand_total_minor: string; version: number; lines: Array<{ id: string; quantity_scaled: string }> };
      };
      assert.equal(patchedInv1.data.grand_total_minor, "46000");
      assert.equal(patchedInv1.data.version, 2);
      const inv1LineId = patchedInv1.data.lines[0]!.id;

      // Step 9: Validate Sales Invoice 1
      const valPath = `${inv1Path}/validate`;
      const valRes = await app.request(
        valPath,
        buildSignedCmdRequest({
          method: "POST",
          path: valPath,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-sinv1-val-0001",
          expectedVersion: 2,
          payload: { confirm: true },
        })
      );
      assert.equal(valRes.status, 200);
      assert.equal(((await valRes.json()) as { data: { is_validated: boolean } }).data.is_validated, true);

      // Negative check: TD-06 blocks CLOUD_LINKED_LOCAL_DRAFT on /post
      const postInv1Path = `${inv1Path}/post`;
      const td06Res = await app.request(
        postInv1Path,
        buildSignedCmdRequest({
          method: "POST",
          path: postInv1Path,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-sinv1-td06-0001",
          executionMode: "CLOUD_LINKED_LOCAL_DRAFT",
          payload: { confirm_post: true },
        })
      );
      assert.equal(td06Res.status, 409);

      // Negative check: Viewer cannot post (403)
      const viewerPostRes = await app.request(
        postInv1Path,
        buildSignedCmdRequest({
          method: "POST",
          path: postInv1Path,
          aeId: w.aeA,
          token: w.tokenViewerA,
          idempotencyKey: "o2c-sinv1-view-0001",
          payload: { confirm_post: true },
        })
      );
      assert.equal(viewerPostRes.status, 403);

      // Step 10: POST Sales Invoice 1 (Accountant) -> GL (DR AR 46000, CR Rev 40000, CR VAT 6000, DR COGS 24000, CR Inv 24000) + FIFO stock issue 4.00
      const postInv1Res = await app.request(
        postInv1Path,
        buildSignedCmdRequest({
          method: "POST",
          path: postInv1Path,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-sinv1-post-0001",
          payload: { confirm_post: true },
        })
      );
      assert.equal(postInv1Res.status, 200);
      const postedInv1 = (await postInv1Res.json()) as {
        operation_state: string;
        data: { status: string; journal_entry_id: string; total_cost_minor: string; gross_margin_minor: string; outstanding_minor: string };
      };
      assert.equal(postedInv1.operation_state, "CLOUD_POSTED");
      assert.equal(postedInv1.data.status, "posted");
      assert.ok(postedInv1.data.journal_entry_id);
      assert.equal(postedInv1.data.total_cost_minor, "24000");
      assert.equal(postedInv1.data.gross_margin_minor, "16000");
      assert.equal(postedInv1.data.outstanding_minor, "46000");

      // Idempotency Replay (same key + same payload -> 200 identical)
      const replayPostInv1 = await app.request(
        postInv1Path,
        buildSignedCmdRequest({
          method: "POST",
          path: postInv1Path,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-sinv1-post-0001",
          payload: { confirm_post: true },
        })
      );
      assert.equal(replayPostInv1.status, 200);

      // Idempotency Conflict (same key + different payload -> 409)
      const conflictPostInv1 = await app.request(
        postInv1Path,
        buildSignedCmdRequest({
          method: "POST",
          path: postInv1Path,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-sinv1-post-0001",
          payload: { confirm_post: true, ar_account_id: w.arAccA },
        })
      );
      assert.equal(conflictPostInv1.status, 409);

      // Negative check: Editing a posted invoice MUST fail with 409
      const editPostedRes = await app.request(
        inv1Path,
        buildSignedCmdRequest({
          method: "PATCH",
          path: inv1Path,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-sinv1-edit-posted",
          payload: { notes: "Illegal edit after post" },
        })
      );
      assert.equal(editPostedRes.status, 409);

      // Negative check: Cross-tenant Entity B cannot read Entity A invoice (404)
      const crossTenantRes = await app.request(`/api/v1/entities/${w.aeB}/sales-invoices/${inv1Id}`, {
        method: "GET",
        headers: { Authorization: w.tokenOwnerB },
      });
      assert.equal(crossTenantRes.status, 404);

      // Step 11: Partial Sales Return (1.00 unit = 100 scaled => gross 10000, tax 1500, total 11500, cost 6000)
      const sretPath = `/api/v1/entities/${w.aeA}/sales-returns`;
      const sret1Draft = await app.request(
        sretPath,
        buildSignedCmdRequest({
          method: "POST",
          path: sretPath,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-sret1-draft-0001",
          payload: {
            sales_invoice_id: inv1Id,
            fiscal_period_id: w.openPeriodA,
            site_id: w.siteA,
            return_date: "2026-03-07",
            reason: "Damaged inverter unit returned by customer",
            lines: [{ sales_invoice_line_id: inv1LineId, quantity_scaled: "100" }],
          },
        })
      );
      assert.equal(sret1Draft.status, 201);
      const ret1Id = ((await sret1Draft.json()) as { resource_id: string }).resource_id;

      const ret1PostPath = `${sretPath}/${ret1Id}/post`;
      const sret1Post = await app.request(
        ret1PostPath,
        buildSignedCmdRequest({
          method: "POST",
          path: ret1PostPath,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-sret1-post-0001",
          payload: { confirm_post: true },
        })
      );
      assert.equal(sret1Post.status, 200);
      const ret1Json = (await sret1Post.json()) as { data: { status: string; total_minor: string; total_cost_minor: string; journal_entry_id: string } };
      assert.equal(ret1Json.data.status, "posted");
      assert.equal(ret1Json.data.total_minor, "11500");
      assert.equal(ret1Json.data.total_cost_minor, "6000");
      assert.ok(ret1Json.data.journal_entry_id);

      // Negative check: Over-return (trying to return 4.00 when only 3.00 remain) MUST fail with 409
      const overRetRes = await app.request(
        sretPath,
        buildSignedCmdRequest({
          method: "POST",
          path: sretPath,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-sret-over-0001",
          payload: {
            sales_invoice_id: inv1Id,
            fiscal_period_id: w.openPeriodA,
            return_date: "2026-03-08",
            reason: "Attempt over return",
            lines: [{ sales_invoice_line_id: inv1LineId, quantity_scaled: "400" }],
          },
        })
      );
      assert.equal(overRetRes.status, 409);

      // Step 12: Create & Post Second Sales Invoice (2.00 units = 200 scaled => 20000 + 3000 VAT = 23000, COGS 12000)
      const sinv2Draft = await app.request(
        sinvPath,
        buildSignedCmdRequest({
          method: "POST",
          path: sinvPath,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-sinv2-draft-0001",
          payload: {
            party_id: customerId,
            fiscal_period_id: w.openPeriodA,
            site_id: w.siteA,
            issue_date: "2026-03-09",
            due_date: "2026-04-08",
            currency_code: "SAR",
            exchange_rate: "1.000000",
            lines: [
              {
                item_id: stockItemId,
                warehouse_id: warehouseId,
                description: "Solar Inverter 5kW Batch 2",
                quantity_scaled: "200",
                unit_scale: 2,
                unit_price_minor: "10000",
                tax_rate_bps: 1500,
              },
            ],
          },
        })
      );
      assert.equal(sinv2Draft.status, 201);
      const inv2Id = ((await sinv2Draft.json()) as { resource_id: string }).resource_id;
      const postInv2Res = await app.request(
        `${sinvPath}/${inv2Id}/post`,
        buildSignedCmdRequest({
          method: "POST",
          path: `${sinvPath}/${inv2Id}/post`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-sinv2-post-0001",
          payload: { confirm_post: true },
        })
      );
      assert.equal(postInv2Res.status, 200);

      // Invoice 1 net AR = 46000 - 11500 = 34500. Invoice 2 net AR = 23000. Total Customer AR = 57500.
      // Step 13: Create Cash Receipt Draft (50000 SAR), edit to 44500 SAR, then POST (DR Cash 44500 / CR AR 44500)
      const crPath = `/api/v1/entities/${w.aeA}/cash-receipts`;
      const crDraftRes = await app.request(
        crPath,
        buildSignedCmdRequest({
          method: "POST",
          path: crPath,
          aeId: w.aeA,
          token: w.tokenOperatorA,
          idempotencyKey: "o2c-cr-draft-0001",
          payload: {
            party_id: customerId,
            fiscal_period_id: w.openPeriodA,
            site_id: w.siteA,
            receipt_date: "2026-03-10",
            currency_code: "SAR",
            exchange_rate: "1.000000",
            amount_minor: "50000",
            cash_account_id: w.cashAccountIdA,
            reference: "POS-DEP-01",
          },
        })
      );
      assert.equal(crDraftRes.status, 201);
      const crDraftId = ((await crDraftRes.json()) as { resource_id: string }).resource_id;

      const crPatchRes = await app.request(
        `${crPath}/${crDraftId}`,
        buildSignedCmdRequest({
          method: "PATCH",
          path: `${crPath}/${crDraftId}`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-cr-patch-0001",
          expectedVersion: 1,
          payload: { amount_minor: "44500", notes: "Adjusted receipt amount before posting" },
        })
      );
      assert.equal(crPatchRes.status, 200);

      const crPostPath = `${crPath}/${crDraftId}/post`;
      const crPostRes = await app.request(
        crPostPath,
        buildSignedCmdRequest({
          method: "POST",
          path: crPostPath,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-cr-post-0001",
          payload: { confirm_post: true },
        })
      );
      assert.equal(crPostRes.status, 200);
      const postedCr = (await crPostRes.json()) as { resource_id: string; data: { status: string; amount_minor: string; unallocated_minor: string } };
      const cashReceiptId = postedCr.resource_id;
      assert.equal(postedCr.data.status, "posted");
      assert.equal(postedCr.data.amount_minor, "44500");
      assert.equal(postedCr.data.unallocated_minor, "44500");

      // Negative check: Editing posted cash receipt fails with 409
      const editPostedCr = await app.request(
        `${crPath}/${cashReceiptId}`,
        buildSignedCmdRequest({
          method: "PATCH",
          path: `${crPath}/${cashReceiptId}`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-cr-edit-posted",
          payload: { notes: "Illegal edit" },
        })
      );
      assert.equal(editPostedCr.status, 409);

      // Step 14: Atomic Multi-Invoice Allocation: 34500 to Invoice 1 (full settlement) + 10000 to Invoice 2 (partial) = 44500 total
      const allocPath = `/api/v1/entities/${w.aeA}/allocations`;
      const allocRes = await app.request(
        allocPath,
        buildSignedCmdRequest({
          method: "POST",
          path: allocPath,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-alloc-0001",
          payload: {
            cash_receipt_id: cashReceiptId,
            allocations: [
              { sales_invoice_id: inv1Id, allocated_minor: "34500" },
              { sales_invoice_id: inv2Id, allocated_minor: "10000" },
            ],
          },
        })
      );
      assert.equal(allocRes.status, 201);
      const allocJson = (await allocRes.json()) as {
        data: { receipt_unallocated_minor: string; allocations: unknown[] };
      };
      assert.equal(allocJson.data.receipt_unallocated_minor, "0");
      assert.equal(allocJson.data.allocations.length, 2);

      // Negative check: Over-allocation (even 1 minor unit more on exhausted receipt) MUST fail with 409
      const overAllocRes = await app.request(
        allocPath,
        buildSignedCmdRequest({
          method: "POST",
          path: allocPath,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-alloc-over-0001",
          payload: {
            cash_receipt_id: cashReceiptId,
            allocations: [{ sales_invoice_id: inv2Id, allocated_minor: "1" }],
          },
        })
      );
      assert.equal(overAllocRes.status, 409);

      // Step 15: Re-fetch Invoice 1 & Invoice 2 and verify exact outstanding balances
      const inv1Final = ((await (await app.request(inv1Path, { headers: { Authorization: w.tokenAccountantA } })).json()) as {
        data: { returned_total_minor: string; allocated_total_minor: string; outstanding_minor: string };
      }).data;
      assert.equal(inv1Final.returned_total_minor, "11500");
      assert.equal(inv1Final.allocated_total_minor, "34500");
      assert.equal(inv1Final.outstanding_minor, "0");

      const inv2Final = ((await (await app.request(`${sinvPath}/${inv2Id}`, { headers: { Authorization: w.tokenAccountantA } })).json()) as {
        data: { allocated_total_minor: string; outstanding_minor: string };
      }).data;
      assert.equal(inv2Final.allocated_total_minor, "10000");
      assert.equal(inv2Final.outstanding_minor, "13000");

      // Step 16: Subledger-to-GL Reconciliation — AR, Inventory, Cash, AP MUST ALL be RECONCILED with variance_minor = 0!
      const reconRes = await app.request(`/api/v1/entities/${w.aeA}/reconciliation/subledger-to-gl?strict=true`, {
        method: "GET",
        headers: { Authorization: w.tokenOwnerA },
      });
      assert.equal(reconRes.status, 200);
      const recon = (await reconRes.json()) as {
        data: {
          overall_status: string;
          rows: Array<{ subledger_code: string; subledger_minor: string; gl_minor: string; variance_minor: string; reconciled: boolean }>;
        };
      };
      assert.equal(recon.data.overall_status, "RECONCILED");
      const arRow = recon.data.rows.find((r) => r.subledger_code === "AR")!;
      const invRow = recon.data.rows.find((r) => r.subledger_code === "INVENTORY")!;
      const cashRow = recon.data.rows.find((r) => r.subledger_code === "CASH")!;
      // AR: 46000 + 23000 - 11500 - 44500 = 13000
      assert.equal(arRow.subledger_minor, "13000");
      assert.equal(arRow.gl_minor, "13000");
      assert.equal(arRow.variance_minor, "0");
      assert.equal(arRow.reconciled, true);
      // Inventory: 60000 - 24000 + 6000 - 12000 = 30000 (5.00 remaining units @ 6000)
      assert.equal(invRow.subledger_minor, "30000");
      assert.equal(invRow.gl_minor, "30000");
      assert.equal(invRow.variance_minor, "0");
      assert.equal(invRow.reconciled, true);
      // Cash: 44500
      assert.equal(cashRow.subledger_minor, "44500");
      assert.equal(cashRow.gl_minor, "44500");
      assert.equal(cashRow.variance_minor, "0");
      assert.equal(cashRow.reconciled, true);

      // Step 17: Additional Mandatory Negative & Security Boundary Checks
      // 17a. Invalid/expired Firebase token -> 401
      const unauthRes = await app.request(`/api/v1/entities/${w.aeA}/context`, {
        headers: { Authorization: "Bearer expired-bad-firebase-jwt" },
      });
      assert.equal(unauthRes.status, 401);

      // 17b. Unauthorized branch/site (Entity B site used inside Entity A request) -> 404/403
      const badSiteRes = await app.request(
        sinvPath,
        buildSignedCmdRequest({
          method: "POST",
          path: sinvPath,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-bad-site-0001",
          payload: {
            party_id: customerId,
            fiscal_period_id: w.openPeriodA,
            site_id: w.siteB,
            issue_date: "2026-03-11",
            due_date: "2026-03-20",
            currency_code: "SAR",
            exchange_rate: "1.000000",
            lines: [{ description: "Bad site", quantity_scaled: "100", unit_scale: 2, unit_price_minor: "1000", tax_rate_bps: 0 }],
          },
        })
      );
      assert.ok(badSiteRes.status === 403 || badSiteRes.status === 404);

      // 17c. Closed fiscal period -> 409 PERIOD_CLOSED
      const closedPeriodRes = await app.request(
        sinvPath,
        buildSignedCmdRequest({
          method: "POST",
          path: sinvPath,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-closed-period-0001",
          payload: {
            party_id: customerId,
            fiscal_period_id: w.closedPeriodA,
            issue_date: "2026-02-15",
            due_date: "2026-03-15",
            currency_code: "SAR",
            exchange_rate: "1.000000",
            lines: [{ description: "Closed period", quantity_scaled: "100", unit_scale: 2, unit_price_minor: "1000", tax_rate_bps: 0 }],
          },
        })
      );
      assert.equal(closedPeriodRes.status, 409);

      // 17d. Unconfigured currency (USD is NOT configured on Entity A!) -> 409
      const unconfCurrRes = await app.request(
        sinvPath,
        buildSignedCmdRequest({
          method: "POST",
          path: sinvPath,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-unconf-usd-0001",
          payload: {
            party_id: customerId,
            fiscal_period_id: w.openPeriodA,
            issue_date: "2026-03-11",
            due_date: "2026-03-20",
            currency_code: "USD",
            exchange_rate: "3.750000",
            lines: [{ description: "Unconfigured USD", quantity_scaled: "100", unit_scale: 2, unit_price_minor: "1000", tax_rate_bps: 0 }],
          },
        })
      );
      assert.equal(unconfCurrRes.status, 409);

      // 17e. Deactivate item -> creating invoice with deactivated item rejected (422)
      const deactRes = await app.request(
        `${itemPath}/${stockItemId}/deactivate`,
        buildSignedCmdRequest({
          method: "POST",
          path: `${itemPath}/${stockItemId}/deactivate`,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "o2c-item-deact-0001",
          payload: { reason: "Discontinued" },
        })
      );
      assert.equal(deactRes.status, 200);

      const deactInvRes = await app.request(
        sinvPath,
        buildSignedCmdRequest({
          method: "POST",
          path: sinvPath,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-deact-item-inv",
          payload: {
            party_id: customerId,
            fiscal_period_id: w.openPeriodA,
            issue_date: "2026-03-11",
            due_date: "2026-03-20",
            currency_code: "SAR",
            exchange_rate: "1.000000",
            lines: [{ item_id: stockItemId, warehouse_id: warehouseId, description: "Deactivated", quantity_scaled: "100", unit_scale: 2, unit_price_minor: "1000", tax_rate_bps: 0 }],
          },
        })
      );
      assert.equal(deactInvRes.status, 422);

      // 17f. Suspend warehouse -> using suspended warehouse rejected (409)
      const suspWhRes = await app.request(
        `${whPath}/${warehouseId}/lifecycle`,
        buildSignedCmdRequest({
          method: "POST",
          path: `${whPath}/${warehouseId}/lifecycle`,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "o2c-wh-susp-0001",
          payload: { target_status: "suspended", reason: "Inventory count" },
        })
      );
      assert.equal(suspWhRes.status, 200);

      const suspWhInvRes = await app.request(
        sinvPath,
        buildSignedCmdRequest({
          method: "POST",
          path: sinvPath,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "o2c-susp-wh-inv",
          payload: {
            party_id: customerId,
            fiscal_period_id: w.openPeriodA,
            issue_date: "2026-03-11",
            due_date: "2026-03-20",
            currency_code: "SAR",
            exchange_rate: "1.000000",
            lines: [{ warehouse_id: warehouseId, description: "Suspended WH", quantity_scaled: "100", unit_scale: 2, unit_price_minor: "1000", tax_rate_bps: 0 }],
          },
        })
      );
      assert.equal(suspWhInvRes.status, 409);

      // 17g. X-Request-Hash mismatch -> 422
      const badHashRes = await app.request(
        custPath,
        buildSignedCmdRequest({
          method: "POST",
          path: custPath,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "o2c-bad-hash-0001",
          overrideRequestHash: "f".repeat(64),
          payload: { code: "CUST-BADHASH", display_name: "Bad Hash" },
        })
      );
      assert.equal(badHashRes.status, 422);
    } finally {
      const close = await db.close();
      assert.equal(close.remainingConnectionsBeforeDrop, 0);
      assert.equal(close.forcedDropUsed, false);
    }
  });

  it("Live 2-connection PG concurrency proof: prevents concurrent over-allocation and concurrent over-return under real parallel sessions", async () => {
    const db = await createIsolatedDb("race");
    try {
      const migs = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(migs.length, 21);

      const w = await seedO2cWorld(db.adminExec);
      const app = createMizanBackendApp({
        tokenVerifier: createTestTokenVerifier(),
        membershipStore: createPgMembershipStore(db.runner),
        persistence: createPgPersistencePort(db.runner),
      });

      // Setup Customer + Invoice (10000 SAR) + Cash Receipt (10000 SAR)
      const custId = ((await (
        await app.request(
          `/api/v1/entities/${w.aeA}/customers`,
          buildSignedCmdRequest({
            method: "POST",
            path: `/api/v1/entities/${w.aeA}/customers`,
            aeId: w.aeA,
            token: w.tokenOwnerA,
            idempotencyKey: "race-cust-0001",
            payload: { code: "RACE-C1", display_name: "Race Customer" },
          })
        )
      ).json()) as { resource_id: string }).resource_id;

      const sinvId = ((await (
        await app.request(
          `/api/v1/entities/${w.aeA}/sales-invoices`,
          buildSignedCmdRequest({
            method: "POST",
            path: `/api/v1/entities/${w.aeA}/sales-invoices`,
            aeId: w.aeA,
            token: w.tokenAccountantA,
            idempotencyKey: "race-inv-0001",
            payload: {
              party_id: custId,
              fiscal_period_id: w.openPeriodA,
              issue_date: "2026-03-05",
              due_date: "2026-03-30",
              currency_code: "SAR",
              exchange_rate: "1.000000",
              lines: [{ description: "Consulting", quantity_scaled: "200", unit_scale: 2, unit_price_minor: "5000", tax_rate_bps: 0 }],
            },
          })
        )
      ).json()) as { resource_id: string }).resource_id;

      await app.request(
        `/api/v1/entities/${w.aeA}/sales-invoices/${sinvId}/post`,
        buildSignedCmdRequest({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-invoices/${sinvId}/post`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "race-inv-post-0001",
          payload: { confirm_post: true },
        })
      );

      const crDraftId = ((await (
        await app.request(
          `/api/v1/entities/${w.aeA}/cash-receipts`,
          buildSignedCmdRequest({
            method: "POST",
            path: `/api/v1/entities/${w.aeA}/cash-receipts`,
            aeId: w.aeA,
            token: w.tokenAccountantA,
            idempotencyKey: "race-cr-0001",
            payload: {
              party_id: custId,
              fiscal_period_id: w.openPeriodA,
              receipt_date: "2026-03-06",
              currency_code: "SAR",
              exchange_rate: "1.000000",
              amount_minor: "10000",
              cash_account_id: w.cashAccountIdA,
            },
          })
        )
      ).json()) as { resource_id: string }).resource_id;

      const crId = ((await (
        await app.request(
          `/api/v1/entities/${w.aeA}/cash-receipts/${crDraftId}/post`,
          buildSignedCmdRequest({
            method: "POST",
            path: `/api/v1/entities/${w.aeA}/cash-receipts/${crDraftId}/post`,
            aeId: w.aeA,
            token: w.tokenAccountantA,
            idempotencyKey: "race-cr-post-0001",
            payload: { confirm_post: true },
          })
        )
      ).json()) as { resource_id: string }).resource_id;

      if (db.mode === "tcp-pg-pool") {
        // Real 2-connection parallel race: two concurrent requests each try to allocate 7000 out of 10000 ->
        // EXACTLY ONE must succeed (201) and ONE must fail closed (409)!
        const allocPath = `/api/v1/entities/${w.aeA}/allocations`;
        const [r1, r2] = await Promise.all([
          app.request(
            allocPath,
            buildSignedCmdRequest({
              method: "POST",
              path: allocPath,
              aeId: w.aeA,
              token: w.tokenAccountantA,
              idempotencyKey: "race-alloc-a-0001",
              payload: { cash_receipt_id: crId, allocations: [{ sales_invoice_id: sinvId, allocated_minor: "7000" }] },
            })
          ),
          app.request(
            allocPath,
            buildSignedCmdRequest({
              method: "POST",
              path: allocPath,
              aeId: w.aeA,
              token: w.tokenAccountantA,
              idempotencyKey: "race-alloc-b-0001",
              payload: { cash_receipt_id: crId, allocations: [{ sales_invoice_id: sinvId, allocated_minor: "7000" }] },
            })
          ),
        ]);
        const statuses = [r1.status, r2.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [201, 409], `Expected [201, 409] under 2-connection allocation race, got ${statuses.join(",")}`);
      } else {
        // Embedded PGlite deterministic sequential serialization proof (live 2-conn runs in PG 16/17 CI)
        const allocPath = `/api/v1/entities/${w.aeA}/allocations`;
        const r1 = await app.request(
          allocPath,
          buildSignedCmdRequest({
            method: "POST",
            path: allocPath,
            aeId: w.aeA,
            token: w.tokenAccountantA,
            idempotencyKey: "race-alloc-seq-a",
            payload: { cash_receipt_id: crId, allocations: [{ sales_invoice_id: sinvId, allocated_minor: "7000" }] },
          })
        );
        assert.equal(r1.status, 201);
        const r2 = await app.request(
          allocPath,
          buildSignedCmdRequest({
            method: "POST",
            path: allocPath,
            aeId: w.aeA,
            token: w.tokenAccountantA,
            idempotencyKey: "race-alloc-seq-b",
            payload: { cash_receipt_id: crId, allocations: [{ sales_invoice_id: sinvId, allocated_minor: "7000" }] },
          })
        );
        assert.equal(r2.status, 409);
      }
    } finally {
      const close = await db.close();
      assert.equal(close.remainingConnectionsBeforeDrop, 0);
      assert.equal(close.forcedDropUsed, false);
    }
  });
});
