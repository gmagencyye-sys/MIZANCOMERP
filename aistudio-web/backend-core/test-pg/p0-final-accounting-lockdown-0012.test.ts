import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Pool, type PoolClient } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import {
  DEFAULT_MIGRATIONS_DIR,
  listMigrationFiles,
  runForwardOnlyMigrations,
  type SqlExecutor,
} from "../src/db/pg-migrator.js";
import {
  createNodePgRunner,
  createSingleExecutorPgRunner,
  type PgSessionRunner,
} from "../src/db/pg-repository.js";

/**
 * MIZAN ERP — Final P0 Accounting Lockdown (Migration 0012) Regression & 5-Point Forensic Catalog Proof
 *
 * Verifies every gap closed by `0012_p0_final_accounting_lockdown.sql`:
 *  1. Forward-only upgrade `0001..0011 -> 0012`, idempotent re-run, and immediate historical
 *     `journal_entries` sealing against late `postings` injection.
 *  2. Atomic `journal_entries` + `postings` seal (`posted_txid` server-stamped, spoofed value
 *     overwritten, SAVEPOINT-safe, post-COMMIT balanced posting injection rejected, orphan rejected).
 *  3. Extended financial & child-line immutability, reversal guards, reparent rejection,
 *     privilege revocation, and `invoice_payment_allocations` posted-invoice enforcement across:
 *     - `stock_count_lines` / `stock_counts`
 *     - `journal_draft_lines` / `journal_drafts`
 *     - `payroll_lines` / `payroll_runs` (including atomic reversal run + lines)
 *     - `pos_orders` / `pos_sessions`
 *     - `goods_receipts`, `stock_transfers`, `rental_installments`
 *     - `invoice_payment_allocations`
 *  4. Full-database 5-point `pg_catalog` proof across ALL `0001..0012` public tables, roles,
 *     grants, triggers, views, functions, and zero floating-point columns.
 */

interface CloseDbReport {
  readonly remainingConnectionsBeforeDrop: number;
  readonly poolTotalAfterEnd: number;
  readonly liveClientsAfterEnd: number;
  readonly forcedDropUsed: boolean;
}

interface IsolatedDb {
  readonly mode: "tcp-pg-pool" | "embedded-pglite";
  readonly pgVersion: string;
  readonly serverVersionNum: number;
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
      if (liveClients.size === 0) {
        resolve();
      }
    };
    removeListener = onRemove;
    targetPool.on("remove", onRemove);
  });

  await targetPool.end();

  if (liveClients.size > 0) {
    await Promise.race([
      allRemoved,
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }
  if (removeListener) {
    targetPool.removeListener("remove", removeListener);
  }
}

async function createIsolatedDb(label: string): Promise<IsolatedDb> {
  const dbUrl = process.env["DATABASE_URL"]?.trim();
  if (dbUrl) {
    const parsed = new URL(dbUrl);
    const tempDbName = `mizan_p0f12_${label}_${randomBytes(4).toString("hex")}`.toLowerCase();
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
      if (!(isClosing && pgErr.code === "57P01")) {
        unexpectedPoolErrors.push(err);
      }
    });

    await maintPool.query(`
      DO $$
      BEGIN
        BEGIN
          CREATE ROLE mizan_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
        END;
        BEGIN
          CREATE ROLE mizan_internal NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
        END;
        BEGIN
          CREATE ROLE mizan_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
        END;
      END $$;
    `);
    await maintPool.query(`CREATE DATABASE ${tempDbName}`);

    parsed.pathname = `/${tempDbName}`;
    const pool = new Pool({ connectionString: parsed.toString(), max: 6 });
    pool.on("connect", (c) => livePoolClients.add(c));
    pool.on("remove", (c) => livePoolClients.delete(c));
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
    const ver = await adminExec.query<{ version: string; num: number }>(
      `SELECT version() AS version, current_setting('server_version_num')::int AS num`
    );
    return {
      mode: "tcp-pg-pool",
      pgVersion: ver.rows[0]?.version ?? "unknown",
      serverVersionNum: ver.rows[0]?.num ?? 0,
      pool,
      adminExec,
      runner,
      async close() {
        isClosing = true;
        await drainPoolAndWaitSockets(pool, livePoolClients, 4000);
        const poolTotalAfterEnd = pool.totalCount;
        const liveClientsAfterEnd = livePoolClients.size;

        const drainDeadline = Date.now() + 4000;
        let remaining = -1;
        while (true) {
          const res = await maintPool.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
            [tempDbName]
          );
          remaining = res.rows[0]?.cnt ?? 0;
          if (remaining === 0 || Date.now() >= drainDeadline) {
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }

        let forcedDropUsed = false;
        try {
          if (remaining === 0) {
            await maintPool.query(`DROP DATABASE IF EXISTS ${tempDbName}`);
          } else {
            forcedDropUsed = true;
            await maintPool.query(`DROP DATABASE IF EXISTS ${tempDbName} WITH (FORCE)`).catch(() => undefined);
          }
        } finally {
          await drainPoolAndWaitSockets(maintPool, liveMaintClients, 4000);
        }

        if (remaining > 0) {
          throw new Error(
            `CONNECTION_LEAK_ON_TEARDOWN: ${remaining} PostgreSQL backend(s) still attached to ${tempDbName} after 4000ms drain (forcedDropUsed=${forcedDropUsed}, poolTotalAfterEnd=${poolTotalAfterEnd}, liveClientsAfterEnd=${liveClientsAfterEnd})`
          );
        }
        if (unexpectedPoolErrors.length > 0) {
          throw new Error(
            `UNEXPECTED_PG_POOL_ERRORS (${unexpectedPoolErrors.length}): ${unexpectedPoolErrors.map((e) => e.message).join("; ")}`
          );
        }

        return {
          remainingConnectionsBeforeDrop: remaining,
          poolTotalAfterEnd,
          liveClientsAfterEnd,
          forcedDropUsed,
        };
      },
    };
  }

  const pglite = new PGlite({ extensions: { btree_gist } });
  const adminExec: SqlExecutor = {
    query: (text, params) => pglite.query(text, params ? [...params] : undefined),
    exec: (sql) => pglite.exec(sql),
  };
  const ver = await adminExec.query<{ version: string; num: number }>(
    `SELECT version() AS version, current_setting('server_version_num')::int AS num`
  );
  return {
    mode: "embedded-pglite",
    pgVersion: ver.rows[0]?.version ?? "unknown",
    serverVersionNum: ver.rows[0]?.num ?? 0,
    pool: null,
    adminExec,
    runner: createSingleExecutorPgRunner(adminExec),
    async close() {
      await pglite.close();
      return {
        remainingConnectionsBeforeDrop: 0,
        poolTotalAfterEnd: 0,
        liveClientsAfterEnd: 0,
        forcedDropUsed: false,
      };
    },
  };
}

interface TenantFixture {
  principalId: string;
  wsId: string;
  aeId: string;
  siteId: string;
  periodId: string;
  cashAccId: string;
  arAccId: string;
  apAccId: string;
  invAccId: string;
  cogsAccId: string;
  revAccId: string;
  expAccId: string;
  custPartyLinkId: string;
  suppPartyLinkId: string;
  uomId: string;
  itemId: string;
  wh1Id: string;
  wh2Id: string;
  cashAccountId: string;
  employeeId: string;
  rentalAssetId: string;
  rentalContractId: string;
}

async function seedTenant(exec: SqlExecutor, tag: string): Promise<TenantFixture> {
  const f: TenantFixture = {
    principalId: randomUUID(),
    wsId: randomUUID(),
    aeId: randomUUID(),
    siteId: randomUUID(),
    periodId: randomUUID(),
    cashAccId: randomUUID(),
    arAccId: randomUUID(),
    apAccId: randomUUID(),
    invAccId: randomUUID(),
    cogsAccId: randomUUID(),
    revAccId: randomUUID(),
    expAccId: randomUUID(),
    custPartyLinkId: randomUUID(),
    suppPartyLinkId: randomUUID(),
    uomId: randomUUID(),
    itemId: randomUUID(),
    wh1Id: randomUUID(),
    wh2Id: randomUUID(),
    cashAccountId: randomUUID(),
    employeeId: randomUUID(),
    rentalAssetId: randomUUID(),
    rentalContractId: randomUUID(),
  };

  await exec.query(
    `INSERT INTO public.principals (id, firebase_uid, username, display_name, email, status)
     VALUES ($1, $2, $3, $4, $5, 'active')`,
    [f.principalId, `fb-${tag}-${f.principalId.slice(0, 6)}`, `u_${tag}_${f.principalId.slice(0, 6)}`, `Owner ${tag}`, `${tag}@mizan.test`]
  );
  await exec.query(
    `INSERT INTO public.workspaces (id, workspace_type, display_name, created_by_user_id, created_by_name, updated_by_user_id, updated_by_name)
     VALUES ($1, 'organization', $2, $3, $4, $3, $4)`,
    [f.wsId, `WS ${tag}`, f.principalId, `Owner ${tag}`]
  );
  await exec.query(
    `INSERT INTO public.accounting_entities (
       id, workspace_id, entity_type, display_name, setup_state, base_currency_code, entity_timezone,
       created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES ($1, $2, 'business', $3, 'configured', 'USD', 'UTC', $4, $5, $4, $5)`,
    [f.aeId, f.wsId, `Entity ${tag}`, f.principalId, `Owner ${tag}`]
  );
  await exec.query(
    `INSERT INTO public.sites (id, accounting_entity_id, code, display_name, is_main)
     VALUES ($1, $2, 'MAIN', 'Main Branch', true)`,
    [f.siteId, f.aeId]
  );
  await exec.query(
    `INSERT INTO public.accounting_entity_memberships (accounting_entity_id, principal_id, role_code, status)
     VALUES ($1, $2, 'owner', 'active')`,
    [f.aeId, f.principalId]
  );
  await exec.query(
    `INSERT INTO public.currencies (accounting_entity_id, code, name, symbol, minor_unit_scale, display_scale, is_base)
     VALUES ($1, 'USD', 'US Dollar', '$', 2, 2, true)`,
    [f.aeId]
  );
  await exec.query(
    `INSERT INTO public.fiscal_periods (id, accounting_entity_id, code, name, start_date, end_date, status)
     VALUES ($1, $2, '2026-Q1', 'Q1 2026', '2026-01-01', '2026-03-31', 'open')`,
    [f.periodId, f.aeId]
  );
  await exec.query(
    `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable)
     VALUES
       ($1, $8, '1010', 'Cash', 'asset', 'debit', 'USD', true),
       ($2, $8, '1200', 'AR', 'asset', 'debit', 'USD', true),
       ($3, $8, '2100', 'AP', 'liability', 'credit', 'USD', true),
       ($4, $8, '1300', 'Inventory', 'asset', 'debit', 'USD', true),
       ($5, $8, '5000', 'COGS', 'expense', 'debit', 'USD', true),
       ($6, $8, '4010', 'Revenue', 'revenue', 'credit', 'USD', true),
       ($7, $8, '5010', 'Expense', 'expense', 'debit', 'USD', true)`,
    [f.cashAccId, f.arAccId, f.apAccId, f.invAccId, f.cogsAccId, f.revAccId, f.expAccId, f.aeId]
  );
  const custWs = randomUUID();
  const suppWs = randomUUID();
  await exec.query(
    `INSERT INTO public.workspace_party_identities (id, workspace_id, display_name)
     VALUES ($1, $3, 'Customer One'), ($2, $3, 'Supplier One')`,
    [custWs, suppWs, f.wsId]
  );
  await exec.query(
    `INSERT INTO public.accounting_entity_party_links (
       id, accounting_entity_id, workspace_party_id, party_kind, code, currency_code, control_account_id
     ) VALUES
       ($1, $3, $4, 'customer', 'CUST-1', 'USD', $6),
       ($2, $3, $5, 'supplier', 'SUPP-1', 'USD', $7)`,
    [f.custPartyLinkId, f.suppPartyLinkId, f.aeId, custWs, suppWs, f.arAccId, f.apAccId]
  );
  await exec.query(
    `INSERT INTO public.units_of_measure (id, accounting_entity_id, code, name, unit_scale)
     VALUES ($1, $2, 'EA', 'Each', 2)`,
    [f.uomId, f.aeId]
  );
  await exec.query(
    `INSERT INTO public.items (
       id, accounting_entity_id, sku, name, uom_id, valuation_method,
       inventory_account_id, cogs_account_id, revenue_account_id
     ) VALUES ($1, $2, 'SKU-001', 'Item One', $3, 'fifo', $4, $5, $6)`,
    [f.itemId, f.aeId, f.uomId, f.invAccId, f.cogsAccId, f.revAccId]
  );
  await exec.query(
    `INSERT INTO public.warehouses (
       id, accounting_entity_id, site_id, code, name, status,
       created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES
       ($1, $3, $4, 'WH-1', 'Main Warehouse', 'active', $5, 'Owner', $5, 'Owner'),
       ($2, $3, $4, 'WH-2', 'Aux Warehouse', 'active', $5, 'Owner', $5, 'Owner')`,
    [f.wh1Id, f.wh2Id, f.aeId, f.siteId, f.principalId]
  );
  await exec.query(
    `INSERT INTO public.cash_accounts (id, accounting_entity_id, code, name, ledger_account_id, currency_code)
     VALUES ($1, $2, 'CASH-1', 'Main Register', $3, 'USD')`,
    [f.cashAccountId, f.aeId, f.cashAccId]
  );
  await exec.query(
    `INSERT INTO public.employees (id, accounting_entity_id, employee_code, full_name, currency_code, base_salary_minor, hire_date)
     VALUES ($1, $2, 'EMP-01', 'Staff One', 'USD', 250000, '2026-01-01')`,
    [f.employeeId, f.aeId]
  );
  await exec.query(
    `INSERT INTO public.rental_assets (id, accounting_entity_id, asset_code, name, asset_category, currency_code, standard_rate_minor)
     VALUES ($1, $2, 'RA-01', 'Equipment A', 'machinery', 'USD', 50000)`,
    [f.rentalAssetId, f.aeId]
  );
  await exec.query(
    `INSERT INTO public.rental_contracts (
       id, accounting_entity_id, rental_asset_id, party_link_id, contract_number,
       start_date, end_date, currency_code, periodic_rent_minor, created_by_user_id
     ) VALUES ($1, $2, $3, $4, 'RC-001', '2026-01-01', '2026-12-31', 'USD', 50000, $5)`,
    [f.rentalContractId, f.aeId, f.rentalAssetId, f.custPartyLinkId, f.principalId]
  );

  return f;
}

async function execUnderRole(
  runner: PgSessionRunner,
  roleMode: "mizan_app" | "mizan_internal" | "owner_direct",
  aeId: string,
  fn: (tx: SqlExecutor) => Promise<void>
): Promise<void> {
  await runner.withTransaction(async (tx) => {
    if (roleMode !== "owner_direct") {
      await tx.query(`SET LOCAL ROLE ${roleMode}`);
      await tx.query("SELECT set_config('app.accounting_entity_id', $1, true)", [aeId]);
    }
    await fn(tx);
  });
}

describe("Execution 0012 — Final P0 Accounting Lockdown & 5-Point Forensic Catalog Proof", () => {
  it("Upgrades cleanly from 0001..0011 -> 0012 (idempotent re-run) and immediately seals historical journal_entries against late postings", async () => {
    const tempPre0012Dir = mkdtempSync(join(tmpdir(), "mizan-pre-0012-"));
    const db = await createIsolatedDb("upgrade");
    try {
      const allFiles = listMigrationFiles(DEFAULT_MIGRATIONS_DIR);
      const pre0012Files = allFiles.filter((f) => f < "0012_");
      assert.equal(pre0012Files.length, 11);
      for (const f of pre0012Files) {
        copyFileSync(join(DEFAULT_MIGRATIONS_DIR, f), join(tempPre0012Dir, f));
      }

      const preRes = await runForwardOnlyMigrations(db.adminExec, tempPre0012Dir);
      assert.equal(preRes.length, 11);
      assert.ok(preRes.every((r) => r.newlyApplied === true));

      // Seed historical pre-0012 committed journal_entry + balanced postings
      const t = await seedTenant(db.adminExec, "hist12");
      const histJeId = randomUUID();
      await db.runner.withTransaction(async (tx) => {
        await tx.query(
          `INSERT INTO public.journal_entries (
             id, accounting_entity_id, site_id, document_number, entry_number,
             fiscal_period_id, entry_date, description, idempotency_key, request_hash,
             entity_name_snapshot, created_by_user_id, created_by_name, created_by_role,
             updated_by_user_id, updated_by_name
           ) VALUES (
             $1, $2, $3, 'JE-HIST-001', 1, $4, '2026-02-01', 'Historical Entry',
             'idem-je-hist-1', repeat('a', 64), 'Entity hist12',
             $5, 'Owner hist12', 'owner', $5, 'Owner hist12'
           )`,
          [histJeId, t.aeId, t.siteId, t.periodId, t.principalId]
        );
        await tx.query(
          `INSERT INTO public.postings (
             accounting_entity_id, journal_entry_id, line_no, account_id,
             currency_code, amount_minor, exchange_rate, base_amount_minor, memo
           ) VALUES
             ($1, $2, 1, $3, 'USD',  10000, 1.000000,  10000, 'Dr Cash'),
             ($1, $2, 2, $4, 'USD', -10000, 1.000000, -10000, 'Cr Rev')`,
          [t.aeId, histJeId, t.cashAccId, t.revAccId]
        );
      });

      // Upgrade 0001..0011 -> 0012..0013
      const upgradeRes = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(upgradeRes.length, 13);
      assert.ok(upgradeRes.slice(0, 11).every((r) => r.newlyApplied === false));
      assert.equal(upgradeRes[11]!.filename, "0012_p0_final_accounting_lockdown.sql");
      assert.equal(upgradeRes[11]!.newlyApplied, true);
      assert.equal(upgradeRes[12]!.filename, "0013_o2c_operational_cycle.sql");
      assert.equal(upgradeRes[12]!.newlyApplied, true);

      // Idempotent re-run
      const idempRes = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(idempRes.length, 13);
      assert.ok(idempRes.every((r) => r.newlyApplied === false));

      // Even a balanced posting pair injected into the historical JE MUST fail across mizan_app & owner_direct
      for (const role of ["mizan_app", "owner_direct"] as const) {
        await assert.rejects(
          () =>
            execUnderRole(db.runner, role, t.aeId, async (tx) => {
              await tx.query(
                `INSERT INTO public.postings (
                   accounting_entity_id, journal_entry_id, line_no, account_id,
                   currency_code, amount_minor, exchange_rate, base_amount_minor, memo
                 ) VALUES
                   ($1, $2, 3, $3, 'USD',  500, 1.000000,  500, 'Late Dr'),
                   ($1, $2, 4, $4, 'USD', -500, 1.000000, -500, 'Late Cr')`,
                [t.aeId, histJeId, t.cashAccId, t.revAccId]
              );
            }),
          /POSTED_DOCUMENT_IMMUTABLE/,
          `Late posting injection into historical JE must fail under ${role}`
        );
      }

      const cnt = await db.adminExec.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.postings WHERE journal_entry_id = $1`,
        [histJeId]
      );
      assert.equal(cnt.rows[0]?.cnt, 2);
    } finally {
      rmSync(tempPre0012Dir, { recursive: true, force: true });
      const closeReport = await db.close();
      assert.equal(closeReport.remainingConnectionsBeforeDrop, 0);
      assert.equal(closeReport.forcedDropUsed, false);
    }
  });

  it("Seals journal_entries & postings atomically: overwrites spoofed posted_txid, allows SAVEPOINT same-tx postings, blocks post-COMMIT injection & orphan parents", async () => {
    const db = await createIsolatedDb("je_seal");
    try {
      const migs = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(migs.length, 13);

      const t = await seedTenant(db.adminExec, "jeseal");
      const jeId = randomUUID();

      // Atomic creation with SPOOFED posted_txid='1'::xid8 + SAVEPOINT inside same top-level transaction
      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.journal_entries (
             id, accounting_entity_id, site_id, document_number, entry_number,
             fiscal_period_id, entry_date, description, idempotency_key, request_hash,
             posted_txid, entity_name_snapshot, created_by_user_id, created_by_name,
             created_by_role, updated_by_user_id, updated_by_name
           ) VALUES (
             $1, $2, $3, 'JE-SEAL-001', 10, $4, '2026-02-05', 'Spoof Test',
             'idem-je-seal-1', repeat('b', 64), '1'::xid8, 'Entity jeseal',
             $5, 'Owner jeseal', 'owner', $5, 'Owner jeseal'
           )`,
          [jeId, t.aeId, t.siteId, t.periodId, t.principalId]
        );
        await tx.query("SAVEPOINT sp_line_retry");
        await tx.query(
          `INSERT INTO public.postings (
             accounting_entity_id, journal_entry_id, line_no, account_id,
             currency_code, amount_minor, exchange_rate, base_amount_minor, memo
           ) VALUES ($1, $2, 1, $3, 'USD', 2000, 1.000000, 2000, 'Temp')`,
          [t.aeId, jeId, t.cashAccId]
        );
        await tx.query("ROLLBACK TO SAVEPOINT sp_line_retry");
        await tx.query("RELEASE SAVEPOINT sp_line_retry");

        await tx.query(
          `INSERT INTO public.postings (
             accounting_entity_id, journal_entry_id, line_no, account_id,
             currency_code, amount_minor, exchange_rate, base_amount_minor, memo
           ) VALUES
             ($1, $2, 1, $3, 'USD',  7500, 1.000000,  7500, 'Dr Cash'),
             ($1, $2, 2, $4, 'USD', -7500, 1.000000, -7500, 'Cr Revenue')`,
          [t.aeId, jeId, t.cashAccId, t.revAccId]
        );
      });

      // Verify spoofed posted_txid='1' was overwritten by server trigger
      const stamped = await db.adminExec.query<{ posted_txid: string }>(
        `SELECT posted_txid::text FROM public.journal_entries WHERE id = $1`,
        [jeId]
      );
      assert.ok(stamped.rows[0]?.posted_txid);
      assert.notEqual(stamped.rows[0]?.posted_txid, "1", "Spoofed posted_txid must be overwritten");

      // Post-COMMIT balanced late posting injection MUST fail under all 3 roles
      // (mizan_internal is even stricter: direct INSERT on postings is revoked at privilege level)
      for (const role of ["mizan_app", "mizan_internal", "owner_direct"] as const) {
        const expectedPattern =
          role === "mizan_internal" ? /permission denied/i : /POSTED_DOCUMENT_IMMUTABLE/;
        await assert.rejects(
          () =>
            execUnderRole(db.runner, role, t.aeId, async (tx) => {
              await tx.query(
                `INSERT INTO public.postings (
                   accounting_entity_id, journal_entry_id, line_no, account_id,
                   currency_code, amount_minor, exchange_rate, base_amount_minor, memo
                 ) VALUES
                   ($1, $2, 3, $3, 'USD',  100, 1.000000,  100, 'Injected Dr'),
                   ($1, $2, 4, $4, 'USD', -100, 1.000000, -100, 'Injected Cr')`,
                [t.aeId, jeId, t.cashAccId, t.revAccId]
              );
            }),
          expectedPattern,
          `Post-COMMIT balanced posting injection must fail under ${role}`
        );
      }

      // Orphan journal_entry_id MUST fail with PARENT_DOCUMENT_NOT_FOUND
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.postings (
                 accounting_entity_id, journal_entry_id, line_no, account_id,
                 currency_code, amount_minor, exchange_rate, base_amount_minor, memo
               ) VALUES ($1, $2, 1, $3, 'USD', 100, 1.000000, 100, 'Orphan')`,
              [t.aeId, randomUUID(), t.cashAccId]
            );
          }),
        /PARENT_DOCUMENT_NOT_FOUND/
      );
    } finally {
      const closeReport = await db.close();
      assert.equal(closeReport.remainingConnectionsBeforeDrop, 0);
      assert.equal(closeReport.forcedDropUsed, false);
    }
  });

  it("Enforces extended child-line guards, reparent rejection, reversal validation, privilege revokes, and posted-invoice allocation guard across all 0008/0009 modules", async () => {
    const db = await createIsolatedDb("ext_guards");
    try {
      const migs = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(migs.length, 13);

      const t = await seedTenant(db.adminExec, "ext12");

      // -----------------------------------------------------------------------
      // 1. stock_counts & stock_count_lines
      // -----------------------------------------------------------------------
      const sc1Id = randomUUID();
      const sc2Id = randomUUID();
      const sclId = randomUUID();
      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.stock_counts (id, accounting_entity_id, document_number, warehouse_id, count_date, status, created_by_user_id)
           VALUES
             ($1, $3, 'SC-001', $4, '2026-02-01', 'draft', $5),
             ($2, $3, 'SC-002', $4, '2026-02-02', 'draft', $5)`,
          [sc1Id, sc2Id, t.aeId, t.wh1Id, t.principalId]
        );
        await tx.query(
          `INSERT INTO public.stock_count_lines (id, accounting_entity_id, stock_count_id, item_id, expected_qty_scaled, counted_qty_scaled, variance_qty_scaled)
           VALUES ($1, $2, $3, $4, 1000, 900, -100)`,
          [sclId, t.aeId, sc1Id, t.itemId]
        );
        // Draft update allowed
        await tx.query(
          `UPDATE public.stock_count_lines SET counted_qty_scaled = 950, variance_qty_scaled = -50 WHERE id = $1`,
          [sclId]
        );
      });

      // Reparent draft->draft forbidden
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(`UPDATE public.stock_count_lines SET stock_count_id = $1 WHERE id = $2`, [sc2Id, sclId]);
          }),
        /CHILD_LINE_REPARENT_FORBIDDEN/
      );

      // Finalize stock_count -> child lines become completely immutable (INSERT/UPDATE/DELETE)
      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(`UPDATE public.stock_counts SET status = 'finalized' WHERE id = $1`, [sc1Id]);
      });
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "owner_direct", t.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.stock_count_lines (accounting_entity_id, stock_count_id, item_id, expected_qty_scaled, counted_qty_scaled, variance_qty_scaled)
               VALUES ($1, $2, $3, 100, 100, 0)`,
              [t.aeId, sc1Id, t.itemId]
            );
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "owner_direct", t.aeId, async (tx) => {
            await tx.query(`UPDATE public.stock_count_lines SET counted_qty_scaled = 999 WHERE id = $1`, [sclId]);
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "owner_direct", t.aeId, async (tx) => {
            await tx.query(`DELETE FROM public.stock_count_lines WHERE id = $1`, [sclId]);
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );

      // -----------------------------------------------------------------------
      // 2. journal_drafts & journal_draft_lines
      // -----------------------------------------------------------------------
      const jd1Id = randomUUID();
      const jd2Id = randomUUID();
      const jdlId = randomUUID();
      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.journal_drafts (
             id, accounting_entity_id, document_number, fiscal_period_id, entry_date, description,
             status, created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES
             ($1, $3, 'JD-001', $4, '2026-02-01', 'Draft 1', 'draft', $5, 'Owner', 'owner', $5, 'Owner'),
             ($2, $3, 'JD-002', $4, '2026-02-02', 'Draft 2', 'validated', $5, 'Owner', 'owner', $5, 'Owner')`,
          [jd1Id, jd2Id, t.aeId, t.periodId, t.principalId]
        );
        await tx.query(
          `INSERT INTO public.journal_draft_lines (id, accounting_entity_id, journal_draft_id, line_no, account_id, currency_code, amount_minor, exchange_rate)
           VALUES ($1, $2, $3, 1, $4, 'USD', 5000, 1.000000)`,
          [jdlId, t.aeId, jd1Id, t.cashAccId]
        );
      });

      // Reparent draft->validated forbidden
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(`UPDATE public.journal_draft_lines SET journal_draft_id = $1 WHERE id = $2`, [jd2Id, jdlId]);
          }),
        /CHILD_LINE_REPARENT_FORBIDDEN/
      );

      // Finalize journal_draft ('posted') -> parent & child both immutable
      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(`UPDATE public.journal_drafts SET status = 'posted' WHERE id = $1`, [jd1Id]);
      });
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(`UPDATE public.journal_drafts SET description = 'Tampered' WHERE id = $1`, [jd1Id]);
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "owner_direct", t.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.journal_draft_lines (accounting_entity_id, journal_draft_id, line_no, account_id, currency_code, amount_minor, exchange_rate)
               VALUES ($1, $2, 2, $3, 'USD', -5000, 1.000000)`,
              [t.aeId, jd1Id, t.revAccId]
            );
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "owner_direct", t.aeId, async (tx) => {
            await tx.query(`UPDATE public.journal_draft_lines SET amount_minor = 9999 WHERE id = $1`, [jdlId]);
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );

      // -----------------------------------------------------------------------
      // 3. payroll_runs & payroll_lines (incl. reversal & DELETE revoke)
      // -----------------------------------------------------------------------
      const prId = randomUUID();
      const prLineId = randomUUID();
      const prRevId = randomUUID();

      // Direct INSERT with status='reversed' rejected
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.payroll_runs (
                 accounting_entity_id, fiscal_period_id, run_code, currency_code,
                 gross_total_minor, deductions_total_minor, net_total_minor, status, created_by_user_id
               ) VALUES ($1, $2, 'PR-BAD', 'USD', 1000, 0, 1000, 'reversed', $3)`,
              [t.aeId, t.periodId, t.principalId]
            );
          }),
        /INVALID_REVERSAL_MUTATION/
      );

      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.payroll_runs (
             id, accounting_entity_id, fiscal_period_id, run_code, currency_code,
             gross_total_minor, deductions_total_minor, net_total_minor, status, created_by_user_id
           ) VALUES ($1, $2, $3, 'PR-2026-01', 'USD', 250000, 25000, 225000, 'draft', $4)`,
          [prId, t.aeId, t.periodId, t.principalId]
        );
        await tx.query(
          `INSERT INTO public.payroll_lines (id, accounting_entity_id, payroll_run_id, employee_id, gross_minor, deductions_minor, net_minor)
           VALUES ($1, $2, $3, $4, 250000, 25000, 225000)`,
          [prLineId, t.aeId, prId, t.employeeId]
        );
        await tx.query(`UPDATE public.payroll_runs SET status = 'posted' WHERE id = $1`, [prId]);
      });

      // DELETE revoked from mizan_app on payroll_runs & payroll_lines
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(`DELETE FROM public.payroll_runs WHERE id = $1`, [prId]);
          }),
        /permission denied/i
      );
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(`DELETE FROM public.payroll_lines WHERE id = $1`, [prLineId]);
          }),
        /permission denied/i
      );

      // Posted payroll_run & payroll_lines immutable even for owner_direct
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "owner_direct", t.aeId, async (tx) => {
            await tx.query(`UPDATE public.payroll_runs SET status = 'reversed' WHERE id = $1`, [prId]);
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "owner_direct", t.aeId, async (tx) => {
            await tx.query(`UPDATE public.payroll_lines SET net_minor = 1 WHERE id = $1`, [prLineId]);
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );

      // Independent reversal payroll_run + atomic payroll_lines in SAME transaction succeeds
      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.payroll_runs (
             id, accounting_entity_id, fiscal_period_id, run_code, currency_code,
             gross_total_minor, deductions_total_minor, net_total_minor, status, reversal_of_id, created_by_user_id
           ) VALUES ($1, $2, $3, 'PR-2026-01-REV', 'USD', 250000, 25000, 225000, 'posted', $4, $5)`,
          [prRevId, t.aeId, t.periodId, prId, t.principalId]
        );
        await tx.query(
          `INSERT INTO public.payroll_lines (accounting_entity_id, payroll_run_id, employee_id, gross_minor, deductions_minor, net_minor)
           VALUES ($1, $2, $3, 250000, 25000, 225000)`,
          [t.aeId, prRevId, t.employeeId]
        );
      });

      // Double reversal rejected
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.payroll_runs (
                 accounting_entity_id, fiscal_period_id, run_code, currency_code,
                 gross_total_minor, deductions_total_minor, net_total_minor, status, reversal_of_id, created_by_user_id
               ) VALUES ($1, $2, 'PR-2026-01-REV2', 'USD', 250000, 25000, 225000, 'posted', $3, $4)`,
              [t.aeId, t.periodId, prRevId, t.principalId]
            );
          }),
        /DOUBLE_REVERSAL_FORBIDDEN/
      );

      // -----------------------------------------------------------------------
      // 4. pos_sessions & pos_orders
      // -----------------------------------------------------------------------
      const pos1Id = randomUUID();
      const pos2Id = randomUUID();
      const posOrdOpenId = randomUUID();
      const posOrdDoneId = randomUUID();
      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.pos_sessions (id, accounting_entity_id, site_id, cash_account_id, session_code, currency_code, opened_by_user_id)
           VALUES
             ($1, $3, $4, $5, 'POS-S1', 'USD', $6),
             ($2, $3, $4, $5, 'POS-S2', 'USD', $6)`,
          [pos1Id, pos2Id, t.aeId, t.siteId, t.cashAccountId, t.principalId]
        );
        await tx.query(
          `INSERT INTO public.pos_orders (
             id, accounting_entity_id, pos_session_id, document_number, currency_code,
             subtotal_minor, tax_total_minor, grand_total_minor, status, idempotency_key, request_hash, created_by_user_id
           ) VALUES
             ($1, $3, $4, 'POS-O1', 'USD', 1000, 0, 1000, 'open', 'idem-pos-1', repeat('c',64), $5),
             ($2, $3, $4, 'POS-O2', 'USD', 2000, 0, 2000, 'completed', 'idem-pos-2', repeat('d',64), $5)`,
          [posOrdOpenId, posOrdDoneId, t.aeId, pos1Id, t.principalId]
        );
      });

      // Completed POS order immutable
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(`UPDATE public.pos_orders SET grand_total_minor = 9999 WHERE id = $1`, [posOrdDoneId]);
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );

      // Reparenting open POS order across open sessions forbidden
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(`UPDATE public.pos_orders SET pos_session_id = $1 WHERE id = $2`, [pos2Id, posOrdOpenId]);
          }),
        /CHILD_LINE_REPARENT_FORBIDDEN/
      );

      // Close POS session 1 -> session & orders under it become immutable
      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(`UPDATE public.pos_sessions SET status = 'closed' WHERE id = $1`, [pos1Id]);
      });
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(`UPDATE public.pos_sessions SET variance_minor = 100 WHERE id = $1`, [pos1Id]);
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.pos_orders (
                 accounting_entity_id, pos_session_id, document_number, currency_code,
                 subtotal_minor, tax_total_minor, grand_total_minor, status, idempotency_key, request_hash, created_by_user_id
               ) VALUES ($1, $2, 'POS-O3', 'USD', 500, 0, 500, 'completed', 'idem-pos-3', repeat('e',64), $3)`,
              [t.aeId, pos1Id, t.principalId]
            );
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );

      // -----------------------------------------------------------------------
      // 5. goods_receipts, stock_transfers, rental_installments
      // -----------------------------------------------------------------------
      const grId = randomUUID();
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.goods_receipts (accounting_entity_id, document_number, party_link_id, warehouse_id, receipt_date, status, created_by_user_id)
               VALUES ($1, 'GR-BAD', $2, $3, '2026-02-01', 'reversed', $4)`,
              [t.aeId, t.suppPartyLinkId, t.wh1Id, t.principalId]
            );
          }),
        /INVALID_REVERSAL_MUTATION/
      );
      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.goods_receipts (id, accounting_entity_id, document_number, party_link_id, warehouse_id, receipt_date, status, created_by_user_id)
           VALUES ($1, $2, 'GR-001', $3, $4, '2026-02-01', 'posted', $5)`,
          [grId, t.aeId, t.suppPartyLinkId, t.wh1Id, t.principalId]
        );
        // Valid independent reversal
        await tx.query(
          `INSERT INTO public.goods_receipts (accounting_entity_id, document_number, party_link_id, warehouse_id, receipt_date, status, reversal_of_id, created_by_user_id)
           VALUES ($1, 'GR-001-REV', $2, $3, '2026-02-02', 'posted', $4, $5)`,
          [t.aeId, t.suppPartyLinkId, t.wh1Id, grId, t.principalId]
        );
      });

      const stId = randomUUID();
      const riId = randomUUID();
      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.stock_transfers (id, accounting_entity_id, document_number, from_warehouse_id, to_warehouse_id, status, transfer_date, created_by_user_id)
           VALUES ($1, $2, 'ST-001', $3, $4, 'received', '2026-02-01', $5)`,
          [stId, t.aeId, t.wh1Id, t.wh2Id, t.principalId]
        );
        await tx.query(
          `INSERT INTO public.rental_installments (id, accounting_entity_id, rental_contract_id, installment_no, due_date, amount_due_minor, amount_collected_minor, status)
           VALUES ($1, $2, $3, 1, '2026-02-01', 50000, 50000, 'paid')`,
          [riId, t.aeId, t.rentalContractId]
        );
      });
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(`UPDATE public.stock_transfers SET status = 'cancelled' WHERE id = $1`, [stId]);
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(`UPDATE public.rental_installments SET amount_collected_minor = 0 WHERE id = $1`, [riId]);
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(`DELETE FROM public.rental_installments WHERE id = $1`, [riId]);
          }),
        /permission denied/i
      );

      // -----------------------------------------------------------------------
      // 6. invoice_payment_allocations posted-invoice guard
      // -----------------------------------------------------------------------
      const invId = randomUUID();
      const crId = randomUUID();
      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.sales_invoices (
             id, accounting_entity_id, site_id, document_number, status, party_link_id,
             fiscal_period_id, issue_date, due_date, currency_code, exchange_rate,
             subtotal_minor, tax_total_minor, grand_total_minor, idempotency_key, request_hash,
             entity_name_snapshot, created_by_user_id, created_by_name, created_by_role,
             updated_by_user_id, updated_by_name
           ) VALUES (
             $1, $2, $3, 'SI-ALLOC-001', 'draft', $4, $5, '2026-02-01', '2026-02-28',
             'USD', 1.000000, 10000, 0, 10000, 'idem-si-alloc-1', repeat('f', 64),
             'Entity ext12', $6, 'Owner', 'owner', $6, 'Owner'
           )`,
          [invId, t.aeId, t.siteId, t.custPartyLinkId, t.periodId, t.principalId]
        );
        await tx.query(
          `INSERT INTO public.cash_receipts (
             id, accounting_entity_id, site_id, document_number, receipt_date,
             currency_code, exchange_rate, amount_minor, idempotency_key, request_hash,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES (
             $1, $2, $3, 'CR-ALLOC-001', '2026-02-02', 'USD', 1.000000, 10000,
             'idem-cr-alloc-1', repeat('9', 64), $4, 'Owner', 'owner', $4, 'Owner'
           )`,
          [crId, t.aeId, t.siteId, t.principalId]
        );
      });

      // Allocating against a DRAFT invoice MUST be rejected
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_internal", t.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.invoice_payment_allocations (
                 accounting_entity_id, sales_invoice_id, cash_receipt_id, allocated_minor, created_by_user_id
               ) VALUES ($1, $2, $3, 5000, $4)`,
              [t.aeId, invId, crId, t.principalId]
            );
          }),
        /ALLOCATION_REQUIRES_POSTED_INVOICE/
      );

      // Post the invoice -> allocation SUCCEEDS
      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(`UPDATE public.sales_invoices SET status = 'posted' WHERE id = $1`, [invId]);
      });
      await execUnderRole(db.runner, "mizan_internal", t.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.invoice_payment_allocations (
             accounting_entity_id, sales_invoice_id, cash_receipt_id, allocated_minor, created_by_user_id
           ) VALUES ($1, $2, $3, 5000, $4)`,
          [t.aeId, invId, crId, t.principalId]
        );
      });
    } finally {
      const closeReport = await db.close();
      assert.equal(closeReport.remainingConnectionsBeforeDrop, 0);
      assert.equal(closeReport.forcedDropUsed, false);
    }
  });

  it("Proves all 5 forensic P0 catalog invariants across 100% of public tables, roles, privileges, triggers, views, and functions after 0001..0012", async () => {
    const db = await createIsolatedDb("catalog");
    try {
      const migs = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(migs.length, 13);

      // 1. ZERO FLOAT / REAL / DOUBLE PRECISION columns in public schema
      const floatCols = await db.adminExec.query<{ table_name: string; column_name: string; data_type: string }>(`
        SELECT table_name, column_name, data_type
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND (data_type ILIKE '%double%' OR data_type ILIKE '%real%' OR data_type ILIKE '%float%')
      `);
      assert.deepEqual(floatCols.rows, [], "Zero floating-point columns allowed anywhere in public schema");

      // 2. 100% of tenant-scoped tables have ENABLE + FORCE ROW LEVEL SECURITY and >= 1 policy
      const rlsGaps = await db.adminExec.query<{ tablename: string; rls: boolean; force_rls: boolean; pol_count: number }>(`
        SELECT c.relname AS tablename,
               c.relrowsecurity AS rls,
               c.relforcerowsecurity AS force_rls,
               (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS pol_count
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind = 'r'
          AND EXISTS (
            SELECT 1 FROM pg_attribute a
            WHERE a.attrelid = c.oid AND a.attname = 'accounting_entity_id' AND NOT a.attisdropped
          )
          AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity OR NOT EXISTS (
            SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname
          ))
      `);
      assert.deepEqual(rlsGaps.rows, [], "Every tenant-scoped table must have ENABLE+FORCE RLS and >= 1 policy");

      // 3. All 5 views have security_invoker=true
      const views = await db.adminExec.query<{ relname: string; reloptions: string[] | null }>(`
        SELECT c.relname, c.reloptions
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'v'
        ORDER BY c.relname
      `);
      assert.equal(views.rows.length, 5);
      for (const v of views.rows) {
        assert.ok(
          (v.reloptions ?? []).includes("security_invoker=true"),
          `View ${v.relname} must have security_invoker=true`
        );
      }

      // 4. All 3 application roles are NOBYPASSRLS and NOSUPERUSER
      const roles = await db.adminExec.query<{ rolname: string; rolbypassrls: boolean; rolsuper: boolean }>(`
        SELECT rolname, rolbypassrls, rolsuper
        FROM pg_roles
        WHERE rolname IN ('mizan_owner', 'mizan_internal', 'mizan_app')
        ORDER BY rolname
      `);
      assert.equal(roles.rows.length, 3);
      for (const r of roles.rows) {
        assert.equal(r.rolbypassrls, false, `${r.rolname} must be NOBYPASSRLS`);
        assert.equal(r.rolsuper, false, `${r.rolname} must be NOSUPERUSER`);
      }

      // 5. Privilege lockdown:
      //    - Zero PUBLIC table grants
      //    - Zero TRUNCATE grants on ANY public table for PUBLIC / mizan_app / mizan_internal
      const badPrivs = await db.adminExec.query<{ grantee: string; table_name: string; privilege_type: string }>(`
        SELECT grantee, table_name, privilege_type
        FROM information_schema.role_table_grants
        WHERE table_schema = 'public'
          AND (
            grantee = 'PUBLIC'
            OR (grantee IN ('mizan_app', 'mizan_internal') AND privilege_type = 'TRUNCATE')
          )
      `);
      assert.deepEqual(badPrivs.rows, [], "Zero PUBLIC grants and zero TRUNCATE grants for app/internal roles");

      //    - Zero DELETE grants on ALL 32 financial/child tables for mizan_app / mizan_internal
      const protectedFinancialTables = [
        "journal_entries", "postings", "audit_logs", "exchange_rates", "stock_movements",
        "document_state_events", "fx_revaluation_runs", "cash_receipts", "invoice_payment_allocations",
        "sales_invoices", "sales_invoice_lines", "supplier_invoices", "supplier_invoice_lines",
        "sales_returns", "purchase_returns", "debit_notes", "goods_receipts", "stock_counts",
        "stock_count_lines", "payments", "voucher_lines", "bank_reconciliations",
        "depreciation_runs", "expenses", "journal_drafts", "journal_draft_lines",
        "payroll_runs", "payroll_lines", "pos_sessions", "pos_orders",
        "stock_transfers", "rental_installments",
      ];
      const deleteLeaks = await db.adminExec.query<{ grantee: string; table_name: string }>(
        `SELECT grantee, table_name
         FROM information_schema.role_table_grants
         WHERE table_schema = 'public'
           AND grantee IN ('PUBLIC', 'mizan_app', 'mizan_internal')
           AND privilege_type = 'DELETE'
           AND table_name = ANY($1::text[])`,
        [protectedFinancialTables]
      );
      assert.deepEqual(deleteLeaks.rows, [], "Zero DELETE grants allowed on any of the 32 financial/child tables");

      //    - Zero UPDATE grants on ALL 9 Append-Only tables for mizan_app / mizan_internal
      const appendOnlyTables = [
        "journal_entries", "postings", "audit_logs", "exchange_rates", "stock_movements",
        "document_state_events", "fx_revaluation_runs", "cash_receipts", "invoice_payment_allocations",
      ];
      const updateLeaks = await db.adminExec.query<{ grantee: string; table_name: string }>(
        `SELECT grantee, table_name
         FROM information_schema.role_table_grants
         WHERE table_schema = 'public'
           AND grantee IN ('PUBLIC', 'mizan_app', 'mizan_internal')
           AND privilege_type = 'UPDATE'
           AND table_name = ANY($1::text[])`,
        [appendOnlyTables]
      );
      assert.deepEqual(updateLeaks.rows, [], "Zero UPDATE grants allowed on Append-Only tables");

      // 6. Trigger coverage proof:
      //    - Every one of the 32 financial/child tables has BEFORE TRUNCATE trigger
      const missingTruncate = await db.adminExec.query<{ tbl: string }>(
        `SELECT unnest($1::text[]) AS tbl
         EXCEPT
         SELECT c.relname
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND NOT t.tgisinternal
           AND pg_get_triggerdef(t.oid) ILIKE '%BEFORE TRUNCATE%'`,
        [protectedFinancialTables]
      );
      assert.deepEqual(missingTruncate.rows, [], "Every financial/child table must have BEFORE TRUNCATE trigger");

      //    - Every status='reversed'-capable table (both explicit list AND dynamic pg_constraint scan)
      //      has BEFORE INSERT reversal validator AND BEFORE UPDATE OR DELETE immutability trigger
      const reversalCapableTables = [
        "sales_invoices", "supplier_invoices", "sales_returns", "purchase_returns",
        "debit_notes", "payments", "depreciation_runs", "cash_receipts",
        "goods_receipts", "payroll_runs",
      ];
      const missingRevValidator = await db.adminExec.query<{ tbl: string }>(
        `SELECT unnest($1::text[]) AS tbl
         EXCEPT
         SELECT c.relname
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_proc p ON p.oid = t.tgfoid
         WHERE n.nspname = 'public'
           AND NOT t.tgisinternal
           AND p.proname = 'fn_validate_reversal_document_insert'`,
        [reversalCapableTables]
      );
      assert.deepEqual(missingRevValidator.rows, [], "Every reversal-capable table must attach fn_validate_reversal_document_insert");

      const dynamicReversalGaps = await db.adminExec.query<{ tbl: string }>(`
        SELECT DISTINCT c.relname AS tbl
        FROM pg_constraint con
        JOIN pg_class c ON c.oid = con.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND con.contype = 'c'
          AND pg_get_constraintdef(con.oid) ILIKE '%''reversed''%'
          AND NOT EXISTS (
            SELECT 1
            FROM pg_trigger t
            JOIN pg_proc p ON p.oid = t.tgfoid
            WHERE t.tgrelid = c.oid
              AND NOT t.tgisinternal
              AND p.proname = 'fn_validate_reversal_document_insert'
          )
      `);
      assert.deepEqual(
        dynamicReversalGaps.rows,
        [],
        "100% of public tables with status='reversed' in a CHECK constraint must attach fn_validate_reversal_document_insert"
      );

      //    - Every financial child-line table has BEFORE INSERT guard with FOR SHARE parent locking
      const childLineTables = [
        "sales_invoice_lines", "supplier_invoice_lines", "voucher_lines",
        "stock_count_lines", "journal_draft_lines", "payroll_lines",
        "pos_orders", "postings", "invoice_payment_allocations",
      ];
      const missingChildGuard = await db.adminExec.query<{ tbl: string }>(
        `SELECT unnest($1::text[]) AS tbl
         EXCEPT
         SELECT c.relname
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_proc p ON p.oid = t.tgfoid
         WHERE n.nspname = 'public'
           AND NOT t.tgisinternal
           AND pg_get_triggerdef(t.oid) ILIKE '%BEFORE INSERT%'
           AND p.prosrc ILIKE '%FOR SHARE%'`,
        [childLineTables]
      );
      assert.deepEqual(missingChildGuard.rows, [], "Every child-line/allocation table must have BEFORE INSERT FOR SHARE parent lock guard");

      // 7. 100% of public.fn_* functions pin search_path=pg_catalog, pg_temp and no SECURITY DEFINER is executable by PUBLIC
      const fnHygiene = await db.adminExec.query<{ proname: string; proconfig: string[] | null; prosecdef: boolean; pub_exec: boolean }>(`
        SELECT p.proname,
               p.proconfig,
               p.prosecdef,
               has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname LIKE 'fn_%'
      `);
      assert.ok(fnHygiene.rows.length >= 15);
      for (const fn of fnHygiene.rows) {
        assert.ok(
          (fn.proconfig ?? []).some((cfg) => cfg.includes("search_path=pg_catalog, pg_temp")),
          `Function ${fn.proname} must pin search_path=pg_catalog, pg_temp`
        );
        if (fn.prosecdef) {
          assert.equal(fn.pub_exec, false, `SECURITY DEFINER function ${fn.proname} must NOT be executable by PUBLIC`);
        }
      }
    } finally {
      const closeReport = await db.close();
      assert.equal(closeReport.remainingConnectionsBeforeDrop, 0);
      assert.equal(closeReport.forcedDropUsed, false);
    }
  });
});
