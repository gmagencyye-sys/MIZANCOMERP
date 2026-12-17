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
  withTenantAppTransaction,
  type PgSessionRunner,
} from "../src/db/pg-repository.js";

/**
 * MIZAN ERP — Execution 0011: P0-A Child-Line Integrity Guard Regression & Concurrency Suite
 *
 * Covers:
 *  1. Forward-Only Upgrade Path (`0001..0010 -> 0011`) + Idempotent Re-Run + historical
 *     `cash_receipts` (`created_xid8 IS NULL`) immediately sealed against late `voucher_lines`.
 *  2. Full `INSERT / UPDATE / DELETE` protection across `sales_invoice_lines`,
 *     `supplier_invoice_lines`, and `voucher_lines` under `mizan_app`, `mizan_internal`,
 *     and `owner_direct` with final DB state verification after every rejection.
 *  3. Atomic `cash_receipts` + `voucher_lines` lifecycle via server-stamped `created_xid8`:
 *     initial lines allowed ONLY inside the creating transaction (including SAVEPOINTs),
 *     spoofed `created_xid8` overwritten, late inserts after COMMIT rejected, UPDATE/DELETE forbidden.
 *  4. Reparenting & parent-swap bypass rejection (Draft->Posted, Posted->Draft, Draft->Draft,
 *     payment->cash_receipt, cash_receipt->payment) + orphan parent rejection.
 *  5. Cross-tenant `ENABLE + FORCE RLS` isolation under `mizan_app` and `mizan_internal`
 *     and preservation of independent reversal documents (`reversal_of_id`) + atomic reversal lines.
 *  6. Environment-aware concurrency verification:
 *     - When `DATABASE_URL` is set (GitHub Actions PostgreSQL 16 & 17): executes real
 *       2-connection lock-synchronized race tests using two independent `pg.PoolClient`
 *       sessions (`pg_backend_pid()` verified distinct) and `pg_stat_activity` lock-wait proof.
 *     - When `DATABASE_URL` is absent (local `PGlite` single-executor): verifies catalog trigger
 *       definitions (`BEFORE INSERT OR UPDATE OR DELETE`), `FOR SHARE` lock clauses, and
 *       sequential rollback/post behavior without running parallel transactions on `PGlite`.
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
    const tempDbName = `mizan_p0a11_${label}_${randomBytes(4).toString("hex")}`.toLowerCase();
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
  revAccId: string;
  expAccId: string;
  custPartyLinkId: string;
  suppPartyLinkId: string;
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
    revAccId: randomUUID(),
    expAccId: randomUUID(),
    custPartyLinkId: randomUUID(),
    suppPartyLinkId: randomUUID(),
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
       ($1, $6, '1010', 'Cash', 'asset', 'debit', 'USD', true),
       ($2, $6, '1200', 'AR', 'asset', 'debit', 'USD', true),
       ($3, $6, '2100', 'AP', 'liability', 'credit', 'USD', true),
       ($4, $6, '4010', 'Revenue', 'revenue', 'credit', 'USD', true),
       ($5, $6, '5010', 'Expense', 'expense', 'debit', 'USD', true)`,
    [f.cashAccId, f.arAccId, f.apAccId, f.revAccId, f.expAccId, f.aeId]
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

async function waitUntilPidBlockedOnLock(
  pool: Pool,
  blockedPid: number,
  timeoutMs = 5000
): Promise<{ waitEventType: string | null; waitEvent: string | null }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await pool.query<{ wait_event_type: string | null; wait_event: string | null; state: string | null }>(
      `SELECT wait_event_type, wait_event, state FROM pg_stat_activity WHERE pid = $1`,
      [blockedPid]
    );
    const row = res.rows[0];
    if (row && row.wait_event_type === "Lock") {
      return { waitEventType: row.wait_event_type, waitEvent: row.wait_event };
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for pid=${blockedPid} to enter wait_event_type='Lock'`);
}

describe("Execution 0011 — P0-A Child-Line Integrity Guard (sales_invoice_lines, supplier_invoice_lines, voucher_lines)", () => {
  it("Upgrades cleanly from 0001..0010 -> 0011 (idempotent re-run) and immediately seals pre-0011 historical cash_receipts", async () => {
    const tempPre0011Dir = mkdtempSync(join(tmpdir(), "mizan-pre-0011-"));
    const db = await createIsolatedDb("upgrade");
    try {
      const allFiles = listMigrationFiles(DEFAULT_MIGRATIONS_DIR);
      const pre0011Files = allFiles.filter((f) => f < "0011_");
      assert.equal(pre0011Files.length, 10);
      for (const f of pre0011Files) {
        copyFileSync(join(DEFAULT_MIGRATIONS_DIR, f), join(tempPre0011Dir, f));
      }

      const preRes = await runForwardOnlyMigrations(db.adminExec, tempPre0011Dir);
      assert.equal(preRes.length, 10);
      assert.ok(preRes.every((r) => r.newlyApplied === true));

      // Seed historical pre-0011 committed cash_receipt BEFORE applying 0011
      const t = await seedTenant(db.adminExec, "leg11");
      const legacyCrId = randomUUID();
      await db.adminExec.query(
        `INSERT INTO public.cash_receipts (
           id, accounting_entity_id, site_id, document_number, receipt_date,
           currency_code, exchange_rate, amount_minor, idempotency_key, request_hash,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,$3,'CR-PRE-0011','2026-02-01','USD',1.000000,5000,'idem-pre11-cr',repeat('1',64),
                   $4,'Owner leg11','owner',$4,'Owner leg11')`,
        [legacyCrId, t.aeId, t.siteId, t.principalId]
      );

      // Upgrade 0001..0010 -> 0011..0020
      const upgradeRes = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(upgradeRes.length, 20);
      assert.ok(upgradeRes.slice(0, 10).every((r) => r.newlyApplied === false));
      assert.equal(upgradeRes[10]!.filename, "0011_p0_child_line_integrity_guard.sql");
      assert.equal(upgradeRes[10]!.newlyApplied, true);
      assert.equal(upgradeRes[11]!.filename, "0012_p0_final_accounting_lockdown.sql");
      assert.equal(upgradeRes[11]!.newlyApplied, true);
      assert.equal(upgradeRes[12]!.filename, "0013_o2c_operational_cycle.sql");
      assert.equal(upgradeRes[12]!.newlyApplied, true);

      // Idempotent re-run
      const idempRes = await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(idempRes.length, 20);
      assert.ok(idempRes.every((r) => r.newlyApplied === false));

      // Historical cash_receipt MUST have created_xid8 IS NULL and MUST reject late voucher_lines
      const crMeta = await db.adminExec.query<{ created_xid8: string | null }>(
        `SELECT created_xid8::text FROM public.cash_receipts WHERE id = $1`,
        [legacyCrId]
      );
      assert.equal(crMeta.rows[0]!.created_xid8, null);

      for (const roleMode of ["mizan_app", "mizan_internal", "owner_direct"] as const) {
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, t.aeId, async (tx) => {
              await tx.query(
                `INSERT INTO public.voucher_lines (
                   accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
                 ) VALUES ($1, 'cash_receipt', $2, 1, $3, 5000, 'Late injection into pre-0011 receipt')`,
                [t.aeId, legacyCrId, t.cashAccId]
              );
            }),
          /POSTED_DOCUMENT_IMMUTABLE/,
          `${roleMode} must NOT insert late voucher_line into pre-0011 historical cash_receipt`
        );
      }

      // Verify final DB state: 0 lines attached to historical cash_receipt
      const cnt = await db.adminExec.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.voucher_lines WHERE voucher_type = 'cash_receipt' AND voucher_id = $1`,
        [legacyCrId]
      );
      assert.equal(cnt.rows[0]!.cnt, "0");
    } finally {
      rmSync(tempPre0011Dir, { recursive: true, force: true });
      await db.close();
    }
  });

  it("Allows draft lines, blocks INSERT/UPDATE/DELETE on posted sales_invoices, supplier_invoices & payments, and verifies final DB state", async () => {
    const db = await createIsolatedDb("lifecycle");
    try {
      await runForwardOnlyMigrations(db.adminExec);
      const t = await seedTenant(db.adminExec, "life");

      const sinvId = randomUUID();
      const sinvLine1 = randomUUID();
      const sinvLineTemp = randomUUID();
      const pinvId = randomUUID();
      const pinvLine1 = randomUUID();
      const pinvLineTemp = randomUUID();
      const payId = randomUUID();
      const payLine1 = randomUUID();
      const payLineTemp = randomUUID();

      // 1. Create DRAFT parents + INSERT & UPDATE draft lines under mizan_app
      await withTenantAppTransaction(db.runner, t.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.sales_invoices (
             id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
             issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
             idempotency_key, request_hash, entity_name_snapshot,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'SINV-D1','draft',$4,$5,'2026-02-05','2026-03-05','USD',1.000000,1000,0,1000,
                     'idem-sinv-d1',repeat('a',64),'Entity life',$6,'Owner life','owner',$6,'Owner life')`,
          [sinvId, t.aeId, t.siteId, t.custPartyLinkId, t.periodId, t.principalId]
        );
        await tx.query(
          `INSERT INTO public.sales_invoice_lines (
             id, accounting_entity_id, sales_invoice_id, line_no, description,
             quantity_scaled, unit_scale, unit_price_minor, line_gross_minor
           ) VALUES
             ($1, $3, $4, 1, 'Draft SINV Line 1', 100, 2, 1000, 1000),
             ($2, $3, $4, 2, 'Temp SINV Line 2', 100, 2, 500, 500)`,
          [sinvLine1, sinvLineTemp, t.aeId, sinvId]
        );
        await tx.query(
          `UPDATE public.sales_invoice_lines SET description = 'Edited Draft SINV Line 1' WHERE id = $1`,
          [sinvLine1]
        );

        await tx.query(
          `INSERT INTO public.supplier_invoices (
             id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
             issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
             idempotency_key, request_hash, entity_name_snapshot,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'PINV-D1','draft',$4,$5,'2026-02-05','2026-03-05','USD',1.000000,2000,0,2000,
                     'idem-pinv-d1',repeat('b',64),'Entity life',$6,'Owner life','owner',$6,'Owner life')`,
          [pinvId, t.aeId, t.siteId, t.suppPartyLinkId, t.periodId, t.principalId]
        );
        await tx.query(
          `INSERT INTO public.supplier_invoice_lines (
             id, accounting_entity_id, supplier_invoice_id, line_no, description,
             quantity_scaled, unit_scale, unit_cost_minor, line_gross_minor
           ) VALUES
             ($1, $3, $4, 1, 'Draft PINV Line 1', 100, 2, 2000, 2000),
             ($2, $3, $4, 2, 'Temp PINV Line 2', 100, 2, 500, 500)`,
          [pinvLine1, pinvLineTemp, t.aeId, pinvId]
        );
        await tx.query(
          `UPDATE public.supplier_invoice_lines SET description = 'Edited Draft PINV Line 1' WHERE id = $1`,
          [pinvLine1]
        );

        await tx.query(
          `INSERT INTO public.payments (
             id, accounting_entity_id, site_id, document_number, party_link_id, payment_date,
             currency_code, exchange_rate, amount_minor, status, idempotency_key, request_hash,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'PAY-D1',$4,'2026-02-05','USD',1.000000,3000,'draft',
                     'idem-pay-d1',repeat('c',64),$5,'Owner life','owner',$5,'Owner life')`,
          [payId, t.aeId, t.siteId, t.suppPartyLinkId, t.principalId]
        );
        await tx.query(
          `INSERT INTO public.voucher_lines (
             id, accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
           ) VALUES
             ($1, $3, 'payment', $4, 1, $5, 3000, 'Draft PAY Line 1'),
             ($2, $3, 'payment', $4, 2, $5, 500, 'Temp PAY Line 2')`,
          [payLine1, payLineTemp, t.aeId, payId, t.apAccId]
        );
        await tx.query(
          `UPDATE public.voucher_lines SET memo = 'Edited Draft PAY Line 1' WHERE id = $1`,
          [payLine1]
        );
      });

      // DELETE of draft child lines succeeds under owner_direct (while mizan_app/mizan_internal retain REVOKE DELETE)
      await db.adminExec.query(`DELETE FROM public.sales_invoice_lines WHERE id = $1`, [sinvLineTemp]);
      await db.adminExec.query(`DELETE FROM public.supplier_invoice_lines WHERE id = $1`, [pinvLineTemp]);
      await db.adminExec.query(`DELETE FROM public.voucher_lines WHERE id = $1`, [payLineTemp]);

      // 2. Post all 3 parent documents
      await withTenantAppTransaction(db.runner, t.aeId, async (tx) => {
        await tx.query(`UPDATE public.sales_invoices SET status = 'posted' WHERE id = $1`, [sinvId]);
        await tx.query(`UPDATE public.supplier_invoices SET status = 'posted' WHERE id = $1`, [pinvId]);
        await tx.query(`UPDATE public.payments SET status = 'posted' WHERE id = $1`, [payId]);
      });

      // 3. Reject INSERT, UPDATE, and DELETE on ALL 3 child tables across mizan_app, mizan_internal, owner_direct
      for (const roleMode of ["mizan_app", "mizan_internal", "owner_direct"] as const) {
        // sales_invoice_lines (mizan_internal has zero grant on 0004 sales_invoice_lines -> denied by least-privilege; mizan_app & owner hit trigger)
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, t.aeId, async (tx) => {
              await tx.query(
                `INSERT INTO public.sales_invoice_lines (
                   accounting_entity_id, sales_invoice_id, line_no, description,
                   quantity_scaled, unit_scale, unit_price_minor, line_gross_minor
                 ) VALUES ($1, $2, 99, 'Late SINV Line', 100, 2, 999, 999)`,
                [t.aeId, sinvId]
              );
            }),
          roleMode === "mizan_internal" ? /POSTED_DOCUMENT_IMMUTABLE|permission denied/i : /POSTED_DOCUMENT_IMMUTABLE/,
          `${roleMode} must NOT INSERT sales_invoice_lines on posted sales_invoice`
        );
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, t.aeId, async (tx) => {
              await tx.query(`UPDATE public.sales_invoice_lines SET line_gross_minor = 9999 WHERE id = $1`, [sinvLine1]);
            }),
          roleMode === "mizan_internal" ? /POSTED_DOCUMENT_IMMUTABLE|permission denied/i : /POSTED_DOCUMENT_IMMUTABLE/
        );
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, t.aeId, async (tx) => {
              await tx.query(`DELETE FROM public.sales_invoice_lines WHERE id = $1`, [sinvLine1]);
            }),
          /POSTED_DOCUMENT_IMMUTABLE|permission denied/i
        );

        // supplier_invoice_lines
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, t.aeId, async (tx) => {
              await tx.query(
                `INSERT INTO public.supplier_invoice_lines (
                   accounting_entity_id, supplier_invoice_id, line_no, description,
                   quantity_scaled, unit_scale, unit_cost_minor, line_gross_minor
                 ) VALUES ($1, $2, 99, 'Late PINV Line', 100, 2, 999, 999)`,
                [t.aeId, pinvId]
              );
            }),
          /POSTED_DOCUMENT_IMMUTABLE/,
          `${roleMode} must NOT INSERT supplier_invoice_lines on posted supplier_invoice`
        );
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, t.aeId, async (tx) => {
              await tx.query(`UPDATE public.supplier_invoice_lines SET line_gross_minor = 9999 WHERE id = $1`, [pinvLine1]);
            }),
          /POSTED_DOCUMENT_IMMUTABLE/
        );
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, t.aeId, async (tx) => {
              await tx.query(`DELETE FROM public.supplier_invoice_lines WHERE id = $1`, [pinvLine1]);
            }),
          /POSTED_DOCUMENT_IMMUTABLE|permission denied/i
        );

        // voucher_lines (payment)
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, t.aeId, async (tx) => {
              await tx.query(
                `INSERT INTO public.voucher_lines (
                   accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
                 ) VALUES ($1, 'payment', $2, 99, $3, 999, 'Late PAY Line')`,
                [t.aeId, payId, t.apAccId]
              );
            }),
          /POSTED_DOCUMENT_IMMUTABLE/,
          `${roleMode} must NOT INSERT voucher_lines on posted payment`
        );
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, t.aeId, async (tx) => {
              await tx.query(`UPDATE public.voucher_lines SET amount_minor = 9999 WHERE id = $1`, [payLine1]);
            }),
          /POSTED_DOCUMENT_IMMUTABLE/
        );
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, t.aeId, async (tx) => {
              await tx.query(`DELETE FROM public.voucher_lines WHERE id = $1`, [payLine1]);
            }),
          /POSTED_DOCUMENT_IMMUTABLE|permission denied/i
        );
      }

      // 4. Verify FINAL DB state (exact row counts and intact original values)
      const sinvLines = await db.adminExec.query<{ description: string; line_gross_minor: string }>(
        `SELECT description, line_gross_minor::text FROM public.sales_invoice_lines WHERE sales_invoice_id = $1`,
        [sinvId]
      );
      assert.equal(sinvLines.rows.length, 1);
      assert.equal(sinvLines.rows[0]!.description, "Edited Draft SINV Line 1");
      assert.equal(sinvLines.rows[0]!.line_gross_minor, "1000");

      const pinvLines = await db.adminExec.query<{ description: string; line_gross_minor: string }>(
        `SELECT description, line_gross_minor::text FROM public.supplier_invoice_lines WHERE supplier_invoice_id = $1`,
        [pinvId]
      );
      assert.equal(pinvLines.rows.length, 1);
      assert.equal(pinvLines.rows[0]!.description, "Edited Draft PINV Line 1");
      assert.equal(pinvLines.rows[0]!.line_gross_minor, "2000");

      const payLines = await db.adminExec.query<{ memo: string; amount_minor: string }>(
        `SELECT memo, amount_minor::text FROM public.voucher_lines WHERE voucher_type = 'payment' AND voucher_id = $1`,
        [payId]
      );
      assert.equal(payLines.rows.length, 1);
      assert.equal(payLines.rows[0]!.memo, "Edited Draft PAY Line 1");
      assert.equal(payLines.rows[0]!.amount_minor, "3000");
    } finally {
      await db.close();
    }
  });

  it("Protects cash_receipts + voucher_lines via server-stamped created_xid8: atomic creation (incl. SAVEPOINT) allowed, spoof overwritten, late INSERT/UPDATE/DELETE blocked", async () => {
    const db = await createIsolatedDb("cashrec");
    try {
      await runForwardOnlyMigrations(db.adminExec);
      const t = await seedTenant(db.adminExec, "cr");

      const crId = randomUUID();
      const crLine1 = randomUUID();
      const crLine2 = randomUUID();

      // 1. Atomic posting transaction under mizan_app: INSERT cash_receipts (even with spoofed created_xid8) + voucher_lines + SAVEPOINT
      await execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.cash_receipts (
             id, accounting_entity_id, site_id, document_number, receipt_date,
             currency_code, exchange_rate, amount_minor, created_xid8, idempotency_key, request_hash,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'CR-ATOMIC-1','2026-02-06','USD',1.000000,5000,'999999999'::xid8,
                     'idem-cr-atomic-1',repeat('d',64),$4,'Owner cr','owner',$4,'Owner cr')`,
          [crId, t.aeId, t.siteId, t.principalId]
        );

        // Verify trigger unconditionally overwrote the spoofed created_xid8 with pg_current_xact_id()
        const stamped = await tx.query<{ stamped: string; current: string }>(
          `SELECT created_xid8::text AS stamped, pg_current_xact_id()::text AS current FROM public.cash_receipts WHERE id = $1`,
          [crId]
        );
        assert.equal(stamped.rows[0]!.stamped, stamped.rows[0]!.current);
        assert.notEqual(stamped.rows[0]!.stamped, "999999999");

        // Initial line 1 in same TX -> ALLOWED
        await tx.query(
          `INSERT INTO public.voucher_lines (
             id, accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
           ) VALUES ($1, $2, 'cash_receipt', $3, 1, $4, 3000, 'Atomic CR Line 1')`,
          [crLine1, t.aeId, crId, t.cashAccId]
        );

        // Initial line 2 inside a SAVEPOINT -> pg_current_xact_id() returns top-level xid8 -> ALLOWED!
        await tx.query("SAVEPOINT sp_cr_line2");
        await tx.query(
          `INSERT INTO public.voucher_lines (
             id, accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
           ) VALUES ($1, $2, 'cash_receipt', $3, 2, $4, 2000, 'Atomic CR Line 2 via Savepoint')`,
          [crLine2, t.aeId, crId, t.cashAccId]
        );
        await tx.query("RELEASE SAVEPOINT sp_cr_line2");

        // UPDATE on cash_receipt voucher_line even inside creation TX -> FORBIDDEN (use SAVEPOINT so outer TX can commit)
        await tx.query("SAVEPOINT sp_try_upd");
        await assert.rejects(
          () => tx.query(`UPDATE public.voucher_lines SET amount_minor = 1 WHERE id = $1`, [crLine1]),
          /POSTED_DOCUMENT_IMMUTABLE/
        );
        await tx.query("ROLLBACK TO SAVEPOINT sp_try_upd");
      });

      // 2. After COMMIT: late INSERT, UPDATE, DELETE on committed cash_receipt MUST FAIL for ALL roles
      for (const roleMode of ["mizan_app", "mizan_internal", "owner_direct"] as const) {
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, t.aeId, async (tx) => {
              await tx.query(
                `INSERT INTO public.voucher_lines (
                   accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
                 ) VALUES ($1, 'cash_receipt', $2, 3, $3, 100, 'Late CR Line After Commit')`,
                [t.aeId, crId, t.cashAccId]
              );
            }),
          /POSTED_DOCUMENT_IMMUTABLE/,
          `${roleMode} must NOT insert late voucher_lines into committed cash_receipt`
        );
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, t.aeId, async (tx) => {
              await tx.query(`UPDATE public.voucher_lines SET memo = 'Tampered' WHERE id = $1`, [crLine1]);
            }),
          /POSTED_DOCUMENT_IMMUTABLE/
        );
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, t.aeId, async (tx) => {
              await tx.query(`DELETE FROM public.voucher_lines WHERE id = $1`, [crLine1]);
            }),
          /POSTED_DOCUMENT_IMMUTABLE|permission denied/i
        );
      }

      // 3. Orphan voucher_lines (non-existent parent cash_receipt or payment) MUST FAIL
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", t.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.voucher_lines (
                 accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
               ) VALUES ($1, 'cash_receipt', $2, 1, $3, 100, 'Orphan')`,
              [t.aeId, randomUUID(), t.cashAccId]
            );
          }),
        /PARENT_DOCUMENT_NOT_FOUND/
      );

      // 4. Verify final DB state: exactly 2 initial lines intact
      const lines = await db.adminExec.query<{ id: string; amount_minor: string; memo: string }>(
        `SELECT id, amount_minor::text, memo FROM public.voucher_lines WHERE voucher_type = 'cash_receipt' AND voucher_id = $1 ORDER BY line_no`,
        [crId]
      );
      assert.equal(lines.rows.length, 2);
      assert.equal(lines.rows[0]!.amount_minor, "3000");
      assert.equal(lines.rows[1]!.amount_minor, "2000");
    } finally {
      await db.close();
    }
  });

  it("Rejects all reparenting bypass attempts (Draft->Posted, Posted->Draft, Draft->Draft, Payment<->CashReceipt) and preserves DB state", async () => {
    const db = await createIsolatedDb("reparent");
    try {
      await runForwardOnlyMigrations(db.adminExec);
      const t = await seedTenant(db.adminExec, "rep");

      const sinvDraftA = randomUUID();
      const sinvDraftB = randomUUID();
      const sinvPosted = randomUUID();
      const sinvDraftLine = randomUUID();
      const sinvPostedLine = randomUUID();

      const pinvDraftA = randomUUID();
      const pinvPosted = randomUUID();
      const pinvDraftLine = randomUUID();
      const pinvPostedLine = randomUUID();

      const payDraftA = randomUUID();
      const payDraftB = randomUUID();
      const payPosted = randomUUID();
      const crCommitted = randomUUID();
      const payDraftLine = randomUUID();
      const payPostedLine = randomUUID();
      const crLine = randomUUID();

      // Seed draft + posted documents and lines
      await withTenantAppTransaction(db.runner, t.aeId, async (tx) => {
        for (const [id, num] of [
          [sinvDraftA, "SINV-RA"],
          [sinvDraftB, "SINV-RB"],
          [sinvPosted, "SINV-RP"],
        ] as const) {
          await tx.query(
            `INSERT INTO public.sales_invoices (
               id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
               issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
               idempotency_key, request_hash, entity_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
             ) VALUES ($1,$2,$3,$4,'draft',$5,$6,'2026-02-07','2026-03-07','USD',1.000000,1000,0,1000,
                       $7,repeat('e',64),'Entity rep',$8,'Owner rep','owner',$8,'Owner rep')`,
            [id, t.aeId, t.siteId, num, t.custPartyLinkId, t.periodId, `idem-${num}`, t.principalId]
          );
        }
        await tx.query(
          `INSERT INTO public.sales_invoice_lines (
             id, accounting_entity_id, sales_invoice_id, line_no, description,
             quantity_scaled, unit_scale, unit_price_minor, line_gross_minor
           ) VALUES
             ($1, $3, $4, 1, 'SINV Draft Line', 100, 2, 1000, 1000),
             ($2, $3, $5, 1, 'SINV Posted Line', 100, 2, 1000, 1000)`,
          [sinvDraftLine, sinvPostedLine, t.aeId, sinvDraftA, sinvPosted]
        );
        await tx.query(`UPDATE public.sales_invoices SET status = 'posted' WHERE id = $1`, [sinvPosted]);

        for (const [id, num] of [
          [pinvDraftA, "PINV-RA"],
          [pinvPosted, "PINV-RP"],
        ] as const) {
          await tx.query(
            `INSERT INTO public.supplier_invoices (
               id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
               issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
               idempotency_key, request_hash, entity_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
             ) VALUES ($1,$2,$3,$4,'draft',$5,$6,'2026-02-07','2026-03-07','USD',1.000000,1000,0,1000,
                       $7,repeat('f',64),'Entity rep',$8,'Owner rep','owner',$8,'Owner rep')`,
            [id, t.aeId, t.siteId, num, t.suppPartyLinkId, t.periodId, `idem-${num}`, t.principalId]
          );
        }
        await tx.query(
          `INSERT INTO public.supplier_invoice_lines (
             id, accounting_entity_id, supplier_invoice_id, line_no, description,
             quantity_scaled, unit_scale, unit_cost_minor, line_gross_minor
           ) VALUES
             ($1, $3, $4, 1, 'PINV Draft Line', 100, 2, 1000, 1000),
             ($2, $3, $5, 1, 'PINV Posted Line', 100, 2, 1000, 1000)`,
          [pinvDraftLine, pinvPostedLine, t.aeId, pinvDraftA, pinvPosted]
        );
        await tx.query(`UPDATE public.supplier_invoices SET status = 'posted' WHERE id = $1`, [pinvPosted]);

        for (const [id, num] of [
          [payDraftA, "PAY-RA"],
          [payDraftB, "PAY-RB"],
          [payPosted, "PAY-RP"],
        ] as const) {
          await tx.query(
            `INSERT INTO public.payments (
               id, accounting_entity_id, site_id, document_number, party_link_id, payment_date,
               currency_code, exchange_rate, amount_minor, status, idempotency_key, request_hash,
               created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
             ) VALUES ($1,$2,$3,$4,$5,'2026-02-07','USD',1.000000,1000,'draft',
                       $6,repeat('g',64),$7,'Owner rep','owner',$7,'Owner rep')`,
            [id, t.aeId, t.siteId, num, t.suppPartyLinkId, `idem-${num}`, t.principalId]
          );
        }
        await tx.query(
          `INSERT INTO public.cash_receipts (
             id, accounting_entity_id, site_id, document_number, receipt_date,
             currency_code, exchange_rate, amount_minor, idempotency_key, request_hash,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'CR-RP','2026-02-07','USD',1.000000,1000,'idem-cr-rp',repeat('h',64),
                     $4,'Owner rep','owner',$4,'Owner rep')`,
          [crCommitted, t.aeId, t.siteId, t.principalId]
        );
        await tx.query(
          `INSERT INTO public.voucher_lines (
             id, accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
           ) VALUES
             ($1, $4, 'payment', $5, 1, $8, 1000, 'PAY Draft Line'),
             ($2, $4, 'payment', $6, 1, $8, 1000, 'PAY Posted Line'),
             ($3, $4, 'cash_receipt', $7, 1, $9, 1000, 'CR Committed Line')`,
          [payDraftLine, payPostedLine, crLine, t.aeId, payDraftA, payPosted, crCommitted, t.apAccId, t.cashAccId]
        );
        await tx.query(`UPDATE public.payments SET status = 'posted' WHERE id = $1`, [payPosted]);
      });

      // Attack matrix:
      // 1. Draft -> Posted (sales_invoice_lines, supplier_invoice_lines, voucher_lines)
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, t.aeId, (tx) =>
            tx.query(`UPDATE public.sales_invoice_lines SET sales_invoice_id = $1, line_no = 5 WHERE id = $2`, [sinvPosted, sinvDraftLine])
          ),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, t.aeId, (tx) =>
            tx.query(`UPDATE public.supplier_invoice_lines SET supplier_invoice_id = $1, line_no = 5 WHERE id = $2`, [pinvPosted, pinvDraftLine])
          ),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, t.aeId, (tx) =>
            tx.query(`UPDATE public.voucher_lines SET voucher_id = $1, line_no = 5 WHERE id = $2`, [payPosted, payDraftLine])
          ),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, t.aeId, (tx) =>
            tx.query(`UPDATE public.voucher_lines SET voucher_type = 'cash_receipt', voucher_id = $1, line_no = 5 WHERE id = $2`, [crCommitted, payDraftLine])
          ),
        /POSTED_DOCUMENT_IMMUTABLE/
      );

      // 2. Posted -> Draft bypass attempt (moving a posted line out into a draft parent!)
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, t.aeId, (tx) =>
            tx.query(`UPDATE public.sales_invoice_lines SET sales_invoice_id = $1, line_no = 6 WHERE id = $2`, [sinvDraftA, sinvPostedLine])
          ),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, t.aeId, (tx) =>
            tx.query(`UPDATE public.supplier_invoice_lines SET supplier_invoice_id = $1, line_no = 6 WHERE id = $2`, [pinvDraftA, pinvPostedLine])
          ),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, t.aeId, (tx) =>
            tx.query(`UPDATE public.voucher_lines SET voucher_id = $1, line_no = 6 WHERE id = $2`, [payDraftA, payPostedLine])
          ),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, t.aeId, (tx) =>
            tx.query(`UPDATE public.voucher_lines SET voucher_type = 'payment', voucher_id = $1, line_no = 6 WHERE id = $2`, [payDraftA, crLine])
          ),
        /POSTED_DOCUMENT_IMMUTABLE/
      );

      // 3. Draft A -> Draft B reparenting attempt also blocked
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, t.aeId, (tx) =>
            tx.query(`UPDATE public.sales_invoice_lines SET sales_invoice_id = $1, line_no = 7 WHERE id = $2`, [sinvDraftB, sinvDraftLine])
          ),
        /CHILD_LINE_REPARENT_FORBIDDEN/
      );
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, t.aeId, (tx) =>
            tx.query(`UPDATE public.voucher_lines SET voucher_id = $1, line_no = 7 WHERE id = $2`, [payDraftB, payDraftLine])
          ),
        /CHILD_LINE_REPARENT_FORBIDDEN/
      );

      // 4. Verify FINAL DB state: zero lines moved!
      const sCheck = await db.adminExec.query<{ id: string; sales_invoice_id: string }>(
        `SELECT id, sales_invoice_id FROM public.sales_invoice_lines WHERE id IN ($1, $2)`,
        [sinvDraftLine, sinvPostedLine]
      );
      const sMap = new Map(sCheck.rows.map((r) => [r.id, r.sales_invoice_id]));
      assert.equal(sMap.get(sinvDraftLine), sinvDraftA);
      assert.equal(sMap.get(sinvPostedLine), sinvPosted);

      const vCheck = await db.adminExec.query<{ id: string; voucher_type: string; voucher_id: string }>(
        `SELECT id, voucher_type, voucher_id FROM public.voucher_lines WHERE id IN ($1, $2, $3)`,
        [payDraftLine, payPostedLine, crLine]
      );
      const vMap = new Map(vCheck.rows.map((r) => [r.id, `${r.voucher_type}:${r.voucher_id}`]));
      assert.equal(vMap.get(payDraftLine), `payment:${payDraftA}`);
      assert.equal(vMap.get(payPostedLine), `payment:${payPosted}`);
      assert.equal(vMap.get(crLine), `cash_receipt:${crCommitted}`);
    } finally {
      await db.close();
    }
  });

  it("Enforces FORCE RLS across tenants under mizan_app & mizan_internal and preserves independent reversal document + atomic reversal lines", async () => {
    const db = await createIsolatedDb("rlsrev");
    try {
      await runForwardOnlyMigrations(db.adminExec);
      const tA = await seedTenant(db.adminExec, "ta");
      const tB = await seedTenant(db.adminExec, "tb");

      const origSinvA = randomUUID();
      const origSinvLineA = randomUUID();
      const origPinvA = randomUUID();
      const origCrA = randomUUID();
      const origPayA = randomUUID();
      const draftSinvB = randomUUID();
      const draftPinvB = randomUUID();
      const draftPayB = randomUUID();

      // Seed Tenant A posted sales invoice, supplier invoice, payment, and committed cash_receipt
      await execUnderRole(db.runner, "mizan_app", tA.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.sales_invoices (
             id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
             issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
             idempotency_key, request_hash, entity_name_snapshot,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'SINV-A1','draft',$4,$5,'2026-02-08','2026-03-08','USD',1.000000,4000,0,4000,
                     'idem-ta-sinv1',repeat('j',64),'Entity ta',$6,'Owner ta','owner',$6,'Owner ta')`,
          [origSinvA, tA.aeId, tA.siteId, tA.custPartyLinkId, tA.periodId, tA.principalId]
        );
        await tx.query(
          `INSERT INTO public.sales_invoice_lines (
             id, accounting_entity_id, sales_invoice_id, line_no, description,
             quantity_scaled, unit_scale, unit_price_minor, line_gross_minor
           ) VALUES ($1, $2, $3, 1, 'Tenant A Original Line', 100, 2, 4000, 4000)`,
          [origSinvLineA, tA.aeId, origSinvA]
        );
        await tx.query(`UPDATE public.sales_invoices SET status = 'posted' WHERE id = $1`, [origSinvA]);

        await tx.query(
          `INSERT INTO public.supplier_invoices (
             id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
             issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
             idempotency_key, request_hash, entity_name_snapshot,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'PINV-A1','draft',$4,$5,'2026-02-08','2026-03-08','USD',1.000000,2500,0,2500,
                     'idem-ta-pinv1',repeat('w',64),'Entity ta',$6,'Owner ta','owner',$6,'Owner ta')`,
          [origPinvA, tA.aeId, tA.siteId, tA.suppPartyLinkId, tA.periodId, tA.principalId]
        );
        await tx.query(
          `INSERT INTO public.supplier_invoice_lines (
             accounting_entity_id, supplier_invoice_id, line_no, description,
             quantity_scaled, unit_scale, unit_cost_minor, line_gross_minor
           ) VALUES ($1, $2, 1, 'Tenant A Supplier Line', 100, 2, 2500, 2500)`,
          [tA.aeId, origPinvA]
        );
        await tx.query(`UPDATE public.supplier_invoices SET status = 'posted' WHERE id = $1`, [origPinvA]);

        await tx.query(
          `INSERT INTO public.payments (
             id, accounting_entity_id, site_id, document_number, party_link_id, payment_date,
             currency_code, exchange_rate, amount_minor, status, idempotency_key, request_hash,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'PAY-A1',$4,'2026-02-08','USD',1.000000,1500,'draft',
                     'idem-ta-pay1',repeat('x',64),$5,'Owner ta','owner',$5,'Owner ta')`,
          [origPayA, tA.aeId, tA.siteId, tA.suppPartyLinkId, tA.principalId]
        );
        await tx.query(
          `INSERT INTO public.voucher_lines (
             accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
           ) VALUES ($1, 'payment', $2, 1, $3, 1500, 'Tenant A PAY Line')`,
          [tA.aeId, origPayA, tA.apAccId]
        );
        await tx.query(`UPDATE public.payments SET status = 'posted' WHERE id = $1`, [origPayA]);

        await tx.query(
          `INSERT INTO public.cash_receipts (
             id, accounting_entity_id, site_id, document_number, receipt_date,
             currency_code, exchange_rate, amount_minor, idempotency_key, request_hash,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'CR-A1','2026-02-08','USD',1.000000,4000,'idem-ta-cr1',repeat('k',64),
                     $4,'Owner ta','owner',$4,'Owner ta')`,
          [origCrA, tA.aeId, tA.siteId, tA.principalId]
        );
        await tx.query(
          `INSERT INTO public.voucher_lines (
             accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
           ) VALUES ($1, 'cash_receipt', $2, 1, $3, 4000, 'Tenant A CR Line')`,
          [tA.aeId, origCrA, tA.cashAccId]
        );
      });

      // Seed Tenant B draft documents
      await execUnderRole(db.runner, "mizan_app", tB.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.sales_invoices (
             id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
             issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
             idempotency_key, request_hash, entity_name_snapshot,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'SINV-B1','draft',$4,$5,'2026-02-08','2026-03-08','USD',1.000000,1000,0,1000,
                     'idem-tb-sinv1',repeat('m',64),'Entity tb',$6,'Owner tb','owner',$6,'Owner tb')`,
          [draftSinvB, tB.aeId, tB.siteId, tB.custPartyLinkId, tB.periodId, tB.principalId]
        );
        await tx.query(
          `INSERT INTO public.supplier_invoices (
             id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
             issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
             idempotency_key, request_hash, entity_name_snapshot,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'PINV-B1','draft',$4,$5,'2026-02-08','2026-03-08','USD',1.000000,1000,0,1000,
                     'idem-tb-pinv1',repeat('y',64),'Entity tb',$6,'Owner tb','owner',$6,'Owner tb')`,
          [draftPinvB, tB.aeId, tB.siteId, tB.suppPartyLinkId, tB.periodId, tB.principalId]
        );
        await tx.query(
          `INSERT INTO public.payments (
             id, accounting_entity_id, site_id, document_number, party_link_id, payment_date,
             currency_code, exchange_rate, amount_minor, status, idempotency_key, request_hash,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'PAY-B1',$4,'2026-02-08','USD',1.000000,1000,'draft',
                     'idem-tb-pay1',repeat('z',64),$5,'Owner tb','owner',$5,'Owner tb')`,
          [draftPayB, tB.aeId, tB.siteId, tB.suppPartyLinkId, tB.principalId]
        );
      });

      // 1. Cross-tenant attacks under BOTH mizan_app and mizan_internal MUST FAIL
      // Test mizan_app on sales_invoice_lines + BOTH roles on supplier_invoice_lines & voucher_lines
      await execUnderRole(db.runner, "mizan_app", tA.aeId, async (tx) => {
        const seen = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM public.sales_invoice_lines WHERE accounting_entity_id = $1`,
          [tB.aeId]
        );
        assert.equal(seen.rows[0]!.cnt, "0");
      });
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", tA.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.sales_invoice_lines (
                 accounting_entity_id, sales_invoice_id, line_no, description,
                 quantity_scaled, unit_scale, unit_price_minor, line_gross_minor
               ) VALUES ($1, $2, 1, 'Cross-tenant hijack', 100, 2, 1000, 1000)`,
              [tB.aeId, draftSinvB]
            );
          }),
        /row-level security/i
      );
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", tA.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.sales_invoice_lines (
                 accounting_entity_id, sales_invoice_id, line_no, description,
                 quantity_scaled, unit_scale, unit_price_minor, line_gross_minor
               ) VALUES ($1, $2, 1, 'Cross-tenant parent ref', 100, 2, 1000, 1000)`,
              [tA.aeId, draftSinvB]
            );
          }),
        /PARENT_DOCUMENT_NOT_FOUND/
      );

      for (const roleMode of ["mizan_app", "mizan_internal"] as const) {
        await execUnderRole(db.runner, roleMode, tA.aeId, async (tx) => {
          const seenSup = await tx.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM public.supplier_invoice_lines WHERE accounting_entity_id = $1`,
            [tB.aeId]
          );
          const seenVch = await tx.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM public.voucher_lines WHERE accounting_entity_id = $1`,
            [tB.aeId]
          );
          assert.equal(seenSup.rows[0]!.cnt, "0");
          assert.equal(seenVch.rows[0]!.cnt, "0");
        });

        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, tA.aeId, async (tx) => {
              await tx.query(
                `INSERT INTO public.supplier_invoice_lines (
                   accounting_entity_id, supplier_invoice_id, line_no, description,
                   quantity_scaled, unit_scale, unit_cost_minor, line_gross_minor
                 ) VALUES ($1, $2, 1, 'Cross-tenant hijack', 100, 2, 1000, 1000)`,
                [tB.aeId, draftPinvB]
              );
            }),
          /row-level security/i
        );
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, tA.aeId, async (tx) => {
              await tx.query(
                `INSERT INTO public.supplier_invoice_lines (
                   accounting_entity_id, supplier_invoice_id, line_no, description,
                   quantity_scaled, unit_scale, unit_cost_minor, line_gross_minor
                 ) VALUES ($1, $2, 1, 'Cross-tenant parent ref', 100, 2, 1000, 1000)`,
                [tA.aeId, draftPinvB]
              );
            }),
          /PARENT_DOCUMENT_NOT_FOUND/
        );
        await assert.rejects(
          () =>
            execUnderRole(db.runner, roleMode, tA.aeId, async (tx) => {
              await tx.query(
                `INSERT INTO public.voucher_lines (
                   accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
                 ) VALUES ($1, 'payment', $2, 1, $3, 1000, 'Cross-tenant parent ref')`,
                [tA.aeId, draftPayB, tA.apAccId]
              );
            }),
          /PARENT_DOCUMENT_NOT_FOUND/
        );
      }

      // 2. Independent reversal documents (`reversal_of_id`) + atomic reversal child lines SUCCEED, then seal upon COMMIT!
      const revSinvA = randomUUID();
      const revCrA = randomUUID();
      const revPinvA = randomUUID();
      const revPayA = randomUUID();

      await execUnderRole(db.runner, "mizan_app", tA.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.sales_invoices (
             id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
             issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
             reversal_of_id, idempotency_key, request_hash, entity_name_snapshot,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'SINV-A1-REV','posted',$4,$5,'2026-02-09','2026-03-09','USD',1.000000,4000,0,4000,
                     $6,'idem-ta-sinv1-rev',repeat('n',64),'Entity ta',$7,'Owner ta','owner',$7,'Owner ta')`,
          [revSinvA, tA.aeId, tA.siteId, tA.custPartyLinkId, tA.periodId, origSinvA, tA.principalId]
        );
        await tx.query(
          `INSERT INTO public.sales_invoice_lines (
             accounting_entity_id, sales_invoice_id, line_no, description,
             quantity_scaled, unit_scale, unit_price_minor, line_gross_minor
           ) VALUES ($1, $2, 1, 'Reversal Line Atomic', 100, 2, 4000, 4000)`,
          [tA.aeId, revSinvA]
        );

        await tx.query(
          `INSERT INTO public.cash_receipts (
             id, accounting_entity_id, site_id, document_number, receipt_date,
             currency_code, exchange_rate, amount_minor, reversal_of_id, idempotency_key, request_hash,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'CR-A1-REV','2026-02-09','USD',1.000000,4000,$4,'idem-ta-cr1-rev',repeat('p',64),
                     $5,'Owner ta','owner',$5,'Owner ta')`,
          [revCrA, tA.aeId, tA.siteId, origCrA, tA.principalId]
        );
        await tx.query(
          `INSERT INTO public.voucher_lines (
             accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
           ) VALUES ($1, 'cash_receipt', $2, 1, $3, 4000, 'Reversal CR Line Atomic')`,
          [tA.aeId, revCrA, tA.cashAccId]
        );
      });

      await execUnderRole(db.runner, "mizan_internal", tA.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.supplier_invoices (
             id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
             issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
             reversal_of_id, idempotency_key, request_hash, entity_name_snapshot,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'PINV-A1-REV','posted',$4,$5,'2026-02-09','2026-03-09','USD',1.000000,2500,0,2500,
                     $6,'idem-ta-pinv1-rev',repeat('v',64),'Entity ta',$7,'Owner ta','owner',$7,'Owner ta')`,
          [revPinvA, tA.aeId, tA.siteId, tA.suppPartyLinkId, tA.periodId, origPinvA, tA.principalId]
        );
        await tx.query(
          `INSERT INTO public.supplier_invoice_lines (
             accounting_entity_id, supplier_invoice_id, line_no, description,
             quantity_scaled, unit_scale, unit_cost_minor, line_gross_minor
           ) VALUES ($1, $2, 1, 'Reversal Supplier Line Atomic', 100, 2, 2500, 2500)`,
          [tA.aeId, revPinvA]
        );

        await tx.query(
          `INSERT INTO public.payments (
             id, accounting_entity_id, site_id, document_number, party_link_id, payment_date,
             currency_code, exchange_rate, amount_minor, status, reversal_of_id, idempotency_key, request_hash,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'PAY-A1-REV',$4,'2026-02-09','USD',1.000000,1500,'posted',
                     $5,'idem-ta-pay1-rev',repeat('0',64),$6,'Owner ta','owner',$6,'Owner ta')`,
          [revPayA, tA.aeId, tA.siteId, tA.suppPartyLinkId, origPayA, tA.principalId]
        );
        await tx.query(
          `INSERT INTO public.voucher_lines (
             accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
           ) VALUES ($1, 'payment', $2, 1, $3, 1500, 'Reversal PAY Line Atomic')`,
          [tA.aeId, revPayA, tA.apAccId]
        );
      });

      // Late line insertion into committed reversal documents MUST FAIL
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", tA.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.sales_invoice_lines (
                 accounting_entity_id, sales_invoice_id, line_no, description,
                 quantity_scaled, unit_scale, unit_price_minor, line_gross_minor
               ) VALUES ($1, $2, 2, 'Late Reversal Line', 100, 2, 100, 100)`,
              [tA.aeId, revSinvA]
            );
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_internal", tA.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.supplier_invoice_lines (
                 accounting_entity_id, supplier_invoice_id, line_no, description,
                 quantity_scaled, unit_scale, unit_cost_minor, line_gross_minor
               ) VALUES ($1, $2, 2, 'Late Reversal Supplier Line', 100, 2, 100, 100)`,
              [tA.aeId, revPinvA]
            );
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_internal", tA.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.voucher_lines (
                 accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
               ) VALUES ($1, 'payment', $2, 2, $3, 100, 'Late Reversal PAY Line')`,
              [tA.aeId, revPayA, tA.apAccId]
            );
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );
      await assert.rejects(
        () =>
          execUnderRole(db.runner, "mizan_app", tA.aeId, async (tx) => {
            await tx.query(
              `INSERT INTO public.voucher_lines (
                 accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
               ) VALUES ($1, 'cash_receipt', $2, 2, $3, 100, 'Late Reversal CR Line')`,
              [tA.aeId, revCrA, tA.cashAccId]
            );
          }),
        /POSTED_DOCUMENT_IMMUTABLE/
      );

      // Verify original documents & lines untouched and reversal documents have exactly 1 line each
      const origCheck = await db.adminExec.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.sales_invoice_lines WHERE sales_invoice_id = $1`,
        [origSinvA]
      );
      const revCheck = await db.adminExec.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.sales_invoice_lines WHERE sales_invoice_id = $1`,
        [revSinvA]
      );
      const revSupCheck = await db.adminExec.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.supplier_invoice_lines WHERE supplier_invoice_id = $1`,
        [revPinvA]
      );
      const revPayCheck = await db.adminExec.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.voucher_lines WHERE voucher_type = 'payment' AND voucher_id = $1`,
        [revPayA]
      );
      const revCrCheck = await db.adminExec.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.voucher_lines WHERE voucher_type = 'cash_receipt' AND voucher_id = $1`,
        [revCrA]
      );
      assert.equal(origCheck.rows[0]!.cnt, "1");
      assert.equal(revCheck.rows[0]!.cnt, "1");
      assert.equal(revSupCheck.rows[0]!.cnt, "1");
      assert.equal(revPayCheck.rows[0]!.cnt, "1");
      assert.equal(revCrCheck.rows[0]!.cnt, "1");
    } finally {
      await db.close();
    }
  });

  it("Verifies row-lock catalog wiring locally on PGlite AND executes real 2-connection lock-synchronized race tests on live PostgreSQL 16/17 (DATABASE_URL)", async () => {
    const db = await createIsolatedDb("concur");
    try {
      await runForwardOnlyMigrations(db.adminExec);
      const t = await seedTenant(db.adminExec, "conc");

      // 1. Catalog verification (runs in BOTH PGlite and live PostgreSQL 16/17):
      // Verify all 3 triggers fire on BEFORE INSERT OR UPDATE OR DELETE (row-level)
      const trigRes = await db.adminExec.query<{ tbl: string; tgname: string; def: string }>(
        `SELECT c.relname AS tbl, tr.tgname, pg_get_triggerdef(tr.oid) AS def
         FROM pg_trigger tr
         JOIN pg_class c ON c.oid = tr.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND tr.tgname IN (
             'trg_sales_invoice_lines_posted_immutable',
             'trg_supplier_invoice_lines_posted_immutable',
             'trg_voucher_lines_posted_immutable'
           )
           AND NOT tr.tgisinternal
         ORDER BY c.relname`
      );
      assert.equal(trigRes.rows.length, 3);
      for (const row of trigRes.rows) {
        assert.match(row.def, /BEFORE INSERT OR DELETE OR UPDATE|BEFORE INSERT OR UPDATE OR DELETE/i);
        assert.match(row.def, /FOR EACH ROW/i);
      }

      // Verify installed function explicitly uses FOR SHARE locks and deterministic lock ordering
      const fnRes = await db.adminExec.query<{ def: string }>(
        `SELECT pg_get_functiondef('public.fn_guard_posted_child_lines_immutable'::regproc) AS def`
      );
      const fnDef = fnRes.rows[0]!.def;
      assert.match(fnDef, /FOR SHARE/i);
      assert.match(fnDef, /LEAST\(/i);
      assert.match(fnDef, /GREATEST\(/i);
      assert.match(fnDef, /pg_current_xact_id\(\)/i);

      if (db.mode === "embedded-pglite") {
        // Local AI Studio container (no DATABASE_URL): DO NOT run parallel transactions on PGlite.
        // Verify sequential rollback-then-insert + post-then-reject cleanly without risking hangs.
        console.log(
          `[P0-A 0011 Concurrency] mode=embedded-pglite (${db.pgVersion}) — catalog FOR SHARE & sequential lifecycle verified; true 2-connection lock race requires DATABASE_URL on live PostgreSQL 16/17 in GitHub Actions CI.`
        );
        const draftId = randomUUID();
        await withTenantAppTransaction(db.runner, t.aeId, async (tx) => {
          await tx.query(
            `INSERT INTO public.sales_invoices (
               id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
               issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
               idempotency_key, request_hash, entity_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
             ) VALUES ($1,$2,$3,'SINV-SEQ-1','draft',$4,$5,'2026-02-10','2026-03-10','USD',1.000000,1000,0,1000,
                       'idem-seq-1',repeat('q',64),'Entity conc',$6,'Owner conc','owner',$6,'Owner conc')`,
            [draftId, t.aeId, t.siteId, t.custPartyLinkId, t.periodId, t.principalId]
          );
        });
        // Simulated rolled-back post leaves document as draft -> subsequent line insert allowed
        await assert.rejects(
          () =>
            withTenantAppTransaction(db.runner, t.aeId, async (tx) => {
              await tx.query(`UPDATE public.sales_invoices SET status = 'posted' WHERE id = $1`, [draftId]);
              throw new Error("FORCE_ROLLBACK");
            }),
          /FORCE_ROLLBACK/
        );
        await withTenantAppTransaction(db.runner, t.aeId, async (tx) => {
          await tx.query(
            `INSERT INTO public.sales_invoice_lines (
               accounting_entity_id, sales_invoice_id, line_no, description,
               quantity_scaled, unit_scale, unit_price_minor, line_gross_minor
             ) VALUES ($1, $2, 1, 'After Rolled-Back Post', 100, 2, 1000, 1000)`,
            [t.aeId, draftId]
          );
          await tx.query(`UPDATE public.sales_invoices SET status = 'posted' WHERE id = $1`, [draftId]);
        });
        await assert.rejects(
          () =>
            withTenantAppTransaction(db.runner, t.aeId, (tx) =>
              tx.query(
                `INSERT INTO public.sales_invoice_lines (
                   accounting_entity_id, sales_invoice_id, line_no, description,
                   quantity_scaled, unit_scale, unit_price_minor, line_gross_minor
                 ) VALUES ($1, $2, 2, 'After Committed Post', 100, 2, 500, 500)`,
                [t.aeId, draftId]
              )
            ),
          /POSTED_DOCUMENT_IMMUTABLE/
        );
        const cnt = await db.adminExec.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM public.sales_invoice_lines WHERE sales_invoice_id = $1`,
          [draftId]
        );
        assert.equal(cnt.rows[0]!.cnt, "1");
        return;
      }

      // 2. LIVE POSTGRESQL 16 & 17 CI MODE (DATABASE_URL present):
      // True 2-connection concurrency race tests using independent pg.PoolClient connections!
      assert.ok(db.pool !== null, "Expected live pg.Pool when DATABASE_URL is set");
      assert.ok(
        db.serverVersionNum >= 160000,
        `Expected PostgreSQL 16+ in CI, got server_version_num=${db.serverVersionNum} (${db.pgVersion})`
      );
      console.log(`[P0-A 0011 Concurrency] mode=tcp-pg-pool | server_version_num=${db.serverVersionNum} | ${db.pgVersion}`);

      const connPoster: PoolClient = await db.pool.connect();
      const connWriter: PoolClient = await db.pool.connect();
      const unexpectedClientErrors: Error[] = [];
      const onPosterError = (err: Error) => unexpectedClientErrors.push(err);
      const onWriterError = (err: Error) => unexpectedClientErrors.push(err);
      connPoster.on("error", onPosterError);
      connWriter.on("error", onWriterError);

      const inFlightQueries: Promise<unknown>[] = [];
      let raceFailed = false;
      try {
        const pidPosterRes = await connPoster.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`);
        const pidWriterRes = await connWriter.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`);
        const pidPoster = pidPosterRes.rows[0]!.pid;
        const pidWriter = pidWriterRes.rows[0]!.pid;
        assert.notEqual(pidPoster, pidWriter, "Concurrency test MUST use two genuinely independent PostgreSQL connections");
        console.log(`[P0-A 0011 Concurrency] Verified 2 independent connections: pidPoster=${pidPoster}, pidWriter=${pidWriter}`);

        // --- Race A: sales_invoices — Poster acquires FOR NO KEY UPDATE first; Writer blocks on FOR SHARE, then fails after COMMIT ---
        const raceSinv1 = randomUUID();
        await withTenantAppTransaction(db.runner, t.aeId, async (tx) => {
          await tx.query(
            `INSERT INTO public.sales_invoices (
               id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
               issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
               idempotency_key, request_hash, entity_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
             ) VALUES ($1,$2,$3,'SINV-RACE-1','draft',$4,$5,'2026-02-11','2026-03-11','USD',1.000000,1000,0,1000,
                       'idem-race-sinv-1',repeat('s',64),'Entity conc',$6,'Owner conc','owner',$6,'Owner conc')`,
            [raceSinv1, t.aeId, t.siteId, t.custPartyLinkId, t.periodId, t.principalId]
          );
          await tx.query(
            `INSERT INTO public.sales_invoice_lines (
               accounting_entity_id, sales_invoice_id, line_no, description,
               quantity_scaled, unit_scale, unit_price_minor, line_gross_minor
             ) VALUES ($1, $2, 1, 'Initial Draft Line', 100, 2, 1000, 1000)`,
            [t.aeId, raceSinv1]
          );
        });

        await connPoster.query("BEGIN");
        await connPoster.query("SET LOCAL statement_timeout = '10s'");
        await connPoster.query("SET LOCAL ROLE mizan_app");
        await connPoster.query("SELECT set_config('app.accounting_entity_id', $1, true)", [t.aeId]);
        await connPoster.query(`UPDATE public.sales_invoices SET status = 'posted' WHERE id = $1`, [raceSinv1]);

        await connWriter.query("BEGIN");
        await connWriter.query("SET LOCAL statement_timeout = '10s'");
        await connWriter.query("SET LOCAL ROLE mizan_app");
        await connWriter.query("SELECT set_config('app.accounting_entity_id', $1, true)", [t.aeId]);

        const racingInsert = connWriter.query(
          `INSERT INTO public.sales_invoice_lines (
             accounting_entity_id, sales_invoice_id, line_no, description,
             quantity_scaled, unit_scale, unit_price_minor, line_gross_minor
           ) VALUES ($1, $2, 2, 'Concurrent Racing Line', 100, 2, 999, 999)`,
          [t.aeId, raceSinv1]
        );
        inFlightQueries.push(racingInsert);
        racingInsert.catch(() => undefined);

        // Deterministically prove Writer is blocked waiting on Poster's row lock!
        const lockWaitA = await waitUntilPidBlockedOnLock(db.pool, pidWriter);
        assert.equal(lockWaitA.waitEventType, "Lock");

        // Now commit Poster -> Writer unblocks via EPQ, sees status='posted', and MUST fail!
        await connPoster.query("COMMIT");
        await assert.rejects(() => racingInsert, /POSTED_DOCUMENT_IMMUTABLE/);
        await connWriter.query("ROLLBACK");

        const raceAResult = await db.adminExec.query<{ status: string; line_cnt: string }>(
          `SELECT si.status, (SELECT COUNT(*)::text FROM public.sales_invoice_lines l WHERE l.sales_invoice_id = si.id) AS line_cnt
           FROM public.sales_invoices si WHERE si.id = $1`,
          [raceSinv1]
        );
        assert.equal(raceAResult.rows[0]!.status, "posted");
        assert.equal(raceAResult.rows[0]!.line_cnt, "1");

        // --- Race B: Reverse order — Writer locks parent FOR SHARE first, Poster blocks on FOR NO KEY UPDATE until Writer commits ---
        const raceSinv2 = randomUUID();
        await withTenantAppTransaction(db.runner, t.aeId, async (tx) => {
          await tx.query(
            `INSERT INTO public.sales_invoices (
               id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
               issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
               idempotency_key, request_hash, entity_name_snapshot,
               created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
             ) VALUES ($1,$2,$3,'SINV-RACE-2','draft',$4,$5,'2026-02-11','2026-03-11','USD',1.000000,1000,0,1000,
                       'idem-race-sinv-2',repeat('t',64),'Entity conc',$6,'Owner conc','owner',$6,'Owner conc')`,
            [raceSinv2, t.aeId, t.siteId, t.custPartyLinkId, t.periodId, t.principalId]
          );
        });

        await connWriter.query("BEGIN");
        await connWriter.query("SET LOCAL statement_timeout = '10s'");
        await connWriter.query("SET LOCAL ROLE mizan_app");
        await connWriter.query("SELECT set_config('app.accounting_entity_id', $1, true)", [t.aeId]);
        await connWriter.query(
          `INSERT INTO public.sales_invoice_lines (
             accounting_entity_id, sales_invoice_id, line_no, description,
             quantity_scaled, unit_scale, unit_price_minor, line_gross_minor
           ) VALUES ($1, $2, 1, 'Pre-Commit Draft Line Holding FOR SHARE', 100, 2, 1000, 1000)`,
          [t.aeId, raceSinv2]
        );

        await connPoster.query("BEGIN");
        await connPoster.query("SET LOCAL statement_timeout = '10s'");
        await connPoster.query("SET LOCAL ROLE mizan_app");
        await connPoster.query("SELECT set_config('app.accounting_entity_id', $1, true)", [t.aeId]);

        const racingPost = connPoster.query(`UPDATE public.sales_invoices SET status = 'posted' WHERE id = $1`, [raceSinv2]);
        inFlightQueries.push(racingPost);
        racingPost.catch(() => undefined);

        // Deterministically prove Poster is blocked waiting on Writer's FOR SHARE lock!
        const lockWaitB = await waitUntilPidBlockedOnLock(db.pool, pidPoster);
        assert.equal(lockWaitB.waitEventType, "Lock");

        await connWriter.query("COMMIT");
        await racingPost;
        await connPoster.query("COMMIT");

        const raceBResult = await db.adminExec.query<{ status: string; line_cnt: string }>(
          `SELECT si.status, (SELECT COUNT(*)::text FROM public.sales_invoice_lines l WHERE l.sales_invoice_id = si.id) AS line_cnt
           FROM public.sales_invoices si WHERE si.id = $1`,
          [raceSinv2]
        );
        assert.equal(raceBResult.rows[0]!.status, "posted");
        assert.equal(raceBResult.rows[0]!.line_cnt, "1");

        // --- Race C: payments + voucher_lines — Poster locks payment, Writer blocks on FOR SHARE, fails after COMMIT ---
        const racePay = randomUUID();
        await withTenantAppTransaction(db.runner, t.aeId, async (tx) => {
          await tx.query(
            `INSERT INTO public.payments (
               id, accounting_entity_id, site_id, document_number, party_link_id, payment_date,
               currency_code, exchange_rate, amount_minor, status, idempotency_key, request_hash,
               created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
             ) VALUES ($1,$2,$3,'PAY-RACE-1',$4,'2026-02-11','USD',1.000000,1000,'draft',
                       'idem-race-pay-1',repeat('u',64),$5,'Owner conc','owner',$5,'Owner conc')`,
            [racePay, t.aeId, t.siteId, t.suppPartyLinkId, t.principalId]
          );
        });

        await connPoster.query("BEGIN");
        await connPoster.query("SET LOCAL statement_timeout = '10s'");
        await connPoster.query("SET LOCAL ROLE mizan_app");
        await connPoster.query("SELECT set_config('app.accounting_entity_id', $1, true)", [t.aeId]);
        await connPoster.query(`UPDATE public.payments SET status = 'posted' WHERE id = $1`, [racePay]);

        await connWriter.query("BEGIN");
        await connWriter.query("SET LOCAL statement_timeout = '10s'");
        await connWriter.query("SET LOCAL ROLE mizan_app");
        await connWriter.query("SELECT set_config('app.accounting_entity_id', $1, true)", [t.aeId]);

        const racingPayLine = connWriter.query(
          `INSERT INTO public.voucher_lines (
             accounting_entity_id, voucher_type, voucher_id, line_no, account_id, amount_minor, memo
           ) VALUES ($1, 'payment', $2, 1, $3, 1000, 'Concurrent Racing Payment Line')`,
          [t.aeId, racePay, t.apAccId]
        );
        inFlightQueries.push(racingPayLine);
        racingPayLine.catch(() => undefined);

        const lockWaitC = await waitUntilPidBlockedOnLock(db.pool, pidWriter);
        assert.equal(lockWaitC.waitEventType, "Lock");

        await connPoster.query("COMMIT");
        await assert.rejects(() => racingPayLine, /POSTED_DOCUMENT_IMMUTABLE/);
        await connWriter.query("ROLLBACK");

        const raceCResult = await db.adminExec.query<{ status: string; line_cnt: string }>(
          `SELECT py.status, (SELECT COUNT(*)::text FROM public.voucher_lines l WHERE l.voucher_type = 'payment' AND l.voucher_id = py.id) AS line_cnt
           FROM public.payments py WHERE py.id = $1`,
          [racePay]
        );
        assert.equal(raceCResult.rows[0]!.status, "posted");
        assert.equal(raceCResult.rows[0]!.line_cnt, "0");
      } catch (err) {
        raceFailed = true;
        throw err;
      } finally {
        await connPoster.query("ROLLBACK").catch(() => undefined);
        await connWriter.query("ROLLBACK").catch(() => undefined);
        await Promise.allSettled(inFlightQueries);
        await connPoster.query("ROLLBACK").catch(() => undefined);
        await connWriter.query("ROLLBACK").catch(() => undefined);
        connPoster.removeListener("error", onPosterError);
        connWriter.removeListener("error", onWriterError);
        connPoster.release(raceFailed ? true : undefined);
        connWriter.release(raceFailed ? true : undefined);
      }

      assert.equal(
        unexpectedClientErrors.length,
        0,
        `Unexpected pg.PoolClient error(s): ${unexpectedClientErrors.map((e) => e.message).join("; ")}`
      );
      assert.equal(
        db.pool.totalCount - db.pool.idleCount,
        0,
        "Zero checked-out PoolClients may remain after 2-connection race teardown"
      );
    } finally {
      const uncaughtDuringClose: Error[] = [];
      const onUncaught = (err: Error) => {
        uncaughtDuringClose.push(err);
      };
      process.on("uncaughtException", onUncaught);
      try {
        const closeReport = await db.close();
        assert.equal(closeReport.remainingConnectionsBeforeDrop, 0, "Expected 0 open DB connections before DROP DATABASE");
        assert.equal(closeReport.poolTotalAfterEnd, 0, "Expected pool.totalCount === 0 after drain");
        assert.equal(closeReport.liveClientsAfterEnd, 0, "Expected 0 live pg-pool clients after drain");
        assert.equal(closeReport.forcedDropUsed, false, "Expected clean DROP DATABASE without WITH (FORCE)");
      } finally {
        process.removeListener("uncaughtException", onUncaught);
      }
      assert.equal(
        uncaughtDuringClose.length,
        0,
        `Unexpected uncaughtException during db.close(): ${uncaughtDuringClose.map((e) => e.message).join("; ")}`
      );
    }
  });
});
