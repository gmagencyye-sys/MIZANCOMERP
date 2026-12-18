import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Pool } from "pg";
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
  type PgSessionRunner,
  withPrincipalAppTransaction,
  withTenantAppTransaction,
} from "../src/db/pg-repository.js";
import { createMizanBackendApp } from "../src/http/app.js";
import type { TokenVerifier, VerifiedTokenClaims } from "../src/security/trusted-context.js";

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
    const tempDbName = `mizan_w2b_${label}_${randomBytes(4).toString("hex")}`.toLowerCase();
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

interface SeedWorld {
  readonly wsId: string;
  readonly aeA: string;
  readonly aeB: string;
  readonly siteA: string;
  readonly pOwnerA: string;
  readonly pOperatorA: string;
  readonly pViewerA: string;
  readonly pOwnerB: string;
  readonly uomEaA: string;
  readonly uomBoxA: string;
  readonly itemWarnId: string;
  readonly itemBlockId: string;
  readonly itemAllowId: string;
  readonly itemLowStockId: string;
  readonly whMainA: string;
  readonly whMainB: string;
  readonly supplierLinkA: string;
  readonly verifier: TokenVerifier;
  readonly tokens: {
    readonly ownerA: string;
    readonly operatorA: string;
    readonly viewerA: string;
    readonly ownerB: string;
  };
}

async function seedWave2bWorld(adminExec: SqlExecutor): Promise<SeedWorld> {
  const wsId = randomUUID();
  const aeA = randomUUID();
  const aeB = randomUUID();
  const siteA = randomUUID();
  const siteB = randomUUID();
  const pOwnerA = randomUUID();
  const pOperatorA = randomUUID();
  const pViewerA = randomUUID();
  const pOwnerB = randomUUID();

  const principals = [
    { id: pOwnerA, uid: "uid-w2b-owner-a", u: "w2b_owner_a", name: "Owner Alpha", role: "owner", ae: aeA },
    { id: pOperatorA, uid: "uid-w2b-oper-a", u: "w2b_oper_a", name: "Operator Alpha", role: "operator", ae: aeA },
    { id: pViewerA, uid: "uid-w2b-view-a", u: "w2b_view_a", name: "Viewer Alpha", role: "viewer", ae: aeA },
    { id: pOwnerB, uid: "uid-w2b-owner-b", u: "w2b_owner_b", name: "Owner Beta", role: "owner", ae: aeB },
  ];

  for (const p of principals) {
    await adminExec.query(
      `INSERT INTO public.principals (id, firebase_uid, username, display_name, email, status)
       VALUES ($1, $2, $3, $4, $5, 'active')`,
      [p.id, p.uid, p.u, p.name, `${p.u}@mizan.test`]
    );
  }

  await adminExec.query(
    `INSERT INTO public.workspaces (
       id, workspace_type, display_name, created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES ($1, 'organization', 'Wave2B Workspace', $2, 'Owner Alpha', $2, 'Owner Alpha')`,
    [wsId, pOwnerA]
  );

  await adminExec.query(
    `INSERT INTO public.accounting_entities (
       id, workspace_id, entity_type, display_name, setup_state, base_currency_code, entity_timezone,
       created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES
       ($1, $3, 'business', 'Alpha Medical', 'configured', 'SAR', 'Asia/Riyadh', $4, 'Owner Alpha', $4, 'Owner Alpha'),
       ($2, $3, 'business', 'Beta Foods', 'configured', 'SAR', 'Asia/Riyadh', $5, 'Owner Beta', $5, 'Owner Beta')`,
    [aeA, aeB, wsId, pOwnerA, pOwnerB]
  );

  await adminExec.query(
    `INSERT INTO public.sites (id, accounting_entity_id, code, display_name, is_main, is_active)
     VALUES ($1, $2, 'HQ-A', 'Main Site A', true, true),
            ($3, $4, 'HQ-B', 'Main Site B', true, true)`,
    [siteA, aeA, siteB, aeB]
  );

  for (const p of principals) {
    await adminExec.query(
      `INSERT INTO public.accounting_entity_memberships (accounting_entity_id, principal_id, role_code, status)
       VALUES ($1, $2, $3, 'active')`,
      [p.ae, p.id, p.role]
    );
  }

  await adminExec.query(
    `INSERT INTO public.currencies (accounting_entity_id, code, name, symbol, minor_unit_scale, display_scale, is_base)
     VALUES ($1, 'SAR', 'Saudi Riyal', 'SAR', 2, 2, true),
            ($2, 'SAR', 'Saudi Riyal', 'SAR', 2, 2, true)`,
    [aeA, aeB]
  );

  const invAccA = randomUUID();
  const cogsAccA = randomUUID();
  const revAccA = randomUUID();
  const apAccA = randomUUID();
  await adminExec.query(
    `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable, is_active)
     VALUES
       ($1, $5, '1300', 'Inventory Asset', 'asset', 'debit', 'SAR', true, true),
       ($2, $5, '5000', 'COGS', 'expense', 'debit', 'SAR', true, true),
       ($3, $5, '4000', 'Sales Revenue', 'revenue', 'credit', 'SAR', true, true),
       ($4, $5, '2100', 'AP Control', 'liability', 'credit', 'SAR', true, true)`,
    [invAccA, cogsAccA, revAccA, apAccA, aeA]
  );

  const wpSupplierId = randomUUID();
  const supplierLinkA = randomUUID();
  await adminExec.query(
    `INSERT INTO public.workspace_party_identities (id, workspace_id, display_name)
     VALUES ($1, $2, 'Gulf Pharma Distributor')`,
    [wpSupplierId, wsId]
  );
  await adminExec.query(
    `INSERT INTO public.accounting_entity_party_links (
       id, accounting_entity_id, workspace_party_id, party_kind, code, credit_limit_minor, currency_code, control_account_id
     ) VALUES ($1, $2, $3, 'supplier', 'SUP-GULF-01', 0, 'SAR', $4)`,
    [supplierLinkA, aeA, wpSupplierId, apAccA]
  );

  const uomEaA = randomUUID();
  const uomBoxA = randomUUID();
  await adminExec.query(
    `INSERT INTO public.units_of_measure (id, accounting_entity_id, code, name, unit_scale)
     VALUES ($1, $3, 'EA', 'Piece', 2),
            ($2, $3, 'BOX', 'Box 24', 2)`,
    [uomEaA, uomBoxA, aeA]
  );

  const itemWarnId = randomUUID();
  const itemBlockId = randomUUID();
  const itemAllowId = randomUUID();
  const itemLowStockId = randomUUID();
  await adminExec.query(
    `INSERT INTO public.items (
       id, accounting_entity_id, sku, name, uom_id, valuation_method,
       inventory_account_id, cogs_account_id, revenue_account_id,
       track_batches, track_expiry, expiry_policy, min_stock_scaled, is_active
     ) VALUES
       ($1, $5, 'MED-WARN-01', 'Paracetamol 500mg', $6, 'fifo', $7, $8, $9, true, true, 'WARN', 0, true),
       ($2, $5, 'MED-BLK-01', 'Insulin Vial ColdChain', $6, 'fifo', $7, $8, $9, true, true, 'BLOCK', 0, true),
       ($3, $5, 'MED-ALW-01', 'Gauze Bandage', $6, 'fifo', $7, $8, $9, true, true, 'ALLOW', 0, true),
       ($4, $5, 'MED-LOW-01', 'Surgical Mask Pack', $6, 'fifo', $7, $8, $9, true, false, 'ALLOW', 50000, true)`,
    [itemWarnId, itemBlockId, itemAllowId, itemLowStockId, aeA, uomEaA, invAccA, cogsAccA, revAccA]
  );

  const whMainA = randomUUID();
  const whMainB = randomUUID();
  await adminExec.query(
    `INSERT INTO public.warehouses (id, accounting_entity_id, site_id, code, name, status, created_by_user_id, created_by_name, updated_by_user_id, updated_by_name)
     VALUES
       ($1, $3, $5, 'WH-A1', 'Riyadh Cold Store', 'active', $7, 'Owner Alpha', $7, 'Owner Alpha'),
       ($2, $4, $6, 'WH-B1', 'Jeddah Beta Store', 'active', $8, 'Owner Beta', $8, 'Owner Beta')`,
    [whMainA, whMainB, aeA, aeB, siteA, siteB, pOwnerA, pOwnerB]
  );

  const claimsMap: Record<string, VerifiedTokenClaims> = {
    tok_owner_a: { firebaseUid: "uid-w2b-owner-a", email: "w2b_owner_a@mizan.test", emailVerified: true, signInProvider: "password" },
    tok_oper_a: { firebaseUid: "uid-w2b-oper-a", email: "w2b_oper_a@mizan.test", emailVerified: true, signInProvider: "password" },
    tok_view_a: { firebaseUid: "uid-w2b-view-a", email: "w2b_view_a@mizan.test", emailVerified: true, signInProvider: "password" },
    tok_owner_b: { firebaseUid: "uid-w2b-owner-b", email: "w2b_owner_b@mizan.test", emailVerified: true, signInProvider: "password" },
  };

  const verifier: TokenVerifier = {
    async verifyBearerToken(token: string) {
      const hit = claimsMap[token];
      if (!hit) throw new Error("UNKNOWN_TEST_TOKEN");
      return hit;
    },
  };

  return {
    wsId,
    aeA,
    aeB,
    siteA,
    pOwnerA,
    pOperatorA,
    pViewerA,
    pOwnerB,
    uomEaA,
    uomBoxA,
    itemWarnId,
    itemBlockId,
    itemAllowId,
    itemLowStockId,
    whMainA,
    whMainB,
    supplierLinkA,
    verifier,
    tokens: {
      ownerA: "tok_owner_a",
      operatorA: "tok_oper_a",
      viewerA: "tok_view_a",
      ownerB: "tok_owner_b",
    },
  };
}

async function httpJson(
  app: ReturnType<typeof createMizanBackendApp>,
  method: "GET" | "POST" | "PUT" | "PATCH",
  path: string,
  token: string,
  options?: {
    body?: Record<string, unknown>;
    aeId?: string;
    idempotencyKey?: string;
  }
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (options?.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }
  if (options?.body !== undefined) {
    headers["Content-Type"] = "application/json";
    if (options.aeId) {
      const { requestHash } = computeCanonicalRequestHash({
        method,
        path,
        accountingEntityId: options.aeId,
        payload: options.body,
      });
      headers["X-Request-Hash"] = requestHash;
    }
  }
  const res = await app.request(path, {
    method,
    headers,
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

describe("Wave 2B-1.1 — Barcodes, Batches Provenance, FEFO Policies, Notifications & 0020/0021 PostgreSQL Alignment", () => {
  it("1. upgrades 0001..0019 -> 0020 -> 0021 preserving RECONCILIATION_ALERT history & normalizing legacy rows, enforces idempotency, 0 floats, and 121 FORCE RLS tables", async () => {
    const db = await createIsolatedDb("upg21");
    const preDir19 = mkdtempSync(join(tmpdir(), "mizan-pre-0020-"));
    try {
      const allFiles = listMigrationFiles(DEFAULT_MIGRATIONS_DIR);
      assert.equal(allFiles.length, 21);
      const pre0020Files = allFiles.filter((f) => f < "0020_");
      assert.equal(pre0020Files.length, 19);
      for (const f of pre0020Files) {
        copyFileSync(join(DEFAULT_MIGRATIONS_DIR, f), join(preDir19, f));
      }

      const preRes = await runForwardOnlyMigrations(db.adminExec, preDir19);
      assert.equal(preRes.length, 19);
      assert.ok(preRes.every((m) => m.newlyApplied === true));

      const w = await seedWave2bWorld(db.adminExec);

      // Seed legacy pre-0020 item_batches rows with lowercase statuses ('active', 'exhausted', 'quarantined', 'expired')
      const b1 = randomUUID();
      const b2 = randomUUID();
      const b3 = randomUUID();
      const b4 = randomUUID();
      await db.adminExec.query(
        `INSERT INTO public.item_batches (
           id, accounting_entity_id, item_id, warehouse_id, lot_number, status,
           quantity_on_hand_scaled, reserved_quantity_scaled, unit_scale, received_date, expiry_date
         ) VALUES
           ($1, $5, $6, $7, 'LEG-LOT-ACT', 'active', 1000, 0, 2, '2026-01-10', '2026-12-31'),
           ($2, $5, $6, $7, 'LEG-LOT-EXH', 'exhausted', 0, 0, 2, '2026-01-10', '2026-10-31'),
           ($3, $5, $6, $7, 'LEG-LOT-QRN', 'quarantined', 500, 0, 2, '2026-01-10', '2026-11-30'),
           ($4, $5, $6, $7, 'LEG-LOT-EXP', 'expired', 300, 0, 2, '2026-01-10', '2026-02-01')`,
        [b1, b2, b3, b4, w.aeA, w.itemWarnId, w.whMainA]
      );

      // Seed legacy pre-0020 notification_preferences with SECURITY_ALERT=false, in_app=false, and RECONCILIATION_ALERT=true
      await db.adminExec.query(
        `INSERT INTO public.notification_preferences (
           principal_id, global_enabled, expiry_alerts_enabled, lead_days_json,
           reminder_time_local, timezone, categories_json, channels_json
         ) VALUES (
           $1, true, true, '[30,7]'::jsonb, '08:00', 'UTC',
           '{"EXPIRY_SOON":false,"EXPIRED_STOCK":true,"INVITATION":false,"RECONCILIATION_ALERT":true,"SECURITY_ALERT":false}'::jsonb,
           '{"in_app":false,"email":true,"push":true}'::jsonb
         )`,
        [w.pOwnerA]
      );

      // Seed legacy notifications categories INCLUDING historical RECONCILIATION_ALERT & SYSTEM
      await db.adminExec.query(
        `INSERT INTO public.notifications (
           id, principal_id, accounting_entity_id, category, severity, title, body, dedupe_key, status
         ) VALUES
           ($1, $7, $8, 'EXPIRY_SOON', 'WARNING', 'Legacy Expiry Soon', 'Body 1', 'leg_exp_1', 'unread'),
           ($2, $7, $8, 'EXPIRED_STOCK', 'CRITICAL', 'Legacy Expired', 'Body 2', 'leg_exp_2', 'unread'),
           ($3, $7, $8, 'LOW_STOCK', 'WARNING', 'Legacy Low Stock', 'Body 3', 'leg_low_3', 'unread'),
           ($4, $7, $8, 'PERIOD_CLOSE', 'INFO', 'Legacy Period Close', 'Body 4', 'leg_pc_4', 'unread'),
           ($5, $7, $8, 'RECONCILIATION_ALERT', 'CRITICAL', 'Bank Reconciliation Mismatch', 'Unreconciled variance detected.', 'recon_mismatch_5', 'unread'),
           ($6, $7, $8, 'SYSTEM', 'INFO', 'System Maintenance', 'Nightly system snapshot complete.', 'sys_maint_6', 'unread')`,
        [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), w.pOwnerA, w.aeA]
      );

      // Apply 0020 -> 0021 forward-only
      const up21 = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(up21.length, 21);
      assert.ok(up21.slice(0, 19).every((m) => m.newlyApplied === false));
      assert.equal(up21[19]?.filename, "0020_wave2b_contract_alignment.sql");
      assert.equal(up21[19]?.newlyApplied, true);
      assert.equal(up21[20]?.filename, "0021_wave2b_historical_category_reconciliation.sql");
      assert.equal(up21[20]?.newlyApplied, true);

      // Idempotent re-run must apply 0 migrations
      const idemp = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(idemp.length, 21);
      assert.ok(idemp.every((m) => m.newlyApplied === false));

      // Verify uppercase normalization & exhausted -> DEPLETED
      const statusesRes = await db.adminExec.query<{ lot_number: string; status: string }>(
        `SELECT lot_number, status FROM public.item_batches WHERE accounting_entity_id = $1 ORDER BY lot_number`,
        [w.aeA]
      );
      assert.deepEqual(statusesRes.rows, [
        { lot_number: "LEG-LOT-ACT", status: "ACTIVE" },
        { lot_number: "LEG-LOT-EXH", status: "DEPLETED" },
        { lot_number: "LEG-LOT-EXP", status: "EXPIRED" },
        { lot_number: "LEG-LOT-QRN", status: "QUARANTINED" },
      ]);

      // Verify legacy prefs migrated cleanly, SECURITY_ALERT + in_app forced true, RECONCILIATION_ALERT preserved
      const prefsRes = await db.adminExec.query<{
        accounting_entity_id: string | null;
        expiry_lead_days: number;
        categories_json: Record<string, boolean>;
        channels_json: Record<string, boolean>;
      }>(
        `SELECT accounting_entity_id, expiry_lead_days, categories_json, channels_json
         FROM public.notification_preferences WHERE principal_id = $1`,
        [w.pOwnerA]
      );
      assert.equal(prefsRes.rows[0]?.accounting_entity_id, null);
      assert.equal(prefsRes.rows[0]?.expiry_lead_days, 30);
      assert.equal(prefsRes.rows[0]?.categories_json["BATCH_EXPIRING"], false);
      assert.equal(prefsRes.rows[0]?.categories_json["BATCH_EXPIRED"], true);
      assert.equal(prefsRes.rows[0]?.categories_json["TEAM_INVITATION"], false);
      assert.equal(prefsRes.rows[0]?.categories_json["RECONCILIATION_ALERT"], true);
      assert.equal(prefsRes.rows[0]?.categories_json["SECURITY_ALERT"], true);
      assert.equal(prefsRes.rows[0]?.channels_json["in_app"], true);
      assert.equal(prefsRes.rows[0]?.channels_json["email"], true);
      assert.equal(prefsRes.rows[0]?.channels_json["browser_push"], true);

      // Verify legacy notifications normalized AND historical RECONCILIATION_ALERT preserved (NOT mapped to SYSTEM_BACKUP)
      const notifCatsRes = await db.adminExec.query<{ dedupe_key: string; category: string }>(
        `SELECT dedupe_key, category FROM public.notifications WHERE principal_id = $1 ORDER BY dedupe_key`,
        [w.pOwnerA]
      );
      assert.deepEqual(notifCatsRes.rows, [
        { dedupe_key: "leg_exp_1", category: "BATCH_EXPIRING" },
        { dedupe_key: "leg_exp_2", category: "BATCH_EXPIRED" },
        { dedupe_key: "leg_low_3", category: "STOCK_LOW" },
        { dedupe_key: "leg_pc_4", category: "FISCAL_PERIOD_CLOSING" },
        { dedupe_key: "recon_mismatch_5", category: "RECONCILIATION_ALERT" },
        { dedupe_key: "sys_maint_6", category: "SYSTEM_BACKUP" },
      ]);

      // Post-0021 direct SQL INSERT with category 'RECONCILIATION_ALERT' must succeed
      await db.adminExec.query(
        `INSERT INTO public.notifications (
           id, principal_id, accounting_entity_id, category, severity, title, body, dedupe_key, status
         ) VALUES ($1, $2, $3, 'RECONCILIATION_ALERT', 'WARNING', 'GL Subledger Variance', 'New recon check.', 'post_0021_recon_7', 'unread')`,
        [randomUUID(), w.pOwnerA, w.aeA]
      );

      // Verify 0 floating-point columns, 121 FORCE RLS tables, REVOKE TRUNCATE & PUBLIC revokes
      const floatRes = await db.adminExec.query(
        `SELECT table_name, column_name FROM information_schema.columns
         WHERE table_schema = 'public'
           AND (data_type ILIKE '%float%' OR data_type ILIKE '%real%' OR data_type ILIKE '%double%')`
      );
      assert.equal(floatRes.rows.length, 0);

      const rlsCountRes = await db.adminExec.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity = true AND c.relforcerowsecurity = true`
      );
      assert.equal(rlsCountRes.rows[0]?.cnt, 121);

      for (const tbl of ["item_batches", "notification_preferences", "notifications"]) {
        const privRes = await db.adminExec.query<{ pub_sel: boolean; app_trunc: boolean; rel_rls: boolean; rel_force: boolean }>(
          `SELECT
             has_table_privilege('public', $1, 'SELECT') AS pub_sel,
             has_table_privilege('mizan_app', $1, 'TRUNCATE') AS app_trunc,
             (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = $2) AS rel_rls,
             (SELECT c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = $2) AS rel_force`,
          [`public.${tbl}`, tbl]
        );
        assert.equal(privRes.rows[0]?.pub_sel, false, `PUBLIC must not SELECT ${tbl}`);
        assert.equal(privRes.rows[0]?.app_trunc, false, `mizan_app must not TRUNCATE ${tbl}`);
        assert.equal(privRes.rows[0]?.rel_rls, true, `${tbl} must ENABLE RLS`);
        assert.equal(privRes.rows[0]?.rel_force, true, `${tbl} must FORCE RLS`);
      }
    } finally {
      rmSync(preDir19, { recursive: true, force: true });
      await db.close();
    }
  });

  it("2. enforces live PostgreSQL FORCE RLS, SQL CHECK constraints (dates order + SECURITY_ALERT lock), barcodes, 6-case FEFO ALLOW/WARN/BLOCK, Fail-Closed channels & SECURITY_ALERT survival under global_enabled=false", async () => {
    const db = await createIsolatedDb("e2e2b");
    try {
      const migs = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(migs.length, 21);

      const w = await seedWave2bWorld(db.adminExec);
      const app = createMizanBackendApp({
        tokenVerifier: w.verifier,
        membershipStore: createPgMembershipStore(db.runner),
        persistence: createPgPersistencePort(db.runner),
        clock: { nowUtcIso: () => "2026-06-01T10:00:00.000Z" },
      });

      // --- A. Multi-Barcode Packaging Conversion & Duplicate Rejection & RBAC ---
      const bcEaRes = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/items/${w.itemWarnId}/barcodes`,
        w.tokens.ownerA,
        {
          aeId: w.aeA,
          idempotencyKey: "idem-w2b-bc-ea-1",
          body: {
            barcode: "6281000000011",
            barcode_format: "EAN13",
            is_primary: true,
            package_name: "Blister Strip 1",
            uom_id: w.uomEaA,
            conversion_numerator: "1",
            conversion_denominator: "1",
            unit_price_minor: "1500",
          },
        }
      );
      assert.equal(bcEaRes.status, 201);

      const bcBoxRes = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/items/${w.itemWarnId}/barcodes`,
        w.tokens.ownerA,
        {
          aeId: w.aeA,
          idempotencyKey: "idem-w2b-bc-box-24",
          body: {
            barcode: "6281000000240",
            barcode_format: "CODE128",
            is_primary: false,
            package_name: "Carton 24",
            uom_id: w.uomBoxA,
            conversion_numerator: "24",
            conversion_denominator: "1",
            unit_price_minor: "34000",
          },
        }
      );
      assert.equal(bcBoxRes.status, 201);

      const bcHalfRes = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/items/${w.itemWarnId}/barcodes`,
        w.tokens.ownerA,
        {
          aeId: w.aeA,
          idempotencyKey: "idem-w2b-bc-half-2",
          body: {
            barcode: "6281000000501",
            barcode_format: "EAN13",
            is_primary: false,
            package_name: "Half Pack (1/2)",
            conversion_numerator: "1",
            conversion_denominator: "2",
          },
        }
      );
      assert.equal(bcHalfRes.status, 201);

      const lookupBox = await httpJson(
        app,
        "GET",
        `/api/v1/entities/${w.aeA}/items/by-barcode/6281000000240`,
        w.tokens.operatorA
      );
      assert.equal(lookupBox.status, 200);
      const boxData = lookupBox.json["data"] as { barcode: { conversion_numerator: string; conversion_denominator: string }; item: { id: string } };
      assert.equal(boxData.barcode.conversion_numerator, "24");
      assert.equal(boxData.barcode.conversion_denominator, "1");
      assert.equal(boxData.item.id, w.itemWarnId);

      // Duplicate barcode inside same entity -> 409 DUPLICATE_BARCODE
      const dupBc = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/items/${w.itemAllowId}/barcodes`,
        w.tokens.ownerA,
        {
          aeId: w.aeA,
          idempotencyKey: "idem-w2b-bc-dup-1",
          body: {
            barcode: "6281000000240",
            conversion_numerator: "1",
            conversion_denominator: "1",
          },
        }
      );
      assert.equal(dupBc.status, 409);

      // RBAC: operator & viewer forbidden from creating barcodes
      for (const tok of [w.tokens.operatorA, w.tokens.viewerA]) {
        const forb = await httpJson(
          app,
          "POST",
          `/api/v1/entities/${w.aeA}/items/${w.itemWarnId}/barcodes`,
          tok,
          {
            aeId: w.aeA,
            idempotencyKey: `idem-w2b-bc-forb-${tok}`,
            body: { barcode: `999-${tok}` },
          }
        );
        assert.equal(forb.status, 403);
      }

      // --- B. Batches Provenance, Dates Validation (API + Direct SQL), & Status Updates ---
      const badDateApi = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/batches`,
        w.tokens.ownerA,
        {
          aeId: w.aeA,
          idempotencyKey: "idem-w2b-batch-baddate",
          body: {
            item_id: w.itemWarnId,
            warehouse_id: w.whMainA,
            lot_number: "LOT-BAD-DATE",
            quantity_on_hand_scaled: "1000",
            production_date: "2026-06-15",
            received_date: "2026-06-16",
            expiry_date: "2026-06-10",
          },
        }
      );
      assert.equal(badDateApi.status, 422);

      // Direct SQL proof of chk_item_batches_dates_order
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, w.aeA, async (tx) => {
            await tx.query(
              `INSERT INTO public.item_batches (
                 id, accounting_entity_id, item_id, warehouse_id, lot_number, status,
                 quantity_on_hand_scaled, reserved_quantity_scaled, unit_scale,
                 production_date, received_date, expiry_date
               ) VALUES ($1, $2, $3, $4, 'SQL-BAD-DATE', 'ACTIVE', 100, 0, 2, '2026-07-01', '2026-07-02', '2026-06-01')`,
              [randomUUID(), w.aeA, w.itemWarnId, w.whMainA]
            );
          }),
        /chk_item_batches_dates_order|check constraint/i
      );

      const srcDocId = randomUUID();
      // Batch 1: Expired (2026-05-15 < asOf 2026-06-01) with full provenance
      const bExpRes = await httpJson(app, "POST", `/api/v1/entities/${w.aeA}/batches`, w.tokens.ownerA, {
        aeId: w.aeA,
        idempotencyKey: "idem-w2b-batch-exp-1",
        body: {
          item_id: w.itemWarnId,
          warehouse_id: w.whMainA,
          lot_number: "LOT-EXP-MAY",
          status: "ACTIVE",
          quantity_on_hand_scaled: "2000",
          production_date: "2026-01-01",
          received_date: "2026-01-10",
          expiry_date: "2026-05-15",
          supplier_party_id: w.supplierLinkA,
          source_document_type: "GOODS_RECEIPT",
          source_document_id: srcDocId,
        },
      });
      assert.equal(bExpRes.status, 201);
      const bExpData = bExpRes.json["data"] as Record<string, unknown>;
      assert.equal(bExpData["production_date"], "2026-01-01");
      assert.equal(bExpData["supplier_party_id"], w.supplierLinkA);
      assert.equal(bExpData["source_document_type"], "GOODS_RECEIPT");
      assert.equal(bExpData["source_document_id"], srcDocId);

      // Batch 2: Quarantined (earliest active date, MUST be excluded from FEFO)
      const bQuarRes = await httpJson(app, "POST", `/api/v1/entities/${w.aeA}/batches`, w.tokens.ownerA, {
        aeId: w.aeA,
        idempotencyKey: "idem-w2b-batch-quar-1",
        body: {
          item_id: w.itemWarnId,
          warehouse_id: w.whMainA,
          lot_number: "LOT-QUAR-JUN",
          status: "QUARANTINED",
          quantity_on_hand_scaled: "5000",
          production_date: "2026-02-01",
          received_date: "2026-02-05",
          expiry_date: "2026-06-05",
        },
      });
      assert.equal(bQuarRes.status, 201);
      const bQuarId = String((bQuarRes.json["data"] as Record<string, unknown>)["id"]);

      // Batch 3: Soon expiring active (2026-06-20, within 30 days of 2026-06-01)
      const bSoonRes = await httpJson(app, "POST", `/api/v1/entities/${w.aeA}/batches`, w.tokens.ownerA, {
        aeId: w.aeA,
        idempotencyKey: "idem-w2b-batch-soon-1",
        body: {
          item_id: w.itemWarnId,
          warehouse_id: w.whMainA,
          lot_number: "LOT-SOON-JUN20",
          status: "ACTIVE",
          quantity_on_hand_scaled: "3000",
          production_date: "2026-02-15",
          received_date: "2026-02-20",
          expiry_date: "2026-06-20",
        },
      });
      assert.equal(bSoonRes.status, 201);

      // Batch 4: Later expiring active (2026-10-01)
      const bLaterRes = await httpJson(app, "POST", `/api/v1/entities/${w.aeA}/batches`, w.tokens.ownerA, {
        aeId: w.aeA,
        idempotencyKey: "idem-w2b-batch-later-1",
        body: {
          item_id: w.itemWarnId,
          warehouse_id: w.whMainA,
          lot_number: "LOT-LATER-OCT",
          status: "ACTIVE",
          quantity_on_hand_scaled: "6000",
          production_date: "2026-03-01",
          received_date: "2026-03-05",
          expiry_date: "2026-10-01",
        },
      });
      assert.equal(bLaterRes.status, 201);

      // FEFO Preview on WARN item: picks LOT-EXP-MAY (2000) -> skips QUARANTINED -> LOT-SOON-JUN20 (3000) -> LOT-LATER-OCT (1000)
      const fefoWarn = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/batches/fefo-allocate-preview`,
        w.tokens.operatorA,
        {
          aeId: w.aeA,
          body: {
            item_id: w.itemWarnId,
            requested_quantity_scaled: "6000",
            as_of_date: "2026-06-01",
          },
        }
      );
      assert.equal(fefoWarn.status, 200);
      const warnData = fefoWarn.json["data"] as {
        expiry_policy: string;
        has_expired_batches: boolean;
        blocked: boolean;
        allocated_quantity_scaled: string;
        allocations: { lot_number: string; allocated_quantity_scaled: string; is_expired: boolean }[];
      };
      assert.equal(warnData.expiry_policy, "WARN");
      assert.equal(warnData.has_expired_batches, true);
      assert.equal(warnData.blocked, false);
      assert.equal(warnData.allocated_quantity_scaled, "6000");
      assert.deepEqual(
        warnData.allocations.map((a) => [a.lot_number, a.allocated_quantity_scaled, a.is_expired]),
        [
          ["LOT-EXP-MAY", "2000", true],
          ["LOT-SOON-JUN20", "3000", false],
          ["LOT-LATER-OCT", "1000", false],
        ]
      );

      // Activate quarantined batch and verify PATCH updates status cleanly
      const patchQuar = await httpJson(
        app,
        "PATCH",
        `/api/v1/entities/${w.aeA}/batches/${bQuarId}`,
        w.tokens.ownerA,
        { body: { status: "ACTIVE" } }
      );
      assert.equal(patchQuar.status, 200);
      assert.equal((patchQuar.json["data"] as Record<string, unknown>)["status"], "ACTIVE");

      // Verify 6 explicit FEFO cases: (ALLOW, WARN, BLOCK) x (expired, near-expiry)
      // Note: w.itemWarnId already tested WARN + expired+near above; isolate clean near-expiry & expired per policy:
      const cleanWarnItemId = randomUUID();
      await db.adminExec.query(
        `INSERT INTO public.items (
           id, accounting_entity_id, sku, name, uom_id, valuation_method,
           inventory_account_id, cogs_account_id, revenue_account_id,
           track_batches, track_expiry, expiry_policy, min_stock_scaled, is_active
         )
         SELECT $1, accounting_entity_id, 'MED-WARN-NEAR', 'Paracetamol Near Expiry', uom_id, 'fifo',
                inventory_account_id, cogs_account_id, revenue_account_id,
                true, true, 'WARN', 0, true
         FROM public.items WHERE id = $2`,
        [cleanWarnItemId, w.itemWarnId]
      );
      await httpJson(app, "POST", `/api/v1/entities/${w.aeA}/batches`, w.tokens.ownerA, {
        aeId: w.aeA,
        idempotencyKey: "idem-w2b-batch-warn-near",
        body: {
          item_id: cleanWarnItemId,
          warehouse_id: w.whMainA,
          lot_number: "WARN-NEAR-01",
          quantity_on_hand_scaled: "1500",
          received_date: "2026-05-01",
          expiry_date: "2026-06-20",
        },
      });
      const fefoWarnNear = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/batches/fefo-allocate-preview`,
        w.tokens.ownerA,
        { aeId: w.aeA, body: { item_id: cleanWarnItemId, requested_quantity_scaled: "500", as_of_date: "2026-06-01" } }
      );
      assert.equal(fefoWarnNear.status, 200);
      const wnData = fefoWarnNear.json["data"] as {
        expiry_policy: string; blocked: boolean; has_expired_batches: boolean; has_near_expiry_batches: boolean;
        allocations: { is_expiring_soon: boolean; warning: string | null }[];
      };
      assert.equal(wnData.expiry_policy, "WARN");
      assert.equal(wnData.blocked, false);
      assert.equal(wnData.has_expired_batches, false);
      assert.equal(wnData.has_near_expiry_batches, true);
      assert.equal(wnData.allocations[0]?.is_expiring_soon, true);
      assert.ok(wnData.allocations[0]?.warning?.includes("near expiry"));

      // BLOCK + expired
      await httpJson(app, "POST", `/api/v1/entities/${w.aeA}/batches`, w.tokens.ownerA, {
        aeId: w.aeA,
        idempotencyKey: "idem-w2b-batch-blk-exp",
        body: {
          item_id: w.itemBlockId,
          warehouse_id: w.whMainA,
          lot_number: "BLK-EXP-01",
          quantity_on_hand_scaled: "1500",
          received_date: "2026-01-05",
          expiry_date: "2026-05-01",
        },
      });
      const fefoBlockExp = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/batches/fefo-allocate-preview`,
        w.tokens.ownerA,
        { aeId: w.aeA, body: { item_id: w.itemBlockId, requested_quantity_scaled: "500", as_of_date: "2026-06-01" } }
      );
      assert.equal(fefoBlockExp.status, 200);
      assert.equal((fefoBlockExp.json["data"] as { expiry_policy: string }).expiry_policy, "BLOCK");
      assert.equal((fefoBlockExp.json["data"] as { blocked: boolean }).blocked, true);

      // BLOCK + near-expiry (isolated BLOCK item with ONLY near-expiry batch -> warns, does NOT block)
      const cleanBlockNearId = randomUUID();
      await db.adminExec.query(
        `INSERT INTO public.items (
           id, accounting_entity_id, sku, name, uom_id, valuation_method,
           inventory_account_id, cogs_account_id, revenue_account_id,
           track_batches, track_expiry, expiry_policy, min_stock_scaled, is_active
         )
         SELECT $1, accounting_entity_id, 'MED-BLK-NEAR', 'Insulin Near Expiry', uom_id, 'fifo',
                inventory_account_id, cogs_account_id, revenue_account_id,
                true, true, 'BLOCK', 0, true
         FROM public.items WHERE id = $2`,
        [cleanBlockNearId, w.itemBlockId]
      );
      await httpJson(app, "POST", `/api/v1/entities/${w.aeA}/batches`, w.tokens.ownerA, {
        aeId: w.aeA,
        idempotencyKey: "idem-w2b-batch-blk-near",
        body: {
          item_id: cleanBlockNearId,
          warehouse_id: w.whMainA,
          lot_number: "BLK-NEAR-01",
          quantity_on_hand_scaled: "1500",
          received_date: "2026-05-01",
          expiry_date: "2026-06-20",
        },
      });
      const fefoBlockNear = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/batches/fefo-allocate-preview`,
        w.tokens.ownerA,
        { aeId: w.aeA, body: { item_id: cleanBlockNearId, requested_quantity_scaled: "500", as_of_date: "2026-06-01" } }
      );
      assert.equal(fefoBlockNear.status, 200);
      const bnData = fefoBlockNear.json["data"] as {
        expiry_policy: string; blocked: boolean; has_expired_batches: boolean; has_near_expiry_batches: boolean;
        allocations: { is_expiring_soon: boolean; warning: string | null }[];
      };
      assert.equal(bnData.expiry_policy, "BLOCK");
      assert.equal(bnData.blocked, false);
      assert.equal(bnData.has_expired_batches, false);
      assert.equal(bnData.has_near_expiry_batches, true);
      assert.equal(bnData.allocations[0]?.is_expiring_soon, true);

      // ALLOW + expired
      await httpJson(app, "POST", `/api/v1/entities/${w.aeA}/batches`, w.tokens.ownerA, {
        aeId: w.aeA,
        idempotencyKey: "idem-w2b-batch-alw-exp",
        body: {
          item_id: w.itemAllowId,
          warehouse_id: w.whMainA,
          lot_number: "ALW-EXP-01",
          quantity_on_hand_scaled: "1500",
          received_date: "2026-01-05",
          expiry_date: "2026-05-01",
        },
      });
      const fefoAllowExp = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/batches/fefo-allocate-preview`,
        w.tokens.ownerA,
        { aeId: w.aeA, body: { item_id: w.itemAllowId, requested_quantity_scaled: "500", as_of_date: "2026-06-01" } }
      );
      assert.equal(fefoAllowExp.status, 200);
      assert.equal((fefoAllowExp.json["data"] as { expiry_policy: string }).expiry_policy, "ALLOW");
      assert.equal((fefoAllowExp.json["data"] as { blocked: boolean }).blocked, false);
      assert.equal((fefoAllowExp.json["data"] as { has_expired_batches: boolean }).has_expired_batches, true);

      // ALLOW + near-expiry (isolated ALLOW item with near-expiry batch)
      const cleanAllowNearId = randomUUID();
      await db.adminExec.query(
        `INSERT INTO public.items (
           id, accounting_entity_id, sku, name, uom_id, valuation_method,
           inventory_account_id, cogs_account_id, revenue_account_id,
           track_batches, track_expiry, expiry_policy, min_stock_scaled, is_active
         )
         SELECT $1, accounting_entity_id, 'MED-ALW-NEAR', 'Gauze Near Expiry', uom_id, 'fifo',
                inventory_account_id, cogs_account_id, revenue_account_id,
                true, true, 'ALLOW', 0, true
         FROM public.items WHERE id = $2`,
        [cleanAllowNearId, w.itemAllowId]
      );
      await httpJson(app, "POST", `/api/v1/entities/${w.aeA}/batches`, w.tokens.ownerA, {
        aeId: w.aeA,
        idempotencyKey: "idem-w2b-batch-alw-near",
        body: {
          item_id: cleanAllowNearId,
          warehouse_id: w.whMainA,
          lot_number: "ALW-NEAR-01",
          quantity_on_hand_scaled: "1500",
          received_date: "2026-05-01",
          expiry_date: "2026-06-20",
        },
      });
      const fefoAllowNear = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/batches/fefo-allocate-preview`,
        w.tokens.ownerA,
        { aeId: w.aeA, body: { item_id: cleanAllowNearId, requested_quantity_scaled: "500", as_of_date: "2026-06-01" } }
      );
      assert.equal(fefoAllowNear.status, 200);
      const anData = fefoAllowNear.json["data"] as {
        expiry_policy: string; blocked: boolean; has_expired_batches: boolean; has_near_expiry_batches: boolean;
      };
      assert.equal(anData.expiry_policy, "ALLOW");
      assert.equal(anData.blocked, false);
      assert.equal(anData.has_expired_batches, false);
      assert.equal(anData.has_near_expiry_batches, true);

      // Verify zero inventory movement / FIFO layer / GL posting side effects from all FEFO previews
      const invSideRes = await db.adminExec.query<{ mv_cnt: number; fifo_cnt: number }>(
        `SELECT
           (SELECT count(*)::int FROM public.stock_movements WHERE accounting_entity_id = $1) AS mv_cnt,
           (SELECT count(*)::int FROM public.inventory_fifo_layers WHERE accounting_entity_id = $1) AS fifo_cnt`,
        [w.aeA]
      );
      assert.equal(invSideRes.rows[0]?.mv_cnt, 0);
      assert.equal(invSideRes.rows[0]?.fifo_cnt, 0);

      // --- C. Cross-Tenant FORCE RLS Proof on item_batches ---
      const crossBatchReadSql = await withTenantAppTransaction(db.runner, w.aeB, async (tx) => {
        return tx.query(`SELECT id FROM public.item_batches WHERE accounting_entity_id = $1`, [w.aeA]);
      });
      assert.equal(crossBatchReadSql.rows.length, 0, "Entity B session must see 0 rows of Entity A item_batches under FORCE RLS");

      const crossBatchHttp = await httpJson(
        app,
        "GET",
        `/api/v1/entities/${w.aeA}/batches`,
        w.tokens.ownerB
      );
      assert.ok(crossBatchHttp.status === 403 || crossBatchHttp.status === 404);

      // --- D. Notification Preferences (Entity & Global), SECURITY_ALERT Lock, Fail-Closed Channels ---
      const disableSecApi = await httpJson(
        app,
        "PUT",
        "/api/v1/me/notification-preferences",
        w.tokens.ownerA,
        {
          body: {
            accounting_entity_id: w.aeA,
            categories: { SECURITY_ALERT: false },
          },
        }
      );
      assert.equal(disableSecApi.status, 422);

      const disableInAppApi = await httpJson(
        app,
        "PUT",
        "/api/v1/me/notification-preferences",
        w.tokens.ownerA,
        {
          body: {
            accounting_entity_id: w.aeA,
            channels: { in_app: false },
          },
        }
      );
      assert.equal(disableInAppApi.status, 422);

      // Direct SQL attempt to disable SECURITY_ALERT or in_app MUST fail with CHECK constraint
      const globalPrefsGet = await httpJson(app, "GET", "/api/v1/me/notification-preferences", w.tokens.ownerA);
      assert.equal(globalPrefsGet.status, 200);
      await assert.rejects(
        () =>
          withPrincipalAppTransaction(db.runner, w.pOwnerA, async (tx) => {
            await tx.query(
              `UPDATE public.notification_preferences
               SET categories_json = jsonb_set(categories_json, '{SECURITY_ALERT}', 'false'::jsonb)
               WHERE principal_id = $1 AND accounting_entity_id IS NULL`,
              [w.pOwnerA]
            );
          }),
        /chk_notif_prefs_security_alert_locked|check constraint/i
      );

      // Save valid entity-scoped preferences with 45-day lead window
      const saveEntityPrefs = await httpJson(
        app,
        "PUT",
        "/api/v1/me/notification-preferences",
        w.tokens.ownerA,
        {
          body: {
            accounting_entity_id: w.aeA,
            expiry_lead_days: 45,
            quiet_hours_start: "22:00",
            quiet_hours_end: "06:30",
            categories: { BATCH_EXPIRING: true, BATCH_EXPIRED: true, STOCK_LOW: true },
            channels: { email: true, sms: true, browser_push: true },
          },
        }
      );
      assert.equal(saveEntityPrefs.status, 200);
      const savedPrefsData = saveEntityPrefs.json["data"] as Record<string, unknown>;
      assert.equal(savedPrefsData["accounting_entity_id"], w.aeA);
      assert.equal(savedPrefsData["expiry_lead_days"], 45);
      assert.equal((savedPrefsData["categories"] as Record<string, boolean>)["SECURITY_ALERT"], true);

      // Unauthorized user cannot read/set preferences for entity B they don't belong to
      const crossPrefs = await httpJson(
        app,
        "GET",
        `/api/v1/me/notification-preferences?accounting_entity_id=${w.aeB}`,
        w.tokens.ownerA
      );
      assert.ok(crossPrefs.status === 403 || crossPrefs.status === 404);

      // --- E. Live Evaluate Alerts, Deduplication, Fail-Closed Channels, Zero GL Posting Side-Effects ---
      const eval1 = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/notifications/evaluate-alerts`,
        w.tokens.ownerA,
        {
          aeId: w.aeA,
          body: { as_of_date: "2026-06-01", channel_dispatch: "all_configured" },
        }
      );
      assert.equal(eval1.status, 200);
      const eval1Data = eval1.json["data"] as {
        alerts_generated_count: number;
        alerts: { id: string; category: string; dedupe_key: string }[];
        channel_results: Record<string, { status: string }>;
      };
      assert.ok(eval1Data.alerts_generated_count >= 3, "Expected expired, expiring, and low-stock notifications");
      const genCats = new Set(eval1Data.alerts.map((a) => a.category));
      assert.ok(genCats.has("BATCH_EXPIRED"));
      assert.ok(genCats.has("BATCH_EXPIRING"));
      assert.ok(genCats.has("STOCK_LOW"));
      assert.equal(eval1Data.channel_results["in_app"]?.status, "DELIVERED");
      assert.equal(eval1Data.channel_results["email"]?.status, "PROVIDER_NOT_CONFIGURED");
      assert.equal(eval1Data.channel_results["sms"]?.status, "PROVIDER_NOT_CONFIGURED");
      assert.equal(eval1Data.channel_results["browser_push"]?.status, "PROVIDER_NOT_CONFIGURED");

      // Re-run evaluate-alerts with identical date -> 0 duplicates generated (dedupe_key)
      const eval2 = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/notifications/evaluate-alerts`,
        w.tokens.ownerA,
        {
          aeId: w.aeA,
          body: { as_of_date: "2026-06-01", channel_dispatch: "all_configured" },
        }
      );
      assert.equal(eval2.status, 200);
      assert.equal((eval2.json["data"] as { alerts_generated_count: number }).alerts_generated_count, 0);

      // --- E2. API + Direct SQL proof: global_enabled=false suppresses elective alerts while SECURITY_ALERT stays active ---
      // Reject combined global_enabled=false + SECURITY_ALERT=false / in_app=false via API -> 422
      const apiBypassGlobalSec = await httpJson(app, "PUT", "/api/v1/me/notification-preferences", w.tokens.ownerA, {
        body: { global_enabled: false, categories: { SECURITY_ALERT: false } },
      });
      assert.equal(apiBypassGlobalSec.status, 422);

      const apiBypassGlobalInApp = await httpJson(app, "PUT", "/api/v1/me/notification-preferences", w.tokens.ownerA, {
        body: { global_enabled: false, channels: { in_app: false } },
      });
      assert.equal(apiBypassGlobalInApp.status, 422);

      // Direct SQL attempting to disable SECURITY_ALERT or in_app alongside global_enabled=false MUST fail CHECK constraint
      await assert.rejects(
        () =>
          withPrincipalAppTransaction(db.runner, w.pOwnerA, async (tx) => {
            await tx.query(
              `UPDATE public.notification_preferences
               SET global_enabled = false,
                   categories_json = jsonb_set(categories_json, '{SECURITY_ALERT}', 'false'::jsonb)
               WHERE principal_id = $1 AND accounting_entity_id IS NULL`,
              [w.pOwnerA]
            );
          }),
        /chk_notif_prefs_security_alert_locked|check constraint/i
      );

      await assert.rejects(
        () =>
          withPrincipalAppTransaction(db.runner, w.pOwnerA, async (tx) => {
            await tx.query(
              `UPDATE public.notification_preferences
               SET global_enabled = false,
                   channels_json = jsonb_set(channels_json, '{in_app}', 'false'::jsonb)
               WHERE principal_id = $1 AND accounting_entity_id IS NULL`,
              [w.pOwnerA]
            );
          }),
        /chk_notif_prefs_security_alert_locked|check constraint/i
      );

      // Direct SQL setting global_enabled = false (legitimate elective mute) succeeds while locks stay true
      await withPrincipalAppTransaction(db.runner, w.pOwnerA, async (tx) => {
        await tx.query(
          `UPDATE public.notification_preferences
           SET global_enabled = false
           WHERE principal_id = $1`,
          [w.pOwnerA]
        );
      });

      // Add a new expiring batch (which WOULD trigger BATCH_EXPIRING if elective alerts were active) AND a real security audit log
      await httpJson(app, "POST", `/api/v1/entities/${w.aeA}/batches`, w.tokens.ownerA, {
        aeId: w.aeA,
        idempotencyKey: "idem-w2b-batch-muted-exp",
        body: {
          item_id: w.itemAllowId,
          warehouse_id: w.whMainA,
          lot_number: "LOT-MUTED-TEST",
          quantity_on_hand_scaled: "200",
          received_date: "2026-05-01",
          expiry_date: "2026-06-25",
        },
      });
      await db.adminExec.query(
        `INSERT INTO public.audit_logs (
           id, accounting_entity_id, actor_user_id, actor_name, actor_role,
           action, entity_table, entity_id, summary, request_id
         ) VALUES ($1, $2, $3, 'System Security', 'owner', 'UNAUTHORIZED_ACCESS', 'principals', $3, 'Blocked unauthorized privilege escalation.', 'req-sec-01')`,
        [randomUUID(), w.aeA, w.pOwnerA]
      );

      // Evaluate alerts on day 2026-06-02 while global_enabled=false on BOTH global & entity:
      // Elective BATCH_EXPIRING / STOCK_LOW must NOT be generated, while SECURITY_ALERT MUST be generated!
      const evalMuted = await httpJson(
        app,
        "POST",
        `/api/v1/entities/${w.aeA}/notifications/evaluate-alerts`,
        w.tokens.ownerA,
        {
          aeId: w.aeA,
          body: { as_of_date: "2026-06-02", channel_dispatch: "in_app_only" },
        }
      );
      assert.equal(evalMuted.status, 200);
      const mutedData = evalMuted.json["data"] as {
        alerts_generated_count: number;
        alerts: { category: string; severity: string }[];
        channel_results: Record<string, { status: string }>;
      };
      assert.equal(mutedData.alerts_generated_count, 1, "Only SECURITY_ALERT may generate when global_enabled=false");
      assert.equal(mutedData.alerts[0]?.category, "SECURITY_ALERT");
      assert.equal(mutedData.alerts[0]?.severity, "CRITICAL");
      assert.equal(mutedData.channel_results["in_app"]?.status, "DELIVERED");

      // Zero accounting postings / journal_entries side-effects
      const glRes = await db.adminExec.query<{ je_cnt: number; post_cnt: number }>(
        `SELECT
           (SELECT count(*)::int FROM public.journal_entries WHERE accounting_entity_id = $1) AS je_cnt,
           (SELECT count(*)::int FROM public.postings WHERE accounting_entity_id = $1) AS post_cnt`,
        [w.aeA]
      );
      assert.equal(glRes.rows[0]?.je_cnt, 0);
      assert.equal(glRes.rows[0]?.post_cnt, 0);

      // --- F. Principal Notification Feed & Cross-User RLS Isolation (SQL + HTTP) ---
      const ownerANotifs = await httpJson(
        app,
        "GET",
        `/api/v1/me/notifications?accounting_entity_id=${w.aeA}&status=unread`,
        w.tokens.ownerA
      );
      assert.equal(ownerANotifs.status, 200);
      const aList = ownerANotifs.json["data"] as { id: string }[];
      assert.ok(aList.length >= 3);
      const targetNotifId = aList[0]!.id;

      // Operator A / Owner B cannot see or inject notifications for Owner A via SQL under mizan_app
      await assert.rejects(
        () =>
          withPrincipalAppTransaction(db.runner, w.pOwnerB, async (tx) => {
            await tx.query(
              `INSERT INTO public.notifications (
                 id, principal_id, accounting_entity_id, category, severity, title, body, dedupe_key, status
               ) VALUES ($1, $2, $3, 'SECURITY_ALERT', 'CRITICAL', 'Spoofed', 'Injected', 'spoof-key-1', 'unread')`,
              [randomUUID(), w.pOwnerA, w.aeA]
            );
          }),
        /42501|row-level security/i
      );

      const bReadANotifsSql = await withPrincipalAppTransaction(db.runner, w.pOwnerB, async (tx) => {
        return tx.query(`SELECT id FROM public.notifications WHERE id = $1`, [targetNotifId]);
      });
      assert.equal(bReadANotifsSql.rows.length, 0);

      // HTTP cross-principal read/dismiss rejection
      const bMarkARead = await httpJson(
        app,
        "POST",
        `/api/v1/me/notifications/${targetNotifId}/read`,
        w.tokens.ownerB
      );
      assert.equal(bMarkARead.status, 404);

      const bDismissA = await httpJson(
        app,
        "POST",
        `/api/v1/me/notifications/${targetNotifId}/dismiss`,
        w.tokens.ownerB
      );
      assert.equal(bDismissA.status, 404);

      // Owner A marks one read & dismisses another cleanly
      const aMarkRead = await httpJson(
        app,
        "POST",
        `/api/v1/me/notifications/${targetNotifId}/read`,
        w.tokens.ownerA
      );
      assert.equal(aMarkRead.status, 200);
      assert.equal((aMarkRead.json["data"] as { status: string }).status, "read");
    } finally {
      await db.close();
    }
  });
});
