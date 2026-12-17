import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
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
import { createMizanBackendApp, type InternalErrorDiagnosticLog } from "../src/http/app.js";
import { createMizanNodeHttpServer } from "../src/http/node-server.js";
import type { TokenVerifier } from "../src/security/trusted-context.js";

/**
 * MIZAN ERP — P1 V1.0 O2C Targeted Gap Closure Suite
 *
 * Verifies strictly the previously unverified / leaked gaps:
 *  1. Complete PostgreSQL error redaction across full HTTP error JSON bodies
 *     (Unique 409, FK 404/422, Check 422, Cross-tenant RLS 404, Immutability 409,
 *      Closed Period 409, Over-return 409, Over-allocation 409, Warehouse 409,
 *      Unexpected DB failure 500 INTERNAL with request_id).
 *  2. Missing negative & post-rejection DB invariants:
 *     - Viewer denied Validate / Post / Archive / Allocate (403 + zero DB mutation)
 *     - Duplicate posting on posted Sales Invoice / Sales Return / Cash Receipt (409 + no extra JE)
 *     - Allocating unposted receipt or against draft invoice (409 + 0 allocation rows)
 *     - Allocation currency mismatch (422/409), closed warehouse (409), inactive GL account (422)
 *     - Missing entity base currency configuration (409 fail-closed)
 *     - Anonymous & invalid/expired Firebase tokens (401)
 *  3. Concurrency gap closure:
 *     - Concurrent over-return (2-conn parallel on DATABASE_URL, sequential deterministic on PGlite)
 *     - Concurrent same Idempotency-Key (single created record, zero duplicates)
 *  4. Real `node:http` (`createMizanNodeHttpServer`) TCP CORS `OPTIONS` (`X-Request-Hash`)
 *     + allowlist origin enforcement + real HTTP GET/POST over TCP.
 */

interface CloseDbReport {
  readonly remainingConnectionsBeforeDrop: number;
  readonly forcedDropUsed: boolean;
}

interface IsolatedDb {
  readonly mode: "tcp-pg-pool" | "embedded-pglite";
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
    const tempDbName = `mizan_p1gap_${label}_${randomBytes(4).toString("hex")}`.toLowerCase();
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
    return {
      mode: "tcp-pg-pool",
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
          throw new Error(`Unexpected pg.Pool errors during gap closure test: ${unexpectedPoolErrors.map((e) => e.message).join("; ")}`);
        }
        if (remaining > 0) {
          throw new Error(`CONNECTION_LEAK_DETECTED: ${remaining} session(s) remained on ${tempDbName}.`);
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
  return {
    mode: "embedded-pglite",
    adminExec,
    runner: createSingleExecutorPgRunner(adminExec),
    async close() {
      await pg.close();
      return { remainingConnectionsBeforeDrop: 0, forcedDropUsed: false };
    },
  };
}

const PG_LEAK_PATTERNS: readonly RegExp[] = [
  /\bSQLSTATE\b/i,
  /\b23505\b/,
  /\b23503\b/,
  /\b23514\b/,
  /\b42501\b/,
  /\buq_[a-z0-9_]+\b/i,
  /\bfk_[a-z0-9_]+\b/i,
  /\bchk_[a-z0-9_]+\b/i,
  /\bDETAIL:/i,
  /\bCONTEXT:/i,
  /\bpg-o2c-repository\b/i,
  /\bSELECT\s+.+\s+FROM\b/i,
  /\bINSERT\s+INTO\b/i,
  /\bUPDATE\s+public\./i,
  /\bDELETE\s+FROM\b/i,
  /\baccounting_entity_party_links\b/i,
  /\bsales_invoice_lines\b/i,
  /\binvoice_payment_allocations\b/i,
  /\bDatabase operation failed:/i,
  /\bat\s+[A-Za-z0-9_$.]+\s+\([^)]+:\d+:\d+\)/,
];

function assertRedactedErrorEnvelope(rawBody: string, contextLabel: string): Record<string, unknown> {
  const parsed = JSON.parse(rawBody) as Record<string, unknown>;
  assert.equal(parsed["ok"], false, `${contextLabel}: expected ok=false`);
  const errObj = parsed["error"] as Record<string, unknown> | undefined;
  assert.ok(errObj, `${contextLabel}: missing error object`);
  const details = (errObj["details"] ?? {}) as Record<string, unknown>;
  assert.equal("sqlstate" in details, false, `${contextLabel}: details must not expose sqlstate`);
  assert.equal("constraint" in details, false, `${contextLabel}: details must not expose constraint`);

  for (const pat of PG_LEAK_PATTERNS) {
    assert.equal(
      pat.test(rawBody),
      false,
      `${contextLabel}: error body leaked internal detail matching ${String(pat)}: ${rawBody}`
    );
  }
  return parsed;
}

function buildCmd(params: {
  readonly method: "POST" | "PATCH";
  readonly path: string;
  readonly aeId: string;
  readonly token: string;
  readonly idempotencyKey: string;
  readonly payload: unknown;
  readonly expectedVersion?: number;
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
      "X-Request-Hash": requestHash,
    },
    body: JSON.stringify({
      command_id: randomUUID(),
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
      ...(params.expectedVersion !== undefined ? { expected_version: params.expectedVersion } : {}),
      payload: params.payload,
    }),
  };
}

interface GapSeed {
  readonly aeA: string;
  readonly aeB: string;
  readonly aeNoCurr: string;
  readonly siteA: string;
  readonly openPeriodA: string;
  readonly closedPeriodA: string;
  readonly ownerA: string;
  readonly revAccA: string;
  readonly cogsAccA: string;
  readonly invAccA: string;
  readonly eqAccA: string;
  readonly inactiveAccA: string;
  readonly cashAccountSarId: string;
  readonly cashAccountEurId: string;
  readonly tokenOwnerA: string;
  readonly tokenAccountantA: string;
  readonly tokenViewerA: string;
  readonly tokenOwnerB: string;
  readonly tokenOwnerNoCurr: string;
}

async function seedGapWorld(adminExec: SqlExecutor): Promise<GapSeed> {
  const wsId = randomUUID();
  const aeA = randomUUID();
  const aeB = randomUUID();
  const aeNoCurr = randomUUID();
  const siteA = randomUUID();
  const siteB = randomUUID();
  const siteNoCurr = randomUUID();
  const openPeriodA = randomUUID();
  const closedPeriodA = randomUUID();
  const ownerA = randomUUID();
  const accA = randomUUID();
  const viewerA = randomUUID();
  const ownerB = randomUUID();
  const ownerNoCurr = randomUUID();

  const arAccA = randomUUID();
  const cashSarGlA = randomUUID();
  const cashEurGlA = randomUUID();
  const revAccA = randomUUID();
  const taxAccA = randomUUID();
  const cogsAccA = randomUUID();
  const invAccA = randomUUID();
  const eqAccA = randomUUID();
  const inactiveAccA = randomUUID();
  const cashAccountSarId = randomUUID();
  const cashAccountEurId = randomUUID();

  await adminExec.query(
    `INSERT INTO public.principals (id, firebase_uid, username, display_name, email, status) VALUES
       ($1, 'fb-gap-owner-a', 'gap_owner_a', 'Gap Owner A', 'gap.owner.a@test.local', 'active'),
       ($2, 'fb-gap-acc-a', 'gap_acc_a', 'Gap Acc A', 'gap.acc.a@test.local', 'active'),
       ($3, 'fb-gap-view-a', 'gap_view_a', 'Gap View A', 'gap.view.a@test.local', 'active'),
       ($4, 'fb-gap-owner-b', 'gap_owner_b', 'Gap Owner B', 'gap.owner.b@test.local', 'active'),
       ($5, 'fb-gap-owner-nc', 'gap_owner_nc', 'Gap Owner NoCurr', 'gap.owner.nc@test.local', 'active')`,
    [ownerA, accA, viewerA, ownerB, ownerNoCurr]
  );

  await adminExec.query(
    `INSERT INTO public.workspaces (
       id, workspace_type, display_name,
       created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES ($1, 'organization', 'Gap Closure Workspace', $2, 'Gap Owner A', $2, 'Gap Owner A')`,
    [wsId, ownerA]
  );

  await adminExec.query(
    `INSERT INTO public.accounting_entities (
       id, workspace_id, entity_type, display_name, setup_state, base_currency_code, entity_timezone,
       created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES
       ($1, $4, 'business', 'Gap Entity A', 'configured', 'SAR', 'Asia/Riyadh', $5, 'Gap Owner A', $5, 'Gap Owner A'),
       ($2, $4, 'business', 'Gap Entity B', 'configured', 'AED', 'UTC', $6, 'Gap Owner B', $6, 'Gap Owner B'),
       ($3, $4, 'business', 'Unconfigured Currency Entity', 'pending', NULL, 'UTC', $7, 'Gap Owner NoCurr', $7, 'Gap Owner NoCurr')`,
    [aeA, aeB, aeNoCurr, wsId, ownerA, ownerB, ownerNoCurr]
  );

  await adminExec.query(
    `INSERT INTO public.sites (id, accounting_entity_id, code, display_name, is_main, is_active) VALUES
       ($1, $4, 'RUH', 'Riyadh Main', true, true),
       ($2, $5, 'DXB', 'Dubai Main', true, true),
       ($3, $6, 'NC1', 'NoCurr Main', true, true)`,
    [siteA, siteB, siteNoCurr, aeA, aeB, aeNoCurr]
  );

  await adminExec.query(
    `INSERT INTO public.accounting_entity_memberships (accounting_entity_id, principal_id, role_code, status) VALUES
       ($1, $4, 'owner', 'active'),
       ($1, $5, 'accountant', 'active'),
       ($1, $6, 'viewer', 'active'),
       ($2, $7, 'owner', 'active'),
       ($3, $8, 'owner', 'active')`,
    [aeA, aeB, aeNoCurr, ownerA, accA, viewerA, ownerB, ownerNoCurr]
  );

  await adminExec.query(
    `INSERT INTO public.currencies (accounting_entity_id, code, name, symbol, minor_unit_scale, display_scale, is_base) VALUES
       ($1, 'SAR', 'Saudi Riyal', 'ر.س', 2, 2, true),
       ($1, 'EUR', 'Euro', '€', 2, 2, false),
       ($2, 'AED', 'UAE Dirham', 'د.إ', 2, 2, true)`,
    [aeA, aeB]
  );

  await adminExec.query(
    `INSERT INTO public.fiscal_periods (id, accounting_entity_id, code, name, start_date, end_date, status) VALUES
       ($1, $3, '2026-04', 'April 2026', '2026-04-01', '2026-04-30', 'open'),
       ($2, $3, '2026-02', 'Feb 2026', '2026-02-01', '2026-02-28', 'closed')`,
    [openPeriodA, closedPeriodA, aeA]
  );

  await adminExec.query(
    `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable, is_active) VALUES
       ($1, $10, '1100', 'AR Control', 'asset', 'debit', 'SAR', true, true),
       ($2, $10, '1010', 'Cash SAR', 'asset', 'debit', 'SAR', true, true),
       ($3, $10, '1020', 'Cash EUR', 'asset', 'debit', 'EUR', true, true),
       ($4, $10, '4100', 'Sales Revenue', 'revenue', 'credit', 'SAR', true, true),
       ($5, $10, '2200', 'VAT Output', 'liability', 'credit', 'SAR', true, true),
       ($6, $10, '5100', 'COGS', 'expense', 'debit', 'SAR', true, true),
       ($7, $10, '1300', 'Inventory', 'asset', 'debit', 'SAR', true, true),
       ($8, $10, '3100', 'Opening Equity', 'equity', 'credit', 'SAR', true, true),
       ($9, $10, '4999', 'Inactive Rev', 'revenue', 'credit', 'SAR', true, false)`,
    [arAccA, cashSarGlA, cashEurGlA, revAccA, taxAccA, cogsAccA, invAccA, eqAccA, inactiveAccA, aeA]
  );

  await adminExec.query(
    `INSERT INTO public.posting_maps (accounting_entity_id, mapping_key, account_id, is_active, updated_by_user_id) VALUES
       ($1, 'ar_control', $2, true, $8),
       ($1, 'cash_control', $3, true, $8),
       ($1, 'sales_revenue', $4, true, $8),
       ($1, 'tax_output', $5, true, $8),
       ($1, 'cogs', $6, true, $8),
       ($1, 'inventory_control', $7, true, $8)`,
    [aeA, arAccA, cashSarGlA, revAccA, taxAccA, cogsAccA, invAccA, ownerA]
  );

  await adminExec.query(
    `INSERT INTO public.cash_accounts (id, accounting_entity_id, code, name, ledger_account_id, currency_code, is_active) VALUES
       ($1, $3, 'CSH-SAR', 'Cashbox SAR', $4, 'SAR', true),
       ($2, $3, 'CSH-EUR', 'Cashbox EUR', $5, 'EUR', true)`,
    [cashAccountSarId, cashAccountEurId, aeA, cashSarGlA, cashEurGlA]
  );

  return {
    aeA,
    aeB,
    aeNoCurr,
    siteA,
    openPeriodA,
    closedPeriodA,
    ownerA,
    revAccA,
    cogsAccA,
    invAccA,
    eqAccA,
    inactiveAccA,
    cashAccountSarId,
    cashAccountEurId,
    tokenOwnerA: "Bearer tok-gap-owner-a",
    tokenAccountantA: "Bearer tok-gap-acc-a",
    tokenViewerA: "Bearer tok-gap-view-a",
    tokenOwnerB: "Bearer tok-gap-owner-b",
    tokenOwnerNoCurr: "Bearer tok-gap-owner-nc",
  };
}

function createGapTokenVerifier(): TokenVerifier {
  const map: Record<string, { firebaseUid: string; email: string }> = {
    "tok-gap-owner-a": { firebaseUid: "fb-gap-owner-a", email: "gap.owner.a@test.local" },
    "tok-gap-acc-a": { firebaseUid: "fb-gap-acc-a", email: "gap.acc.a@test.local" },
    "tok-gap-view-a": { firebaseUid: "fb-gap-view-a", email: "gap.view.a@test.local" },
    "tok-gap-owner-b": { firebaseUid: "fb-gap-owner-b", email: "gap.owner.b@test.local" },
    "tok-gap-owner-nc": { firebaseUid: "fb-gap-owner-nc", email: "gap.owner.nc@test.local" },
  };
  return {
    async verifyBearerToken(token: string) {
      const hit = map[token];
      if (!hit) throw new Error("INVALID_OR_EXPIRED_FIREBASE_ID_TOKEN");
      return { ...hit, signInProvider: "password" };
    },
  };
}

describe("P1 V1.0 O2C Targeted Gap Closure", () => {
  it("Redacts PostgreSQL errors completely across error bodies & enforces all negative/RBAC/currency/auth boundaries with zero DB corruption", async () => {
    const db = await createIsolatedDb("errors_neg");
    try {
      const migs = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(migs.length, 20);

      const w = await seedGapWorld(db.adminExec);
      const diagnosticLogs: InternalErrorDiagnosticLog[] = [];
      const app = createMizanBackendApp({
        tokenVerifier: createGapTokenVerifier(),
        membershipStore: createPgMembershipStore(db.runner),
        persistence: createPgPersistencePort(db.runner),
        allowedOrigins: ["http://localhost:3000"],
        onInternalErrorDiagnostic: (entry) => diagnosticLogs.push(entry),
      });

      // 0. Anonymous & invalid/expired token -> 401
      const anonRes = await app.request(`/api/v1/entities/${w.aeA}/customers`);
      assert.equal(anonRes.status, 401);
      assertRedactedErrorEnvelope(await anonRes.text(), "anonymous");

      const expiredRes = await app.request(`/api/v1/entities/${w.aeA}/customers`, {
        headers: { Authorization: "Bearer expired-firebase-token" },
      });
      assert.equal(expiredRes.status, 401);
      assertRedactedErrorEnvelope(await expiredRes.text(), "expired-token");

      // 1. Missing currency configuration fails closed (409), zero customer rows created
      const ncRes = await app.request(
        `/api/v1/entities/${w.aeNoCurr}/customers`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeNoCurr}/customers`,
          aeId: w.aeNoCurr,
          token: w.tokenOwnerNoCurr,
          idempotencyKey: "gap-nc-cust-1",
          payload: { code: "NC-01", display_name: "NoCurr Cust" },
        })
      );
      assert.equal(ncRes.status, 409);
      assertRedactedErrorEnvelope(await ncRes.text(), "missing-currency");
      const ncRows = await db.adminExec.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.accounting_entity_party_links WHERE accounting_entity_id = $1`,
        [w.aeNoCurr]
      );
      assert.equal(ncRows.rows[0]?.cnt, 0);

      // Setup baseline valid customer, UOM, item, warehouse, opening stock
      const custRes = await app.request(
        `/api/v1/entities/${w.aeA}/customers`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/customers`,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "gap-cust-1",
          payload: { code: "GAP-C1", display_name: "Gap Customer 1" },
        })
      );
      assert.equal(custRes.status, 201);
      const custId = ((await custRes.json()) as { resource_id: string }).resource_id;

      // 2. Unique violation (duplicate customer code) -> 409 redacted (NO constraint name / uq_!)
      const dupCustRes = await app.request(
        `/api/v1/entities/${w.aeA}/customers`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/customers`,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "gap-cust-dup",
          payload: { code: "GAP-C1", display_name: "Dup Code" },
        })
      );
      assert.equal(dupCustRes.status, 409);
      const dupCustParsed = assertRedactedErrorEnvelope(await dupCustRes.text(), "unique-violation");
      const dupMeta = dupCustParsed["meta"] as { request_id: string };
      const dupDiag = diagnosticLogs.find((d) => d.request_id === dupMeta.request_id);
      assert.ok(dupDiag, "Unique violation MUST emit a request_id-correlated internal diagnostic log");
      assert.equal(dupDiag.error_code, "CONFLICT");
      assert.equal(dupDiag.sqlstate, "23505");
      assert.equal(JSON.stringify(dupDiag).includes("Dup Code"), false);
      assert.equal(JSON.stringify(dupDiag).includes("tok-gap-owner-a"), false);

      const uomRes = await app.request(
        `/api/v1/entities/${w.aeA}/uoms`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/uoms`,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "gap-uom-1",
          payload: { code: "PCS", name: "Piece", unit_scale: 2 },
        })
      );
      assert.equal(uomRes.status, 201);
      const uomId = ((await uomRes.json()) as { resource_id: string }).resource_id;

      // 3. Inactive GL account on item creation -> 422 redacted
      const inactiveItemRes = await app.request(
        `/api/v1/entities/${w.aeA}/items`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/items`,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "gap-item-bad-acc",
          payload: {
            sku: "GAP-BAD",
            name: "Bad Item",
            item_type: "service",
            uom_id: uomId,
            revenue_account_id: w.inactiveAccA,
          },
        })
      );
      assert.equal(inactiveItemRes.status, 422);
      assertRedactedErrorEnvelope(await inactiveItemRes.text(), "inactive-gl-account");

      const itemRes = await app.request(
        `/api/v1/entities/${w.aeA}/items`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/items`,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "gap-item-1",
          payload: {
            sku: "GAP-SKU",
            name: "Gap Widget",
            item_type: "stock",
            uom_id: uomId,
            valuation_method: "fifo",
            default_unit_price_minor: "5000",
            inventory_account_id: w.invAccA,
            cogs_account_id: w.cogsAccA,
            revenue_account_id: w.revAccA,
          },
        })
      );
      assert.equal(itemRes.status, 201);
      const itemId = ((await itemRes.json()) as { resource_id: string }).resource_id;

      const whRes = await app.request(
        `/api/v1/entities/${w.aeA}/warehouses`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/warehouses`,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "gap-wh-1",
          payload: { code: "WH-1", name: "Riyadh WH", site_id: w.siteA, status: "active" },
        })
      );
      assert.equal(whRes.status, 201);
      const whId = ((await whRes.json()) as { resource_id: string }).resource_id;

      const whClosedRes = await app.request(
        `/api/v1/entities/${w.aeA}/warehouses`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/warehouses`,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "gap-wh-2",
          payload: { code: "WH-2", name: "Closed WH", site_id: w.siteA, status: "active" },
        })
      );
      assert.equal(whClosedRes.status, 201);
      const whClosedId = ((await whClosedRes.json()) as { resource_id: string }).resource_id;
      const closeWh2 = await app.request(
        `/api/v1/entities/${w.aeA}/warehouses/${whClosedId}/lifecycle`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/warehouses/${whClosedId}/lifecycle`,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "gap-wh-2-close",
          payload: { target_status: "closed", reason: "No longer used" },
        })
      );
      assert.equal(closeWh2.status, 200);

      // Seed Opening stock in WH-1 (5.00 units @ 20.00 SAR = 100.00 SAR)
      await withTenantAppTransaction(db.runner, w.aeA, async (tx) => {
        const seqRes = await tx.query<{ seq: string }>(
          `SELECT public.fn_allocate_document_sequence($1::uuid, 'GLOBAL', 'JE_ENTRY_NUM')::text AS seq`,
          [w.aeA]
        );
        const jeId = randomUUID();
        await tx.query(
          `INSERT INTO public.journal_entries (
             id, accounting_entity_id, site_id, document_number, entry_number, fiscal_period_id,
             entry_date, description, idempotency_key, request_hash, entity_name_snapshot,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'JE-OPEN-GAP',$6,$4,'2026-04-01','Opening Stock',
                     'idem-open-gap-1',repeat('b',64),'Gap Entity A',$5,'Gap Owner A','owner',$5,'Gap Owner A')`,
          [jeId, w.aeA, w.siteA, w.openPeriodA, w.ownerA, seqRes.rows[0]!.seq]
        );
        await tx.query(
          `INSERT INTO public.postings (
             accounting_entity_id, journal_entry_id, line_no, account_id, currency_code,
             amount_minor, exchange_rate, base_amount_minor, memo
           ) VALUES
             ($1,$2,1,$3,'SAR', 10000,1.000000, 10000,'Opening Inventory'),
             ($1,$2,2,$4,'SAR',-10000,1.000000,-10000,'Opening Equity')`,
          [w.aeA, jeId, w.invAccA, w.eqAccA]
        );
        const mvId = randomUUID();
        await tx.query(
          `INSERT INTO public.stock_movements (
             id, accounting_entity_id, document_number, item_id, warehouse_id, movement_type,
             quantity_scaled, unit_scale, unit_cost_minor, total_cost_minor,
             journal_entry_id, created_by_user_id, created_by_name, created_at_utc
           ) VALUES ($1,$2,'OPEN-GAP-1',$3,$4,'receipt',500,2,2000,10000,$5,$6,'Gap Owner A','2026-04-01T00:00:00Z')`,
          [mvId, w.aeA, itemId, whId, jeId, w.ownerA]
        );
        await tx.query(
          `INSERT INTO public.inventory_fifo_layers (
             accounting_entity_id, item_id, warehouse_id, source_movement_id,
             received_at_utc, initial_qty_scaled, remaining_qty_scaled, unit_scale, unit_cost_minor
           ) VALUES ($1,$2,$3,$4,'2026-04-01T00:00:00Z',500,500,2,2000)`,
          [w.aeA, itemId, whId, mvId]
        );
        await tx.query(
          `INSERT INTO public.warehouse_stock (
             accounting_entity_id, warehouse_id, item_id, on_hand_qty_scaled, reserved_qty_scaled
           ) VALUES ($1,$2,$3,500,0)`,
          [w.aeA, whId, itemId]
        );
      });

      // 4. Closing WH-1 with positive stock -> 409 redacted & status stays 'active'
      const badCloseWh1 = await app.request(
        `/api/v1/entities/${w.aeA}/warehouses/${whId}/lifecycle`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/warehouses/${whId}/lifecycle`,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "gap-wh-1-close-fail",
          payload: { target_status: "closed", reason: "Should fail due to stock" },
        })
      );
      assert.equal(badCloseWh1.status, 409);
      assertRedactedErrorEnvelope(await badCloseWh1.text(), "warehouse-close-with-stock");
      const whRow = await db.adminExec.query<{ status: string }>(
        `SELECT status FROM public.warehouses WHERE id = $1`,
        [whId]
      );
      assert.equal(whRow.rows[0]?.status, "active");

      // 5. FK violation (nonexistent customer) & Check/validation violation (due_date < issue_date)
      const fkRes = await app.request(
        `/api/v1/entities/${w.aeA}/sales-invoices`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-invoices`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-fk-inv",
          payload: {
            party_id: randomUUID(),
            fiscal_period_id: w.openPeriodA,
            issue_date: "2026-04-02",
            due_date: "2026-04-15",
            currency_code: "SAR",
            exchange_rate: "1.000000",
            lines: [{ item_id: itemId, warehouse_id: whId, description: "Line", quantity_scaled: "100", unit_scale: 2, unit_price_minor: "5000", tax_rate_bps: 0 }],
          },
        })
      );
      assert.ok([404, 422].includes(fkRes.status), `expected 404 or 422 on FK, got ${fkRes.status}`);
      assertRedactedErrorEnvelope(await fkRes.text(), "fk-violation");

      const chkRes = await app.request(
        `/api/v1/entities/${w.aeA}/sales-invoices`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-invoices`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-chk-inv",
          payload: {
            party_id: custId,
            fiscal_period_id: w.openPeriodA,
            issue_date: "2026-04-15",
            due_date: "2026-04-01",
            currency_code: "SAR",
            exchange_rate: "1.000000",
            lines: [{ item_id: itemId, warehouse_id: whId, description: "Line", quantity_scaled: "100", unit_scale: 2, unit_price_minor: "5000", tax_rate_bps: 0 }],
          },
        })
      );
      assert.equal(chkRes.status, 422);
      assertRedactedErrorEnvelope(await chkRes.text(), "check-violation");

      // 6. Closed warehouse sales invoice -> 409/422 redacted
      const closedWhInvRes = await app.request(
        `/api/v1/entities/${w.aeA}/sales-invoices`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-invoices`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-closed-wh-inv",
          payload: {
            party_id: custId,
            fiscal_period_id: w.openPeriodA,
            issue_date: "2026-04-02",
            due_date: "2026-04-20",
            currency_code: "SAR",
            exchange_rate: "1.000000",
            lines: [{ item_id: itemId, warehouse_id: whClosedId, description: "Line", quantity_scaled: "100", unit_scale: 2, unit_price_minor: "5000", tax_rate_bps: 0 }],
          },
        })
      );
      assert.ok([409, 422].includes(closedWhInvRes.status));
      assertRedactedErrorEnvelope(await closedWhInvRes.text(), "closed-warehouse-invoice");

      // Create valid draft invoice (2.00 units @ 50.00 = 100.00 SAR = 10000 minor)
      const draftInvRes = await app.request(
        `/api/v1/entities/${w.aeA}/sales-invoices`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-invoices`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-inv-1",
          payload: {
            party_id: custId,
            fiscal_period_id: w.openPeriodA,
            issue_date: "2026-04-02",
            due_date: "2026-04-20",
            currency_code: "SAR",
            exchange_rate: "1.000000",
            lines: [{ item_id: itemId, warehouse_id: whId, description: "Widget", quantity_scaled: "200", unit_scale: 2, unit_price_minor: "5000", tax_rate_bps: 0 }],
          },
        })
      );
      assert.equal(draftInvRes.status, 201);
      const draftInvId = ((await draftInvRes.json()) as { resource_id: string }).resource_id;

      // 7. Viewer denied Validate, Post, Archive Customer -> 403 + zero DB changes
      const viewValidate = await app.request(
        `/api/v1/entities/${w.aeA}/sales-invoices/${draftInvId}/validate`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-invoices/${draftInvId}/validate`,
          aeId: w.aeA,
          token: w.tokenViewerA,
          idempotencyKey: "gap-view-val",
          payload: { confirm: true },
        })
      );
      assert.equal(viewValidate.status, 403);
      assertRedactedErrorEnvelope(await viewValidate.text(), "viewer-validate");

      const viewPost = await app.request(
        `/api/v1/entities/${w.aeA}/sales-invoices/${draftInvId}/post`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-invoices/${draftInvId}/post`,
          aeId: w.aeA,
          token: w.tokenViewerA,
          idempotencyKey: "gap-view-post",
          payload: { confirm_post: true },
        })
      );
      assert.equal(viewPost.status, 403);
      assertRedactedErrorEnvelope(await viewPost.text(), "viewer-post");

      const viewArchive = await app.request(
        `/api/v1/entities/${w.aeA}/customers/${custId}/archive`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/customers/${custId}/archive`,
          aeId: w.aeA,
          token: w.tokenViewerA,
          idempotencyKey: "gap-view-arch",
          payload: {},
        })
      );
      assert.equal(viewArchive.status, 403);
      assertRedactedErrorEnvelope(await viewArchive.text(), "viewer-archive");

      // Verify customer stays active & invoice still draft
      const custActiveRes = await db.adminExec.query<{ is_active: boolean }>(
        `SELECT is_active FROM public.accounting_entity_party_links WHERE id = $1`,
        [custId]
      );
      assert.equal(custActiveRes.rows[0]?.is_active, true);
      const invBeforePost = await db.adminExec.query<{ status: string }>(
        `SELECT status FROM public.sales_invoices WHERE id = $1`,
        [draftInvId]
      );
      assert.equal(invBeforePost.rows[0]?.status, "draft");

      // 8. Cross-tenant RLS isolation: Entity B cannot read Entity A customer/invoice -> 404
      const crossRead = await app.request(`/api/v1/entities/${w.aeA}/sales-invoices/${draftInvId}`, {
        headers: { Authorization: w.tokenOwnerB },
      });
      assert.equal(crossRead.status, 404);
      assertRedactedErrorEnvelope(await crossRead.text(), "cross-tenant-rls");

      // 9. Closed fiscal period posting -> 409 PERIOD_CLOSED, zero JEs added
      const closedPeriodInvRes = await app.request(
        `/api/v1/entities/${w.aeA}/sales-invoices`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-invoices`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-closed-per-inv",
          payload: {
            party_id: custId,
            fiscal_period_id: w.closedPeriodA,
            issue_date: "2026-02-15",
            due_date: "2026-02-28",
            currency_code: "SAR",
            exchange_rate: "1.000000",
            lines: [{ description: "Closed", quantity_scaled: "100", unit_scale: 2, unit_price_minor: "1000", tax_rate_bps: 0 }],
          },
        })
      );
      assert.equal(closedPeriodInvRes.status, 409);
      assertRedactedErrorEnvelope(await closedPeriodInvRes.text(), "closed-period");

      // Draft Cash Receipt (SAR) before posting -> test allocating unposted receipt/draft invoice -> 409
      const draftCrRes = await app.request(
        `/api/v1/entities/${w.aeA}/cash-receipts`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/cash-receipts`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-cr-draft-1",
          payload: {
            party_id: custId,
            fiscal_period_id: w.openPeriodA,
            receipt_date: "2026-04-03",
            currency_code: "SAR",
            exchange_rate: "1.000000",
            amount_minor: "10000",
            cash_account_id: w.cashAccountSarId,
          },
        })
      );
      assert.equal(draftCrRes.status, 201);
      const crId = ((await draftCrRes.json()) as { resource_id: string }).resource_id;

      // Viewer denied allocate -> 403
      const viewAlloc = await app.request(
        `/api/v1/entities/${w.aeA}/allocations`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/allocations`,
          aeId: w.aeA,
          token: w.tokenViewerA,
          idempotencyKey: "gap-view-alloc",
          payload: { cash_receipt_id: crId, allocations: [{ sales_invoice_id: draftInvId, allocated_minor: "1000" }] },
        })
      );
      assert.equal(viewAlloc.status, 403);

      // Allocate unposted draft receipt -> 409 + 0 allocation rows
      const draftAlloc = await app.request(
        `/api/v1/entities/${w.aeA}/allocations`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/allocations`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-alloc-draft-rcpt",
          payload: { cash_receipt_id: crId, allocations: [{ sales_invoice_id: draftInvId, allocated_minor: "1000" }] },
        })
      );
      assert.equal(draftAlloc.status, 409);
      assertRedactedErrorEnvelope(await draftAlloc.text(), "allocate-draft-receipt");

      // Post receipt first, then try allocating against DRAFT sales invoice -> 409 + 0 allocation rows
      const postCr = await app.request(
        `/api/v1/entities/${w.aeA}/cash-receipts/${crId}/post`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/cash-receipts/${crId}/post`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-cr-post-1",
          payload: { confirm_post: true },
        })
      );
      assert.equal(postCr.status, 200);
      const postedCrId = ((await postCr.json()) as { resource_id: string }).resource_id;

      const allocToDraftInv = await app.request(
        `/api/v1/entities/${w.aeA}/allocations`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/allocations`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-alloc-draft-inv",
          payload: { cash_receipt_id: postedCrId, allocations: [{ sales_invoice_id: draftInvId, allocated_minor: "1000" }] },
        })
      );
      assert.equal(allocToDraftInv.status, 409);
      assertRedactedErrorEnvelope(await allocToDraftInv.text(), "allocate-draft-invoice");

      // 10. Post Sales Invoice -> test duplicate post (409), immutability PATCH (409), EUR receipt currency mismatch (422)
      const postInv = await app.request(
        `/api/v1/entities/${w.aeA}/sales-invoices/${draftInvId}/post`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-invoices/${draftInvId}/post`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-inv-post-1",
          payload: { confirm_post: true },
        })
      );
      assert.equal(postInv.status, 200);
      const postedInvDetail = (await postInv.json()) as {
        data: { version: number; lines: Array<{ id: string }> };
      };
      const invLineId = postedInvDetail.data.lines[0]!.id;

      const jeBeforeDup = await db.adminExec.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.journal_entries WHERE accounting_entity_id = $1`,
        [w.aeA]
      );

      // Duplicate post Sales Invoice (new Idempotency-Key) -> 409, no extra JE
      const dupPostInv = await app.request(
        `/api/v1/entities/${w.aeA}/sales-invoices/${draftInvId}/post`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-invoices/${draftInvId}/post`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-inv-post-dup",
          payload: { confirm_post: true },
        })
      );
      assert.equal(dupPostInv.status, 409);
      assertRedactedErrorEnvelope(await dupPostInv.text(), "dup-post-invoice");

      // Duplicate post Cash Receipt (new Idempotency-Key) -> 409, no extra JE
      const dupPostCr = await app.request(
        `/api/v1/entities/${w.aeA}/cash-receipts/${crId}/post`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/cash-receipts/${crId}/post`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-cr-post-dup",
          payload: { confirm_post: true },
        })
      );
      assert.equal(dupPostCr.status, 409);
      assertRedactedErrorEnvelope(await dupPostCr.text(), "dup-post-receipt");

      // Immutability PATCH on posted invoice & posted receipt -> 409
      const patchPostedInv = await app.request(
        `/api/v1/entities/${w.aeA}/sales-invoices/${draftInvId}`,
        buildCmd({
          method: "PATCH",
          path: `/api/v1/entities/${w.aeA}/sales-invoices/${draftInvId}`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-inv-patch-posted",
          expectedVersion: postedInvDetail.data.version,
          payload: { notes: "tamper" },
        })
      );
      assert.equal(patchPostedInv.status, 409);
      assertRedactedErrorEnvelope(await patchPostedInv.text(), "immutability-invoice");

      const patchPostedCr = await app.request(
        `/api/v1/entities/${w.aeA}/cash-receipts/${crId}`,
        buildCmd({
          method: "PATCH",
          path: `/api/v1/entities/${w.aeA}/cash-receipts/${crId}`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-cr-patch-posted",
          expectedVersion: 2,
          payload: { reference: "TAMPER" },
        })
      );
      assert.equal(patchPostedCr.status, 409);
      assertRedactedErrorEnvelope(await patchPostedCr.text(), "immutability-receipt");

      // Create & post Sales Return, then test duplicate post (409) & over-return (409)
      const srDraftRes = await app.request(
        `/api/v1/entities/${w.aeA}/sales-returns`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-returns`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-sr-1",
          payload: {
            sales_invoice_id: draftInvId,
            fiscal_period_id: w.openPeriodA,
            return_date: "2026-04-04",
            reason: "Defective goods",
            lines: [{ sales_invoice_line_id: invLineId, quantity_scaled: "100" }],
          },
        })
      );
      assert.equal(srDraftRes.status, 201);
      const srId = ((await srDraftRes.json()) as { resource_id: string }).resource_id;

      const postSr = await app.request(
        `/api/v1/entities/${w.aeA}/sales-returns/${srId}/post`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-returns/${srId}/post`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-sr-post-1",
          payload: { confirm_post: true },
        })
      );
      assert.equal(postSr.status, 200);

      const dupPostSr = await app.request(
        `/api/v1/entities/${w.aeA}/sales-returns/${srId}/post`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-returns/${srId}/post`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-sr-post-dup",
          payload: { confirm_post: true },
        })
      );
      assert.equal(dupPostSr.status, 409);
      assertRedactedErrorEnvelope(await dupPostSr.text(), "dup-post-return");

      // JE count increased by exactly +1 (from posting srId) and NO duplicate JEs
      const jeAfterDup = await db.adminExec.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.journal_entries WHERE accounting_entity_id = $1`,
        [w.aeA]
      );
      assert.equal(jeAfterDup.rows[0]!.cnt, jeBeforeDup.rows[0]!.cnt + 1);

      // Over-return redacted -> 409
      const overRetRes = await app.request(
        `/api/v1/entities/${w.aeA}/sales-returns`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/sales-returns`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-sr-over",
          payload: {
            sales_invoice_id: draftInvId,
            fiscal_period_id: w.openPeriodA,
            return_date: "2026-04-04",
            reason: "Excessive return",
            lines: [{ sales_invoice_line_id: invLineId, quantity_scaled: "150" }],
          },
        })
      );
      assert.equal(overRetRes.status, 409);
      assertRedactedErrorEnvelope(await overRetRes.text(), "over-return");

      // EUR Cash Receipt allocated against SAR Sales Invoice -> currency mismatch rejected + 0 allocation rows
      const eurCrId = randomUUID();
      await withTenantAppTransaction(db.runner, w.aeA, async (tx) => {
        const arEurId = randomUUID();
        const cashEurIdRes = await tx.query<{ ledger_account_id: string }>(
          `SELECT ledger_account_id FROM public.cash_accounts WHERE id = $1`,
          [w.cashAccountEurId]
        );
        const cashEurGlId = cashEurIdRes.rows[0]!.ledger_account_id;
        await tx.query(
          `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable, is_active)
           VALUES ($1, $2, '1120', 'AR EUR', 'asset', 'debit', 'EUR', true, true)`,
          [arEurId, w.aeA]
        );
        const seqRes = await tx.query<{ seq: string }>(
          `SELECT public.fn_allocate_document_sequence($1::uuid, 'GLOBAL', 'JE_ENTRY_NUM')::text AS seq`,
          [w.aeA]
        );
        const jeEurId = randomUUID();
        await tx.query(
          `INSERT INTO public.journal_entries (
             id, accounting_entity_id, site_id, document_number, entry_number, fiscal_period_id,
             entry_date, description, idempotency_key, request_hash, entity_name_snapshot,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'JE-EUR-GAP',$6,$4,'2026-04-04','EUR Receipt',
                     'idem-eur-gap-1',repeat('c',64),'Gap Entity A',$5,'Gap Owner A','owner',$5,'Gap Owner A')`,
          [jeEurId, w.aeA, w.siteA, w.openPeriodA, w.ownerA, seqRes.rows[0]!.seq]
        );
        await tx.query(
          `INSERT INTO public.postings (
             accounting_entity_id, journal_entry_id, line_no, account_id, currency_code,
             amount_minor, exchange_rate, base_amount_minor, memo
           ) VALUES
             ($1,$2,1,$3,'EUR', 1000,4.000000, 4000,'EUR Cash'),
             ($1,$2,2,$4,'EUR',-1000,4.000000,-4000,'EUR AR')`,
          [w.aeA, jeEurId, cashEurGlId, arEurId]
        );
        await tx.query(
          `INSERT INTO public.cash_receipts (
             id, accounting_entity_id, site_id, document_number, receipt_date,
             currency_code, exchange_rate, amount_minor, base_amount_minor, journal_entry_id,
             party_link_id, fiscal_period_id, cash_account_id,
             idempotency_key, request_hash,
             entity_name_snapshot, site_code_snapshot, site_name_snapshot,
             created_by_user_id, created_by_name, created_by_role,
             updated_by_user_id, updated_by_name
           ) VALUES (
             $1, $2, $3, 'RCPT-EUR-001', '2026-04-04',
             'EUR', 4.000000, 1000, 4000, $4,
             $5, $6, $7,
             'idem-rcpt-eur-1', repeat('d',64),
             'Gap Entity A', 'RUH', 'Riyadh Main',
             $8, 'Gap Owner A', 'owner',
             $8, 'Gap Owner A'
           )`,
          [eurCrId, w.aeA, w.siteA, jeEurId, custId, w.openPeriodA, w.cashAccountEurId, w.ownerA]
        );
      });

      const currMismatchAlloc = await app.request(
        `/api/v1/entities/${w.aeA}/allocations`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/allocations`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-alloc-curr-mismatch",
          payload: { cash_receipt_id: eurCrId, allocations: [{ sales_invoice_id: draftInvId, allocated_minor: "500" }] },
        })
      );
      assert.ok([409, 422].includes(currMismatchAlloc.status));
      assertRedactedErrorEnvelope(await currMismatchAlloc.text(), "currency-mismatch-allocation");

      // Over-allocation redacted -> 409 + 0 allocations
      const overAlloc = await app.request(
        `/api/v1/entities/${w.aeA}/allocations`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/allocations`,
          aeId: w.aeA,
          token: w.tokenAccountantA,
          idempotencyKey: "gap-alloc-over",
          payload: { cash_receipt_id: postedCrId, allocations: [{ sales_invoice_id: draftInvId, allocated_minor: "999999" }] },
        })
      );
      assert.equal(overAlloc.status, 409);
      assertRedactedErrorEnvelope(await overAlloc.text(), "over-allocation");

      const allocRows = await db.adminExec.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.invoice_payment_allocations WHERE accounting_entity_id = $1`,
        [w.aeA]
      );
      assert.equal(allocRows.rows[0]?.cnt, 0, "Rejected allocations must leave zero allocation rows");

      // 11. Unexpected DB error (500 INTERNAL) — exercises real mapO2cPgError + app.onError path
      const failingRunner: PgSessionRunner = {
        async withTransaction() {
          throw Object.assign(
            new Error('SELECT * FROM secret_table; DETAIL: Key (id)=(1) violates constraint "uq_secret_leak"'),
            { code: "XX000", constraint: "uq_secret_leak" }
          );
        },
      };
      const failingLogs: InternalErrorDiagnosticLog[] = [];
      const failingApp = createMizanBackendApp({
        tokenVerifier: createGapTokenVerifier(),
        membershipStore: createPgMembershipStore(db.runner),
        persistence: createPgPersistencePort(failingRunner),
        onInternalErrorDiagnostic: (entry) => failingLogs.push(entry),
      });
      const err500Res = await failingApp.request(
        `/api/v1/entities/${w.aeA}/customers`,
        buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/customers`,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "gap-500-internal",
          payload: { code: "C500", display_name: "Err 500 Secret Payload 999999" },
        })
      );
      assert.equal(err500Res.status, 500);
      const err500BodyText = await err500Res.text();
      const err500Parsed = assertRedactedErrorEnvelope(err500BodyText, "unexpected-db-500");
      const err500Obj = err500Parsed["error"] as { code: string; message: string; details: Record<string, unknown> };
      assert.equal(err500Obj.code, "INTERNAL");
      assert.equal(err500Obj.message, "An unexpected internal error occurred.");
      assert.equal(typeof err500Obj.details["request_id"], "string");
      assert.ok(String(err500Obj.details["request_id"]).startsWith("req_"));
      assert.equal(err500BodyText.includes("XX000"), false);
      assert.equal(err500BodyText.includes("uq_secret_leak"), false);

      assert.equal(failingLogs.length, 1);
      const err500Log = failingLogs[0]!;
      assert.equal(err500Log.event, "mizan.http.error");
      assert.equal(err500Log.request_id, err500Obj.details["request_id"]);
      assert.equal(err500Log.error_code, "INTERNAL");
      assert.equal(err500Log.http_status, 500);
      assert.equal(err500Log.sqlstate, "XX000");
      assert.equal(err500Log.constraint_name, "uq_secret_leak");
      assert.equal(err500Log.error_class, "Error");
      const serializedLog = JSON.stringify(err500Log);
      assert.equal(serializedLog.includes("secret_table"), false, "Internal log must not contain raw SQL table names");
      assert.equal(serializedLog.includes("SELECT"), false, "Internal log must not contain raw SQL statements");
      assert.equal(serializedLog.includes("DETAIL:"), false, "Internal log must not contain raw PG detail");
      assert.equal(serializedLog.includes("tok-gap-owner-a"), false, "Internal log must not contain Bearer tokens");
      assert.equal(serializedLog.includes("Err 500 Secret Payload"), false, "Internal log must not contain request payload");
    } finally {
      const close = await db.close();
      assert.equal(close.remainingConnectionsBeforeDrop, 0);
      assert.equal(close.forcedDropUsed, false);
    }
  });

  it("Prevents concurrent over-return & duplicate Idempotency-Key races cleanly + proves real node:http CORS X-Request-Hash", async () => {
    const db = await createIsolatedDb("race_http");
    try {
      await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      const w = await seedGapWorld(db.adminExec);
      const app = createMizanBackendApp({
        tokenVerifier: createGapTokenVerifier(),
        membershipStore: createPgMembershipStore(db.runner),
        persistence: createPgPersistencePort(db.runner),
        allowedOrigins: ["http://localhost:3000"],
      });

      // 1. Real node:http TCP server + CORS OPTIONS allowlist (X-Request-Hash) + REST GET/POST
      const server = createMizanNodeHttpServer({ app, maxBodyBytes: 1_048_576 });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      const addr = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      try {
        const preflightOk = await fetch(`${baseUrl}/api/v1/entities/${w.aeA}/customers`, {
          method: "OPTIONS",
          headers: {
            Origin: "http://localhost:3000",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Authorization, Content-Type, Idempotency-Key, X-Request-Hash",
          },
        });
        assert.equal(preflightOk.status, 204);
        assert.equal(preflightOk.headers.get("access-control-allow-origin"), "http://localhost:3000");
        const allowHeaders = preflightOk.headers.get("access-control-allow-headers") ?? "";
        assert.ok(allowHeaders.includes("X-Request-Hash"), `Allow-Headers missing X-Request-Hash: ${allowHeaders}`);

        const preflightDenied = await fetch(`${baseUrl}/api/v1/entities/${w.aeA}/customers`, {
          method: "OPTIONS",
          headers: {
            Origin: "https://evil.untrusted.example",
            "Access-Control-Request-Method": "POST",
          },
        });
        assert.equal(preflightDenied.status, 403);

        // Real TCP HTTP context GET + customer POST over node:http
        const ctxTcp = await fetch(`${baseUrl}/api/v1/entities/${w.aeA}/context`, {
          headers: { Authorization: w.tokenOwnerA, Origin: "http://localhost:3000" },
        });
        assert.equal(ctxTcp.status, 200);
        const ctxJson = (await ctxTcp.json()) as { data: { base_currency: { code: string } } };
        assert.equal(ctxJson.data.base_currency.code, "SAR");

        const custInit = buildCmd({
          method: "POST",
          path: `/api/v1/entities/${w.aeA}/customers`,
          aeId: w.aeA,
          token: w.tokenOwnerA,
          idempotencyKey: "tcp-cust-1",
          payload: { code: "TCP-C1", display_name: "TCP Customer" },
        });
        const custTcpRes = await fetch(`${baseUrl}/api/v1/entities/${w.aeA}/customers`, custInit);
        assert.equal(custTcpRes.status, 201);
        const custId = ((await custTcpRes.json()) as { resource_id: string }).resource_id;

        // Seed Service Invoice (qty 5.00 = 500 scaled) -> post
        const invRes = await fetch(
          `${baseUrl}/api/v1/entities/${w.aeA}/sales-invoices`,
          buildCmd({
            method: "POST",
            path: `/api/v1/entities/${w.aeA}/sales-invoices`,
            aeId: w.aeA,
            token: w.tokenAccountantA,
            idempotencyKey: "tcp-inv-1",
            payload: {
              party_id: custId,
              fiscal_period_id: w.openPeriodA,
              issue_date: "2026-04-05",
              due_date: "2026-04-25",
              currency_code: "SAR",
              exchange_rate: "1.000000",
              lines: [{ description: "Consulting", quantity_scaled: "500", unit_scale: 2, unit_price_minor: "1000", tax_rate_bps: 0 }],
            },
          })
        );
        assert.equal(invRes.status, 201);
        const invJson = (await invRes.json()) as { resource_id: string };
        const invId = invJson.resource_id;

        const postInv = await fetch(
          `${baseUrl}/api/v1/entities/${w.aeA}/sales-invoices/${invId}/post`,
          buildCmd({
            method: "POST",
            path: `/api/v1/entities/${w.aeA}/sales-invoices/${invId}/post`,
            aeId: w.aeA,
            token: w.tokenAccountantA,
            idempotencyKey: "tcp-inv-post-1",
            payload: { confirm_post: true },
          })
        );
        assert.equal(postInv.status, 200);
        const postInvJson = (await postInv.json()) as { data: { lines: Array<{ id: string }> } };
        const invLineId = postInvJson.data.lines[0]!.id;

        // Create TWO draft sales returns each requesting 3.00 out of 5.00 sold
        const sr1Res = await fetch(
          `${baseUrl}/api/v1/entities/${w.aeA}/sales-returns`,
          buildCmd({
            method: "POST",
            path: `/api/v1/entities/${w.aeA}/sales-returns`,
            aeId: w.aeA,
            token: w.tokenAccountantA,
            idempotencyKey: "race-sr-create-1",
            payload: {
              sales_invoice_id: invId,
              fiscal_period_id: w.openPeriodA,
              return_date: "2026-04-06",
              reason: "Return wave 1",
              lines: [{ sales_invoice_line_id: invLineId, quantity_scaled: "300" }],
            },
          })
        );
        assert.equal(sr1Res.status, 201);
        const sr1Id = ((await sr1Res.json()) as { resource_id: string }).resource_id;

        const sr2Res = await fetch(
          `${baseUrl}/api/v1/entities/${w.aeA}/sales-returns`,
          buildCmd({
            method: "POST",
            path: `/api/v1/entities/${w.aeA}/sales-returns`,
            aeId: w.aeA,
            token: w.tokenAccountantA,
            idempotencyKey: "race-sr-create-2",
            payload: {
              sales_invoice_id: invId,
              fiscal_period_id: w.openPeriodA,
              return_date: "2026-04-06",
              reason: "Return wave 2",
              lines: [{ sales_invoice_line_id: invLineId, quantity_scaled: "300" }],
            },
          })
        );
        assert.equal(sr2Res.status, 201);
        const sr2Id = ((await sr2Res.json()) as { resource_id: string }).resource_id;

        if (db.mode === "tcp-pg-pool") {
          // Real 2-connection parallel over-return race over TCP HTTP -> Live PostgreSQL
          const [p1, p2] = await Promise.all([
            fetch(
              `${baseUrl}/api/v1/entities/${w.aeA}/sales-returns/${sr1Id}/post`,
              buildCmd({
                method: "POST",
                path: `/api/v1/entities/${w.aeA}/sales-returns/${sr1Id}/post`,
                aeId: w.aeA,
                token: w.tokenAccountantA,
                idempotencyKey: "race-sr-post-1",
                payload: { confirm_post: true },
              })
            ),
            fetch(
              `${baseUrl}/api/v1/entities/${w.aeA}/sales-returns/${sr2Id}/post`,
              buildCmd({
                method: "POST",
                path: `/api/v1/entities/${w.aeA}/sales-returns/${sr2Id}/post`,
                aeId: w.aeA,
                token: w.tokenAccountantA,
                idempotencyKey: "race-sr-post-2",
                payload: { confirm_post: true },
              })
            ),
          ]);
          const statuses = [p1.status, p2.status].sort((a, b) => a - b);
          assert.deepEqual(statuses, [200, 409], `Expected [200, 409] under 2-connection over-return race, got ${statuses.join(",")}`);
          const failedBody = p1.status === 409 ? await p1.text() : await p2.text();
          assertRedactedErrorEnvelope(failedBody, "concurrent-over-return");

          // Real 2-connection parallel same Idempotency-Key race -> single customer created!
          const sameKeyInit = buildCmd({
            method: "POST",
            path: `/api/v1/entities/${w.aeA}/customers`,
            aeId: w.aeA,
            token: w.tokenOwnerA,
            idempotencyKey: "race-same-idem-cust",
            payload: { code: "RACE-IDEM", display_name: "Race Idem Cust" },
          });
          const [i1, i2] = await Promise.all([
            fetch(`${baseUrl}/api/v1/entities/${w.aeA}/customers`, sameKeyInit),
            fetch(`${baseUrl}/api/v1/entities/${w.aeA}/customers`, sameKeyInit),
          ]);
          assert.ok([200, 201, 409].includes(i1.status) && [200, 201, 409].includes(i2.status));
          assert.ok(i1.status === 201 || i2.status === 201);
          const cntIdem = await db.adminExec.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM public.accounting_entity_party_links WHERE accounting_entity_id = $1 AND code = 'RACE-IDEM'`,
            [w.aeA]
          );
          assert.equal(cntIdem.rows[0]?.cnt, 1);
        } else {
          // Embedded PGlite sequential deterministic proof over real node:http TCP
          const p1 = await fetch(
            `${baseUrl}/api/v1/entities/${w.aeA}/sales-returns/${sr1Id}/post`,
            buildCmd({
              method: "POST",
              path: `/api/v1/entities/${w.aeA}/sales-returns/${sr1Id}/post`,
              aeId: w.aeA,
              token: w.tokenAccountantA,
              idempotencyKey: "seq-sr-post-1",
              payload: { confirm_post: true },
            })
          );
          assert.equal(p1.status, 200);

          const p2 = await fetch(
            `${baseUrl}/api/v1/entities/${w.aeA}/sales-returns/${sr2Id}/post`,
            buildCmd({
              method: "POST",
              path: `/api/v1/entities/${w.aeA}/sales-returns/${sr2Id}/post`,
              aeId: w.aeA,
              token: w.tokenAccountantA,
              idempotencyKey: "seq-sr-post-2",
              payload: { confirm_post: true },
            })
          );
          assert.equal(p2.status, 409);
          assertRedactedErrorEnvelope(await p2.text(), "seq-over-return");

          const sameKeyInit = buildCmd({
            method: "POST",
            path: `/api/v1/entities/${w.aeA}/customers`,
            aeId: w.aeA,
            token: w.tokenOwnerA,
            idempotencyKey: "seq-same-idem-cust",
            payload: { code: "SEQ-IDEM", display_name: "Seq Idem Cust" },
          });
          const i1 = await fetch(`${baseUrl}/api/v1/entities/${w.aeA}/customers`, sameKeyInit);
          const i2 = await fetch(`${baseUrl}/api/v1/entities/${w.aeA}/customers`, sameKeyInit);
          assert.equal(i1.status, 201);
          assert.equal(i2.status, 200);
          const cntIdem = await db.adminExec.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM public.accounting_entity_party_links WHERE accounting_entity_id = $1 AND code = 'SEQ-IDEM'`,
            [w.aeA]
          );
          assert.equal(cntIdem.rows[0]?.cnt, 1);
        }

        const totalReturned = await db.adminExec.query<{ qty: string }>(
          `SELECT COALESCE(SUM(srl.quantity_scaled), 0)::text AS qty
           FROM public.sales_return_lines srl
           JOIN public.sales_returns s ON s.id = srl.sales_return_id
           WHERE s.accounting_entity_id = $1 AND s.sales_invoice_id = $2 AND s.status = 'posted'`,
          [w.aeA, invId]
        );
        assert.equal(totalReturned.rows[0]?.qty, "300");
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      const close = await db.close();
      assert.equal(close.remainingConnectionsBeforeDrop, 0);
      assert.equal(close.forcedDropUsed, false);
    }
  });
});
