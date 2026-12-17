import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Pool, type PoolClient } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { runForwardOnlyMigrations, type SqlExecutor } from "../src/db/pg-migrator.js";
import {
  createNodePgRunner,
  createPgMembershipStore,
  createPgPersistencePort,
  createSingleExecutorPgRunner,
  withTenantAppTransaction,
  type PgSessionRunner,
} from "../src/db/pg-repository.js";
import { createMizanBackendApp } from "../src/http/app.js";
import {
  createStaticPublicKeyResolver,
  FirebaseIdTokenVerifier,
} from "../src/security/firebase-jwt-verifier.js";

/**
 * MIZAN ERP — Batch 4 Live PostgreSQL RLS, Accounting & Adversarial Integration Suite
 *
 * Execution Modes:
 *  - When `DATABASE_URL` is provided (GitHub Actions CI PostgreSQL 17 / 16 or local PG server):
 *    Runs over TCP `pg.Pool` with true multi-connection concurrency verification.
 *  - Otherwise (container without PostgreSQL daemon):
 *    Runs on embedded real PostgreSQL 17 WASM (`@electric-sql/pglite` + `btree_gist`).
 *
 * Covers ALL 9 Batch 4 mandatory adversarial scenarios + AUD-04 + Owner Decision 3 attribution.
 */

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const PROJECT_ID = "mizan-batch4-live";
const KID = "batch4-k1";

function mintBearer(firebaseUid: string, email: string, provider = "google.com"): string {
  const now = Math.floor(Date.now() / 1000);
  const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: KID })).toString("base64url");
  const p = Buffer.from(
    JSON.stringify({
      aud: PROJECT_ID,
      iss: `https://securetoken.google.com/${PROJECT_ID}`,
      sub: firebaseUid,
      email,
      iat: now - 30,
      auth_time: now - 30,
      exp: now + 3600,
      firebase: { sign_in_provider: provider },
    })
  ).toString("base64url");
  const signer = createSign("RSA-SHA256");
  signer.update(`${h}.${p}`);
  signer.end();
  return `Bearer ${h}.${p}.${signer.sign(privateKey).toString("base64url")}`;
}

interface TestDbHarness {
  readonly mode: "tcp-pg-pool" | "embedded-pglite";
  readonly pgVersion: string;
  readonly adminExec: SqlExecutor;
  readonly runner: PgSessionRunner;
  readonly pool: Pool | null;
  close(): Promise<void>;
}

async function createTestDbHarness(): Promise<TestDbHarness> {
  const dbUrl = process.env["DATABASE_URL"]?.trim();
  if (dbUrl) {
    let isClosing = false;
    const unexpectedPoolErrors: Error[] = [];
    const liveClients = new Set<PoolClient>();
    const pool = new Pool({ connectionString: dbUrl, max: 10 });
    pool.on("connect", (c) => liveClients.add(c));
    pool.on("remove", (c) => liveClients.delete(c));
    pool.on("error", (err) => {
      const pgErr = err as { code?: string };
      if (!(isClosing && pgErr.code === "57P01")) {
        unexpectedPoolErrors.push(err);
      }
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
    const ver = await adminExec.query<{ version: string }>("SELECT version()");
    return {
      mode: "tcp-pg-pool",
      pgVersion: ver.rows[0]?.version ?? "unknown",
      adminExec,
      runner,
      pool,
      async close() {
        isClosing = true;
        let removeListener: (() => void) | undefined;
        const allRemoved = new Promise<void>((resolve) => {
          if (liveClients.size === 0) {
            resolve();
            return;
          }
          const onRemove = () => {
            if (liveClients.size === 0) {
              resolve();
            }
          };
          removeListener = onRemove;
          pool.on("remove", onRemove);
        });
        await pool.end();
        if (liveClients.size > 0) {
          await Promise.race([
            allRemoved,
            new Promise<void>((resolve) => setTimeout(resolve, 4000)),
          ]);
        }
        if (removeListener) {
          pool.removeListener("remove", removeListener);
        }
        if (unexpectedPoolErrors.length > 0) {
          throw new Error(
            `UNEXPECTED_PG_POOL_ERRORS (${unexpectedPoolErrors.length}): ${unexpectedPoolErrors.map((e) => e.message).join("; ")}`
          );
        }
      },
    };
  }

  const pglite = new PGlite({ extensions: { btree_gist } });
  const adminExec: SqlExecutor = {
    query: (text, params) => pglite.query(text, params ? [...params] : undefined),
    exec: (sql) => pglite.exec(sql),
  };
  const runner = createSingleExecutorPgRunner(adminExec);
  const ver = await adminExec.query<{ version: string }>("SELECT version()");
  return {
    mode: "embedded-pglite",
    pgVersion: ver.rows[0]?.version ?? "unknown",
    adminExec,
    runner,
    pool: null,
    async close() {
      await pglite.close();
    },
  };
}

describe("Batch 4 — Live PostgreSQL Migrations, 3-Role NOBYPASSRLS, FORCE RLS & 9 Adversarial Scenarios", () => {
  let harness: TestDbHarness;

  // Seeded Tenant A & Tenant B fixtures
  const principalA = randomUUID();
  const principalViewerA = randomUUID();
  const principalOperatorA = randomUUID();
  const principalB = randomUUID();
  const wsA = randomUUID();
  const wsB = randomUUID();
  const aeA = randomUUID();
  const aeB = randomUUID();
  const leA = randomUUID();
  const siteA = randomUUID();
  const openPeriodA = randomUUID();
  const closedPeriodA = randomUUID();
  const openPeriodB = randomUUID();
  const cashAccA = randomUUID();
  const revAccA = randomUUID();
  const arAccA = randomUUID();
  const invAccA = randomUUID();
  const cogsAccA = randomUUID();
  const cashAccB = randomUUID();
  const revAccB = randomUUID();
  const partyWsA = randomUUID();
  const partyLinkA = randomUUID();
  const uomA = randomUUID();
  const itemA = randomUUID();
  const warehouseA = randomUUID();

  let app: ReturnType<typeof createMizanBackendApp>;
  const tokenOwnerA = mintBearer("fb-owner-a", "owner.a@mizan.test");
  const tokenOperatorA = mintBearer("fb-operator-a", "operator.a@mizan.test");
  const tokenViewerA = mintBearer("fb-viewer-a", "viewer.a@mizan.test");
  const tokenOwnerB = mintBearer("fb-owner-b", "owner.b@mizan.test");

  before(async () => {
    harness = await createTestDbHarness();
    console.log(`[Batch4 PG Suite] mode=${harness.mode} | ${harness.pgVersion}`);

    // Apply all 20 forward-only migrations and verify idempotent re-run
    const firstRun = await runForwardOnlyMigrations(harness.adminExec);
    assert.equal(firstRun.length, 20);
    assert.ok(firstRun.every((m) => m.newlyApplied === true));

    const secondRun = await runForwardOnlyMigrations(harness.adminExec);
    assert.equal(secondRun.length, 20);
    assert.ok(secondRun.every((m) => m.newlyApplied === false));

    // Seed Principals, Workspaces, Accounting Entities A & B, Legal Entity, Site, Periods, CoA, Party, Warehouse, Item
    await harness.adminExec.query(
      `INSERT INTO public.principals (id, firebase_uid, username, display_name, email, status)
       VALUES
         ($1, 'fb-owner-a', 'owner_a', 'Amina Owner', 'owner.a@mizan.test', 'active'),
         ($2, 'fb-operator-a', 'operator_a', 'Omar Operator', 'operator.a@mizan.test', 'active'),
         ($3, 'fb-viewer-a', 'viewer_a', 'Sara Viewer', 'viewer.a@mizan.test', 'active'),
         ($4, 'fb-owner-b', 'owner_b', 'Bilal TenantB', 'owner.b@mizan.test', 'active')`,
      [principalA, principalOperatorA, principalViewerA, principalB]
    );

    await harness.adminExec.query(
      `INSERT INTO public.workspaces (id, workspace_type, display_name, created_by_user_id, created_by_name, updated_by_user_id, updated_by_name)
       VALUES
         ($1, 'organization', 'Workspace Alpha', $3, 'Amina Owner', $3, 'Amina Owner'),
         ($2, 'organization', 'Workspace Beta', $4, 'Bilal TenantB', $4, 'Bilal TenantB')`,
      [wsA, wsB, principalA, principalB]
    );

    await harness.adminExec.query(
      `INSERT INTO public.accounting_entities (
         id, workspace_id, entity_type, display_name, setup_state, base_currency_code, entity_timezone,
         created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
       ) VALUES
         ($1, $3, 'business', 'Alpha Trading AE', 'configured', 'USD', 'Asia/Riyadh', $5, 'Amina Owner', $5, 'Amina Owner'),
         ($2, $4, 'business', 'Beta Logistics AE', 'configured', 'USD', 'UTC', $6, 'Bilal TenantB', $6, 'Bilal TenantB')`,
      [aeA, aeB, wsA, wsB, principalA, principalB]
    );

    await harness.adminExec.query(
      `INSERT INTO public.legal_entities (id, workspace_id, legal_name, country_code)
       VALUES ($1, $2, 'Alpha Trading LLC', 'YE')`,
      [leA, wsA]
    );
    await harness.adminExec.query(
      `INSERT INTO public.accounting_entity_legal_entity_links (accounting_entity_id, legal_entity_id)
       VALUES ($1, $2)`,
      [aeA, leA]
    );
    await harness.adminExec.query(
      `INSERT INTO public.sites (id, accounting_entity_id, code, display_name, is_main)
       VALUES ($1, $2, 'HQ', 'Headquarters Branch', true)`,
      [siteA, aeA]
    );

    await harness.adminExec.query(
      `INSERT INTO public.accounting_entity_memberships (accounting_entity_id, principal_id, role_code, status)
       VALUES
         ($1, $3, 'owner', 'active'),
         ($1, $4, 'operator', 'active'),
         ($1, $5, 'viewer', 'active'),
         ($2, $6, 'owner', 'active')`,
      [aeA, aeB, principalA, principalOperatorA, principalViewerA, principalB]
    );

    await harness.adminExec.query(
      `INSERT INTO public.currencies (accounting_entity_id, code, name, symbol, minor_unit_scale, display_scale, is_base)
       VALUES
         ($1, 'USD', 'US Dollar', '$', 2, 2, true),
         ($1, 'EUR', 'Euro', '€', 2, 2, false),
         ($2, 'USD', 'US Dollar', '$', 2, 2, true)`,
      [aeA, aeB]
    );

    await harness.adminExec.query(
      `INSERT INTO public.fiscal_periods (id, accounting_entity_id, code, name, start_date, end_date, status)
       VALUES
         ($1, $4, 'FY2026-Q1', 'Q1 2026', '2026-01-01', '2026-03-31', 'open'),
         ($2, $4, 'FY2025-Q4', 'Q4 2025', '2025-10-01', '2025-12-31', 'closed'),
         ($3, $5, 'FY2026-Q1', 'Q1 2026', '2026-01-01', '2026-03-31', 'open')`,
      [openPeriodA, closedPeriodA, openPeriodB, aeA, aeB]
    );

    await harness.adminExec.query(
      `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable)
       VALUES
         ($1, $8, '1010', 'Cash USD', 'asset', 'debit', 'USD', true),
         ($2, $8, '4010', 'Sales Revenue', 'revenue', 'credit', 'USD', true),
         ($3, $8, '1200', 'Accounts Receivable', 'asset', 'debit', 'USD', true),
         ($4, $8, '1300', 'Inventory Asset', 'asset', 'debit', 'USD', true),
         ($5, $8, '5010', 'COGS', 'expense', 'debit', 'USD', true),
         ($6, $9, '1010', 'Beta Cash USD', 'asset', 'debit', 'USD', true),
         ($7, $9, '4010', 'Beta Revenue', 'revenue', 'credit', 'USD', true)`,
      [cashAccA, revAccA, arAccA, invAccA, cogsAccA, cashAccB, revAccB, aeA, aeB]
    );

    await harness.adminExec.query(
      `INSERT INTO public.workspace_party_identities (id, workspace_id, display_name)
       VALUES ($1, $2, 'Customer Prime')`,
      [partyWsA, wsA]
    );
    await harness.adminExec.query(
      `INSERT INTO public.accounting_entity_party_links (
         id, accounting_entity_id, workspace_party_id, party_kind, code, currency_code, control_account_id
       ) VALUES ($1, $2, $3, 'customer', 'CUST-001', 'USD', $4)`,
      [partyLinkA, aeA, partyWsA, arAccA]
    );

    await harness.adminExec.query(
      `INSERT INTO public.units_of_measure (id, accounting_entity_id, code, name, unit_scale)
       VALUES ($1, $2, 'PCS', 'Piece', 2)`,
      [uomA, aeA]
    );
    await harness.adminExec.query(
      `INSERT INTO public.items (
         id, accounting_entity_id, sku, name, uom_id, valuation_method,
         inventory_account_id, cogs_account_id, revenue_account_id
       ) VALUES ($1, $2, 'SKU-100', 'Solar Inverter 5kW', $3, 'wavg', $4, $5, $6)`,
      [itemA, aeA, uomA, invAccA, cogsAccA, revAccA]
    );
    await harness.adminExec.query(
      `INSERT INTO public.warehouses (
         id, accounting_entity_id, site_id, code, name, status, allow_negative_stock,
         created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
       ) VALUES ($1, $2, $3, 'WH-MAIN', 'Main Warehouse', 'active', false, $4, 'Amina Owner', $4, 'Amina Owner')`,
      [warehouseA, aeA, siteA, principalA]
    );

    app = createMizanBackendApp({
      tokenVerifier: new FirebaseIdTokenVerifier({
        projectId: PROJECT_ID,
        keyResolver: createStaticPublicKeyResolver({ [KID]: publicKey }),
      }),
      membershipStore: createPgMembershipStore(harness.runner),
      persistence: createPgPersistencePort(harness.runner),
      clock: { nowUtcIso: () => "2026-12-13T10:00:00.000Z" },
    });
  });

  after(async () => {
    await harness.close();
  });

  it("verifies live 3 NOBYPASSRLS roles and ENABLE + FORCE ROW LEVEL SECURITY across all tenant and identity/workspace tables", async () => {
    const roles = await harness.adminExec.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcanlogin: boolean;
    }>(
      `SELECT rolname, rolsuper, rolbypassrls, rolcanlogin
       FROM pg_roles
       WHERE rolname IN ('mizan_owner', 'mizan_internal', 'mizan_app')
       ORDER BY rolname`
    );
    assert.equal(roles.rows.length, 3);
    for (const r of roles.rows) {
      assert.equal(r.rolsuper, false, `${r.rolname} must not be superuser`);
      assert.equal(r.rolbypassrls, false, `${r.rolname} must be NOBYPASSRLS`);
    }
    const appRole = roles.rows.find((r) => r.rolname === "mizan_app");
    assert.equal(appRole?.rolcanlogin, true);

    const rlsRes = await harness.adminExec.query<{ forced_count: number }>(
      `SELECT COUNT(*)::int AS forced_count
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relrowsecurity = true
         AND c.relforcerowsecurity = true`
    );
    assert.equal(rlsRes.rows[0]?.forced_count, 121);
  });

  it("Scenario 1 & 2 & 3: posts balanced journal via HTTP->PostgreSQL, replays Idempotency-Key, blocks 409 hash conflict, rejects unbalanced COMMIT, and proves live FORCE RLS + security_invoker view isolation", async () => {
    const idemKey = "pg-live-je-00001";
    const body = {
      command_id: randomUUID(),
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
      payload: {
        fiscal_period_id: openPeriodA,
        entry_date: "2026-02-10",
        description: "Cash Sale Live PG",
        site_id: siteA,
        lines: [
          { account_id: cashAccA, currency_code: "USD", amount_minor: "50000", exchange_rate: "1.000000" },
          { account_id: revAccA, currency_code: "USD", amount_minor: "-50000", exchange_rate: "1.000000" },
        ],
      },
    };

    const res1 = await app.request(`/api/v1/entities/${aeA}/journal-entries`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": idemKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    assert.equal(res1.status, 201);
    const json1 = (await res1.json()) as {
      resource_id: string;
      attribution: { document_number: string; entity: { site_code: string }; created_by: { user_id: string } };
      data: { replayed: boolean };
    };
    assert.equal(json1.data.replayed, false);
    assert.equal(json1.attribution.entity.site_code, "HQ");
    assert.equal(json1.attribution.created_by.user_id, principalA);
    assert.match(json1.attribution.document_number, /^JE-HQ-\d{6}$/);

    // Scenario 2a: Exact retry replays stored response (200, replayed=true, zero duplicate)
    const resReplay = await app.request(`/api/v1/entities/${aeA}/journal-entries`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": idemKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    assert.equal(resReplay.status, 200);
    const jsonReplay = (await resReplay.json()) as { resource_id: string; data: { replayed: boolean } };
    assert.equal(jsonReplay.resource_id, json1.resource_id);
    assert.equal(jsonReplay.data.replayed, true);

    // Scenario 2b: Same Idempotency-Key with modified payload -> 409 CONFLICT
    const mutatedBody = {
      ...body,
      command_id: randomUUID(),
      payload: { ...body.payload, description: "Tampered Replay Payload" },
    };
    const resConflict = await app.request(`/api/v1/entities/${aeA}/journal-entries`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": idemKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(mutatedBody),
    });
    assert.equal(resConflict.status, 409);

    // Scenario 1: Direct SQL unbalanced posting rejected at COMMIT by DEFERRABLE INITIALLY DEFERRED trigger!
    await assert.rejects(
      () =>
        withTenantAppTransaction(harness.runner, aeA, async (tx) => {
          const badJeId = randomUUID();
          await tx.query(
            `INSERT INTO public.journal_entries (
               id, accounting_entity_id, document_number, entry_number, fiscal_period_id,
               entry_date, description, idempotency_key, request_hash,
               entity_name_snapshot, created_by_user_id, created_by_name, created_by_role,
               updated_by_user_id, updated_by_name
             ) VALUES ($1,$2,'JE-BAD-999',999,$3,'2026-02-11','Unbalanced','idem-unbal-1',
                       repeat('a',64),'Alpha Trading AE',$4,'Amina Owner','owner',$4,'Amina Owner')`,
            [badJeId, aeA, openPeriodA, principalA]
          );
          await tx.query(
            `INSERT INTO public.postings (accounting_entity_id, journal_entry_id, line_no, account_id, currency_code, amount_minor, exchange_rate, base_amount_minor)
             VALUES
               ($1, $2, 1, $3, 'USD', 50000, 1.000000, 50000),
               ($1, $2, 2, $4, 'USD', -49900, 1.000000, -49900)`,
            [aeA, badJeId, cashAccA, revAccA]
          );
        }),
      /DOUBLE_ENTRY_VIOLATION/
    );

    // Scenario 3: Live FORCE RLS & security_invoker = true view isolation between Tenant A and Tenant B
    const tenantASees = await withTenantAppTransaction(harness.runner, aeA, async (tx) => {
      const je = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.journal_entries`);
      const tb = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.v_trial_balance`);
      return { je: je.rows[0]?.c, tb: tb.rows[0]?.c };
    });
    assert.equal(tenantASees.je, 1);
    assert.equal(tenantASees.tb, 2);

    const tenantBSees = await withTenantAppTransaction(harness.runner, aeB, async (tx) => {
      const je = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.journal_entries`);
      const tb = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.v_trial_balance`);
      return { je: je.rows[0]?.c, tb: tb.rows[0]?.c };
    });
    assert.equal(tenantBSees.je, 0, "Tenant B MUST see 0 journal entries from Tenant A under FORCE RLS");
    assert.equal(tenantBSees.tb, 0, "Tenant B MUST see 0 rows in v_trial_balance (security_invoker=true)");

    // Cross-tenant INSERT attempt by mizan_app under Tenant B context targeting Tenant A -> RLS WITH CHECK violation!
    await assert.rejects(
      () =>
        withTenantAppTransaction(harness.runner, aeB, async (tx) => {
          await tx.query(
            `INSERT INTO public.currencies (accounting_entity_id, code, name, symbol, minor_unit_scale, display_scale, is_base)
             VALUES ($1, 'GBP', 'Pound', '£', 2, 2, false)`,
            [aeA]
          );
        }),
      /row-level security policy/i
    );

    // Cross-tenant HTTP API call: Tenant B owner calling Tenant A endpoint -> 404 NOT_FOUND_OR_FORBIDDEN
    const crossHttp = await app.request(`/api/v1/entities/${aeA}/idempotency/${idemKey}`, {
      method: "GET",
      headers: { Authorization: tokenOwnerB },
    });
    assert.equal(crossHttp.status, 404);
  });

  it("Scenario 4: blocks unauthorized RBAC role and hides cost/margin from Operator while persisting full server attribution", async () => {
    // Viewer cannot post journal entries -> 403 FORBIDDEN
    const viewerPost = await app.request(`/api/v1/entities/${aeA}/journal-entries`, {
      method: "POST",
      headers: {
        Authorization: tokenViewerA,
        "Idempotency-Key": "pg-viewer-forbid-1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
        payload: {
          fiscal_period_id: openPeriodA,
          entry_date: "2026-02-12",
          description: "Unauthorized Post",
          lines: [
            { account_id: cashAccA, currency_code: "USD", amount_minor: "100", exchange_rate: "1.000000" },
            { account_id: revAccA, currency_code: "USD", amount_minor: "-100", exchange_rate: "1.000000" },
          ],
        },
      }),
    });
    assert.equal(viewerPost.status, 403);

    // Operator can create sales invoice, cost/margin MUST be stripped from response, attribution strictly server-derived
    const opInv = await app.request(`/api/v1/entities/${aeA}/sales-invoices`, {
      method: "POST",
      headers: {
        Authorization: tokenOperatorA,
        "Idempotency-Key": "pg-op-sinv-00001",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
        payload: {
          party_id: partyLinkA,
          fiscal_period_id: openPeriodA,
          site_id: siteA,
          issue_date: "2026-02-12",
          due_date: "2026-03-12",
          currency_code: "USD",
          exchange_rate: "1.000000",
          lines: [
            {
              description: "Solar Inverter",
              quantity_scaled: "200",
              unit_scale: 2,
              unit_price_minor: "10000",
              unit_cost_minor: "6500",
              tax_rate_bps: 1500,
            },
          ],
        },
      }),
    });
    assert.equal(opInv.status, 201);
    const opJson = (await opInv.json()) as {
      data: Record<string, unknown>;
      attribution: { created_by: { user_id: string; role_code: string }; document_number: string };
    };
    assert.equal(opJson.data["subtotal_minor"], "20000");
    assert.equal(opJson.data["tax_total_minor"], "3000");
    assert.equal(opJson.data["grand_total_minor"], "23000");
    assert.equal("total_cost_minor" in opJson.data, false, "Cost must be hidden from operator");
    assert.equal("gross_margin_minor" in opJson.data, false, "Gross margin must be hidden from operator");
    assert.equal(opJson.attribution.created_by.user_id, principalOperatorA);
    assert.equal(opJson.attribution.created_by.role_code, "operator");
  });

  it("Scenario 5 & AUD-04: blocks UPDATE, DELETE, and TRUNCATE on journal_entries, postings, audit_logs, and exchange_rates", async () => {
    // Append FX rate via HTTP->PostgreSQL (AUD-04)
    const fxRes = await app.request(`/api/v1/entities/${aeA}/exchange-rates`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": "pg-fx-append-001",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
        payload: {
          from_currency: "EUR",
          to_currency: "USD",
          effective_date: "2026-02-12",
          rate: "1.085000",
          source: "central_bank",
        },
      }),
    });
    assert.equal(fxRes.status, 201);

    // Direct SQL UPDATE / DELETE / TRUNCATE rejected by triggers & grants (even as admin & as mizan_app!)
    for (const table of ["journal_entries", "postings", "audit_logs", "exchange_rates"]) {
      await assert.rejects(
        () => harness.adminExec.query(`DELETE FROM public.${table}`),
        /APPEND_ONLY_VIOLATION/
      );
      await assert.rejects(
        () => harness.adminExec.query(`TRUNCATE TABLE public.${table}`),
        /APPEND_ONLY_VIOLATION|cannot truncate/i
      );
      await assert.rejects(
        () =>
          withTenantAppTransaction(harness.runner, aeA, (tx) =>
            tx.query(`DELETE FROM public.${table}`)
          ),
        /permission denied|APPEND_ONLY_VIOLATION/i
      );
    }

    // Direct INSERT into audit_logs as mizan_app must also be denied (only fn_append_audit_log allowed)
    await assert.rejects(
      () =>
        withTenantAppTransaction(harness.runner, aeA, (tx) =>
          tx.query(
            `INSERT INTO public.audit_logs (accounting_entity_id, actor_user_id, actor_name, actor_role, action, entity_table, entity_id, summary, request_id)
             VALUES ($1,$2,'Fake','owner','fake','journal_entries',$3,'spoof','req-1')`,
            [aeA, principalA, randomUUID()]
          )
        ),
      /permission denied/i
    );
  });

  it("Scenario 6 & 7: blocks double reversal, blocks posting to closed fiscal period (409 PERIOD_CLOSED), and blocks overlapping periods via btree_gist", async () => {
    // Get the first journal entry ID
    const jeRes = await withTenantAppTransaction(harness.runner, aeA, (tx) =>
      tx.query<{ id: string }>(`SELECT id FROM public.journal_entries WHERE reversal_of_id IS NULL LIMIT 1`)
    );
    const origId = jeRes.rows[0]!.id;

    // First reversal succeeds
    const rev1 = await app.request(`/api/v1/entities/${aeA}/journal-entries/${origId}/reverse`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": "pg-rev-unique-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
        payload: {
          fiscal_period_id: openPeriodA,
          reversal_date: "2026-02-15",
          reason: "Customer cancelled invoice",
        },
      }),
    });
    assert.equal(rev1.status, 201);
    const rev1Json = (await rev1.json()) as { resource_id: string };

    // Second reversal of the same original entry MUST fail with 409 CONFLICT (UNIQUE reversal_of_id)
    const rev2 = await app.request(`/api/v1/entities/${aeA}/journal-entries/${origId}/reverse`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": "pg-rev-unique-02",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
        payload: {
          fiscal_period_id: openPeriodA,
          reversal_date: "2026-02-16",
          reason: "Duplicate reversal attempt",
        },
      }),
    });
    assert.equal(rev2.status, 409);

    // Reversing a reversal MUST also fail with 409 CONFLICT
    const revOfRev = await app.request(`/api/v1/entities/${aeA}/journal-entries/${rev1Json.resource_id}/reverse`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": "pg-rev-unique-03",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
        payload: {
          fiscal_period_id: openPeriodA,
          reversal_date: "2026-02-16",
          reason: "Reversing reversal",
        },
      }),
    });
    assert.equal(revOfRev.status, 409);

    // Scenario 7a: Posting to closed period returns 409 PERIOD_CLOSED
    const closedRes = await app.request(`/api/v1/entities/${aeA}/journal-entries`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": "pg-closed-per-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
        payload: {
          fiscal_period_id: closedPeriodA,
          entry_date: "2025-11-15",
          description: "Closed Period Attempt",
          lines: [
            { account_id: cashAccA, currency_code: "USD", amount_minor: "1000", exchange_rate: "1.000000" },
            { account_id: revAccA, currency_code: "USD", amount_minor: "-1000", exchange_rate: "1.000000" },
          ],
        },
      }),
    });
    assert.equal(closedRes.status, 409);
    const closedJson = (await closedRes.json()) as { error: { code: string } };
    assert.equal(closedJson.error.code, "PERIOD_CLOSED");

    // Scenario 7b: Overlapping fiscal period rejected by PostgreSQL btree_gist EXCLUDE constraint!
    await assert.rejects(
      () =>
        withTenantAppTransaction(harness.runner, aeA, (tx) =>
          tx.query(
            `INSERT INTO public.fiscal_periods (accounting_entity_id, code, name, start_date, end_date, status)
             VALUES ($1, 'FY2026-OVERLAP', 'Overlap', '2026-03-01', '2026-04-30', 'open')`,
            [aeA]
          )
        ),
      /conflicting key value violates exclusion constraint/i
    );
  });

  it("Scenario 8 & 9: prevents concurrent negative stock, guarantees collision-free sequence numbers, and enforces TD-06 draft auto-post boundary", async () => {
    // Seed 10.00 units (quantity_scaled = 1000) into WH-MAIN (allow_negative_stock = false)
    await withTenantAppTransaction(harness.runner, aeA, (tx) =>
      tx.query(
        `INSERT INTO public.stock_movements (
           accounting_entity_id, document_number, item_id, warehouse_id, movement_type,
           quantity_scaled, unit_scale, unit_cost_minor, total_cost_minor,
           created_by_user_id, created_by_name
         ) VALUES ($1, 'SM-INIT-001', $2, $3, 'receipt', 1000, 2, 5000, 50000, $4, 'Amina Owner')`,
        [aeA, itemA, warehouseA, principalA]
      )
    );

    // Fire two concurrent withdrawals of 7.00 units (700) each against 10.00 available -> EXACTLY ONE succeeds, ONE fails!
    const withdraw = (docNo: string) =>
      withTenantAppTransaction(harness.runner, aeA, (tx) =>
        tx.query(
          `INSERT INTO public.stock_movements (
             accounting_entity_id, document_number, item_id, warehouse_id, movement_type,
             quantity_scaled, unit_scale, unit_cost_minor, total_cost_minor,
             created_by_user_id, created_by_name
           ) VALUES ($1, $2, $3, $4, 'issue', -700, 2, 5000, -35000, $5, 'Amina Owner')`,
          [aeA, docNo, itemA, warehouseA, principalA]
        )
      );

    const outcomes = await Promise.allSettled([withdraw("SM-RACE-001"), withdraw("SM-RACE-002")]);
    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    const rejected = outcomes.filter((o) => o.status === "rejected");
    assert.equal(fulfilled.length, 1, "Exactly one withdrawal of 7 from 10 must succeed");
    assert.equal(rejected.length, 1, "Second concurrent withdrawal must be blocked by NEGATIVE_STOCK_FORBIDDEN");
    assert.match(String((rejected[0] as PromiseRejectedResult).reason), /NEGATIVE_STOCK_FORBIDDEN/);

    // Atomic sequence counter under concurrent bursts -> strictly unique sequential values
    const seqRuns = await Promise.all(
      Array.from({ length: 10 }, () =>
        withTenantAppTransaction(harness.runner, aeA, async (tx) => {
          const r = await tx.query<{ n: string }>(
            `SELECT public.fn_allocate_document_sequence($1, 'HQ', 'RACE')::text AS n`,
            [aeA]
          );
          return Number(r.rows[0]!.n);
        })
      )
    );
    const uniqueSeqs = new Set(seqRuns);
    assert.equal(uniqueSeqs.size, 10, "All 10 concurrent sequence allocations must be unique");
    assert.deepEqual([...uniqueSeqs].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    // Scenario 9: TD-06 offline draft auto-post boundary strictly enforced (409)
    const td06Attempt = await app.request(`/api/v1/entities/${aeA}/journal-entries`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": "pg-td06-draft-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_LOCAL_DRAFT",
        schema_version: 1,
        payload: {
          fiscal_period_id: openPeriodA,
          entry_date: "2026-02-15",
          description: "Offline Draft Must Not Auto-Post",
          lines: [
            { account_id: cashAccA, currency_code: "USD", amount_minor: "100", exchange_rate: "1.000000" },
            { account_id: revAccA, currency_code: "USD", amount_minor: "-100", exchange_rate: "1.000000" },
          ],
        },
      }),
    });
    assert.equal(td06Attempt.status, 409);

    // Last-active-owner guard trigger (fixed FOR UPDATE aggregate in 0001) works cleanly on live PostgreSQL
    await assert.rejects(
      () =>
        withTenantAppTransaction(harness.runner, aeA, (tx) =>
          tx.query(
            `UPDATE public.accounting_entity_memberships
             SET role_code = 'viewer'
             WHERE accounting_entity_id = $1 AND principal_id = $2`,
            [aeA, principalA]
          )
        ),
      /LAST_ACTIVE_OWNER_REQUIRED/
    );
  });

  it("Batch 5 (OD-2026-12-13-04): enforces live PostgreSQL FORCE RLS, magic-byte validation, and RBAC on profile avatars and entity logos", async () => {
    const pngBase64 = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]).toString("base64");

    // 1. Viewer can upload own profile avatar -> 200 & principals.avatar_asset_id updated
    const viewerAvatarRes = await app.request("/api/v1/profile/avatar", {
      method: "PUT",
      headers: { Authorization: tokenViewerA, "Content-Type": "application/json" },
      body: JSON.stringify({ mime_type: "image/png", content_base64: pngBase64 }),
    });
    assert.equal(viewerAvatarRes.status, 200);
    const avatarJson = (await viewerAvatarRes.json()) as { data: { id: string; scope_type: string } };
    assert.equal(avatarJson.data.scope_type, "user_avatar");

    // 2. Operator & Viewer CANNOT upload entity logo -> 403 FORBIDDEN
    const opLogoRes = await app.request(`/api/v1/entities/${aeA}/logo`, {
      method: "PUT",
      headers: { Authorization: tokenOperatorA, "Content-Type": "application/json" },
      body: JSON.stringify({ mime_type: "image/png", content_base64: pngBase64 }),
    });
    assert.equal(opLogoRes.status, 403);

    // 3. Spoofed non-image bytes rejected with 422 VALIDATION_FAILED
    const spoofRes = await app.request(`/api/v1/entities/${aeA}/logo`, {
      method: "PUT",
      headers: { Authorization: tokenOwnerA, "Content-Type": "application/json" },
      body: JSON.stringify({
        mime_type: "image/png",
        content_base64: Buffer.from("<svg><script>x</script></svg>").toString("base64"),
      }),
    });
    assert.equal(spoofRes.status, 422);

    // 4. Owner uploads valid entity logo -> 200 & stored under FORCE RLS
    const ownerLogoRes = await app.request(`/api/v1/entities/${aeA}/logo`, {
      method: "PUT",
      headers: { Authorization: tokenOwnerA, "Content-Type": "application/json" },
      body: JSON.stringify({ mime_type: "image/png", content_base64: pngBase64 }),
    });
    assert.equal(ownerLogoRes.status, 200);
    const logoJson = (await ownerLogoRes.json()) as { data: { id: string } };

    // 5. Authorized Tenant A Viewer can read Tenant A logo via private endpoint
    const viewerReadLogo = await app.request(`/api/v1/entities/${aeA}/media-assets/${logoJson.data.id}`, {
      method: "GET",
      headers: { Authorization: tokenViewerA },
    });
    assert.equal(viewerReadLogo.status, 200);

    // 6. Cross-tenant isolation: Tenant B Owner sees 0 rows of Tenant A media_assets under FORCE RLS -> 404
    const crossRead = await app.request(`/api/v1/entities/${aeB}/media-assets/${logoJson.data.id}`, {
      method: "GET",
      headers: { Authorization: tokenOwnerB },
    });
    assert.equal(crossRead.status, 404);

    // 7. Direct SQL check under Tenant B context confirms 0 visible media_assets from Tenant A
    const rlsCheck = await withTenantAppTransaction(harness.runner, aeB, (tx) =>
      tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.media_assets`),
      principalB
    );
    assert.equal(rlsCheck.rows[0]?.c, 0);
  });

  it("Phase D (V1.0): enforces pure financial debit_notes (no item_id), live FORCE RLS, and fail-closed Subledger-to-GL reconciliation", async () => {
    // Seed AP liability account, supplier discount offset account, and supplier party link for Tenant A
    const apAccA = randomUUID();
    const offsetAccA = randomUUID();
    const supplierWsA = randomUUID();
    const supplierLinkA = randomUUID();

    await harness.adminExec.query(
      `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable)
       VALUES
         ($1, $3, '2100', 'Accounts Payable Control', 'liability', 'credit', 'USD', true),
         ($2, $3, '5200', 'Supplier Rebates & Allowances', 'expense', 'credit', 'USD', true)`,
      [apAccA, offsetAccA, aeA]
    );
    await harness.adminExec.query(
      `INSERT INTO public.workspace_party_identities (id, workspace_id, display_name)
       VALUES ($1, $2, 'Supplier Global Parts')`,
      [supplierWsA, wsA]
    );
    await harness.adminExec.query(
      `INSERT INTO public.accounting_entity_party_links (
         id, accounting_entity_id, workspace_party_id, party_kind, code, currency_code, control_account_id
       ) VALUES ($1, $2, $3, 'supplier', 'SUP-001', 'USD', $4)`,
      [supplierLinkA, aeA, supplierWsA, apAccA]
    );

    // 1. Fail-closed reconciliation BEFORE posting_maps exist -> MUST return UNRECONCILED_FAIL_CLOSED (and 409 in strict mode)
    const reconUnmapped = await app.request(`/api/v1/entities/${aeA}/reconciliation/subledger-to-gl`, {
      method: "GET",
      headers: { Authorization: tokenOwnerA },
    });
    assert.equal(reconUnmapped.status, 200);
    const reconUnmappedJson = (await reconUnmapped.json()) as {
      data: { overall_status: string; rows: Array<{ subledger_code: string; control_account_mapped: boolean; reconciled: boolean }> };
    };
    assert.equal(reconUnmappedJson.data.overall_status, "UNRECONCILED_FAIL_CLOSED");
    assert.equal(reconUnmappedJson.data.rows.length, 4);
    assert.ok(reconUnmappedJson.data.rows.every((r) => !r.control_account_mapped && !r.reconciled));

    const reconStrictFail = await app.request(`/api/v1/entities/${aeA}/reconciliation/subledger-to-gl?strict=true`, {
      method: "GET",
      headers: { Authorization: tokenOwnerA },
    });
    assert.equal(reconStrictFail.status, 409);

    // 2. debit_notes MUST reject item_id (pure financial AP adjustment, never stock return) -> 422 VALIDATION_FAILED
    const badItemDn = await app.request(`/api/v1/entities/${aeA}/debit-notes`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": "pg-dn-reject-item-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
        schema_version: 1,
        payload: {
          party_link_id: supplierLinkA,
          fiscal_period_id: openPeriodA,
          site_id: siteA,
          issue_date: "2026-02-18",
          currency_code: "USD",
          exchange_rate: "1.000000",
          amount_minor: "5000",
          ap_account_id: apAccA,
          offset_account_id: offsetAccA,
          reason: "Invalid attempt to pass stock item_id",
          item_id: itemA,
        },
      }),
    });
    assert.equal(badItemDn.status, 422);

    // 3. debit_notes blocks TD-06 CLOUD_LINKED_LOCAL_DRAFT -> 409
    const draftDn = await app.request(`/api/v1/entities/${aeA}/debit-notes`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": "pg-dn-draft-block-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        command_id: randomUUID(),
        execution_mode: "CLOUD_LINKED_LOCAL_DRAFT",
        schema_version: 1,
        payload: {
          party_link_id: supplierLinkA,
          fiscal_period_id: openPeriodA,
          site_id: siteA,
          issue_date: "2026-02-18",
          currency_code: "USD",
          exchange_rate: "1.000000",
          amount_minor: "5000",
          ap_account_id: apAccA,
          offset_account_id: offsetAccA,
          reason: "Offline draft must not auto-post",
        },
      }),
    });
    assert.equal(draftDn.status, 409);

    // 4. Configure posting_maps for AP, AR, Inventory, Cash and seed balanced supplier invoice (12000) + matching AP GL entry
    await withTenantAppTransaction(harness.runner, aeA, async (tx) => {
      await tx.query(
        `INSERT INTO public.posting_maps (accounting_entity_id, mapping_key, account_id, is_active, updated_by_user_id)
         VALUES
           ($1, 'ar_control', $2, true, $6),
           ($1, 'ap_control', $3, true, $6),
           ($1, 'inventory_control', $4, true, $6),
           ($1, 'cash_control', $5, true, $6)`,
        [aeA, arAccA, apAccA, invAccA, cashAccA, principalA]
      );
      const siJeId = randomUUID();
      await tx.query(
        `INSERT INTO public.journal_entries (
           id, accounting_entity_id, site_id, document_number, entry_number, fiscal_period_id,
           entry_date, description, idempotency_key, request_hash,
           entity_name_snapshot, created_by_user_id, created_by_name, created_by_role,
           updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,$3,'JE-HQ-900001',900001,$4,'2026-02-17','Supplier Bill','idem-si-gl-01',
                   repeat('b',64),'Alpha Trading AE',$5,'Amina Owner','owner',$5,'Amina Owner')`,
        [siJeId, aeA, siteA, openPeriodA, principalA]
      );
      await tx.query(
        `INSERT INTO public.postings (accounting_entity_id, journal_entry_id, line_no, account_id, currency_code, amount_minor, exchange_rate, base_amount_minor)
         VALUES
           ($1, $2, 1, $3, 'USD', 12000, 1.000000, 12000),
           ($1, $2, 2, $4, 'USD', -12000, 1.000000, -12000)`,
        [aeA, siJeId, offsetAccA, apAccA]
      );
      await tx.query(
        `INSERT INTO public.supplier_invoices (
           accounting_entity_id, site_id, document_number, party_link_id, fiscal_period_id,
           issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
           status, journal_entry_id, idempotency_key, request_hash,
           entity_name_snapshot, created_by_user_id, created_by_name, created_by_role,
           updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,'PINV-HQ-000001',$3,$4,'2026-02-17','2026-03-17','USD',1.000000,12000,0,12000,
                   'posted',$5,'idem-pinv-01',repeat('c',64),
                   'Alpha Trading AE',$6,'Amina Owner','owner',$6,'Amina Owner')`,
        [aeA, siteA, supplierLinkA, openPeriodA, siJeId, principalA]
      );
    });

    // 5. Post pure financial debit_note (5000 minor USD) -> 201 CLOUD_POSTED, replays 200, blocks 409 conflict
    const dnBody = {
      command_id: randomUUID(),
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
      payload: {
        party_link_id: supplierLinkA,
        fiscal_period_id: openPeriodA,
        site_id: siteA,
        issue_date: "2026-02-18",
        currency_code: "USD",
        exchange_rate: "1.000000",
        amount_minor: "5000",
        ap_account_id: apAccA,
        offset_account_id: offsetAccA,
        reason: "Volume rebate price adjustment on Supplier Bill",
      },
    };
    const dnRes1 = await app.request(`/api/v1/entities/${aeA}/debit-notes`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": "pg-dn-valid-001",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(dnBody),
    });
    assert.equal(dnRes1.status, 201);
    const dnJson1 = (await dnRes1.json()) as {
      resource_id: string;
      operation_state: string;
      data: { document_number: string; amount_minor: string; replayed: boolean };
    };
    assert.equal(dnJson1.operation_state, "CLOUD_POSTED");
    assert.match(dnJson1.data.document_number, /^DN-HQ-\d{6}$/);
    assert.equal(dnJson1.data.amount_minor, "5000");
    assert.equal(dnJson1.data.replayed, false);

    // Idempotent replay -> 200
    const dnReplay = await app.request(`/api/v1/entities/${aeA}/debit-notes`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": "pg-dn-valid-001",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(dnBody),
    });
    assert.equal(dnReplay.status, 200);
    const dnReplayJson = (await dnReplay.json()) as { resource_id: string; data: { replayed: boolean } };
    assert.equal(dnReplayJson.resource_id, dnJson1.resource_id);
    assert.equal(dnReplayJson.data.replayed, true);

    // Hash conflict on same Idempotency-Key -> 409
    const dnConflict = await app.request(`/api/v1/entities/${aeA}/debit-notes`, {
      method: "POST",
      headers: {
        Authorization: tokenOwnerA,
        "Idempotency-Key": "pg-dn-valid-001",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...dnBody,
        command_id: randomUUID(),
        payload: { ...dnBody.payload, amount_minor: "6000" },
      }),
    });
    assert.equal(dnConflict.status, 409);

    // Cross-tenant debit_note isolation (Tenant B cannot see Tenant A's debit_notes under FORCE RLS)
    const tenantBDnCount = await withTenantAppTransaction(harness.runner, aeB, (tx) =>
      tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.debit_notes`)
    );
    assert.equal(tenantBDnCount.rows[0]?.c, 0);

    // 6. Verify AP reconciliation = 12000 - 5000 = 7000 subledger AND 7000 GL -> variance = 0, reconciled = true!
    // P1 enforces draft-first on POST /sales-invoices; explicitly flip that test draft to 'posted' without GL to prove fail-closed AR mismatch detection (variance = 23000)!
    await harness.adminExec.query(
      `UPDATE public.sales_invoices
       SET status = 'posted'
       WHERE accounting_entity_id = $1 AND status = 'draft' AND grand_total_minor = 23000`,
      [aeA]
    );
    const reconAfter = await app.request(`/api/v1/entities/${aeA}/reconciliation/subledger-to-gl`, {
      method: "GET",
      headers: { Authorization: tokenOwnerA },
    });
    assert.equal(reconAfter.status, 200);
    const reconAfterJson = (await reconAfter.json()) as {
      data: {
        overall_status: string;
        rows: Array<{
          subledger_code: string;
          control_account_mapped: boolean;
          subledger_minor: string;
          gl_minor: string;
          variance_minor: string;
          reconciled: boolean;
        }>;
      };
    };
    const apRow = reconAfterJson.data.rows.find((r) => r.subledger_code === "AP")!;
    assert.equal(apRow.control_account_mapped, true);
    assert.equal(apRow.subledger_minor, "7000");
    assert.equal(apRow.gl_minor, "7000");
    assert.equal(apRow.variance_minor, "0");
    assert.equal(apRow.reconciled, true);

    const arRow = reconAfterJson.data.rows.find((r) => r.subledger_code === "AR")!;
    assert.equal(arRow.control_account_mapped, true);
    assert.equal(arRow.subledger_minor, "23000");
    assert.equal(arRow.gl_minor, "0");
    assert.equal(arRow.variance_minor, "23000");
    assert.equal(arRow.reconciled, false);
    assert.equal(reconAfterJson.data.overall_status, "UNRECONCILED_FAIL_CLOSED");

    // 7. Verify Trial Balance, Audit Events, RBAC Catalog (187), and V1.0 Module Manifest (33)
    const tbRes = await app.request(`/api/v1/entities/${aeA}/reports/trial-balance`, {
      method: "GET",
      headers: { Authorization: tokenOwnerA },
    });
    assert.equal(tbRes.status, 200);
    const tbJson = (await tbRes.json()) as { data: { rows: Array<{ account_code: string }> } };
    assert.ok(tbJson.data.rows.some((r) => r.account_code === "2100"));

    const auditRes = await app.request(`/api/v1/entities/${aeA}/audit-events?limit=25`, {
      method: "GET",
      headers: { Authorization: tokenOwnerA },
    });
    assert.equal(auditRes.status, 200);
    const auditJson = (await auditRes.json()) as { data: { events: Array<{ action: string }> } };
    assert.ok(auditJson.data.events.some((e) => e.action === "debit_note.post"));

    const rbacRes = await app.request(`/api/v1/entities/${aeA}/rbac/catalog`, {
      method: "GET",
      headers: { Authorization: tokenOwnerA },
    });
    assert.equal(rbacRes.status, 200);
    const rbacJson = (await rbacRes.json()) as { data: { canonical_count: number } };
    assert.equal(rbacJson.data.canonical_count, 187);

    const modRes = await app.request(`/api/v1/entities/${aeA}/modules/v1-manifest`, {
      method: "GET",
      headers: { Authorization: tokenOwnerA },
    });
    assert.equal(modRes.status, 200);
    const modJson = (await modRes.json()) as { data: { module_count: number } };
    assert.equal(modJson.data.module_count, 33);
  });

  it("Phase 2-I & 2-J (V1.1 -> V2.0): enforces ENABLE+FORCE RLS & cross-tenant isolation across all 32 enterprise tables and serves full 60-module catalog", async () => {
    // 1. Verify ALL 32 enterprise tables from Migration 0009 have ENABLE + FORCE RLS enabled in pg_class
    const enterpriseTables = [
      "pos_sessions", "pos_orders", "quotations", "sales_orders", "purchase_orders",
      "recurring_templates", "installment_schedules", "item_barcodes", "price_tiers",
      "approval_workflows", "approval_steps", "document_attachments", "cost_centers",
      "budget_lines", "employees", "payroll_runs", "payroll_lines", "rental_assets",
      "rental_contracts", "rental_installments", "entity_quotas", "projects",
      "time_entries", "work_orders", "bom_headers", "bom_lines", "production_orders",
      "booking_resources", "bookings", "crm_leads", "crm_opportunities",
      "custom_report_definitions",
    ];

    const rlsRes = await harness.adminExec.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND relname = ANY($1::text[])`,
      [enterpriseTables]
    );
    assert.equal(rlsRes.rows.length, 32);
    for (const row of rlsRes.rows) {
      assert.equal(row.relrowsecurity, true, `RLS not enabled on ${row.relname}`);
      assert.equal(row.relforcerowsecurity, true, `FORCE RLS not enabled on ${row.relname}`);
    }

    // 2. Insert Tenant A CON-12 entity_quotas & V2.0 project & crm_lead as mizan_app under Tenant A context
    await withTenantAppTransaction(harness.runner, aeA, async (tx) => {
      await tx.query(
        `INSERT INTO public.entity_quotas (
           accounting_entity_id, plan_code, max_users, max_sites, max_monthly_journal_entries,
           max_storage_bytes, billing_cycle_start, billing_cycle_end
         ) VALUES ($1, 'ENTERPRISE_GLOBAL', 50, 10, 100000, 10737418240, '2026-01-01', '2026-12-31')`,
        [aeA]
      );
      await tx.query(
        `INSERT INTO public.projects (accounting_entity_id, project_code, name, currency_code, budget_minor)
         VALUES ($1, 'PRJ-001', 'ERP Cloud Rollout', 'USD', 5000000)`,
        [aeA]
      );
      await tx.query(
        `INSERT INTO public.crm_leads (accounting_entity_id, lead_code, contact_name, owner_user_id)
         VALUES ($1, 'LEAD-001', 'Nadia Enterprise', $2)`,
        [aeA, principalA]
      );
    });

    // 3. Cross-tenant isolation: Tenant B sees 0 rows in entity_quotas, projects, and crm_leads under FORCE RLS
    const tenantBCheck = await withTenantAppTransaction(harness.runner, aeB, async (tx) => {
      const q = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.entity_quotas`);
      const p = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.projects`);
      const l = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.crm_leads`);
      return { quotas: q.rows[0]?.c, projects: p.rows[0]?.c, leads: l.rows[0]?.c };
    });
    assert.deepEqual(tenantBCheck, { quotas: 0, projects: 0, leads: 0 });

    // 4. REVOKE TRUNCATE enforced on mizan_app for Migration 0009 enterprise tables
    await assert.rejects(
      () =>
        withTenantAppTransaction(harness.runner, aeA, (tx) =>
          tx.query(`TRUNCATE TABLE public.entity_quotas`)
        ),
      /permission denied/i
    );

    // 5. Full 60-module catalog endpoint serves 33 V1.0 + 8 V1.1 + 9 V1.2 + 10 V2.0 = 60
    const catRes = await app.request(`/api/v1/entities/${aeA}/modules/catalog`, {
      method: "GET",
      headers: { Authorization: tokenOwnerA },
    });
    assert.equal(catRes.status, 200);
    const catJson = (await catRes.json()) as {
      data: {
        total_catalog_count: number;
        module_count: number;
        wave_breakdown: Record<string, number>;
      };
    };
    assert.equal(catJson.data.total_catalog_count, 60);
    assert.equal(catJson.data.module_count, 60);
    assert.deepEqual(catJson.data.wave_breakdown, {
      "V1.0": 33,
      "V1.1": 8,
      "V1.2": 9,
      "V2.0": 10,
    });
  });

  it("Wave 1B (SEC-01 / SEC-04 / API-01): enforces RLS on 6 identity/workspace tables, per-actor idempotency isolation, and live GET /profile/avatar", async () => {
    // 1. SEC-01: Verify ENABLE + FORCE RLS on all 6 identity/workspace tables from Migration 0016
    const identityTables = [
      "principals",
      "workspaces",
      "workspace_memberships",
      "accounting_entities",
      "legal_entities",
      "workspace_party_identities",
    ];
    const rlsCheck = await harness.adminExec.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND relname = ANY($1::text[])
       ORDER BY relname`,
      [identityTables]
    );
    assert.equal(rlsCheck.rows.length, 6);
    for (const row of rlsCheck.rows) {
      assert.equal(row.relrowsecurity, true, `RLS must be enabled on ${row.relname}`);
      assert.equal(row.relforcerowsecurity, true, `FORCE RLS must be enabled on ${row.relname}`);
    }

    await harness.adminExec.query(
      `INSERT INTO public.workspace_memberships (workspace_id, principal_id, role_code, membership_status)
       VALUES ($1, $2, 'owner', 'active')
       ON CONFLICT DO NOTHING`,
      [wsA, principalA]
    );

    // 2. SEC-01: Unset GUC context under mizan_app fails closed (0 rows across all 6 tables)
    const unsetCounts = await harness.runner.withTransaction(async (tx) => {
      await tx.query("SET LOCAL ROLE mizan_app");
      const p = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.principals`);
      const w = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.workspaces`);
      const wm = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.workspace_memberships`);
      const ae = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.accounting_entities`);
      const le = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.legal_entities`);
      const wpi = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.workspace_party_identities`);
      return [p, w, wm, ae, le, wpi].map((r) => r.rows[0]?.c ?? -1);
    });
    assert.deepEqual(unsetCounts, [0, 0, 0, 0, 0, 0]);

    // 3. SEC-01: Tenant B under mizan_app cannot read Tenant A identity/workspace rows and cannot forge foreign workspace rows
    const tenantBIsolation = await withTenantAppTransaction(harness.runner, aeB, async (tx) => {
      const wA = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.workspaces WHERE id = $1`, [wsA]);
      const aeACount = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.accounting_entities WHERE id = $1`, [aeA]);
      const wmA = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.workspace_memberships WHERE workspace_id = $1`, [wsA]);
      const leACount = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.legal_entities WHERE workspace_id = $1`, [wsA]);
      const partyACount = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.workspace_party_identities WHERE workspace_id = $1`, [wsA]);
      const pACount = await tx.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.principals WHERE id = ANY($1::uuid[])`, [[principalA, principalOperatorA, principalViewerA]]);
      return [wA, aeACount, wmA, leACount, partyACount, pACount].map((r) => r.rows[0]?.c ?? -1);
    }, principalB);
    assert.deepEqual(tenantBIsolation, [0, 0, 0, 0, 0, 0]);

    await assert.rejects(
      () =>
        withTenantAppTransaction(
          harness.runner,
          aeB,
          (tx) =>
            tx.query(
              `INSERT INTO public.workspace_memberships (workspace_id, principal_id, role_code, membership_status)
               VALUES ($1, $2, 'owner', 'active')`,
              [wsA, principalB]
            ),
          principalB
        ),
      /row-level security policy/i
    );

    // 4. SEC-04: Cross-actor idempotency replay & key hijacking blocked in live PostgreSQL (same entity, different principal -> 403)
    const sec04IdemKey = "pg-sec04-idem-0001";
    const sec04Body = {
      command_id: randomUUID(),
      execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
      schema_version: 1,
      payload: {
        fiscal_period_id: openPeriodA,
        entry_date: "2026-02-11",
        description: "SEC-04 Actor Bound Entry",
        site_id: siteA,
        lines: [
          { account_id: cashAccA, currency_code: "USD", amount_minor: "15000", exchange_rate: "1.000000" },
          { account_id: revAccA, currency_code: "USD", amount_minor: "-15000", exchange_rate: "1.000000" },
        ],
      },
    };
    const ownerCreate = await app.request(`/api/v1/entities/${aeA}/journal-entries`, {
      method: "POST",
      headers: { Authorization: tokenOwnerA, "Idempotency-Key": sec04IdemKey, "Content-Type": "application/json" },
      body: JSON.stringify(sec04Body),
    });
    assert.equal(ownerCreate.status, 201);

    const ownerGet = await app.request(`/api/v1/entities/${aeA}/idempotency/${sec04IdemKey}`, {
      method: "GET",
      headers: { Authorization: tokenOwnerA },
    });
    assert.equal(ownerGet.status, 200);

    const operatorGetHijack = await app.request(`/api/v1/entities/${aeA}/idempotency/${sec04IdemKey}`, {
      method: "GET",
      headers: { Authorization: tokenOperatorA },
    });
    assert.equal(operatorGetHijack.status, 403);

    const operatorPostHijack = await app.request(`/api/v1/entities/${aeA}/journal-entries`, {
      method: "POST",
      headers: { Authorization: tokenOperatorA, "Idempotency-Key": sec04IdemKey, "Content-Type": "application/json" },
      body: JSON.stringify(sec04Body),
    });
    assert.equal(operatorPostHijack.status, 403);

    // 5. API-01: Live PostgreSQL profile avatar upload + authenticated GET /api/v1/profile/avatar
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const unauthAvatar = await app.request("/api/v1/profile/avatar", { method: "GET" });
    assert.equal(unauthAvatar.status, 401);

    const missingAvatar = await app.request("/api/v1/profile/avatar", {
      method: "GET",
      headers: { Authorization: tokenOwnerB },
    });
    assert.equal(missingAvatar.status, 404);

    const putAvatar = await app.request("/api/v1/profile/avatar", {
      method: "PUT",
      headers: { Authorization: tokenOwnerA, "Content-Type": "application/json" },
      body: JSON.stringify({ mime_type: "image/png", content_base64: validPng.toString("base64") }),
    });
    assert.equal(putAvatar.status, 200);

    const getAvatar = await app.request("/api/v1/profile/avatar?uid=fb-viewer-a", {
      method: "GET",
      headers: { Authorization: tokenOwnerA },
    });
    assert.equal(getAvatar.status, 200);
    assert.equal(getAvatar.headers.get("content-type"), "image/png");
    assert.equal(getAvatar.headers.get("x-content-type-options"), "nosniff");
    assert.equal(getAvatar.headers.get("cache-control"), "private, no-store");
    const returnedBytes = Buffer.from(await getAvatar.arrayBuffer());
    assert.deepEqual(returnedBytes, validPng);
  });
});


