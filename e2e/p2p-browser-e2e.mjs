import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * MIZAN ERP — Real Browser P2P & Inventory (Batch 2 V1.0) End-to-End Acceptance Runner
 *
 * Architecture exercised end-to-end:
 *   Real Headless Chromium (Playwright — Dual Maker + Checker Sessions)
 *     -> Real Vite Production Preview Server (web-app/dist)
 *     -> Real Firebase Auth Emulator (2 distinct volatile In-Memory ID Tokens: Maker & Checker)
 *     -> Real Node.js HTTP Server (node:http + Hono + strict CORS + Canonical Hash v1)
 *     -> Live PostgreSQL Database (Migrations 0001..0014 + 93 ENABLE/FORCE RLS tenant tables)
 *     -> REST JSON Response -> Real Browser UI Assertions + Direct PostgreSQL Ledger/Stock/Recon Assertions
 *
 * Fails honestly with explicit "BLOCKED:" status if Chromium/Playwright,
 * PostgreSQL (DATABASE_URL), Firebase Auth Emulator, or built bundles are unavailable.
 */

const REPO_ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..");
const BACKEND_DIST = resolve(REPO_ROOT, "backend-core", "dist");
const WEB_APP_DIR = resolve(REPO_ROOT, "web-app");
const MIGRATIONS_DIR = resolve(REPO_ROOT, "backend-core", "src", "db", "migrations");
const EMULATOR_API_KEY = process.env["VITE_FIREBASE_API_KEY"]?.trim() || "demo-mizan-api-key";

function requireBuiltAndEnvOrBlock() {
  const missing = [];
  const dbUrl = process.env["DATABASE_URL"]?.trim();
  const authEmulatorHost = process.env["FIREBASE_AUTH_EMULATOR_HOST"]?.trim();

  if (!dbUrl) {
    missing.push("DATABASE_URL (live PostgreSQL connection string)");
  }
  if (!authEmulatorHost) {
    missing.push("FIREBASE_AUTH_EMULATOR_HOST (Firebase Auth Emulator endpoint, e.g. 127.0.0.1:9099)");
  }
  if (!existsSync(join(BACKEND_DIST, "http", "app.js"))) {
    missing.push("backend-core/dist build artifacts (run `npm --prefix backend-core run build`)");
  }
  if (!existsSync(join(WEB_APP_DIR, "dist", "index.html"))) {
    missing.push("web-app/dist production bundle (run `npm --prefix web-app run build`)");
  }
  if (!existsSync(join(WEB_APP_DIR, "node_modules", ".bin", "vite"))) {
    missing.push("web-app/node_modules/.bin/vite");
  }

  let playwrightMod = null;
  try {
    const e2eRequire = createRequire(import.meta.url);
    playwrightMod = e2eRequire("playwright");
  } catch {
    missing.push("playwright npm package in e2e/node_modules");
  }

  if (playwrightMod && !existsSync(playwrightMod.chromium.executablePath())) {
    missing.push(`Chromium browser binary (${playwrightMod.chromium.executablePath()})`);
  }

  if (missing.length > 0) {
    console.error("STATUS: BLOCKED — Real Browser P2P E2E prerequisites are not available in this environment:");
    for (const item of missing) {
      console.error(`  - MISSING: ${item}`);
    }
    process.exit(2);
  }

  return {
    dbUrl,
    authEmulatorHost,
    chromium: playwrightMod.chromium,
  };
}

async function getFreePort() {
  return await new Promise((resolvePort, rejectPort) => {
    const srv = createNetServer();
    srv.unref();
    srv.on("error", rejectPort);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

async function createEmulatorUserAndVerify({ authEmulatorHost, email, password, displayName }) {
  const cleanHost = authEmulatorHost.replace(/^https?:\/\//, "");
  const signUpRes = await fetch(
    `http://${cleanHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(EMULATOR_API_KEY)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        password,
        displayName,
        returnSecureToken: true,
      }),
    }
  );
  if (!signUpRes.ok) {
    const text = await signUpRes.text();
    throw new Error(`Failed to provision Firebase Auth Emulator user (${signUpRes.status}): ${text}`);
  }
  const json = await signUpRes.json();
  if (!json.localId || !json.idToken) {
    throw new Error("Firebase Auth Emulator signUp response missing localId/idToken");
  }
  return {
    firebaseUid: String(json.localId),
    email: String(json.email || email),
    idToken: String(json.idToken),
  };
}

function createFirebaseEmulatorTokenVerifier(authEmulatorHost) {
  const cleanHost = authEmulatorHost.replace(/^https?:\/\//, "");
  return {
    async verifyBearerToken(token) {
      const lookupRes = await fetch(
        `http://${cleanHost}/identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(EMULATOR_API_KEY)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idToken: token }),
        }
      );
      if (!lookupRes.ok) {
        throw new Error(`EMULATOR_TOKEN_VERIFICATION_FAILED_${lookupRes.status}`);
      }
      const data = await lookupRes.json();
      const user = Array.isArray(data.users) ? data.users[0] : null;
      if (!user || user.disabled === true || !user.localId) {
        throw new Error("EMULATOR_USER_NOT_FOUND_OR_DISABLED");
      }
      const providers = Array.isArray(user.providerUserInfo) ? user.providerUserInfo : [];
      const providerId = providers[0]?.providerId || (user.email ? "password" : "anonymous");
      return {
        firebaseUid: String(user.localId),
        email: String(user.email || ""),
        signInProvider: String(providerId),
      };
    },
  };
}

async function waitForHttpOk(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry until timeout
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url} after ${timeoutMs}ms`);
}

async function drainPoolAndWaitSockets(targetPool, liveClients, timeoutMs = 4000) {
  let removeListener;
  const allRemoved = new Promise((resolveRemoved) => {
    if (liveClients.size === 0) {
      resolveRemoved();
      return;
    }
    const onRemove = () => {
      if (liveClients.size === 0) resolveRemoved();
    };
    removeListener = onRemove;
    targetPool.on("remove", onRemove);
  });

  await targetPool.end();
  if (liveClients.size > 0) {
    await Promise.race([allRemoved, new Promise((r) => setTimeout(r, timeoutMs))]);
  }
  if (removeListener) targetPool.removeListener("remove", removeListener);
}

async function main() {
  const { dbUrl, authEmulatorHost, chromium } = requireBuiltAndEnvOrBlock();

  const backendRequire = createRequire(join(REPO_ROOT, "backend-core", "package.json"));
  const { Pool } = backendRequire("pg");

  const pgMigrator = await import(pathToFileURL(join(BACKEND_DIST, "db", "pg-migrator.js")).href);
  const pgRepo = await import(pathToFileURL(join(BACKEND_DIST, "db", "pg-repository.js")).href);
  const appMod = await import(pathToFileURL(join(BACKEND_DIST, "http", "app.js")).href);
  const nodeServerMod = await import(pathToFileURL(join(BACKEND_DIST, "http", "node-server.js")).href);
  const mediaMod = await import(pathToFileURL(join(BACKEND_DIST, "security", "media-validator.js")).href);
  const aiMod = await import(pathToFileURL(join(BACKEND_DIST, "security", "server-ai-gateway.js")).href);

  const parsedDb = new URL(dbUrl);
  const tempDbName = `mizan_p2p_e2e_${randomBytes(4).toString("hex")}`.toLowerCase();
  const maintUrl = new URL(dbUrl);
  maintUrl.pathname = "/postgres";

  let isClosing = false;
  const unexpectedPoolErrors = [];
  const liveMaintClients = new Set();
  const livePoolClients = new Set();

  const maintPool = new Pool({ connectionString: maintUrl.toString(), max: 2 });
  maintPool.on("connect", (c) => liveMaintClients.add(c));
  maintPool.on("remove", (c) => liveMaintClients.delete(c));
  maintPool.on("error", (err) => {
    if (!(isClosing && err?.code === "57P01")) unexpectedPoolErrors.push(err);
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

  parsedDb.pathname = `/${tempDbName}`;
  const pool = new Pool({ connectionString: parsedDb.toString(), max: 10 });
  pool.on("connect", (c) => livePoolClients.add(c));
  pool.on("remove", (c) => livePoolClients.delete(c));
  pool.on("error", (err) => {
    if (!(isClosing && err?.code === "57P01")) unexpectedPoolErrors.push(err);
  });

  const tempMediaDir = mkdtempSync(join(tmpdir(), "mizan-p2p-e2e-media-"));
  let httpServer = null;
  let viteProc = null;
  let browser = null;

  try {
    const adminExec = {
      async query(text, params) {
        const res = await pool.query(text, params ? [...params] : undefined);
        return { rows: res.rows, rowCount: res.rowCount };
      },
      async exec(sql) {
        await pool.query(sql);
      },
    };
    const runner = pgRepo.createNodePgRunner(pool);

    const appliedMigrations = await pgMigrator.runForwardOnlyMigrations(adminExec, MIGRATIONS_DIR);
    assert.equal(appliedMigrations.length, 20, "Expected all 20 forward-only migrations (0001..0020)");

    // Provision TWO distinct Firebase Auth Emulator users for true Maker-Checker separation
    const suffix = randomBytes(3).toString("hex");
    const makerEmail = `maker.p2p.${suffix}@mizan.test`;
    const checkerEmail = `checker.p2p.${suffix}@mizan.test`;
    const e2ePassword = "MizanP2pE2e#2026!";

    const makerAuth = await createEmulatorUserAndVerify({
      authEmulatorHost,
      email: makerEmail,
      password: e2ePassword,
      displayName: "Tariq P2P Maker",
    });
    const checkerAuth = await createEmulatorUserAndVerify({
      authEmulatorHost,
      email: checkerEmail,
      password: e2ePassword,
      displayName: "Salma P2P Checker",
    });

    // Seed authoritative PostgreSQL entity (SAR non-USD, SA country, open period 2026-04)
    const wsId = randomUUID();
    const aeId = randomUUID();
    const legalId = randomUUID();
    const siteId = randomUUID();
    const openPeriodId = randomUUID();
    const makerId = randomUUID();
    const checkerId = randomUUID();

    const cashGlId = randomUUID();
    const bankGlId = randomUUID();
    const arAccId = randomUUID();
    const apAccId = randomUUID();
    const invAccId = randomUUID();
    const grniAccId = randomUUID();
    const expAccId = randomUUID();
    const ppvAccId = randomUUID();
    const gainAccId = randomUUID();
    const lossAccId = randomUUID();
    const taxInputAccId = randomUUID();
    const revAccId = randomUUID();
    const cogsAccId = randomUUID();
    const eqAccId = randomUUID();

    const cashAccountId = randomUUID();
    const bankAccountId = randomUUID();
    const recTaxRateId = randomUUID();
    const uomPcsId = randomUUID();
    const whMainId = randomUUID();
    const whBranchId = randomUUID();
    const itemFifoId = randomUUID();
    const itemWavgId = randomUUID();

    await adminExec.query(
      `INSERT INTO public.principals (id, firebase_uid, username, display_name, email, status) VALUES
         ($1, $2, 'p2p_maker', 'Tariq P2P Maker', $3, 'active'),
         ($4, $5, 'p2p_checker', 'Salma P2P Checker', $6, 'active')`,
      [makerId, makerAuth.firebaseUid, makerEmail, checkerId, checkerAuth.firebaseUid, checkerEmail]
    );
    await adminExec.query(
      `INSERT INTO public.workspaces (
         id, workspace_type, display_name,
         created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
       ) VALUES ($1, 'organization', 'Mizan P2P Browser E2E Workspace', $2, 'Tariq P2P Maker', $2, 'Tariq P2P Maker')`,
      [wsId, makerId]
    );
    await adminExec.query(
      `INSERT INTO public.accounting_entities (
         id, workspace_id, entity_type, display_name, setup_state, base_currency_code, entity_timezone,
         created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
       ) VALUES ($1, $2, 'business', 'Al-Mizan P2P Trading SA', 'configured', 'SAR', 'Asia/Riyadh', $3, 'Tariq P2P Maker', $3, 'Tariq P2P Maker')`,
      [aeId, wsId, makerId]
    );
    await adminExec.query(
      `INSERT INTO public.legal_entities (id, workspace_id, legal_name, country_code)
       VALUES ($1, $2, 'Al-Mizan P2P LLC', 'SA')`,
      [legalId, wsId]
    );
    await adminExec.query(
      `INSERT INTO public.accounting_entity_legal_entity_links (accounting_entity_id, legal_entity_id)
       VALUES ($1, $2)`,
      [aeId, legalId]
    );
    await adminExec.query(
      `INSERT INTO public.sites (id, accounting_entity_id, code, display_name, is_main, is_active)
       VALUES ($1, $2, 'RUH', 'Riyadh Main', true, true)`,
      [siteId, aeId]
    );
    await adminExec.query(
      `INSERT INTO public.accounting_entity_memberships (accounting_entity_id, principal_id, role_code, status) VALUES
         ($1, $2, 'owner', 'active'),
         ($1, $3, 'owner', 'active')`,
      [aeId, makerId, checkerId]
    );
    await adminExec.query(
      `INSERT INTO public.currencies (accounting_entity_id, code, name, symbol, minor_unit_scale, display_scale, is_base) VALUES
         ($1, 'SAR', 'Saudi Riyal', 'ر.س', 2, 2, true),
         ($1, 'EUR', 'Euro', '€', 2, 2, false)`,
      [aeId]
    );
    await adminExec.query(
      `INSERT INTO public.fiscal_periods (id, accounting_entity_id, code, name, start_date, end_date, status)
       VALUES ($1, $2, '2026-04', 'April 2026', '2026-04-01', '2026-04-30', 'open')`,
      [openPeriodId, aeId]
    );

    const accounts = [
      [cashGlId, "1010", "Main Cash SAR", "asset", "debit"],
      [bankGlId, "1020", "Operating Bank SAR", "asset", "debit"],
      [arAccId, "1200", "Accounts Receivable", "asset", "debit"],
      [invAccId, "1300", "Inventory Control", "asset", "debit"],
      [taxInputAccId, "1410", "Recoverable Input Tax", "asset", "debit"],
      [apAccId, "2100", "Accounts Payable", "liability", "credit"],
      [grniAccId, "2150", "GRNI Control", "liability", "credit"],
      [eqAccId, "3100", "Opening Equity", "equity", "credit"],
      [revAccId, "4000", "Sales Revenue", "revenue", "credit"],
      [gainAccId, "4910", "Inventory Gain", "revenue", "credit"],
      [cogsAccId, "5000", "COGS", "expense", "debit"],
      [expAccId, "5100", "Purchase Expense", "expense", "debit"],
      [ppvAccId, "5120", "Purchase Price Variance", "expense", "debit"],
      [lossAccId, "5130", "Inventory Loss", "expense", "debit"],
    ];
    for (const [id, code, name, cls, normalSide] of accounts) {
      await adminExec.query(
        `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, 'SAR', true, true)`,
        [id, aeId, code, name, cls, normalSide]
      );
    }

    const postingMaps = [
      ["cash_control", cashGlId],
      ["bank_control", bankGlId],
      ["ar_control", arAccId],
      ["ap_control", apAccId],
      ["inventory_control", invAccId],
      ["grni_control", grniAccId],
      ["purchase_expense", expAccId],
      ["purchase_price_variance", ppvAccId],
      ["inventory_gain", gainAccId],
      ["inventory_loss", lossAccId],
      ["tax_input", taxInputAccId],
      ["sales_revenue", revAccId],
      ["cogs", cogsAccId],
    ];
    for (const [k, accId] of postingMaps) {
      await adminExec.query(
        `INSERT INTO public.posting_maps (accounting_entity_id, mapping_key, account_id, is_active, updated_by_user_id)
         VALUES ($1, $2, $3, true, $4)`,
        [aeId, k, accId, makerId]
      );
    }

    await adminExec.query(
      `INSERT INTO public.cash_accounts (id, accounting_entity_id, code, name, ledger_account_id, currency_code, is_active)
       VALUES ($1, $2, 'CSH-SAR', 'Main Cashbox SAR', $3, 'SAR', true)`,
      [cashAccountId, aeId, cashGlId]
    );
    await adminExec.query(
      `INSERT INTO public.bank_accounts (id, accounting_entity_id, code, name, bank_name, currency_code, ledger_account_id, is_active)
       VALUES ($1, $2, 'BNK-SAR', 'Operating Bank SAR', 'Alinma Bank', 'SAR', $3, true)`,
      [bankAccountId, aeId, bankGlId]
    );
    await adminExec.query(
      `INSERT INTO public.tax_rates (id, accounting_entity_id, code, name, rate_bps, country_code, is_input_recoverable, is_active, created_by_user_id)
       VALUES ($1, $2, 'VAT-IN-15', 'Recoverable Input VAT 15%', 1500, 'SA', true, true, $3)`,
      [recTaxRateId, aeId, makerId]
    );
    await adminExec.query(
      `INSERT INTO public.units_of_measure (id, accounting_entity_id, code, name, unit_scale)
       VALUES ($1, $2, 'PCS', 'Piece', 2)`,
      [uomPcsId, aeId]
    );
    await adminExec.query(
      `INSERT INTO public.warehouses (id, accounting_entity_id, site_id, code, name, status, created_by_user_id, created_by_name, updated_by_user_id, updated_by_name) VALUES
         ($1, $3, $4, 'WH-MAIN', 'Main Warehouse', 'active', $5, 'Tariq P2P Maker', $5, 'Tariq P2P Maker'),
         ($2, $3, $4, 'WH-BR2', 'Branch Warehouse', 'active', $5, 'Tariq P2P Maker', $5, 'Tariq P2P Maker')`,
      [whMainId, whBranchId, aeId, siteId, makerId]
    );
    await adminExec.query(
      `INSERT INTO public.items (
         id, accounting_entity_id, sku, name, item_type, uom_id, valuation_method,
         default_unit_price_minor, inventory_account_id, cogs_account_id, revenue_account_id, is_active
       ) VALUES
         ($1, $3, 'SKU-FIFO', 'Solar Panel FIFO', 'stock', $4, 'fifo', 5000, $5, $6, $7, true),
         ($2, $3, 'SKU-WAVG', 'Inverter WAVG', 'stock', $4, 'wavg', 6000, $5, $6, $7, true)`,
      [itemFifoId, itemWavgId, aeId, uomPcsId, invAccId, cogsAccId, revAccId]
    );

    const apiPort = await getFreePort();
    const vitePort = await getFreePort();
    const viteOrigin = `http://127.0.0.1:${vitePort}`;
    const apiBaseUrl = `http://127.0.0.1:${apiPort}`;

    const diagnosticLogs = [];
    const app = appMod.createMizanBackendApp({
      tokenVerifier: createFirebaseEmulatorTokenVerifier(authEmulatorHost),
      membershipStore: pgRepo.createPgMembershipStore(runner),
      persistence: pgRepo.createPgPersistencePort(runner),
      mediaStorage: mediaMod.createLocalFilesystemPrivateMediaStorage(tempMediaDir),
      aiGateway: aiMod.createServerAiGateway({ enabled: false }),
      allowedOrigins: [viteOrigin],
      strictProductionMode: true,
      onInternalErrorDiagnostic: (entry) => {
        diagnosticLogs.push(entry);
      },
    });

    httpServer = nodeServerMod.createMizanNodeHttpServer({
      app,
      maxBodyBytes: 1_048_576,
    });
    await new Promise((resolveListen, rejectListen) => {
      httpServer.once("error", rejectListen);
      httpServer.listen(apiPort, "127.0.0.1", resolveListen);
    });

    const viteBin = join(WEB_APP_DIR, "node_modules", ".bin", "vite");
    viteProc = spawn(viteBin, ["preview", "--host", "127.0.0.1", "--port", String(vitePort), "--strictPort"], {
      cwd: WEB_APP_DIR,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env },
    });
    let viteStderr = "";
    viteProc.stderr.on("data", (d) => {
      viteStderr += d.toString();
    });
    await waitForHttpOk(viteOrigin, 15000).catch((err) => {
      throw new Error(`${err.message}\nVite stderr: ${viteStderr}`);
    });

    browser = await chromium.launch({ headless: true });

    const sanitizeDiagnosticText = (raw) =>
      String(raw ?? "")
        .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
        .replace(/([?&](?:key|api_?key|token|access_token|id_token|password)=)[^&\s"'`]+/gi, "$1[REDACTED]")
        .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED_EMAIL]")
        .slice(0, 400);

    const sanitizeDiagnosticUrl = (rawUrl) => {
      try {
        const u = new URL(String(rawUrl));
        return `${u.origin}${u.pathname}`;
      } catch {
        return "[UNPARSEABLE_URL]";
      }
    };

    const pageErrors = [];
    const consoleErrors = [];
    const failedRequests = [];
    const httpErrorResponses = [];
    const unexpectedServerErrors = [];

    const attachDiagnostics = (targetPage) => {
      targetPage.on("pageerror", (err) => pageErrors.push(sanitizeDiagnosticText(err.message)));
      targetPage.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(sanitizeDiagnosticText(msg.text()));
      });
      targetPage.on("requestfailed", (req) => {
        failedRequests.push({
          method: req.method(),
          url: sanitizeDiagnosticUrl(req.url()),
          error: sanitizeDiagnosticText(req.failure()?.errorText ?? "REQUEST_FAILED"),
        });
      });
      targetPage.on("response", (res) => {
        if (res.status() >= 400) {
          httpErrorResponses.push({
            status: res.status(),
            method: res.request().method(),
            url: sanitizeDiagnosticUrl(res.url()),
          });
        }
        if (res.status() >= 500) {
          unexpectedServerErrors.push(`${res.status()} ${sanitizeDiagnosticUrl(res.url())}`);
        }
      });
    };

    const makerContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const checkerContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const makerPage = await makerContext.newPage();
    const checkerPage = await checkerContext.newPage();
    attachDiagnostics(makerPage);
    attachDiagnostics(checkerPage);

    const emitSafeAuthDiagnostics = async (targetPage, stage, err) => {
      let domState = null;
      try {
        domState = await targetPage.evaluate(() => ({
          hasAuthEmailInput: Boolean(document.querySelector('[data-testid="auth-email-input"]')),
          hasAuthSignedIn: Boolean(document.querySelector('[data-testid="auth-signed-in"]')),
          hasFailClosedNotice: /fail-closed|إغلاق آمن/i.test(document.body?.innerText ?? ""),
        }));
      } catch (evalErr) {
        domState = { evalError: sanitizeDiagnosticText(evalErr?.message ?? evalErr) };
      }
      console.error(
        "SAFE_P2P_DIAGNOSTICS:",
        JSON.stringify({
          event: "mizan.e2e.p2p_diagnostic",
          stage,
          error: sanitizeDiagnosticText(err?.message ?? err),
          dom: domState,
          pageErrors: pageErrors.slice(-10),
          consoleErrors: consoleErrors.slice(-10),
          failedRequests: failedRequests.slice(-10),
          httpErrorResponses: httpErrorResponses.slice(-10),
        })
      );
    };

    const waitP2pIdle = async (targetPage) => {
      await targetPage.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="p2p-refresh-btn"]');
        return !btn || !btn.hasAttribute("disabled");
      });
    };

    const waitApiMutation = async (targetPage, urlFragment, expectedStatus, actionFn) => {
      const [res] = await Promise.all([
        targetPage.waitForResponse(
          (r) =>
            r.url().includes("/api/v1/") &&
            r.url().includes(urlFragment) &&
            r.request().method() !== "GET" &&
            r.request().method() !== "OPTIONS"
        ),
        actionFn(),
      ]);
      if (res.status() !== expectedStatus) {
        let rawBody = "";
        let parsedBody = null;
        try {
          rawBody = await res.text();
          parsedBody = JSON.parse(rawBody);
        } catch {
          parsedBody = null;
        }
        const errObj = parsedBody && typeof parsedBody === "object" ? parsedBody.error : null;
        const detailsObj = errObj && typeof errObj === "object" ? errObj.details : null;
        const metaObj = parsedBody && typeof parsedBody === "object" ? parsedBody.meta : null;
        const diagPayload = {
          event: "mizan.e2e.p2p_api_mismatch",
          method: res.request().method(),
          url: sanitizeDiagnosticUrl(res.url()),
          expected_status: expectedStatus,
          actual_status: res.status(),
          error_code: errObj?.code ?? null,
          error_message: errObj?.message
            ? sanitizeDiagnosticText(errObj.message)
            : rawBody
              ? sanitizeDiagnosticText(rawBody)
              : null,
          conflict_reason:
            errObj?.conflict_reason ??
            detailsObj?.conflict_reason ??
            parsedBody?.conflict_reason ??
            null,
          field_errors:
            errObj?.field_errors ??
            detailsObj?.field_errors ??
            parsedBody?.field_errors ??
            null,
          details_preview: detailsObj ? sanitizeDiagnosticText(JSON.stringify(detailsObj)) : null,
          request_id: metaObj?.request_id ?? null,
          correlation_id: metaObj?.correlation_id ?? null,
        };
        console.error("SAFE_P2P_API_DIAGNOSTIC:", JSON.stringify(diagPayload));
        assert.equal(
          res.status(),
          expectedStatus,
          `Expected HTTP ${expectedStatus} on ${urlFragment}, got ${res.status()} (${JSON.stringify({
            error_code: diagPayload.error_code,
            message: diagPayload.error_message,
            conflict_reason: diagPayload.conflict_reason,
            field_errors: diagPayload.field_errors,
            request_id: diagPayload.request_id,
          })})`
        );
      }
      await waitP2pIdle(targetPage);
      return res;
    };

    const signInAndSync = async (targetPage, email) => {
      try {
        await targetPage.waitForSelector('[data-testid="auth-email-input"]');
      } catch (err) {
        await emitSafeAuthDiagnostics(targetPage, "wait_auth_email_input", err);
        throw err;
      }
      await targetPage.fill('[data-testid="auth-email-input"]', email);
      await targetPage.fill('[data-testid="auth-password-input"]', e2ePassword);
      await targetPage.click('[data-testid="auth-submit-btn"]');
      try {
        await targetPage.waitForSelector('[data-testid="auth-signed-in"]');
      } catch (err) {
        await emitSafeAuthDiagnostics(targetPage, "wait_auth_signed_in", err);
        throw err;
      }

      await targetPage.fill('[data-testid="config-api-url"]', apiBaseUrl);
      await targetPage.fill('[data-testid="config-entity-id"]', aeId);
      await targetPage.fill('[data-testid="config-period-id"]', openPeriodId);
      await Promise.all([
        targetPage.waitForResponse((r) => r.url().includes(`/api/v1/entities/${aeId}/context`) && r.status() === 200),
        targetPage.click('[data-testid="connect-refresh-btn"]'),
      ]);
      await targetPage.waitForFunction(
        () => document.querySelector('[data-testid="loaded-currency-summary"]')?.textContent?.includes("SAR (10^2)")
      );
      await targetPage.waitForFunction(
        () => document.querySelector('[data-testid="sync-status-msg"]')?.textContent?.includes("Al-Mizan P2P Trading SA")
      );
    };

    const refreshP2p = async (targetPage) => {
      await Promise.all([
        targetPage.waitForResponse((r) => r.url().includes(`/api/v1/entities/${aeId}/suppliers`) && r.status() === 200),
        targetPage.waitForResponse((r) => r.url().includes(`/api/v1/entities/${aeId}/valuation`) && r.status() === 200),
        targetPage.click('[data-testid="p2p-refresh-btn"]'),
      ]);
      await waitP2pIdle(targetPage);
    };

    const confirmP2pPost = async (targetPage, postUrlFragment) => {
      await targetPage.waitForSelector('[data-testid="p2p-confirm-post-dialog"]');
      await waitApiMutation(targetPage, postUrlFragment, 200, () =>
        targetPage.click('[data-testid="p2p-confirm-post-btn"]')
      );
      await targetPage.waitForSelector('[data-testid="p2p-success-banner"]');
      await waitP2pIdle(targetPage);
    };

    // 1) Load both Maker & Checker browser sessions on Vite preview
    await makerPage.goto(viteOrigin, { waitUntil: "networkidle" });
    await signInAndSync(makerPage, makerEmail);
    await checkerPage.goto(viteOrigin, { waitUntil: "networkidle" });
    await signInAndSync(checkerPage, checkerEmail);

    const topbarText = await makerPage.textContent('[data-testid="topbar-context"]');
    assert.ok(topbarText?.includes(aeId.slice(0, 8)), "Topbar must show accounting entity ID prefix");
    assert.ok(topbarText?.includes("SAR (10^2)"), "Topbar must show SAR (10^2)");

    // Open P2P & Inventory Workspace on both sessions
    await makerPage.click('[data-testid="nav-inventory"]');
    await makerPage.waitForSelector('[data-testid="p2p-workspace"]');
    await checkerPage.click('[data-testid="nav-inventory"]');
    await checkerPage.waitForSelector('[data-testid="p2p-workspace"]');

    // 2) Configure Entity Matching Tolerances (PUT /matching-tolerances)
    await makerPage.fill('[data-testid="p2p-tol-qty"]', "200");
    await makerPage.fill('[data-testid="p2p-tol-price"]', "300");
    await makerPage.fill('[data-testid="p2p-tol-tax"]', "50");
    await makerPage.fill('[data-testid="p2p-tol-mc"]', "10000");
    await waitApiMutation(makerPage, "/matching-tolerances", 200, () =>
      makerPage.click('[data-testid="p2p-tol-submit"]')
    );
    await makerPage.waitForSelector('[data-testid="p2p-success-banner"]');

    // 3) Create Supplier #1 (dual role 'both' + bank IBAN) and verify masked IBAN rendering
    await makerPage.fill('[data-testid="p2p-sup-code"]', "SUP-P2P-01");
    await makerPage.fill('[data-testid="p2p-sup-name"]', "Gulf Solar Supply");
    await makerPage.selectOption('[data-testid="p2p-sup-role"]', "both");
    await makerPage.fill('[data-testid="p2p-sup-tax"]', "300888999100003");
    await makerPage.fill('[data-testid="p2p-sup-terms"]', "30");
    await makerPage.fill('[data-testid="p2p-sup-bank"]', "Alinma Bank");
    await makerPage.fill('[data-testid="p2p-sup-iban"]', "SA4420000001234567891234");
    await makerPage.fill('[data-testid="p2p-sup-acct"]', "9876543210");
    await makerPage.fill('[data-testid="p2p-sup-beneficiary"]', "Gulf Solar Supply LLC");
    await waitApiMutation(makerPage, "/suppliers", 201, () =>
      makerPage.click('[data-testid="p2p-sup-submit"]')
    );
    await makerPage.waitForSelector('[data-testid="p2p-sup-row-SUP-P2P-01"]');
    const supRowText = await makerPage.textContent('[data-testid="p2p-sup-row-SUP-P2P-01"]');
    assert.ok(supRowText && !supRowText.includes("SA4420000001234567891234"), "Raw IBAN must NEVER be rendered");
    assert.ok(supRowText?.includes("1234"), "Masked IBAN suffix must be visible");

    // Create Supplier #2 with duplicate tax number -> duplicate_tax_review_flag = true in PG
    await makerPage.fill('[data-testid="p2p-sup-code"]', "SUP-P2P-DUP");
    await makerPage.fill('[data-testid="p2p-sup-name"]', "Duplicate Tax Vendor");
    await makerPage.fill('[data-testid="p2p-sup-tax"]', "300888999100003");
    await makerPage.fill('[data-testid="p2p-sup-iban"]', "");
    await makerPage.fill('[data-testid="p2p-sup-acct"]', "");
    await waitApiMutation(makerPage, "/suppliers", 201, () =>
      makerPage.click('[data-testid="p2p-sup-submit"]')
    );
    const dupTaxRow = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT id, duplicate_tax_review_flag FROM public.accounting_entity_party_links WHERE accounting_entity_id = $1 AND code = 'SUP-P2P-DUP'`,
        [aeId]
      )
    );
    assert.equal(dupTaxRow.rows[0]?.duplicate_tax_review_flag, true, "Duplicate tax number must raise review flag");

    const sup1Row = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT id FROM public.accounting_entity_party_links WHERE accounting_entity_id = $1 AND code = 'SUP-P2P-01'`,
        [aeId]
      )
    );
    const sup1Id = sup1Row.rows[0].id;

    // 3b) Supplier search filter + PATCH update + Maker-Checker remittance change on SUP-P2P-DUP
    await makerPage.fill('[data-testid="p2p-sup-search"]', "SUP-P2P-01");
    await makerPage.waitForSelector('[data-testid="p2p-sup-row-SUP-P2P-01"]');
    await makerPage.fill('[data-testid="p2p-sup-search"]', "");

    await makerPage.click('[data-testid="p2p-sup-edit-SUP-P2P-01"]');
    await makerPage.waitForSelector('[data-testid="p2p-sup-edit-form"]');
    await makerPage.fill('[data-testid="p2p-sup-edit-terms"]', "45");
    await waitApiMutation(makerPage, `/suppliers/${sup1Id}`, 200, () =>
      makerPage.click('[data-testid="p2p-sup-edit-save"]')
    );

    await makerPage.click('[data-testid="p2p-sup-remit-SUP-P2P-DUP"]');
    await makerPage.waitForSelector('[data-testid="p2p-remit-panel"]');
    await makerPage.fill('[data-testid="p2p-remit-bank"]', "Riyad Bank");
    await makerPage.fill('[data-testid="p2p-remit-acct"]', "555566667777");
    await makerPage.fill('[data-testid="p2p-remit-iban"]', "SA112000000555566667777");
    await makerPage.fill('[data-testid="p2p-remit-beneficiary"]', "Duplicate Tax Vendor LLC");
    await makerPage.fill('[data-testid="p2p-remit-reason"]', "Verified updated corporate remittance");
    await waitApiMutation(makerPage, "/remittance-change-requests", 201, () =>
      makerPage.click('[data-testid="p2p-remit-submit"]')
    );

    const remitReqDb = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT id FROM public.supplier_remittance_change_requests WHERE accounting_entity_id = $1 ORDER BY requested_at_utc DESC LIMIT 1`, [aeId])
    );
    const remitReqId = remitReqDb.rows[0].id;
    await refreshP2p(checkerPage);
    await checkerPage.click('[data-testid="p2p-sup-remit-SUP-P2P-DUP"]');
    await checkerPage.waitForSelector(`[data-testid="p2p-remit-approve-${remitReqId}"]`);
    await waitApiMutation(checkerPage, "/review", 200, () =>
      checkerPage.click(`[data-testid="p2p-remit-approve-${remitReqId}"]`)
    );

    // 4) Goods Receipt #1 (SKU-FIFO: 1000 scaled @ 2000 minor) -> Inspect (800 acc / 200 rej) -> Reload -> Checker Decide & Post GRNI
    await makerPage.click('[data-testid="p2p-tab-goods-receipts"]');
    await makerPage.selectOption('[data-testid="p2p-gr-supplier"]', sup1Id);
    await makerPage.selectOption('[data-testid="p2p-gr-warehouse"]', whMainId);
    await makerPage.fill('[data-testid="p2p-gr-date"]', "2026-04-10");
    await makerPage.selectOption('[data-testid="p2p-gr-item"]', itemFifoId);
    await makerPage.fill('[data-testid="p2p-gr-qty"]', "1000");
    await makerPage.fill('[data-testid="p2p-gr-cost"]', "2000");
    await makerPage.fill('[data-testid="p2p-gr-extpo"]', "EXT-PO-9001");
    await waitApiMutation(makerPage, "/goods-receipts", 201, () =>
      makerPage.click('[data-testid="p2p-gr-submit"]')
    );

    const gr1Db = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT gr.id, gr.document_number, grl.id AS line_id
         FROM public.goods_receipts gr
         JOIN public.goods_receipt_lines grl ON grl.goods_receipt_id = gr.id
         WHERE gr.accounting_entity_id = $1 ORDER BY gr.created_at_utc ASC`,
        [aeId]
      )
    );
    const gr1Doc = gr1Db.rows[0].document_number;
    const gr1LineId = gr1Db.rows[0].line_id;

    await makerPage.waitForSelector(`[data-testid="p2p-gr-row-${gr1Doc}"]`);
    await makerPage.fill(`[data-testid="p2p-gr-accept-input-${gr1Doc}"]`, "800");
    await makerPage.fill(`[data-testid="p2p-gr-reject-input-${gr1Doc}"]`, "200");
    await waitApiMutation(makerPage, "/inspect", 200, () =>
      makerPage.click(`[data-testid="p2p-gr-inspect-${gr1Doc}"]`)
    );

    // Real Browser Reload proving GR persisted in PostgreSQL
    await makerPage.reload({ waitUntil: "networkidle" });
    await signInAndSync(makerPage, makerEmail);
    await makerPage.click('[data-testid="nav-inventory"]');
    await makerPage.click('[data-testid="p2p-tab-goods-receipts"]');
    const gr1StatusAfterReload = (await makerPage.textContent(`[data-testid="p2p-gr-status-${gr1Doc}"]`))?.trim() ?? "";
    assert.match(gr1StatusAfterReload, /^inspected$/i);

    // Checker accepts QC & posts GRNI
    await refreshP2p(checkerPage);
    await checkerPage.click('[data-testid="p2p-tab-goods-receipts"]');
    await waitApiMutation(checkerPage, "/decide", 200, () =>
      checkerPage.click(`[data-testid="p2p-gr-decide-${gr1Doc}"]`)
    );
    await checkerPage.click(`[data-testid="p2p-gr-post-${gr1Doc}"]`);
    await confirmP2pPost(checkerPage, "/goods-receipts/");
    const gr1PostedStatus = (await checkerPage.textContent(`[data-testid="p2p-gr-status-${gr1Doc}"]`))?.trim() ?? "";
    assert.match(gr1PostedStatus, /^posted$/i);

    // Verify PG stock = 800 for SKU-FIFO in WH-MAIN
    const fifoStockAfterGr1 = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT on_hand_qty_scaled::text AS qty FROM public.warehouse_stock WHERE accounting_entity_id = $1 AND warehouse_id = $2 AND item_id = $3`,
        [aeId, whMainId, itemFifoId]
      )
    );
    assert.equal(fifoStockAfterGr1.rows[0]?.qty, "800");

    // 5) Supplier Invoice #1 (matched within tolerance + recoverable 15% VAT) + Duplicate Ref Rejection
    await refreshP2p(makerPage);
    await makerPage.click('[data-testid="p2p-tab-supplier-invoices"]');
    await makerPage.selectOption('[data-testid="p2p-inv-supplier"]', sup1Id);
    await makerPage.fill('[data-testid="p2p-inv-ref"]', "SUP-REF-001");
    await makerPage.selectOption('[data-testid="p2p-inv-kind"]', "stock");
    await makerPage.selectOption('[data-testid="p2p-inv-grline"]', gr1LineId);
    await makerPage.selectOption('[data-testid="p2p-inv-tax"]', recTaxRateId);
    await makerPage.fill('[data-testid="p2p-inv-date"]', "2026-04-11");
    await makerPage.fill('[data-testid="p2p-inv-due"]', "2026-05-11");
    await waitApiMutation(makerPage, "/supplier-invoices", 201, () =>
      makerPage.click('[data-testid="p2p-inv-submit"]')
    );
    await makerPage.waitForSelector('[data-testid="p2p-inv-row-SUP-REF-001"]');

    // Match -> Checker Approve -> Post
    await waitApiMutation(makerPage, "/match", 200, () =>
      makerPage.click('[data-testid="p2p-inv-match-SUP-REF-001"]')
    );
    await refreshP2p(checkerPage);
    await checkerPage.click('[data-testid="p2p-tab-supplier-invoices"]');
    await waitApiMutation(checkerPage, "/approve", 200, () =>
      checkerPage.click('[data-testid="p2p-inv-approve-SUP-REF-001"]')
    );
    await checkerPage.click('[data-testid="p2p-inv-post-SUP-REF-001"]');
    await confirmP2pPost(checkerPage, "/supplier-invoices/");
    const inv1Status = (await checkerPage.textContent('[data-testid="p2p-inv-status-SUP-REF-001"]'))?.trim() ?? "";
    assert.match(inv1Status, /^posted$/i);

    // Negative Test: Duplicate Supplier Reference (normalized) MUST return 409
    await makerPage.fill('[data-testid="p2p-inv-ref"]', "  sup-ref-001 ");
    await makerPage.selectOption('[data-testid="p2p-inv-kind"]', "expense");
    await makerPage.selectOption('[data-testid="p2p-inv-grline"]', "");
    await makerPage.fill('[data-testid="p2p-inv-desc"]', "Duplicate Ref Attempt");
    await makerPage.fill('[data-testid="p2p-inv-qty"]', "100");
    await makerPage.fill('[data-testid="p2p-inv-cost"]', "1000");
    await waitApiMutation(makerPage, "/supplier-invoices", 409, () =>
      makerPage.click('[data-testid="p2p-inv-submit"]')
    );
    await makerPage.waitForSelector('[data-testid="p2p-error-banner"]');

    // 6) Goods Receipt #2 (SKU-WAVG: 500 @ 3000) -> Supplier Invoice #2 with Price Variance (3500) -> Exception -> Maker Self-Approve Blocked (403) -> Checker Override -> Post
    await makerPage.click('[data-testid="p2p-tab-goods-receipts"]');
    await makerPage.selectOption('[data-testid="p2p-gr-supplier"]', sup1Id);
    await makerPage.selectOption('[data-testid="p2p-gr-warehouse"]', whMainId);
    await makerPage.fill('[data-testid="p2p-gr-date"]', "2026-04-12");
    await makerPage.selectOption('[data-testid="p2p-gr-item"]', itemWavgId);
    await makerPage.fill('[data-testid="p2p-gr-qty"]', "500");
    await makerPage.fill('[data-testid="p2p-gr-cost"]', "3000");
    await waitApiMutation(makerPage, "/goods-receipts", 201, () =>
      makerPage.click('[data-testid="p2p-gr-submit"]')
    );
    const gr2Db = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT gr.id, gr.document_number, grl.id AS line_id
         FROM public.goods_receipts gr
         JOIN public.goods_receipt_lines grl ON grl.goods_receipt_id = gr.id
         WHERE gr.accounting_entity_id = $1 ORDER BY gr.created_at_utc DESC LIMIT 1`,
        [aeId]
      )
    );
    const gr2Doc = gr2Db.rows[0].document_number;
    const gr2LineId = gr2Db.rows[0].line_id;
    await waitApiMutation(makerPage, "/inspect", 200, () =>
      makerPage.click(`[data-testid="p2p-gr-inspect-${gr2Doc}"]`)
    );
    await refreshP2p(checkerPage);
    await checkerPage.click('[data-testid="p2p-tab-goods-receipts"]');
    await waitApiMutation(checkerPage, "/decide", 200, () =>
      checkerPage.click(`[data-testid="p2p-gr-decide-${gr2Doc}"]`)
    );
    await checkerPage.click(`[data-testid="p2p-gr-post-${gr2Doc}"]`);
    await confirmP2pPost(checkerPage, "/goods-receipts/");

    await refreshP2p(makerPage);
    await makerPage.click('[data-testid="p2p-tab-supplier-invoices"]');
    await makerPage.selectOption('[data-testid="p2p-inv-supplier"]', sup1Id);
    await makerPage.fill('[data-testid="p2p-inv-ref"]', "SUP-REF-PPV");
    await makerPage.selectOption('[data-testid="p2p-inv-kind"]', "stock");
    await makerPage.selectOption('[data-testid="p2p-inv-grline"]', gr2LineId);
    await makerPage.fill('[data-testid="p2p-inv-cost"]', "3500");
    await makerPage.selectOption('[data-testid="p2p-inv-tax"]', "");
    await makerPage.fill('[data-testid="p2p-inv-date"]', "2026-04-12");
    await makerPage.fill('[data-testid="p2p-inv-due"]', "2026-05-12");
    await waitApiMutation(makerPage, "/supplier-invoices", 201, () =>
      makerPage.click('[data-testid="p2p-inv-submit"]')
    );
    await waitApiMutation(makerPage, "/match", 200, () =>
      makerPage.click('[data-testid="p2p-inv-match-SUP-REF-PPV"]')
    );
    const invPpvRowText = await makerPage.textContent('[data-testid="p2p-inv-row-SUP-REF-PPV"]');
    assert.ok(invPpvRowText?.includes("PRICE_TOLERANCE_EXCEEDED"), "Price variance must flag PRICE_TOLERANCE_EXCEEDED");

    // Maker self-approval MUST fail closed with 403
    await waitApiMutation(makerPage, "/approve", 403, () =>
      makerPage.click('[data-testid="p2p-inv-approve-SUP-REF-PPV"]')
    );
    await makerPage.waitForSelector('[data-testid="p2p-error-banner"]');

    // Checker approves override & posts invoice #2
    await refreshP2p(checkerPage);
    await checkerPage.click('[data-testid="p2p-tab-supplier-invoices"]');
    await waitApiMutation(checkerPage, "/approve", 200, () =>
      checkerPage.click('[data-testid="p2p-inv-approve-SUP-REF-PPV"]')
    );
    await checkerPage.click('[data-testid="p2p-inv-post-SUP-REF-PPV"]');
    await confirmP2pPost(checkerPage, "/supplier-invoices/");

    const inv1Db = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT id FROM public.supplier_invoices WHERE accounting_entity_id = $1 AND supplier_reference = 'SUP-REF-001'`, [aeId])
    );
    const inv1Id = inv1Db.rows[0].id;

    // 7) Purchase Return (100 scaled of SKU-FIFO) + Over-Return Rejection + Supplier Debit Note (zero stock movement)
    await refreshP2p(makerPage);
    await makerPage.click('[data-testid="p2p-tab-purchase-returns"]');
    await makerPage.selectOption('[data-testid="p2p-pr-supplier"]', sup1Id);
    await makerPage.selectOption('[data-testid="p2p-pr-grline"]', gr1LineId);
    await makerPage.selectOption('[data-testid="p2p-pr-invoice"]', inv1Id);
    await makerPage.fill('[data-testid="p2p-pr-date"]', "2026-04-12");
    await makerPage.fill('[data-testid="p2p-pr-qty"]', "100");
    await makerPage.fill('[data-testid="p2p-pr-reason"]', "Defective batch unit");
    await waitApiMutation(makerPage, "/purchase-returns", 201, () =>
      makerPage.click('[data-testid="p2p-pr-submit"]')
    );
    const prDb = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT document_number FROM public.purchase_returns WHERE accounting_entity_id = $1 ORDER BY created_at_utc DESC LIMIT 1`, [aeId])
    );
    const prDoc = prDb.rows[0].document_number;

    await waitApiMutation(makerPage, "/transition", 200, () =>
      makerPage.click(`[data-testid="p2p-pr-req-${prDoc}"]`)
    );
    await refreshP2p(checkerPage);
    await checkerPage.click('[data-testid="p2p-tab-purchase-returns"]');
    await waitApiMutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="p2p-pr-approve-${prDoc}"]`)
    );
    await waitApiMutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="p2p-pr-dispatch-${prDoc}"]`)
    );
    await waitApiMutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="p2p-pr-receive-${prDoc}"]`)
    );
    await checkerPage.click(`[data-testid="p2p-pr-post-${prDoc}"]`);
    await confirmP2pPost(checkerPage, "/purchase-returns/");

    // Over-return rejection (900 > remaining 700) -> 409
    await refreshP2p(makerPage);
    await makerPage.selectOption('[data-testid="p2p-pr-supplier"]', sup1Id);
    await makerPage.selectOption('[data-testid="p2p-pr-grline"]', gr1LineId);
    await makerPage.fill('[data-testid="p2p-pr-date"]', "2026-04-12");
    await makerPage.fill('[data-testid="p2p-pr-qty"]', "900");
    await makerPage.fill('[data-testid="p2p-pr-reason"]', "Illegal over return");
    await waitApiMutation(makerPage, "/purchase-returns", 409, () =>
      makerPage.click('[data-testid="p2p-pr-submit"]')
    );

    // Supplier Debit Note (price variance 1000 minor, zero stock movement)
    const movCountBeforeDn = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT count(*)::int AS cnt FROM public.stock_movements WHERE accounting_entity_id = $1`, [aeId])
    );
    await makerPage.selectOption('[data-testid="p2p-sdn-supplier"]', sup1Id);
    await makerPage.selectOption('[data-testid="p2p-sdn-invoice"]', inv1Id);
    await makerPage.selectOption('[data-testid="p2p-sdn-kind"]', "price_variance");
    await makerPage.fill('[data-testid="p2p-sdn-amount"]', "1000");
    await makerPage.fill('[data-testid="p2p-sdn-tax"]', "0");
    await makerPage.fill('[data-testid="p2p-sdn-date"]', "2026-04-12");
    await makerPage.fill('[data-testid="p2p-sdn-reason"]', "Post-invoice rebate");
    await waitApiMutation(makerPage, "/supplier-debit-notes", 201, () =>
      makerPage.click('[data-testid="p2p-sdn-submit"]')
    );
    const movCountAfterDn = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT count(*)::int AS cnt FROM public.stock_movements WHERE accounting_entity_id = $1`, [aeId])
    );
    assert.equal(movCountAfterDn.rows[0].cnt, movCountBeforeDn.rows[0].cnt, "Supplier Debit Note must create ZERO stock movements");

    // 8) Supplier Payment (15000 > threshold 10000 -> Maker-Checker) + Payable Allocation (/payable-allocations)
    await makerPage.click('[data-testid="p2p-tab-payments"]');
    await makerPage.selectOption('[data-testid="p2p-pay-supplier"]', sup1Id);
    await makerPage.selectOption('[data-testid="p2p-pay-method"]', "bank_transfer");
    await makerPage.selectOption('[data-testid="p2p-pay-account"]', bankAccountId);
    await makerPage.fill('[data-testid="p2p-pay-amount"]', "15000");
    await makerPage.fill('[data-testid="p2p-pay-date"]', "2026-04-13");
    await makerPage.fill('[data-testid="p2p-pay-ref"]', "WIRE-E2E-001");
    await waitApiMutation(makerPage, "/payments", 201, () =>
      makerPage.click('[data-testid="p2p-pay-submit"]')
    );
    const payDb = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT id, document_number FROM public.payments WHERE accounting_entity_id = $1 ORDER BY created_at_utc DESC LIMIT 1`, [aeId])
    );
    const payId = payDb.rows[0].id;
    const payDoc = payDb.rows[0].document_number;

    // Maker self-approval blocked (403)
    await waitApiMutation(makerPage, "/approve", 403, () =>
      makerPage.click(`[data-testid="p2p-pay-approve-${payDoc}"]`)
    );
    // Checker approves & posts payment
    await refreshP2p(checkerPage);
    await checkerPage.click('[data-testid="p2p-tab-payments"]');
    await waitApiMutation(checkerPage, "/approve", 200, () =>
      checkerPage.click(`[data-testid="p2p-pay-approve-${payDoc}"]`)
    );
    await checkerPage.click(`[data-testid="p2p-pay-post-${payDoc}"]`);
    await confirmP2pPost(checkerPage, "/payments/");

    // Preview FIFO Allocation & Apply payable allocation via /payable-allocations (reject over-allocation first)
    await checkerPage.selectOption('[data-testid="p2p-alloc-payment"]', payId);
    await checkerPage.fill('[data-testid="p2p-alloc-amount"]', "15000");
    await waitApiMutation(checkerPage, "/payable-allocations/preview", 200, () =>
      checkerPage.click('[data-testid="p2p-alloc-preview-btn"]')
    );
    await checkerPage.waitForSelector('[data-testid="p2p-alloc-preview-box"]');

    await checkerPage.selectOption('[data-testid="p2p-alloc-invoice"]', inv1Id);
    await checkerPage.fill('[data-testid="p2p-alloc-amount"]', "999999");
    await waitApiMutation(checkerPage, "/payable-allocations", 409, () =>
      checkerPage.click('[data-testid="p2p-alloc-submit"]')
    );
    await checkerPage.fill('[data-testid="p2p-alloc-amount"]', "15000");
    await waitApiMutation(checkerPage, "/payable-allocations", 201, () =>
      checkerPage.click('[data-testid="p2p-alloc-submit"]')
    );

    // Verify Payables Aging + Supplier Statement
    await checkerPage.click('[data-testid="p2p-tab-payables-aging"]');
    await checkerPage.waitForSelector('[data-testid="p2p-aging-panel"]');
    await checkerPage.selectOption('[data-testid="p2p-stmt-supplier"]', sup1Id);
    await Promise.all([
      checkerPage.waitForResponse((r) => r.url().includes(`/suppliers/${sup1Id}/statement`) && r.status() === 200),
      checkerPage.click('[data-testid="p2p-stmt-load"]'),
    ]);
    await checkerPage.waitForSelector('[data-testid="p2p-stmt-panel"]');
    const stmtClosing = await checkerPage.textContent('[data-testid="p2p-stmt-closing"]');
    assert.ok(stmtClosing && stmtClosing.includes("Closing Payable"), "Supplier statement closing balance must render");

    // 9) Stock Transfer (WH-MAIN -> WH-BR2, 200 scaled of SKU-FIFO) -> Approve -> Dispatch -> Partial Receive (120) -> Over-receive rejected (409) -> Receive & Close (80)
    await refreshP2p(makerPage);
    await makerPage.click('[data-testid="p2p-tab-transfers"]');
    await makerPage.selectOption('[data-testid="p2p-trn-from"]', whMainId);
    await makerPage.selectOption('[data-testid="p2p-trn-to"]', whBranchId);
    await makerPage.selectOption('[data-testid="p2p-trn-item"]', itemFifoId);
    await makerPage.fill('[data-testid="p2p-trn-qty"]', "200");
    await makerPage.fill('[data-testid="p2p-trn-date"]', "2026-04-14");
    await waitApiMutation(makerPage, "/transfers", 201, () =>
      makerPage.click('[data-testid="p2p-trn-submit"]')
    );
    const trDb = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT document_number FROM public.stock_transfers WHERE accounting_entity_id = $1 ORDER BY created_at_utc DESC LIMIT 1`, [aeId])
    );
    const trDoc = trDb.rows[0].document_number;

    await refreshP2p(checkerPage);
    await checkerPage.click('[data-testid="p2p-tab-transfers"]');
    await waitApiMutation(checkerPage, "/approve", 200, () =>
      checkerPage.click(`[data-testid="p2p-trn-approve-${trDoc}"]`)
    );
    await waitApiMutation(checkerPage, "/dispatch", 200, () =>
      checkerPage.click(`[data-testid="p2p-trn-dispatch-${trDoc}"]`)
    );
    // Partial receive 120 first
    await checkerPage.fill(`[data-testid="p2p-trn-recv-qty-${trDoc}"]`, "120");
    await waitApiMutation(checkerPage, "/receive", 200, () =>
      checkerPage.click(`[data-testid="p2p-trn-partial-${trDoc}"]`)
    );
    const trPartialStatus = (await checkerPage.textContent(`[data-testid="p2p-trn-status-${trDoc}"]`))?.trim() ?? "";
    assert.match(trPartialStatus, /^partially_received$/i);

    // Over-receive 150 (> remaining 80) MUST fail with 409
    await checkerPage.fill(`[data-testid="p2p-trn-recv-qty-${trDoc}"]`, "150");
    await waitApiMutation(checkerPage, "/receive", 409, () =>
      checkerPage.click(`[data-testid="p2p-trn-partial-${trDoc}"]`)
    );
    await checkerPage.waitForSelector('[data-testid="p2p-error-banner"]');

    // Final receive of remaining 80 & close
    await checkerPage.fill(`[data-testid="p2p-trn-recv-qty-${trDoc}"]`, "80");
    await waitApiMutation(checkerPage, "/receive", 200, () =>
      checkerPage.click(`[data-testid="p2p-trn-receive-${trDoc}"]`)
    );
    const trStatus = (await checkerPage.textContent(`[data-testid="p2p-trn-status-${trDoc}"]`))?.trim() ?? "";
    assert.match(trStatus, /^closed$/i);

    // Draft transfer cancel check
    await refreshP2p(makerPage);
    await makerPage.click('[data-testid="p2p-tab-transfers"]');
    await makerPage.selectOption('[data-testid="p2p-trn-from"]', whMainId);
    await makerPage.selectOption('[data-testid="p2p-trn-to"]', whBranchId);
    await makerPage.selectOption('[data-testid="p2p-trn-item"]', itemFifoId);
    await makerPage.fill('[data-testid="p2p-trn-qty"]', "10");
    await waitApiMutation(makerPage, "/transfers", 201, () =>
      makerPage.click('[data-testid="p2p-trn-submit"]')
    );
    const trCancelDb = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT document_number FROM public.stock_transfers WHERE accounting_entity_id = $1 ORDER BY created_at_utc DESC LIMIT 1`, [aeId])
    );
    const trCancelDoc = trCancelDb.rows[0].document_number;
    await waitApiMutation(makerPage, "/cancel", 200, () =>
      makerPage.click(`[data-testid="p2p-trn-cancel-${trCancelDoc}"]`)
    );
    const trCancelStatus = (await makerPage.textContent(`[data-testid="p2p-trn-status-${trCancelDoc}"]`))?.trim() ?? "";
    assert.match(trCancelStatus, /^cancelled$/i);

    // 10) Stock Count on WH-MAIN (SKU-FIFO: snapshot 500 -> Stock Adjustment +10 causes STALE SNAPSHOT -> recount_required -> Recount + Refresh against 510 -> counted 500 -> variance -10 -> Review -> Checker Approve -> Post)
    await refreshP2p(makerPage);
    await makerPage.click('[data-testid="p2p-tab-counts"]');
    await makerPage.selectOption('[data-testid="p2p-cnt-warehouse"]', whMainId);
    await makerPage.selectOption('[data-testid="p2p-cnt-item"]', itemFifoId);
    await makerPage.fill('[data-testid="p2p-cnt-date"]', "2026-04-15");
    await waitApiMutation(makerPage, "/counts", 201, () =>
      makerPage.click('[data-testid="p2p-cnt-submit"]')
    );
    const cntDb = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT document_number FROM public.stock_counts WHERE accounting_entity_id = $1 ORDER BY created_at_utc DESC LIMIT 1`, [aeId])
    );
    const cntDoc = cntDb.rows[0].document_number;

    // Post an intervening stock adjustment (+10 @ 2000) to make the count snapshot stale (now 510 on hand)
    await makerPage.selectOption('[data-testid="p2p-adj-warehouse"]', whMainId);
    await makerPage.selectOption('[data-testid="p2p-adj-item"]', itemFifoId);
    await makerPage.fill('[data-testid="p2p-adj-delta"]', "10");
    await makerPage.fill('[data-testid="p2p-adj-cost"]', "2000");
    await makerPage.fill('[data-testid="p2p-adj-date"]', "2026-04-15");
    await makerPage.fill('[data-testid="p2p-adj-reason"]', "Intervening cycle movement causing stale count snapshot");
    await waitApiMutation(makerPage, "/adjustments", 201, () =>
      makerPage.click('[data-testid="p2p-adj-submit"]')
    );

    // First pass count detects stale snapshot -> recount_required
    await makerPage.fill(`[data-testid="p2p-cnt-qty-${cntDoc}"]`, "490");
    await waitApiMutation(makerPage, "/lines", 200, () =>
      makerPage.click(`[data-testid="p2p-cnt-record-${cntDoc}"]`)
    );
    const staleStatus = (await makerPage.textContent(`[data-testid="p2p-cnt-status-${cntDoc}"]`))?.trim() ?? "";
    assert.match(staleStatus, /^recount_required$/i);

    // Recount + Refresh updates snapshot to 510 and records 500 (-10 variance)
    await makerPage.fill(`[data-testid="p2p-cnt-qty-${cntDoc}"]`, "500");
    await waitApiMutation(makerPage, "/lines", 200, () =>
      makerPage.click(`[data-testid="p2p-cnt-record-${cntDoc}"]`)
    );
    await waitApiMutation(makerPage, "/review", 200, () =>
      makerPage.click(`[data-testid="p2p-cnt-review-${cntDoc}"]`)
    );
    await refreshP2p(checkerPage);
    await checkerPage.click('[data-testid="p2p-tab-counts"]');
    await waitApiMutation(checkerPage, "/review", 200, () =>
      checkerPage.click(`[data-testid="p2p-cnt-approve-${cntDoc}"]`)
    );
    await checkerPage.click(`[data-testid="p2p-cnt-post-${cntDoc}"]`);
    await confirmP2pPost(checkerPage, "/counts/");
    const cntStatus = (await checkerPage.textContent(`[data-testid="p2p-cnt-status-${cntDoc}"]`))?.trim() ?? "";
    assert.match(cntStatus, /^posted$/i);

    // 11) Stock & Valuation Tab (Cost Layers + Movements) + Subledger-to-GL Reconciliation (Reload + Direct PostgreSQL Assertions)
    await checkerPage.click('[data-testid="p2p-tab-stock-valuation"]');
    await checkerPage.waitForSelector('[data-testid="p2p-valuation-panel"]');
    await checkerPage.waitForSelector('[data-testid="p2p-cost-layers-table"]');
    await checkerPage.waitForSelector('[data-testid="p2p-stock-movements-table"]');
    const valVarianceText = await checkerPage.textContent('[data-testid="p2p-inv-variance"]');
    assert.ok(
      valVarianceText && /Variance=0\b/.test(valVarianceText) && valVarianceText.includes("RECONCILED"),
      `Expected Variance=0 (RECONCILED) inventory valuation variance, got: ${valVarianceText}`
    );

    const assertReconciliationInBrowser = async (targetPage) => {
      await targetPage.click('[data-testid="nav-reconciliation"]');
      await Promise.all([
        targetPage.waitForResponse((r) => r.url().includes(`/api/v1/entities/${aeId}/reconciliation`) && r.status() === 200),
        targetPage.click('[data-testid="recon-refresh-btn"]'),
      ]);
      await targetPage.waitForSelector('[data-testid="recon-refresh-btn"]:not([disabled])');
      await targetPage.waitForSelector('[data-testid="recon-overall-status"]');
      const overall = await targetPage.textContent('[data-testid="recon-overall-status"]');
      assert.ok(overall?.includes("RECONCILED"), `Expected RECONCILED, got: ${overall}`);
      const apRow = await targetPage.textContent('[data-testid="recon-row-AP"]');
      const invRow = await targetPage.textContent('[data-testid="recon-row-INVENTORY"]');
      const cashRow = await targetPage.textContent('[data-testid="recon-row-CASH"]');
      assert.ok(apRow?.includes("0.00 SAR"), `Unexpected AP recon row: ${apRow}`);
      assert.ok(invRow?.includes("0.00 SAR"), `Unexpected INVENTORY recon row: ${invRow}`);
      assert.ok(cashRow?.includes("0.00 SAR"), `Unexpected CASH recon row: ${cashRow}`);
    };

    await assertReconciliationInBrowser(checkerPage);
    await checkerPage.reload({ waitUntil: "networkidle" });
    await signInAndSync(checkerPage, checkerEmail);
    await assertReconciliationInBrowser(checkerPage);

    // Direct PostgreSQL Zero-Variance & Integrity Verification
    const pgRecon = await pgRepo.withTenantAppTransaction(runner, aeId, async (tx) => {
      const ap = await tx.query(`SELECT subledger_minor::text, gl_minor::text, variance_minor::text FROM public.v_reconciliation_ap WHERE accounting_entity_id = $1`, [aeId]);
      const inv = await tx.query(`SELECT subledger_minor::text, gl_minor::text, variance_minor::text FROM public.v_reconciliation_inventory WHERE accounting_entity_id = $1`, [aeId]);
      const cash = await tx.query(`SELECT subledger_minor::text, gl_minor::text, variance_minor::text FROM public.v_reconciliation_cash WHERE accounting_entity_id = $1`, [aeId]);
      const grni = await tx.query(
        `SELECT COALESCE(SUM(base_amount_minor), 0)::text AS bal FROM public.postings WHERE accounting_entity_id = $1 AND account_id = $2`,
        [aeId, grniAccId]
      );
      return {
        ap: ap.rows[0],
        inv: inv.rows[0],
        cash: cash.rows[0],
        grniBalance: grni.rows[0].bal,
      };
    });

    assert.equal(pgRecon.ap.variance_minor, "0", `AP variance must be 0, got ${JSON.stringify(pgRecon.ap)}`);
    assert.equal(pgRecon.inv.variance_minor, "0", `INVENTORY variance must be 0, got ${JSON.stringify(pgRecon.inv)}`);
    assert.equal(pgRecon.cash.variance_minor, "0", `CASH variance must be 0, got ${JSON.stringify(pgRecon.cash)}`);
    assert.equal(pgRecon.grniBalance, "0", `GRNI must fully clear to 0, got ${pgRecon.grniBalance}`);

    assert.equal(pageErrors.length, 0, `Uncaught browser page errors: ${pageErrors.join("; ")}`);
    assert.equal(unexpectedServerErrors.length, 0, `Unexpected HTTP 5xx responses: ${unexpectedServerErrors.join("; ")}`);
    assert.ok(diagnosticLogs.length >= 4, "Expected structured internal diagnostics for negative rejections (dup ref, self-approve, over-return, over-alloc)");
    for (const d of diagnosticLogs) {
      const serialized = JSON.stringify(d);
      assert.equal(d.event, "mizan.http.error");
      assert.ok(d.request_id && d.correlation_id && d.trace_id);
      assert.equal(/SELECT|INSERT|UPDATE|Bearer|password|SA442000/i.test(serialized), false, `Diagnostic leaked sensitive data: ${serialized}`);
    }

    console.log("PASS: Real Browser P2P & Inventory E2E completed (Dual Maker/Checker Chromium -> Vite -> node:http -> PostgreSQL -> UI) with 0.00 AP/INVENTORY/CASH/GRNI variance.");
  } finally {
    await browser?.close().catch(() => {});
    if (viteProc && !viteProc.killed) {
      viteProc.kill("SIGTERM");
    }
    if (httpServer) {
      await new Promise((r) => {
        httpServer.closeAllConnections?.();
        httpServer.close(() => r());
      });
    }
    isClosing = true;
    await drainPoolAndWaitSockets(pool, livePoolClients, 4000);

    const deadline = Date.now() + 4000;
    let remaining = -1;
    while (true) {
      const res = await maintPool.query(
        `SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [tempDbName]
      );
      remaining = res.rows[0]?.cnt ?? 0;
      if (remaining === 0 || Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    try {
      if (remaining === 0) {
        await maintPool.query(`DROP DATABASE IF EXISTS ${tempDbName}`);
      } else {
        await maintPool.query(`DROP DATABASE IF EXISTS ${tempDbName} WITH (FORCE)`);
      }
    } finally {
      await drainPoolAndWaitSockets(maintPool, liveMaintClients, 4000);
      rmSync(tempMediaDir, { recursive: true, force: true });
    }

    if (unexpectedPoolErrors.length > 0) {
      throw new Error(`Unexpected pg.Pool errors during P2P Browser E2E teardown: ${unexpectedPoolErrors.map((e) => e.message).join("; ")}`);
    }
    if (remaining > 0) {
      throw new Error(`CONNECTION_LEAK_DETECTED: ${remaining} session(s) remained on ${tempDbName}`);
    }
  }
}

main().catch((err) => {
  console.error("P2P BROWSER E2E FAILED:", err);
  process.exit(1);
});
