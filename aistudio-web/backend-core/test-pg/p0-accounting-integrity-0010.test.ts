import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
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
 * MIZAN ERP — Phase 2-D P0 Accounting Integrity Remediation Regression Suite (Migration 0010)
 *
 * Covers:
 *  1. 3-Path Forward-Only Migration Verification via real pg-migrator.ts:
 *     - Clean 0001..0010 install
 *     - Seeded 0001..0009 -> 0010 upgrade preserving all existing data & backfilling base_amount_minor
 *     - Idempotent re-run after 0010
 *  2. P0-A: Posted-document Append-Only immutability across mizan_app, mizan_internal & owner/superuser,
 *     draft edit/post allowance, forbidden status='reversed' in-place mutation, TRUNCATE rejection,
 *     child line protection, and valid independent reversal linkage via reversal_of_id.
 *  3. P0-B: Multi-currency & multi-scale (0, 2, 3) AR/AP/Cash reconciliation using historical per-document
 *     exchange rates (unaffected by newer exchange_rates revisions), plus fail-closed checks for unmapped
 *     control accounts, missing/ambiguous base currency, and missing historical base_amount_minor.
 *  4. P0-C: Inventory FIFO valuation NUMERIC intermediate math (intermediate product > 2^63-1 succeeds),
 *     symmetric HALF_AWAY_FROM_ZERO rounding boundaries, and explicit failure when final total > MAX_INT64.
 */

interface IsolatedDb {
  readonly mode: "tcp-pg-pool" | "embedded-pglite";
  readonly adminExec: SqlExecutor;
  readonly runner: PgSessionRunner;
  close(): Promise<void>;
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
    const tempDbName = `mizan_p0_${label}_${randomBytes(4).toString("hex")}`.toLowerCase();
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

    // Ensure cluster-wide roles exist idempotently to avoid concurrent CREATE ROLE races across parallel test files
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
    const pool = new Pool({ connectionString: parsed.toString(), max: 5 });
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
    return {
      mode: "tcp-pg-pool",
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
      },
    };
  }

  const pglite = new PGlite({ extensions: { btree_gist } });
  const adminExec: SqlExecutor = {
    query: (text, params) => pglite.query(text, params ? [...params] : undefined),
    exec: (sql) => pglite.exec(sql),
  };
  return {
    mode: "embedded-pglite",
    adminExec,
    runner: createSingleExecutorPgRunner(adminExec),
    async close() {
      await pglite.close();
    },
  };
}

interface SeededTenant {
  principalId: string;
  wsId: string;
  aeId: string;
  siteId: string;
  periodId: string;
  arAccId: string;
  apAccId: string;
  invAccId: string;
  cashAccId: string;
  revAccId: string;
  expAccId: string;
  cogsAccId: string;
  custPartyLinkId: string;
  suppPartyLinkId: string;
  uomId: string;
  itemId: string;
  warehouseId: string;
}

async function seedBaseTenant(exec: SqlExecutor): Promise<SeededTenant> {
  const s: SeededTenant = {
    principalId: randomUUID(),
    wsId: randomUUID(),
    aeId: randomUUID(),
    siteId: randomUUID(),
    periodId: randomUUID(),
    arAccId: randomUUID(),
    apAccId: randomUUID(),
    invAccId: randomUUID(),
    cashAccId: randomUUID(),
    revAccId: randomUUID(),
    expAccId: randomUUID(),
    cogsAccId: randomUUID(),
    custPartyLinkId: randomUUID(),
    suppPartyLinkId: randomUUID(),
    uomId: randomUUID(),
    itemId: randomUUID(),
    warehouseId: randomUUID(),
  };

  await exec.query(
    `INSERT INTO public.principals (id, firebase_uid, username, display_name, email, status)
     VALUES ($1, $2, 'p0_owner', 'P0 Owner', 'p0@mizan.test', 'active')`,
    [s.principalId, `fb-p0-${s.principalId.slice(0, 8)}`]
  );
  await exec.query(
    `INSERT INTO public.workspaces (id, workspace_type, display_name, created_by_user_id, created_by_name, updated_by_user_id, updated_by_name)
     VALUES ($1, 'organization', 'WS P0', $2, 'P0 Owner', $2, 'P0 Owner')`,
    [s.wsId, s.principalId]
  );
  await exec.query(
    `INSERT INTO public.accounting_entities (
       id, workspace_id, entity_type, display_name, setup_state, base_currency_code, entity_timezone,
       created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES ($1, $2, 'business', 'Entity P0', 'configured', 'USD', 'UTC', $3, 'P0 Owner', $3, 'P0 Owner')`,
    [s.aeId, s.wsId, s.principalId]
  );
  await exec.query(
    `INSERT INTO public.sites (id, accounting_entity_id, code, display_name, is_main)
     VALUES ($1, $2, 'HQ', 'Headquarters', true)`,
    [s.siteId, s.aeId]
  );
  await exec.query(
    `INSERT INTO public.accounting_entity_memberships (accounting_entity_id, principal_id, role_code, status)
     VALUES ($1, $2, 'owner', 'active')`,
    [s.aeId, s.principalId]
  );
  // Multi-scale currencies: USD (base, scale 2), EUR (scale 2), JPY (scale 0), KWD (scale 3)
  await exec.query(
    `INSERT INTO public.currencies (accounting_entity_id, code, name, symbol, minor_unit_scale, display_scale, is_base)
     VALUES
       ($1, 'USD', 'US Dollar', '$', 2, 2, true),
       ($1, 'EUR', 'Euro', '€', 2, 2, false),
       ($1, 'JPY', 'Japanese Yen', '¥', 0, 0, false),
       ($1, 'KWD', 'Kuwaiti Dinar', 'KD', 3, 3, false)`,
    [s.aeId]
  );
  await exec.query(
    `INSERT INTO public.fiscal_periods (id, accounting_entity_id, code, name, start_date, end_date, status)
     VALUES ($1, $2, 'FY2026-Q1', 'Q1 2026', '2026-01-01', '2026-03-31', 'open')`,
    [s.periodId, s.aeId]
  );
  await exec.query(
    `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable)
     VALUES
       ($1, $8, '1200', 'AR Control', 'asset', 'debit', 'USD', true),
       ($2, $8, '2100', 'AP Control', 'liability', 'credit', 'USD', true),
       ($3, $8, '1300', 'Inventory Control', 'asset', 'debit', 'USD', true),
       ($4, $8, '1010', 'Cash Control', 'asset', 'debit', 'USD', true),
       ($5, $8, '4010', 'Sales Revenue', 'revenue', 'credit', 'USD', true),
       ($6, $8, '5100', 'Operating Expense', 'expense', 'debit', 'USD', true),
       ($7, $8, '5010', 'COGS', 'expense', 'debit', 'USD', true)`,
    [s.arAccId, s.apAccId, s.invAccId, s.cashAccId, s.revAccId, s.expAccId, s.cogsAccId, s.aeId]
  );
  await exec.query(
    `INSERT INTO public.posting_maps (accounting_entity_id, mapping_key, account_id, is_active, updated_by_user_id)
     VALUES
       ($1, 'ar_control', $2, true, $6),
       ($1, 'ap_control', $3, true, $6),
       ($1, 'inventory_control', $4, true, $6),
       ($1, 'cash_control', $5, true, $6)`,
    [s.aeId, s.arAccId, s.apAccId, s.invAccId, s.cashAccId, s.principalId]
  );

  const custWs = randomUUID();
  const suppWs = randomUUID();
  await exec.query(
    `INSERT INTO public.workspace_party_identities (id, workspace_id, display_name)
     VALUES ($1, $3, 'Customer MultiFX'), ($2, $3, 'Supplier MultiFX')`,
    [custWs, suppWs, s.wsId]
  );
  await exec.query(
    `INSERT INTO public.accounting_entity_party_links (
       id, accounting_entity_id, workspace_party_id, party_kind, code, currency_code, control_account_id
     ) VALUES
       ($1, $3, $4, 'customer', 'CUST-FX', 'EUR', $6),
       ($2, $3, $5, 'supplier', 'SUPP-FX', 'EUR', $7)`,
    [s.custPartyLinkId, s.suppPartyLinkId, s.aeId, custWs, suppWs, s.arAccId, s.apAccId]
  );
  await exec.query(
    `INSERT INTO public.units_of_measure (id, accounting_entity_id, code, name, unit_scale)
     VALUES ($1, $2, 'UNIT', 'Unit', 4)`,
    [s.uomId, s.aeId]
  );
  await exec.query(
    `INSERT INTO public.items (
       id, accounting_entity_id, sku, name, uom_id, valuation_method,
       inventory_account_id, cogs_account_id, revenue_account_id
     ) VALUES ($1, $2, 'SKU-P0', 'Industrial Motor', $3, 'fifo', $4, $5, $6)`,
    [s.itemId, s.aeId, s.uomId, s.invAccId, s.cogsAccId, s.revAccId]
  );
  await exec.query(
    `INSERT INTO public.warehouses (
       id, accounting_entity_id, site_id, code, name, status, allow_negative_stock,
       created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
     ) VALUES ($1, $2, $3, 'WH-P0', 'P0 Warehouse', 'active', false, $4, 'P0 Owner', $4, 'P0 Owner')`,
    [s.warehouseId, s.aeId, s.siteId, s.principalId]
  );
  return s;
}

async function postBalancedGl(
  runner: PgSessionRunner,
  s: SeededTenant,
  entryNo: number,
  debitAccId: string,
  creditAccId: string,
  baseMinor: bigint,
  memo: string
): Promise<string> {
  const jeId = randomUUID();
  await runner.withTransaction(async (tx) => {
    await tx.query(
      `INSERT INTO public.journal_entries (
         id, accounting_entity_id, site_id, document_number, entry_number, fiscal_period_id,
         entry_date, description, idempotency_key, request_hash,
         entity_name_snapshot, created_by_user_id, created_by_name, created_by_role,
         updated_by_user_id, updated_by_name
       ) VALUES ($1,$2,$3,$4,$5,$6,'2026-02-10',$7,$8,repeat('a',64),'Entity P0',$9,'P0 Owner','owner',$9,'P0 Owner')`,
      [jeId, s.aeId, s.siteId, `JE-P0-${entryNo}`, entryNo, s.periodId, memo, `idem-gl-${entryNo}-${jeId.slice(0, 6)}`, s.principalId]
    );
    await tx.query(
      `INSERT INTO public.postings (accounting_entity_id, journal_entry_id, line_no, account_id, currency_code, amount_minor, exchange_rate, base_amount_minor)
       VALUES
         ($1, $2, 1, $3, 'USD', $5, 1.000000, $5),
         ($1, $2, 2, $4, 'USD', $6, 1.000000, $6)`,
      [s.aeId, jeId, debitAccId, creditAccId, baseMinor.toString(), (-baseMinor).toString()]
    );
  });
  return jeId;
}

describe("Phase 2-D P0 Accounting Integrity Remediation (Migration 0010)", () => {
  it("3-Path Migration Verification: clean 0001..0010, seeded 0001..0009 -> 0010 upgrade preserving data, and idempotent re-run", async () => {
    // --- Path A: Clean 0001..0012 ---
    const cleanDb = await createIsolatedDb("clean");
    try {
      const cleanRes = await runForwardOnlyMigrations(cleanDb.adminExec);
      assert.equal(cleanRes.length, 13);
      assert.ok(cleanRes.every((r) => r.newlyApplied === true));
      assert.equal(cleanRes[9]!.filename, "0010_p0_accounting_integrity_remediation.sql");
      assert.equal(cleanRes[10]!.filename, "0011_p0_child_line_integrity_guard.sql");
      assert.equal(cleanRes[11]!.filename, "0012_p0_final_accounting_lockdown.sql");
      assert.equal(cleanRes[12]!.filename, "0013_o2c_operational_cycle.sql");
    } finally {
      await cleanDb.close();
    }

    // --- Path B & C: Pre-0010 (0001..0009) -> seed legacy data -> upgrade through 0011 -> idempotent re-run ---
    const tempPre0010Dir = mkdtempSync(join(tmpdir(), "mizan-pre-0010-"));
    const upgradeDb = await createIsolatedDb("upgrade");
    try {
      const allFiles = listMigrationFiles(DEFAULT_MIGRATIONS_DIR);
      const pre0010Files = allFiles.filter((f) => f < "0010_");
      assert.equal(pre0010Files.length, 9);
      for (const f of pre0010Files) {
        copyFileSync(join(DEFAULT_MIGRATIONS_DIR, f), join(tempPre0010Dir, f));
      }

      const preRes = await runForwardOnlyMigrations(upgradeDb.adminExec, tempPre0010Dir);
      assert.equal(preRes.length, 9);
      assert.ok(preRes.every((r) => r.newlyApplied === true));

      // Seed real pre-0010 multi-currency records BEFORE 0010 runs
      const s = await seedBaseTenant(upgradeDb.adminExec);
      const sinvId = randomUUID();
      const crId = randomUUID();
      const supInvId = randomUUID();
      const jeAr = await postBalancedGl(upgradeDb.runner, s, 1, s.arAccId, s.revAccId, 11250n, "Legacy EUR Sale");
      const jeAlloc = await postBalancedGl(upgradeDb.runner, s, 2, s.cashAccId, s.arAccId, 4500n, "Legacy EUR Receipt Alloc");
      const jeAp = await postBalancedGl(upgradeDb.runner, s, 3, s.expAccId, s.apAccId, 6750n, "Legacy JPY Bill");

      // Legacy EUR sales invoice: 100.00 EUR @ 1.125000 = 112.50 USD (11250 base minor)
      await upgradeDb.adminExec.query(
        `INSERT INTO public.sales_invoices (
           id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
           issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
           journal_entry_id, idempotency_key, request_hash, entity_name_snapshot,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,$3,'SINV-LEG-001','posted',$4,$5,'2026-02-01','2026-03-01','EUR',1.125000,10000,0,10000,
                   $6,'idem-leg-sinv-1',repeat('1',64),'Entity P0',$7,'P0 Owner','owner',$7,'P0 Owner')`,
        [sinvId, s.aeId, s.siteId, s.custPartyLinkId, s.periodId, jeAr, s.principalId]
      );
      // Legacy EUR cash receipt: 40.00 EUR @ 1.125000 = 45.00 USD (4500 base minor)
      await upgradeDb.adminExec.query(
        `INSERT INTO public.cash_receipts (
           id, accounting_entity_id, site_id, document_number, receipt_date,
           currency_code, exchange_rate, amount_minor, journal_entry_id, idempotency_key, request_hash,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,$3,'CR-LEG-001','2026-02-02','EUR',1.125000,4000,$4,'idem-leg-cr-1',repeat('2',64),
                   $5,'P0 Owner','owner',$5,'P0 Owner')`,
        [crId, s.aeId, s.siteId, jeAlloc, s.principalId]
      );
      // Legacy partial allocation: 40.00 EUR on the EUR invoice -> should backfill base_allocated_minor = 4500
      await upgradeDb.adminExec.query(
        `INSERT INTO public.invoice_payment_allocations (accounting_entity_id, sales_invoice_id, cash_receipt_id, allocated_minor, created_by_user_id)
         VALUES ($1, $2, $3, 4000, $4)`,
        [s.aeId, sinvId, crId, s.principalId]
      );
      // Legacy JPY supplier invoice: 10,000 JPY (scale 0) @ 0.006750 -> 67.50 USD (6750 base minor)
      await upgradeDb.adminExec.query(
        `INSERT INTO public.supplier_invoices (
           id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
           issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
           journal_entry_id, idempotency_key, request_hash, entity_name_snapshot,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,$3,'PINV-LEG-001','posted',$4,$5,'2026-02-03','2026-03-03','JPY',0.006750,10000,0,10000,
                   $6,'idem-leg-pinv-1',repeat('3',64),'Entity P0',$7,'P0 Owner','owner',$7,'P0 Owner')`,
        [supInvId, s.aeId, s.siteId, s.suppPartyLinkId, s.periodId, jeAp, s.principalId]
      );

      // Now apply 0010..0013 via real pg-migrator.ts
      const upgradeRes = await runForwardOnlyMigrations(upgradeDb.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(upgradeRes.length, 13);
      assert.ok(upgradeRes.slice(0, 9).every((r) => r.newlyApplied === false));
      assert.equal(upgradeRes[9]!.newlyApplied, true);
      assert.equal(upgradeRes[10]!.newlyApplied, true);
      assert.equal(upgradeRes[11]!.newlyApplied, true);
      assert.equal(upgradeRes[12]!.newlyApplied, true);

      // Path C: Idempotent re-run
      const idempRes = await runForwardOnlyMigrations(upgradeDb.adminExec, DEFAULT_MIGRATIONS_DIR);
      assert.equal(idempRes.length, 13);
      assert.ok(idempRes.every((r) => r.newlyApplied === false));

      // Verify legacy data preserved AND accurately backfilled!
      const backfilled = await withTenantAppTransaction(upgradeDb.runner, s.aeId, async (tx) => {
        const si = await tx.query<{ base_amount_minor: string }>(`SELECT base_amount_minor::text FROM public.sales_invoices WHERE id = $1`, [sinvId]);
        const cr = await tx.query<{ base_amount_minor: string }>(`SELECT base_amount_minor::text FROM public.cash_receipts WHERE id = $1`, [crId]);
        const alloc = await tx.query<{ base_allocated_minor: string }>(`SELECT base_allocated_minor::text FROM public.invoice_payment_allocations WHERE sales_invoice_id = $1`, [sinvId]);
        const pi = await tx.query<{ base_amount_minor: string }>(`SELECT base_amount_minor::text FROM public.supplier_invoices WHERE id = $1`, [supInvId]);
        const recon = await tx.query<{ subledger_code: string; subledger_minor: string; gl_minor: string; variance_minor: string; reconciled: boolean; fail_closed_reason: string | null }>(
          `SELECT subledger_code, subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason FROM public.v_reconciliation_ar
           UNION ALL SELECT subledger_code, subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason FROM public.v_reconciliation_ap
           UNION ALL SELECT subledger_code, subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason FROM public.v_reconciliation_cash
           UNION ALL SELECT subledger_code, subledger_minor::text, gl_minor::text, variance_minor::text, reconciled, fail_closed_reason FROM public.v_reconciliation_inventory`
        );
        return { si: si.rows[0]!, cr: cr.rows[0]!, alloc: alloc.rows[0]!, pi: pi.rows[0]!, recon: recon.rows };
      });

      assert.equal(backfilled.si.base_amount_minor, "11250");
      assert.equal(backfilled.cr.base_amount_minor, "4500");
      assert.equal(backfilled.alloc.base_allocated_minor, "4500");
      assert.equal(backfilled.pi.base_amount_minor, "6750");
      for (const row of backfilled.recon) {
        assert.equal(row.reconciled, true, `Expected ${row.subledger_code} reconciled after 0010 upgrade, got ${JSON.stringify(row)}`);
        assert.equal(row.variance_minor, "0");
        assert.equal(row.fail_closed_reason, null);
      }
    } finally {
      rmSync(tempPre0010Dir, { recursive: true, force: true });
      await upgradeDb.close();
    }
  });

  it("P0-A: enforces Append-Only immutability on posted documents across mizan_app, mizan_internal & owner/superuser while allowing drafts and independent reversals", async () => {
    const db = await createIsolatedDb("p0a");
    try {
      await runForwardOnlyMigrations(db.adminExec);
      const s = await seedBaseTenant(db.adminExec);

      // 1. Verify privilege revocations on BOTH mizan_app AND mizan_internal
      for (const role of ["mizan_app", "mizan_internal"]) {
        const privs = await db.adminExec.query<{ tbl: string; upd: boolean; del: boolean; trunc: boolean }>(
          `SELECT t AS tbl,
                  has_table_privilege($1, 'public.' || t, 'UPDATE') AS upd,
                  has_table_privilege($1, 'public.' || t, 'DELETE') AS del,
                  has_table_privilege($1, 'public.' || t, 'TRUNCATE') AS trunc
           FROM unnest(ARRAY['fx_revaluation_runs','cash_receipts','invoice_payment_allocations','debit_notes','sales_returns','purchase_returns','supplier_invoices','sales_invoices','payments']) AS t`,
          [role]
        );
        for (const r of privs.rows) {
          assert.equal(r.del, false, `${role} must NOT have DELETE on ${r.tbl}`);
          assert.equal(r.trunc, false, `${role} must NOT have TRUNCATE on ${r.tbl}`);
          if (["fx_revaluation_runs", "cash_receipts", "invoice_payment_allocations"].includes(r.tbl)) {
            assert.equal(r.upd, false, `${role} must NOT have UPDATE on posted-only table ${r.tbl}`);
          }
        }
      }

      // 2. Draft lifecycle: create draft sales_invoice -> edit draft -> transition draft -> posted (ALLOWED)
      const draftInvId = randomUUID();
      await withTenantAppTransaction(db.runner, s.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.sales_invoices (
             id, accounting_entity_id, site_id, document_number, status, party_link_id, fiscal_period_id,
             issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
             idempotency_key, request_hash, entity_name_snapshot,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'SINV-DRAFT-1','draft',$4,$5,'2026-02-05','2026-03-05','EUR',1.100000,5000,0,5000,
                     'idem-draft-1',repeat('d',64),'Entity P0',$6,'P0 Owner','owner',$6,'P0 Owner')`,
          [draftInvId, s.aeId, s.siteId, s.custPartyLinkId, s.periodId, s.principalId]
        );
        await tx.query(
          `INSERT INTO public.sales_invoice_lines (
             accounting_entity_id, sales_invoice_id, line_no, description, quantity_scaled, unit_scale,
             unit_price_minor, line_gross_minor, tax_rate_bps, tax_amount_minor
           ) VALUES ($1, $2, 1, 'Draft Item', 100, 2, 5000, 5000, 0, 0)`,
          [s.aeId, draftInvId]
        );
        // Edit draft amount & rate -> auto-recomputes base_amount_minor (6000 * 1.2 = 7200)
        await tx.query(
          `UPDATE public.sales_invoices SET subtotal_minor = 6000, grand_total_minor = 6000, exchange_rate = 1.200000 WHERE id = $1`,
          [draftInvId]
        );
        const edited = await tx.query<{ base_amount_minor: string }>(`SELECT base_amount_minor::text FROM public.sales_invoices WHERE id = $1`, [draftInvId]);
        assert.equal(edited.rows[0]!.base_amount_minor, "7200");

        // Transition draft -> posted (ALLOWED once)
        await tx.query(`UPDATE public.sales_invoices SET status = 'posted' WHERE id = $1`, [draftInvId]);
      });

      // 3. Seed posted rows for debit_notes, sales_returns, purchase_returns, supplier_invoices, payments, fx_revaluation_runs
      const jeDn = await postBalancedGl(db.runner, s, 10, s.apAccId, s.expAccId, 3000n, "DN");
      const jeFx = await postBalancedGl(db.runner, s, 11, s.cashAccId, s.revAccId, 100n, "FX Reval");
      const dnId = randomUUID();
      const srId = randomUUID();
      const prId = randomUUID();
      const supId = randomUUID();
      const payId = randomUUID();
      const fxId = randomUUID();

      await db.adminExec.query(
        `INSERT INTO public.debit_notes (
           id, accounting_entity_id, site_id, document_number, party_link_id, fiscal_period_id,
           issue_date, currency_code, exchange_rate, amount_minor, base_amount_minor, status, reason,
           journal_entry_id, idempotency_key, request_hash, entity_name_snapshot,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,$3,'DN-P0A-1',$4,$5,'2026-02-10','USD',1.000000,3000,3000,'posted','Rebate',
                   $6,'idem-p0a-dn',repeat('e',64),'Entity P0',$7,'P0 Owner','owner',$7,'P0 Owner')`,
        [dnId, s.aeId, s.siteId, s.suppPartyLinkId, s.periodId, jeDn, s.principalId]
      );
      await db.adminExec.query(
        `INSERT INTO public.sales_returns (
           id, accounting_entity_id, document_number, party_link_id, fiscal_period_id,
           return_date, currency_code, exchange_rate, total_minor, status, reason, idempotency_key, request_hash,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,'SR-P0A-1',$3,$4,'2026-02-10','USD',1.000000,1000,'posted','Return test','idem-p0a-sr',repeat('f',64),
                   $5,'P0 Owner','owner',$5,'P0 Owner')`,
        [srId, s.aeId, s.custPartyLinkId, s.periodId, s.principalId]
      );
      await db.adminExec.query(
        `INSERT INTO public.purchase_returns (
           id, accounting_entity_id, document_number, party_link_id, fiscal_period_id,
           return_date, currency_code, exchange_rate, total_minor, status, reason, idempotency_key, request_hash,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,'PR-P0A-1',$3,$4,'2026-02-10','USD',1.000000,1000,'posted','Purchase return test','idem-p0a-pr',repeat('g',64),
                   $5,'P0 Owner','owner',$5,'P0 Owner')`,
        [prId, s.aeId, s.suppPartyLinkId, s.periodId, s.principalId]
      );
      await db.adminExec.query(
        `INSERT INTO public.supplier_invoices (
           id, accounting_entity_id, document_number, status, party_link_id, fiscal_period_id,
           issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
           idempotency_key, request_hash, entity_name_snapshot,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,'PINV-P0A-1','posted',$3,$4,'2026-02-10','2026-03-10','USD',1.000000,4000,0,4000,
                   'idem-p0a-pinv',repeat('h',64),'Entity P0',$5,'P0 Owner','owner',$5,'P0 Owner')`,
        [supId, s.aeId, s.suppPartyLinkId, s.periodId, s.principalId]
      );
      await db.adminExec.query(
        `INSERT INTO public.payments (
           id, accounting_entity_id, document_number, party_link_id, payment_date,
           currency_code, exchange_rate, amount_minor, status, idempotency_key, request_hash,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,'PAY-P0A-1',$3,'2026-02-10','USD',1.000000,1500,'posted','idem-p0a-pay',repeat('i',64),
                   $4,'P0 Owner','owner',$4,'P0 Owner')`,
        [payId, s.aeId, s.suppPartyLinkId, s.principalId]
      );
      await db.adminExec.query(
        `INSERT INTO public.fx_revaluation_runs (
           id, accounting_entity_id, fiscal_period_id, revaluation_date,
           gain_loss_base_minor, journal_entry_id, created_by_user_id, created_by_name
         ) VALUES ($1,$2,$3,'2026-02-28',100,$4,$5,'P0 Owner')`,
        [fxId, s.aeId, s.periodId, jeFx, s.principalId]
      );

      // 4. Test posted immutability across ALL 3 execution contexts: mizan_app, mizan_internal, and direct superuser/owner!
      const targets: Array<{ tbl: string; id: string; amtCol: string; hasStatus: boolean }> = [
        { tbl: "sales_invoices", id: draftInvId, amtCol: "grand_total_minor", hasStatus: true },
        { tbl: "debit_notes", id: dnId, amtCol: "amount_minor", hasStatus: true },
        { tbl: "sales_returns", id: srId, amtCol: "total_minor", hasStatus: true },
        { tbl: "purchase_returns", id: prId, amtCol: "total_minor", hasStatus: true },
        { tbl: "supplier_invoices", id: supId, amtCol: "grand_total_minor", hasStatus: true },
        { tbl: "payments", id: payId, amtCol: "amount_minor", hasStatus: true },
        { tbl: "fx_revaluation_runs", id: fxId, amtCol: "gain_loss_base_minor", hasStatus: false },
      ];

      for (const roleMode of ["mizan_app", "mizan_internal", "owner_direct"] as const) {
        const execUnderRole = async (sql: string, params?: readonly unknown[]) => {
          return db.runner.withTransaction(async (tx) => {
            if (roleMode !== "owner_direct") {
              await tx.query(`SET LOCAL ROLE ${roleMode}`);
              await tx.query("SELECT set_config('app.accounting_entity_id', $1, true)", [s.aeId]);
            }
            return tx.query(sql, params);
          });
        };

        for (const t of targets) {
          // Financial edit MUST fail
          await assert.rejects(
            () => execUnderRole(`UPDATE public.${t.tbl} SET ${t.amtCol} = 999999 WHERE id = $1`, [t.id]),
            /POSTED_DOCUMENT_IMMUTABLE|APPEND_ONLY_VIOLATION|permission denied/i,
            `${roleMode} must NOT edit posted ${t.tbl}`
          );
          if (t.hasStatus) {
            // Reopen to draft MUST fail
            await assert.rejects(
              () => execUnderRole(`UPDATE public.${t.tbl} SET status = 'draft' WHERE id = $1`, [t.id]),
              /POSTED_DOCUMENT_IMMUTABLE|APPEND_ONLY_VIOLATION|permission denied/i,
              `${roleMode} must NOT reopen posted ${t.tbl} to draft`
            );
            // In-place status = 'reversed' mutation MUST fail
            await assert.rejects(
              () => execUnderRole(`UPDATE public.${t.tbl} SET status = 'reversed' WHERE id = $1`, [t.id]),
              /POSTED_DOCUMENT_IMMUTABLE|APPEND_ONLY_VIOLATION|permission denied/i,
              `${roleMode} must NOT mutate posted ${t.tbl} in-place to status='reversed'`
            );
          }
          // DELETE MUST fail
          await assert.rejects(
            () => execUnderRole(`DELETE FROM public.${t.tbl} WHERE id = $1`, [t.id]),
            /APPEND_ONLY_VIOLATION|permission denied/i,
            `${roleMode} must NOT DELETE posted ${t.tbl}`
          );
          // TRUNCATE CASCADE MUST fail (permission denied for app/internal; BEFORE TRUNCATE trigger for owner/superuser)
          await assert.rejects(
            () => execUnderRole(`TRUNCATE TABLE public.${t.tbl} CASCADE`),
            /APPEND_ONLY_VIOLATION|permission denied|must be owner/i,
            `${roleMode} must NOT TRUNCATE CASCADE ${t.tbl}`
          );
        }
      }

      // 5. Child line UPDATE on posted sales_invoice MUST fail
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, s.aeId, (tx) =>
            tx.query(`UPDATE public.sales_invoice_lines SET line_gross_minor = 1 WHERE sales_invoice_id = $1`, [draftInvId])
          ),
        /POSTED_DOCUMENT_IMMUTABLE/
      );

      // 6. Independent Reversal Document (reversal_of_id) SUCCEEDS while original stays untouched, and blocks double reversal!
      const dnRevId = randomUUID();
      const jeDnRev = await postBalancedGl(db.runner, s, 12, s.expAccId, s.apAccId, 3000n, "DN Reversal");
      await withTenantAppTransaction(db.runner, s.aeId, async (tx) => {
        await tx.query(
          `INSERT INTO public.debit_notes (
             id, accounting_entity_id, site_id, document_number, party_link_id, fiscal_period_id,
             issue_date, currency_code, exchange_rate, amount_minor, base_amount_minor, status, reason,
             journal_entry_id, reversal_of_id, idempotency_key, request_hash, entity_name_snapshot,
             created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
           ) VALUES ($1,$2,$3,'DN-P0A-1-REV',$4,$5,'2026-02-11','USD',1.000000,3000,3000,'posted','Reversal of DN-P0A-1',
                     $6,$7,'idem-p0a-dn-rev',repeat('r',64),'Entity P0',$8,'P0 Owner','owner',$8,'P0 Owner')`,
          [dnRevId, s.aeId, s.siteId, s.suppPartyLinkId, s.periodId, jeDnRev, dnId, s.principalId]
        );
      });

      // Second reversal of same original MUST fail (UNIQUE reversal_of_id)
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, s.aeId, (tx) =>
            tx.query(
              `INSERT INTO public.debit_notes (
                 id, accounting_entity_id, site_id, document_number, party_link_id, fiscal_period_id,
                 issue_date, currency_code, exchange_rate, amount_minor, base_amount_minor, status, reason,
                 journal_entry_id, reversal_of_id, idempotency_key, request_hash, entity_name_snapshot,
                 created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
               ) VALUES ($1,$2,$3,'DN-P0A-1-REV2',$4,$5,'2026-02-12','USD',1.000000,3000,3000,'posted','Duplicate reversal',
                         $6,$7,'idem-p0a-dn-rev2',repeat('x',64),'Entity P0',$8,'P0 Owner','owner',$8,'P0 Owner')`,
              [randomUUID(), s.aeId, s.siteId, s.suppPartyLinkId, s.periodId, jeDnRev, dnId, s.principalId]
            )
          ),
        /duplicate key|uq_debit_notes_reversal_of/i
      );

      // Reversing a reversal MUST fail (DOUBLE_REVERSAL_FORBIDDEN)
      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, s.aeId, (tx) =>
            tx.query(
              `INSERT INTO public.debit_notes (
                 id, accounting_entity_id, site_id, document_number, party_link_id, fiscal_period_id,
                 issue_date, currency_code, exchange_rate, amount_minor, base_amount_minor, status, reason,
                 journal_entry_id, reversal_of_id, idempotency_key, request_hash, entity_name_snapshot,
                 created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
               ) VALUES ($1,$2,$3,'DN-P0A-REV-OF-REV',$4,$5,'2026-02-12','USD',1.000000,3000,3000,'posted','Double reversal',
                         $6,$7,'idem-p0a-dn-rev3',repeat('y',64),'Entity P0',$8,'P0 Owner','owner',$8,'P0 Owner')`,
              [randomUUID(), s.aeId, s.siteId, s.suppPartyLinkId, s.periodId, jeDnRev, dnRevId, s.principalId]
            )
          ),
        /DOUBLE_REVERSAL_FORBIDDEN/
      );
    } finally {
      await db.close();
    }
  });

  it("P0-B: reconciles multi-currency & multi-scale (0, 2, 3) AR/AP/Cash using historical rates and fails closed on missing/ambiguous config", async () => {
    const db = await createIsolatedDb("p0b");
    try {
      await runForwardOnlyMigrations(db.adminExec);
      const s = await seedBaseTenant(db.adminExec);

      // --- AR Multi-Currency (USD base scale 2; EUR scale 2; JPY scale 0; KWD scale 3) ---
      // 1. EUR Sales Invoice: 100.00 EUR (10000 minor, scale 2) @ 1.125000 => 11250 USD minor
      // 2. JPY Sales Invoice: 10,000 JPY (10000 minor, scale 0) @ 0.006750 => 6750 USD minor
      // 3. KWD Sales Return: 1.000 KWD (1000 minor, scale 3) @ 3.265000 => 326.5 -> ROUND_HALF_AWAY_FROM_ZERO = 327 USD minor
      // 4. EUR Cash Receipt (40.00 EUR @ 1.125000 => 4500 USD minor) allocated to EUR Invoice (4000 EUR minor => 4500 USD minor)
      // Expected AR Base = 11250 + 6750 - 327 - 4500 = 13173 USD minor (naive cross-currency sum would be 15000!)
      const sinvEur = randomUUID();
      const sinvJpy = randomUUID();
      const crEur = randomUUID();

      await postBalancedGl(db.runner, s, 21, s.arAccId, s.revAccId, 11250n, "AR EUR Inv");
      await postBalancedGl(db.runner, s, 22, s.arAccId, s.revAccId, 6750n, "AR JPY Inv");
      await postBalancedGl(db.runner, s, 23, s.revAccId, s.arAccId, 327n, "AR KWD Return");
      await postBalancedGl(db.runner, s, 24, s.cashAccId, s.arAccId, 4500n, "AR EUR Receipt Alloc");

      await db.adminExec.query(
        `INSERT INTO public.sales_invoices (
           id, accounting_entity_id, document_number, status, party_link_id, fiscal_period_id,
           issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
           idempotency_key, request_hash, entity_name_snapshot,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES
           ($1,$3,'SINV-EUR-1','posted',$4,$5,'2026-02-01','2026-03-01','EUR',1.125000,10000,0,10000,'idem-ar-1',repeat('1',64),'Entity P0',$6,'P0 Owner','owner',$6,'P0 Owner'),
           ($2,$3,'SINV-JPY-1','posted',$4,$5,'2026-02-01','2026-03-01','JPY',0.006750,10000,0,10000,'idem-ar-2',repeat('2',64),'Entity P0',$6,'P0 Owner','owner',$6,'P0 Owner')`,
        [sinvEur, sinvJpy, s.aeId, s.custPartyLinkId, s.periodId, s.principalId]
      );
      await db.adminExec.query(
        `INSERT INTO public.sales_returns (
           accounting_entity_id, document_number, party_link_id, fiscal_period_id, return_date,
           currency_code, exchange_rate, total_minor, status, reason, idempotency_key, request_hash,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,'SR-KWD-1',$2,$3,'2026-02-02','KWD',3.265000,1000,'posted','KWD sales return','idem-ar-3',repeat('3',64),$4,'P0 Owner','owner',$4,'P0 Owner')`,
        [s.aeId, s.custPartyLinkId, s.periodId, s.principalId]
      );
      await db.adminExec.query(
        `INSERT INTO public.cash_receipts (
           id, accounting_entity_id, document_number, receipt_date,
           currency_code, exchange_rate, amount_minor, idempotency_key, request_hash,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,'CR-EUR-1','2026-02-03','EUR',1.125000,4000,'idem-ar-4',repeat('4',64),$3,'P0 Owner','owner',$3,'P0 Owner')`,
        [crEur, s.aeId, s.principalId]
      );
      await db.adminExec.query(
        `INSERT INTO public.invoice_payment_allocations (accounting_entity_id, sales_invoice_id, cash_receipt_id, allocated_minor, created_by_user_id)
         VALUES ($1, $2, $3, 4000, $4)`,
        [s.aeId, sinvEur, crEur, s.principalId]
      );

      // --- AP & Cash Multi-Currency ---
      // 1. EUR Supplier Invoice: 200.00 EUR (20000 minor, scale 2) @ 1.100000 => 22000 USD minor
      // 2. JPY Purchase Return: 5,000 JPY (5000 minor, scale 0) @ 0.007000 => 3500 USD minor
      // 3. KWD Debit Note: 2.000 KWD (2000 minor, scale 3) @ 3.250000 => 650 USD minor
      // 4. KWD Supplier Payment: 1.000 KWD (1000 minor, scale 3) @ 3.250000 => 325 USD minor
      // Expected AP Base = 22000 - 3500 - 650 - 325 = 17525 USD minor
      // Expected Cash Base = 4500 (EUR receipt) - 325 (KWD payment) = 4175 USD minor
      const jeDnAp = await postBalancedGl(db.runner, s, 25, s.apAccId, s.expAccId, 650n, "AP KWD DN");
      await postBalancedGl(db.runner, s, 26, s.expAccId, s.apAccId, 22000n, "AP EUR Bill");
      await postBalancedGl(db.runner, s, 27, s.apAccId, s.expAccId, 3500n, "AP JPY Purchase Return");
      await postBalancedGl(db.runner, s, 28, s.apAccId, s.cashAccId, 325n, "AP KWD Payment");

      await db.adminExec.query(
        `INSERT INTO public.supplier_invoices (
           accounting_entity_id, document_number, status, party_link_id, fiscal_period_id,
           issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
           idempotency_key, request_hash, entity_name_snapshot,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,'PINV-EUR-1','posted',$2,$3,'2026-02-01','2026-03-01','EUR',1.100000,20000,0,20000,'idem-ap-1',repeat('5',64),'Entity P0',$4,'P0 Owner','owner',$4,'P0 Owner')`,
        [s.aeId, s.suppPartyLinkId, s.periodId, s.principalId]
      );
      await db.adminExec.query(
        `INSERT INTO public.purchase_returns (
           accounting_entity_id, document_number, party_link_id, fiscal_period_id, return_date,
           currency_code, exchange_rate, total_minor, status, reason, idempotency_key, request_hash,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,'PR-JPY-1',$2,$3,'2026-02-02','JPY',0.007000,5000,'posted','JPY purchase return','idem-ap-2',repeat('6',64),$4,'P0 Owner','owner',$4,'P0 Owner')`,
        [s.aeId, s.suppPartyLinkId, s.periodId, s.principalId]
      );
      await db.adminExec.query(
        `INSERT INTO public.debit_notes (
           accounting_entity_id, document_number, party_link_id, fiscal_period_id, issue_date,
           currency_code, exchange_rate, amount_minor, base_amount_minor, status, reason,
           journal_entry_id, idempotency_key, request_hash, entity_name_snapshot,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,'DN-KWD-1',$2,$3,'2026-02-03','KWD',3.250000,2000,650,'posted','KWD settlement rebate',
                   $4,'idem-ap-3',repeat('7',64),'Entity P0',$5,'P0 Owner','owner',$5,'P0 Owner')`,
        [s.aeId, s.suppPartyLinkId, s.periodId, jeDnAp, s.principalId]
      );
      await db.adminExec.query(
        `INSERT INTO public.payments (
           accounting_entity_id, document_number, party_link_id, payment_date,
           currency_code, exchange_rate, amount_minor, status, idempotency_key, request_hash,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,'PAY-KWD-1',$2,'2026-02-04','KWD',3.250000,1000,'posted','idem-ap-4',repeat('8',64),$3,'P0 Owner','owner',$3,'P0 Owner')`,
        [s.aeId, s.suppPartyLinkId, s.principalId]
      );

      // Append newer exchange_rates revisions with wildly different rates -> MUST NOT alter historical reconciliation!
      await db.adminExec.query(
        `INSERT INTO public.exchange_rates (
           accounting_entity_id, document_number, from_currency, to_currency, effective_date,
           rate, source, revision, created_by_user_id, created_by_name, created_by_role
         ) VALUES
           ($1, 'FX-NEW-1', 'EUR', 'USD', '2026-02-28', 2.999999, 'manual', 1, $2, 'P0 Owner', 'owner'),
           ($1, 'FX-NEW-2', 'JPY', 'USD', '2026-02-28', 0.500000, 'manual', 1, $2, 'P0 Owner', 'owner'),
           ($1, 'FX-NEW-3', 'KWD', 'USD', '2026-02-28', 9.000000, 'manual', 1, $2, 'P0 Owner', 'owner')`,
        [s.aeId, s.principalId]
      );

      const port = createPgPersistencePort(db.runner);
      const report = await port.getSubledgerReconciliation!({
        accountingEntityId: s.aeId,
        nowUtcIso: "2026-12-14T10:00:00.000Z",
      });
      assert.equal(report.overall_status, "RECONCILED");
      const ar = report.rows.find((r) => r.subledger_code === "AR")!;
      const ap = report.rows.find((r) => r.subledger_code === "AP")!;
      const cash = report.rows.find((r) => r.subledger_code === "CASH")!;
      assert.equal(ar.subledger_minor, "13173");
      assert.equal(ar.gl_minor, "13173");
      assert.equal(ar.reconciled, true);
      assert.equal(ap.subledger_minor, "17525");
      assert.equal(ap.gl_minor, "17525");
      assert.equal(ap.reconciled, true);
      assert.equal(cash.subledger_minor, "4175");
      assert.equal(cash.gl_minor, "4175");
      assert.equal(cash.reconciled, true);

      // --- Fail-Closed #1: Missing base currency (0 currencies with is_base = true) ---
      await db.adminExec.query(`UPDATE public.currencies SET is_base = false WHERE accounting_entity_id = $1`, [s.aeId]);
      const noBaseReport = await port.getSubledgerReconciliation!({
        accountingEntityId: s.aeId,
        nowUtcIso: "2026-12-14T10:01:00.000Z",
      });
      assert.equal(noBaseReport.overall_status, "UNRECONCILED_FAIL_CLOSED");
      assert.ok(noBaseReport.rows.every((r) => !r.reconciled && r.fail_closed_reason === "BASE_CURRENCY_MISSING_OR_AMBIGUOUS"));

      // --- Fail-Closed #2: Insert a posted invoice while base currency is missing -> base_amount_minor stays NULL! ---
      const missingFxInvId = randomUUID();
      await db.adminExec.query(
        `INSERT INTO public.sales_invoices (
           id, accounting_entity_id, document_number, status, party_link_id, fiscal_period_id,
           issue_date, due_date, currency_code, exchange_rate, subtotal_minor, tax_total_minor, grand_total_minor,
           idempotency_key, request_hash, entity_name_snapshot,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,'SINV-NOBASE-1','posted',$3,$4,'2026-02-10','2026-03-10','EUR',1.100000,1000,0,1000,'idem-nobase-1',repeat('z',64),'Entity P0',$5,'P0 Owner','owner',$5,'P0 Owner')`,
        [missingFxInvId, s.aeId, s.custPartyLinkId, s.periodId, s.principalId]
      );

      // Restore single base currency USD -> AR MUST STILL fail closed because SINV-NOBASE-1 has base_amount_minor IS NULL!
      await db.adminExec.query(
        `UPDATE public.currencies SET is_base = true WHERE accounting_entity_id = $1 AND code = 'USD'`,
        [s.aeId]
      );
      const missingBaseAmtReport = await port.getSubledgerReconciliation!({
        accountingEntityId: s.aeId,
        nowUtcIso: "2026-12-14T10:02:00.000Z",
      });
      assert.equal(missingBaseAmtReport.overall_status, "UNRECONCILED_FAIL_CLOSED");
      const arFail = missingBaseAmtReport.rows.find((r) => r.subledger_code === "AR")!;
      assert.equal(arFail.reconciled, false);
      assert.equal(arFail.fail_closed_reason, "MISSING_HISTORICAL_FX_OR_CURRENCY_SCALE");

      // --- Fail-Closed #3: Ambiguous base currency (2 currencies with is_base = true) ---
      await db.adminExec.query(
        `UPDATE public.currencies SET is_base = true WHERE accounting_entity_id = $1 AND code = 'EUR'`,
        [s.aeId]
      );
      const ambigReport = await port.getSubledgerReconciliation!({
        accountingEntityId: s.aeId,
        nowUtcIso: "2026-12-14T10:03:00.000Z",
      });
      assert.equal(ambigReport.overall_status, "UNRECONCILED_FAIL_CLOSED");
      assert.ok(ambigReport.rows.every((r) => !r.reconciled && r.fail_closed_reason === "BASE_CURRENCY_MISSING_OR_AMBIGUOUS"));
    } finally {
      await db.close();
    }
  });

  it("P0-C: prevents BIGINT intermediate overflow in v_reconciliation_inventory, enforces HALF_AWAY_FROM_ZERO rounding, and explicitly fails on final INT64 overflow", async () => {
    const db = await createIsolatedDb("p0c");
    try {
      await runForwardOnlyMigrations(db.adminExec);
      const s = await seedBaseTenant(db.adminExec);

      // 1. Rounding boundary cases (symmetric HALF_AWAY_FROM_ZERO):
      //    Layer A: 15 * 1 / 10^1 = 1.5 -> MUST round to 2 (not truncated to 1)
      //    Layer B: 25 * 1 / 10^1 = 2.5 -> MUST round to 3 (not banker's half-even 2)
      //    Total = 5
      await db.adminExec.query(
        `INSERT INTO public.inventory_fifo_layers (
           accounting_entity_id, warehouse_id, item_id, initial_qty_scaled, remaining_qty_scaled, unit_scale, unit_cost_minor
         ) VALUES
           ($1, $2, $3, 15, 15, 1, 1),
           ($1, $2, $3, 25, 25, 1, 1)`,
        [s.aeId, s.warehouseId, s.itemId]
      );
      await postBalancedGl(db.runner, s, 30, s.invAccId, s.cashAccId, 5n, "Rounding layers");

      const r1 = await withTenantAppTransaction(db.runner, s.aeId, (tx) =>
        tx.query<{ subledger_minor: string; gl_minor: string; variance_minor: string; reconciled: boolean }>(
          `SELECT subledger_minor::text, gl_minor::text, variance_minor::text, reconciled FROM public.v_reconciliation_inventory`
        )
      );
      assert.equal(r1.rows[0]!.subledger_minor, "5");
      assert.equal(r1.rows[0]!.variance_minor, "0");
      assert.equal(r1.rows[0]!.reconciled, true);

      // 2. Huge intermediate product > 2^63 - 1 whose divided result fits in BIGINT:
      //    remaining_qty_scaled = 500_000_000_000 (5e11), unit_cost_minor = 100_000_000 (1e8), unit_scale = 4 (1e4)
      //    Intermediate product = 5e19 > 9.223e18 (would crash 0008 with BIGINT overflow!)
      //    Divided exact result = 5_000_000_000_000_000 (5e15, fits easily in BIGINT)
      await db.adminExec.query(
        `INSERT INTO public.inventory_fifo_layers (
           accounting_entity_id, warehouse_id, item_id, initial_qty_scaled, remaining_qty_scaled, unit_scale, unit_cost_minor
         ) VALUES ($1, $2, $3, 500000000000, 500000000000, 4, 100000000)`,
        [s.aeId, s.warehouseId, s.itemId]
      );
      await postBalancedGl(db.runner, s, 31, s.invAccId, s.cashAccId, 5000000000000000n, "Huge intermediate FIFO layer");

      const r2 = await withTenantAppTransaction(db.runner, s.aeId, (tx) =>
        tx.query<{ subledger_minor: string; gl_minor: string; variance_minor: string; reconciled: boolean }>(
          `SELECT subledger_minor::text, gl_minor::text, variance_minor::text, reconciled FROM public.v_reconciliation_inventory`
        )
      );
      assert.equal(r2.rows[0]!.subledger_minor, "5000000000000005");
      assert.equal(r2.rows[0]!.gl_minor, "5000000000000005");
      assert.equal(r2.rows[0]!.variance_minor, "0");
      assert.equal(r2.rows[0]!.reconciled, true);

      // 3. Final total exceeding signed 64-bit BIGINT maximum (9_223_372_036_854_775_807) MUST fail explicitly!
      //    Two layers each worth 6_000_000_000_000_000_000 (6e18) => sum = 1.2e19 > MAX_INT64
      await db.adminExec.query(
        `INSERT INTO public.inventory_fifo_layers (
           accounting_entity_id, warehouse_id, item_id, initial_qty_scaled, remaining_qty_scaled, unit_scale, unit_cost_minor
         ) VALUES
           ($1, $2, $3, 60000000000000, 60000000000000, 2, 10000000),
           ($1, $2, $3, 60000000000000, 60000000000000, 2, 10000000)`,
        [s.aeId, s.warehouseId, s.itemId]
      );

      await assert.rejects(
        () =>
          withTenantAppTransaction(db.runner, s.aeId, (tx) =>
            tx.query(`SELECT * FROM public.v_reconciliation_inventory`)
          ),
        /INVENTORY_VALUATION_OVERFLOW/
      );

      // Verify HTTP endpoint maps INVENTORY_VALUATION_OVERFLOW cleanly to HTTP 422 VALIDATION_FAILED (not opaque 500)
      const { privateKey, publicKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
      });
      const fbUidRes = await db.adminExec.query<{ firebase_uid: string }>(
        `SELECT firebase_uid FROM public.principals WHERE id = $1`,
        [s.principalId]
      );
      const now = Math.floor(Date.now() / 1000);
      const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "k-p0c" })).toString("base64url");
      const p = Buffer.from(
        JSON.stringify({
          aud: "mizan-p0c",
          iss: "https://securetoken.google.com/mizan-p0c",
          sub: fbUidRes.rows[0]!.firebase_uid,
          email: "p0@mizan.test",
          iat: now - 10,
          auth_time: now - 10,
          exp: now + 3600,
          firebase: { sign_in_provider: "password" },
        })
      ).toString("base64url");
      const signer = createSign("RSA-SHA256");
      signer.update(`${h}.${p}`);
      signer.end();
      const bearer = `Bearer ${h}.${p}.${signer.sign(privateKey).toString("base64url")}`;

      const app = createMizanBackendApp({
        tokenVerifier: new FirebaseIdTokenVerifier({
          projectId: "mizan-p0c",
          keyResolver: createStaticPublicKeyResolver({ "k-p0c": publicKey }),
        }),
        membershipStore: createPgMembershipStore(db.runner),
        persistence: createPgPersistencePort(db.runner),
        clock: { nowUtcIso: () => "2026-12-14T10:05:00.000Z" },
      });

      const httpRes = await app.request(`/api/v1/entities/${s.aeId}/reconciliation/subledger-to-gl`, {
        method: "GET",
        headers: { Authorization: bearer },
      });
      assert.equal(httpRes.status, 422);
      const httpJson = (await httpRes.json()) as { error: { code: string; message: string } };
      assert.equal(httpJson.error.code, "VALIDATION_FAILED");
      assert.match(httpJson.error.message, /INVENTORY_VALUATION_OVERFLOW/);
    } finally {
      await db.close();
    }
  });
});
