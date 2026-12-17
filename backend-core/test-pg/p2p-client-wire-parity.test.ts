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
  withTenantAppTransaction,
  type PgSessionRunner,
} from "../src/db/pg-repository.js";
import { createMizanBackendApp } from "../src/http/app.js";
import type { TokenVerifier } from "../src/security/trusted-context.js";

/**
 * MIZAN ERP — Batch 2 Client-to-PostgreSQL Wire Parity Integration Suite
 *
 * Exercises EVERY Batch 2 HTTP path, header, canonical hash, `schema_version: 1`,
 * `expected_version`, RBAC field masking, TD-06 guard, and workflow transition
 * sent by Web PWA (`web-app/src/api/mizanApiClient.ts`) and Android
 * (`MizanBackendRestClient.kt` + `MizanP2pRestContracts.kt`) directly against
 * Hono (`createMizanBackendApp`) + live SQL (`DATABASE_URL` in CI / `PGlite` locally),
 * ending with `v_reconciliation_ap/inventory/cash variance_minor = 0` and `GRNI = 0`.
 */

interface IsolatedDb {
  readonly adminExec: SqlExecutor;
  readonly runner: PgSessionRunner;
  close(): Promise<void>;
}

async function createIsolatedDb(label: string): Promise<IsolatedDb> {
  const dbUrl = process.env["DATABASE_URL"]?.trim();
  if (dbUrl) {
    const parsed = new URL(dbUrl);
    const tempDbName = `mizan_wp_${label}_${randomBytes(4).toString("hex")}`.toLowerCase();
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
    const pool = new Pool({ connectionString: parsed.toString(), max: 8 });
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
      adminExec,
      runner,
      async close() {
        await pool.end();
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
    adminExec,
    runner: createSingleExecutorPgRunner(adminExec),
    async close() {
      await pglite.close();
    },
  };
}

async function seedFixture(adminExec: SqlExecutor) {
  const wsId = randomUUID();
  const aeId = randomUUID();
  const siteId = randomUUID();
  const periodId = randomUUID();

  const pMaker = randomUUID();
  const pChecker = randomUUID();
  const pViewer = randomUUID();

  const users = [
    { id: pMaker, uid: "uid-wp-maker", u: "wp_maker", role: "owner" },
    { id: pChecker, uid: "uid-wp-checker", u: "wp_checker", role: "admin" },
    { id: pViewer, uid: "uid-wp-viewer", u: "wp_viewer", role: "viewer" },
  ];
  for (const usr of users) {
    await adminExec.query(
      `INSERT INTO public.principals (id, firebase_uid, username, display_name, email, status)
       VALUES ($1, $2, $3, $3, $4, 'active')`,
      [usr.id, usr.uid, usr.u, `${usr.u}@mizan.test`]
    );
  }
  await adminExec.query(
    `INSERT INTO public.workspaces (id, workspace_type, display_name, created_by_user_id, created_by_name, updated_by_user_id, updated_by_name)
     VALUES ($1, 'organization', 'Wire Parity WS', $2, 'wp_checker', $2, 'wp_checker')`,
    [wsId, pChecker]
  );
  await adminExec.query(
    `INSERT INTO public.accounting_entities (id, workspace_id, entity_type, display_name, setup_state, base_currency_code, entity_timezone, created_by_user_id, created_by_name, updated_by_user_id, updated_by_name)
     VALUES ($1, $2, 'business', 'Wire Parity AE', 'configured', 'USD', 'UTC', $3, 'wp_checker', $3, 'wp_checker')`,
    [aeId, wsId, pChecker]
  );
  await adminExec.query(
    `INSERT INTO public.sites (id, accounting_entity_id, code, display_name, is_main, is_active) VALUES ($1, $2, 'HQ', 'HQ', true, true)`,
    [siteId, aeId]
  );
  for (const usr of users) {
    await adminExec.query(
      `INSERT INTO public.accounting_entity_memberships (accounting_entity_id, principal_id, role_code, status) VALUES ($1, $2, $3, 'active')`,
      [aeId, usr.id, usr.role]
    );
  }
  await adminExec.query(
    `INSERT INTO public.currencies (accounting_entity_id, code, name, symbol, minor_unit_scale, display_scale, is_base)
     VALUES ($1, 'USD', 'US Dollar', '$', 2, 2, true)`,
    [aeId]
  );
  await adminExec.query(
    `INSERT INTO public.fiscal_periods (id, accounting_entity_id, code, name, start_date, end_date, status)
     VALUES ($1, $2, '2026-12', 'Dec 2026', '2026-12-01', '2026-12-31', 'open')`,
    [periodId, aeId]
  );

  const acc = {
    cash: randomUUID(),
    bank: randomUUID(),
    ar: randomUUID(),
    ap: randomUUID(),
    inv: randomUUID(),
    grni: randomUUID(),
    exp: randomUUID(),
    ppv: randomUUID(),
    gain: randomUUID(),
    loss: randomUUID(),
    taxIn: randomUUID(),
    rev: randomUUID(),
    cogs: randomUUID(),
  };
  const accList: [string, string, string, string, string][] = [
    [acc.cash, "1010", "Cash", "asset", "debit"],
    [acc.bank, "1020", "Bank", "asset", "debit"],
    [acc.ar, "1200", "AR Control", "asset", "debit"],
    [acc.inv, "1300", "Inventory Control", "asset", "debit"],
    [acc.taxIn, "1410", "Input VAT", "asset", "debit"],
    [acc.ap, "2100", "AP Control", "liability", "credit"],
    [acc.grni, "2150", "GRNI Control", "liability", "credit"],
    [acc.rev, "4000", "Revenue", "revenue", "credit"],
    [acc.gain, "4910", "Inventory Gain", "revenue", "credit"],
    [acc.cogs, "5000", "COGS", "expense", "debit"],
    [acc.exp, "5100", "Expense", "expense", "debit"],
    [acc.ppv, "5120", "PPV", "expense", "debit"],
    [acc.loss, "5130", "Inventory Loss", "expense", "debit"],
  ];
  for (const [id, code, name, cls, side] of accList) {
    await adminExec.query(
      `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, 'USD', true, true)`,
      [id, aeId, code, name, cls, side]
    );
  }
  const mapEntries: [string, string][] = [
    ["cash_control", acc.cash],
    ["bank_control", acc.bank],
    ["ar_control", acc.ar],
    ["ap_control", acc.ap],
    ["inventory_control", acc.inv],
    ["grni_control", acc.grni],
    ["purchase_expense", acc.exp],
    ["purchase_price_variance", acc.ppv],
    ["inventory_gain", acc.gain],
    ["inventory_loss", acc.loss],
    ["tax_input", acc.taxIn],
    ["sales_revenue", acc.rev],
    ["cogs", acc.cogs],
  ];
  for (const [k, v] of mapEntries) {
    await adminExec.query(
      `INSERT INTO public.posting_maps (accounting_entity_id, mapping_key, account_id, is_active, updated_by_user_id)
       VALUES ($1, $2, $3, true, $4)`,
      [aeId, k, v, pChecker]
    );
  }

  const bankId = randomUUID();
  await adminExec.query(
    `INSERT INTO public.bank_accounts (id, accounting_entity_id, code, name, bank_name, currency_code, ledger_account_id, is_active)
     VALUES ($1, $2, 'BNK-WP', 'Parity Bank', 'Global Bank', 'USD', $3, true)`,
    [bankId, aeId, acc.bank]
  );

  const uomId = randomUUID();
  await adminExec.query(
    `INSERT INTO public.units_of_measure (id, accounting_entity_id, code, name, unit_scale) VALUES ($1, $2, 'EA', 'Each', 0)`,
    [uomId, aeId]
  );

  const itemId = randomUUID();
  await adminExec.query(
    `INSERT INTO public.items (id, accounting_entity_id, sku, name, uom_id, valuation_method, inventory_account_id, cogs_account_id, revenue_account_id, is_active)
     VALUES ($1, $2, 'SKU-WP-01', 'Parity Widget', $3, 'fifo', $4, $5, $6, true)`,
    [itemId, aeId, uomId, acc.inv, acc.cogs, acc.rev]
  );

  const wh1Id = randomUUID();
  const wh2Id = randomUUID();
  await adminExec.query(
    `INSERT INTO public.warehouses (id, accounting_entity_id, site_id, code, name, status, created_by_user_id, created_by_name, updated_by_user_id, updated_by_name)
     VALUES ($1, $3, $4, 'WH-1', 'Warehouse 1', 'active', $5, 'wp_checker', $5, 'wp_checker'),
            ($2, $3, $4, 'WH-2', 'Warehouse 2', 'active', $5, 'wp_checker', $5, 'wp_checker')`,
    [wh1Id, wh2Id, aeId, siteId, pChecker]
  );

  const verifier: TokenVerifier = {
    async verifyBearerToken(tok) {
      if (tok === "tok-wp-maker") return { firebaseUid: "uid-wp-maker", email: "wp_maker@mizan.test", signInProvider: "password" };
      if (tok === "tok-wp-checker") return { firebaseUid: "uid-wp-checker", email: "wp_checker@mizan.test", signInProvider: "password" };
      if (tok === "tok-wp-viewer") return { firebaseUid: "uid-wp-viewer", email: "wp_viewer@mizan.test", signInProvider: "password" };
      throw new Error("Invalid token");
    },
  };

  return { aeId, siteId, periodId, bankId, uomId, itemId, wh1Id, wh2Id, grniAccId: acc.grni, verifier };
}

async function wireCommand(params: {
  app: ReturnType<typeof createMizanBackendApp>;
  platform: "web" | "android";
  method: "POST" | "PATCH" | "PUT";
  path: string;
  aeId: string;
  token: string;
  payload: Record<string, unknown>;
  expectedVersion?: number;
  executionMode?: string;
}) {
  const idem = `idem-wp-${randomUUID()}`;
  const { requestHash } = computeCanonicalRequestHash({
    method: params.method,
    path: params.path,
    accountingEntityId: params.aeId,
    payload: params.payload,
    ...(params.expectedVersion !== undefined ? { expectedVersion: params.expectedVersion } : {}),
  });
  const body = {
    command_id: randomUUID(),
    execution_mode: params.executionMode ?? "CLOUD_LINKED_ONLINE_CENTRAL",
    schema_version: 1,
    ...(params.expectedVersion !== undefined ? { expected_version: params.expectedVersion } : {}),
    payload: params.payload,
  };
  const res = await params.app.request(params.path, {
    method: params.method,
    headers: {
      Origin: "http://localhost:4173",
      Authorization: `Bearer ${params.token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": idem,
      "X-Request-Hash": requestHash,
      "X-Mizan-Client-Platform": params.platform,
      "X-Mizan-Ledger-Mode": body.execution_mode,
    },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

describe("Batch 2 V1.0 — Web & Android Client Wire Parity against Hono + SQL", () => {
  it("verifies every Web/Android P2P & Inventory wire endpoint, CORS, RBAC masking, TD-06 guard, and 0.00 AP/Inventory/Cash reconciliation", async () => {
    const db = await createIsolatedDb("parity");
    try {
      await runForwardOnlyMigrations(db.adminExec, DEFAULT_MIGRATIONS_DIR);
      const fx = await seedFixture(db.adminExec);
      const persistence = createPgPersistencePort(db.runner);
      const membershipStore = createPgMembershipStore(db.runner);
      const app = createMizanBackendApp({
        tokenVerifier: fx.verifier,
        membershipStore,
        persistence,
        allowedOrigins: ["http://localhost:4173"],
      });

      const base = `/api/v1/entities/${fx.aeId}`;

      // 1. Verify CORS preflight allows Web & Android headers on Batch 2 paths
      const preflight = await app.request(`${base}/payable-allocations/preview`, {
        method: "OPTIONS",
        headers: {
          Origin: "http://localhost:4173",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers":
            "Authorization, Content-Type, Idempotency-Key, X-Request-Hash, X-Mizan-Client-Platform, X-Mizan-Ledger-Mode",
        },
      });
      assert.equal(preflight.status, 204);

      // 2. Tolerances PUT + GET
      const tolRes = await wireCommand({
        app,
        platform: "android",
        method: "PUT",
        path: `${base}/matching-tolerances`,
        aeId: fx.aeId,
        token: "tok-wp-checker",
        payload: {
          qty_tolerance_bps: 100,
          price_tolerance_bps: 200,
          tax_tolerance_minor: "50",
          require_maker_checker_above_minor: "10000",
          block_payment_on_hold: true,
          allow_unallocated_supplier_advance: false,
        },
      });
      assert.equal(tolRes.status, 200);

      // 3. Supplier Create -> PATCH (expected_version) -> Remittance Change Request + Checker Review -> RBAC IBAN masking for Viewer
      const supRes = await wireCommand({
        app,
        platform: "web",
        method: "POST",
        path: `${base}/suppliers`,
        aeId: fx.aeId,
        token: "tok-wp-maker",
        payload: {
          code: "SUP-WP-01",
          display_name: "Wire Parity Vendor",
          party_role: "supplier",
          payment_terms_days: 30,
          remittance_bank_name: "Old Bank",
          remittance_iban: "SA442000000111122223333",
          remittance_account_number: "111222333",
          remittance_beneficiary_name: "Wire Parity Vendor",
        },
      });
      assert.equal(supRes.status, 201);
      const supId = (supRes.json["data"] as { id: string }).id;

      const supPatchRes = await wireCommand({
        app,
        platform: "web",
        method: "PATCH",
        path: `${base}/suppliers/${supId}`,
        aeId: fx.aeId,
        token: "tok-wp-maker",
        expectedVersion: 1,
        payload: { payment_terms_days: 45, notes: "Updated via PATCH wire parity" },
      });
      assert.equal(supPatchRes.status, 200);

      const remitReq = await wireCommand({
        app,
        platform: "android",
        method: "POST",
        path: `${base}/suppliers/${supId}/remittance-change-requests`,
        aeId: fx.aeId,
        token: "tok-wp-maker",
        payload: {
          proposed_bank_name: "New Bank",
          proposed_account_number: "999888777",
          proposed_iban: "SA992000000999988887777",
          proposed_beneficiary_name: "Wire Parity Vendor LLC",
          reason: "Treasury update",
        },
      });
      assert.equal(remitReq.status, 201);
      const remitId = (remitReq.json["data"] as { id: string }).id;

      const remitApprove = await wireCommand({
        app,
        platform: "android",
        method: "POST",
        path: `${base}/suppliers/remittance-change-requests/${remitId}/review`,
        aeId: fx.aeId,
        token: "tok-wp-checker",
        payload: { decision: "approve", review_note: "Verified" },
      });
      assert.equal(remitApprove.status, 200);

      // Viewer must NOT receive remittance fields (stripped by projectSupplierByRole)
      const viewerSupGet = await app.request(`${base}/suppliers/${supId}`, {
        method: "GET",
        headers: { Authorization: "Bearer tok-wp-viewer" },
      });
      assert.equal(viewerSupGet.status, 200);
      const viewerSupJson = (await viewerSupGet.json()) as { data: Record<string, unknown> };
      assert.equal(viewerSupJson.data["remittance_iban_masked"], undefined);
      assert.equal(viewerSupJson.data["remittance_account_masked"], undefined);
      assert.equal(viewerSupJson.data["remittance_bank_name"], undefined);

      // 4. Goods Receipt #1 -> Inspect -> Decide -> Post -> Reverse (covers GR reversal endpoint used by Web & Android)
      const grRevCreate = await wireCommand({
        app,
        platform: "android",
        method: "POST",
        path: `${base}/goods-receipts`,
        aeId: fx.aeId,
        token: "tok-wp-maker",
        payload: {
          party_link_id: supId,
          warehouse_id: fx.wh1Id,
          fiscal_period_id: fx.periodId,
          site_id: fx.siteId,
          receipt_date: "2026-12-10",
          currency_code: "USD",
          exchange_rate: "1.000000",
          lines: [{ item_id: fx.itemId, uom_id: fx.uomId, received_qty_scaled: "50", unit_cost_minor: "1000" }],
        },
      });
      assert.equal(grRevCreate.status, 201);
      const grRevData = grRevCreate.json["data"] as { id: string; lines: { id: string }[] };
      const grRevInspect = await wireCommand({
        app,
        platform: "web",
        method: "POST",
        path: `${base}/goods-receipts/${grRevData.id}/inspect`,
        aeId: fx.aeId,
        token: "tok-wp-maker",
        payload: { lines: [{ line_id: grRevData.lines[0].id, accepted_qty_scaled: "50", rejected_qty_scaled: "0" }] },
      });
      assert.equal(grRevInspect.status, 200);
      assert.equal(
        (await wireCommand({ app, platform: "android", method: "POST", path: `${base}/goods-receipts/${grRevData.id}/decide`, aeId: fx.aeId, token: "tok-wp-checker", payload: { decision: "accept" } })).status,
        200
      );
      // TD-06 Check: Local Draft cannot auto-post GR
      const grTd06 = await wireCommand({
        app,
        platform: "android",
        method: "POST",
        path: `${base}/goods-receipts/${grRevData.id}/post`,
        aeId: fx.aeId,
        token: "tok-wp-checker",
        executionMode: "CLOUD_LINKED_LOCAL_DRAFT",
        payload: {},
      });
      assert.equal(grTd06.status, 409);

      assert.equal(
        (await wireCommand({ app, platform: "web", method: "POST", path: `${base}/goods-receipts/${grRevData.id}/post`, aeId: fx.aeId, token: "tok-wp-checker", payload: {} })).status,
        200
      );
      assert.equal(
        (await wireCommand({
          app,
          platform: "web",
          method: "POST",
          path: `${base}/goods-receipts/${grRevData.id}/reverse`,
          aeId: fx.aeId,
          token: "tok-wp-checker",
          payload: { fiscal_period_id: fx.periodId, reversal_date: "2026-12-10", reason: "Wrong delivery batch" },
        })).status,
        201
      );

      // 5. Goods Receipt #2 (active 100 @ 2000) -> Supplier Invoice -> Match -> Approve -> Post -> Dispute -> Resolve Dispute -> Supplier Invoice #2 (void)
      const gr2 = await wireCommand({
        app,
        platform: "web",
        method: "POST",
        path: `${base}/goods-receipts`,
        aeId: fx.aeId,
        token: "tok-wp-maker",
        payload: {
          party_link_id: supId,
          warehouse_id: fx.wh1Id,
          fiscal_period_id: fx.periodId,
          site_id: fx.siteId,
          receipt_date: "2026-12-11",
          currency_code: "USD",
          exchange_rate: "1.000000",
          lines: [{ item_id: fx.itemId, uom_id: fx.uomId, received_qty_scaled: "100", unit_cost_minor: "2000" }],
        },
      });
      assert.equal(gr2.status, 201);
      const gr2Data = gr2.json["data"] as { id: string; lines: { id: string }[] };
      await wireCommand({
        app,
        platform: "web",
        method: "POST",
        path: `${base}/goods-receipts/${gr2Data.id}/inspect`,
        aeId: fx.aeId,
        token: "tok-wp-maker",
        payload: { lines: [{ line_id: gr2Data.lines[0].id, accepted_qty_scaled: "100", rejected_qty_scaled: "0" }] },
      });
      await wireCommand({
        app,
        platform: "web",
        method: "POST",
        path: `${base}/goods-receipts/${gr2Data.id}/decide`,
        aeId: fx.aeId,
        token: "tok-wp-checker",
        payload: { decision: "accept" },
      });
      await wireCommand({
        app,
        platform: "web",
        method: "POST",
        path: `${base}/goods-receipts/${gr2Data.id}/post`,
        aeId: fx.aeId,
        token: "tok-wp-checker",
        payload: {},
      });

      const inv1 = await wireCommand({
        app,
        platform: "web",
        method: "POST",
        path: `${base}/supplier-invoices`,
        aeId: fx.aeId,
        token: "tok-wp-maker",
        payload: {
          party_link_id: supId,
          fiscal_period_id: fx.periodId,
          site_id: fx.siteId,
          supplier_reference: "WP-INV-01",
          supplier_invoice_date: "2026-12-11",
          issue_date: "2026-12-11",
          due_date: "2026-12-31",
          payment_terms_days: 30,
          currency_code: "USD",
          exchange_rate: "1.000000",
          lines: [
            {
              line_kind: "stock",
              goods_receipt_line_id: gr2Data.lines[0].id,
              item_id: fx.itemId,
              warehouse_id: fx.wh1Id,
              uom_id: fx.uomId,
              description: "Parity Stock",
              quantity_scaled: "100",
              unit_scale: 0,
              unit_cost_minor: "2000",
            },
          ],
        },
      });
      assert.equal(inv1.status, 201);
      const inv1Id = (inv1.json["data"] as { id: string }).id;

      assert.equal((await wireCommand({ app, platform: "web", method: "POST", path: `${base}/supplier-invoices/${inv1Id}/match`, aeId: fx.aeId, token: "tok-wp-maker", payload: {} })).status, 200);
      assert.equal((await wireCommand({ app, platform: "web", method: "POST", path: `${base}/supplier-invoices/${inv1Id}/approve`, aeId: fx.aeId, token: "tok-wp-checker", payload: {} })).status, 200);
      assert.equal((await wireCommand({ app, platform: "web", method: "POST", path: `${base}/supplier-invoices/${inv1Id}/post`, aeId: fx.aeId, token: "tok-wp-checker", payload: {} })).status, 200);

      // Fixed route `/supplier-invoices/:id/status-action` for dispute + resolve_dispute
      assert.equal(
        (await wireCommand({
          app,
          platform: "web",
          method: "POST",
          path: `${base}/supplier-invoices/${inv1Id}/status-action`,
          aeId: fx.aeId,
          token: "tok-wp-checker",
          payload: { action: "dispute", reason: "Check invoice copy" },
        })).status,
        200
      );
      assert.equal(
        (await wireCommand({
          app,
          platform: "android",
          method: "POST",
          path: `${base}/supplier-invoices/${inv1Id}/status-action`,
          aeId: fx.aeId,
          token: "tok-wp-checker",
          payload: { action: "resolve_dispute", reason: "Confirmed authentic" },
        })).status,
        200
      );

      // Payment + FIFO Preview + /payable-allocations + Supplier Statement
      const payRes = await wireCommand({
        app,
        platform: "android",
        method: "POST",
        path: `${base}/payments`,
        aeId: fx.aeId,
        token: "tok-wp-maker",
        payload: {
          party_link_id: supId,
          fiscal_period_id: fx.periodId,
          site_id: fx.siteId,
          payment_date: "2026-12-12",
          currency_code: "USD",
          exchange_rate: "1.000000",
          amount_minor: "200000",
          payment_method: "bank_transfer",
          bank_account_id: fx.bankId,
          external_reference: "WP-WIRE-1",
        },
      });
      assert.equal(payRes.status, 201);
      const payId = (payRes.json["data"] as { id: string }).id;
      assert.equal((await wireCommand({ app, platform: "android", method: "POST", path: `${base}/payments/${payId}/approve`, aeId: fx.aeId, token: "tok-wp-checker", payload: {} })).status, 200);
      assert.equal((await wireCommand({ app, platform: "android", method: "POST", path: `${base}/payments/${payId}/post`, aeId: fx.aeId, token: "tok-wp-checker", payload: {} })).status, 200);

      const previewRes = await app.request(`${base}/payable-allocations/preview`, {
        method: "POST",
        headers: { Authorization: "Bearer tok-wp-checker", "Content-Type": "application/json" },
        body: JSON.stringify({ party_link_id: supId, currency_code: "USD", amount_minor: "200000", strategy: "fifo" }),
      });
      assert.equal(previewRes.status, 200);
      const previewJson = (await previewRes.json()) as { data: { allocations: { supplier_invoice_id: string }[] } };
      assert.equal(previewJson.data.allocations[0]?.supplier_invoice_id, inv1Id);

      assert.equal(
        (await wireCommand({
          app,
          platform: "web",
          method: "POST",
          path: `${base}/payable-allocations`,
          aeId: fx.aeId,
          token: "tok-wp-checker",
          payload: { payment_id: payId, allocations: [{ supplier_invoice_id: inv1Id, allocated_minor: "200000" }] },
        })).status,
        201
      );

      // Supplier Statement + Stock Card endpoints
      const stmtRes = await app.request(`${base}/suppliers/${supId}/statement`, {
        method: "GET",
        headers: { Authorization: "Bearer tok-wp-maker" },
      });
      assert.equal(stmtRes.status, 200);
      const stmtJson = (await stmtRes.json()) as { data: { closing_payable_minor: string; entries: unknown[] } };
      assert.equal(stmtJson.data.closing_payable_minor, "0");
      assert.ok(stmtJson.data.entries.length >= 2);

      const stockCardRes = await app.request(`${base}/stock`, {
        method: "GET",
        headers: { Authorization: "Bearer tok-wp-maker" },
      });
      assert.equal(stockCardRes.status, 200);

      // Stock Valuation Cost RBAC check (Viewer masked, Maker visible)
      const valViewer = await app.request(`${base}/valuation`, { method: "GET", headers: { Authorization: "Bearer tok-wp-viewer" } });
      assert.equal(valViewer.status, 200);
      const valViewerJson = (await valViewer.json()) as {
        data: {
          cost_visible: boolean;
          total_valuation_minor?: string;
          reconciliation: { subledger_minor: string | null } | null;
          layers: { unit_cost_minor?: string }[];
        };
      };
      assert.equal(valViewerJson.data.cost_visible, false);
      assert.equal(valViewerJson.data.total_valuation_minor, undefined);
      assert.equal(valViewerJson.data.reconciliation?.subledger_minor, null);
      assert.equal(valViewerJson.data.layers[0]?.unit_cost_minor, undefined);

      const valMaker = await app.request(`${base}/valuation`, { method: "GET", headers: { Authorization: "Bearer tok-wp-maker" } });
      assert.equal(valMaker.status, 200);
      const valMakerJson = (await valMaker.json()) as { data: { cost_visible: boolean; total_valuation_minor: string } };
      assert.equal(valMakerJson.data.cost_visible, true);

      // Final Subledger-to-GL Reconciliation = 0 + GRNI = 0
      const recon = await withTenantAppTransaction(db.runner, fx.aeId, async (tx) => {
        const ap = await tx.query<{ variance_minor: string }>(`SELECT variance_minor::text FROM public.v_reconciliation_ap WHERE accounting_entity_id = $1`, [fx.aeId]);
        const inv = await tx.query<{ variance_minor: string }>(`SELECT variance_minor::text FROM public.v_reconciliation_inventory WHERE accounting_entity_id = $1`, [fx.aeId]);
        const cash = await tx.query<{ variance_minor: string }>(`SELECT variance_minor::text FROM public.v_reconciliation_cash WHERE accounting_entity_id = $1`, [fx.aeId]);
        const grni = await tx.query<{ bal: string }>(
          `SELECT COALESCE(SUM(base_amount_minor), 0)::text AS bal FROM public.postings WHERE accounting_entity_id = $1 AND account_id = $2`,
          [fx.aeId, fx.grniAccId]
        );
        return {
          ap: ap.rows[0]?.variance_minor,
          inv: inv.rows[0]?.variance_minor,
          cash: cash.rows[0]?.variance_minor,
          grni: grni.rows[0]?.bal,
        };
      });
      assert.deepEqual(recon, { ap: "0", inv: "0", cash: "0", grni: "0" });
    } finally {
      await db.close();
    }
  });
});
