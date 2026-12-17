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
 * MIZAN ERP — Real Browser Batch 3 Final V1.0 End-to-End Acceptance Runner
 * (Treasury, Bank Recon, Expenses, Fixed Assets & Depreciation, FX Revaluation,
 *  Fiscal Period Close/Annual Close/Reopen/Lock & Core Financial Reports)
 *
 * Architecture exercised end-to-end:
 *   Real Headless Chromium (Playwright — Dual Maker accountant + Checker owner Sessions)
 *     -> Real Vite Production Preview Server (web-app/dist)
 *     -> Real Firebase Auth Emulator (2 distinct volatile In-Memory ID Tokens)
 *     -> Real Node.js HTTP Server (node:http + Hono + strict CORS + Canonical Hash v1)
 *     -> Live PostgreSQL Database (Migrations 0001..0015 + ENABLE/FORCE RLS tenant tables)
 *     -> REST JSON Response -> Real Browser UI Assertions + Direct PostgreSQL Assertions
 *
 * Fails honestly with explicit "STATUS: BLOCKED" exit code 2 if Chromium/Playwright,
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
    console.error("STATUS: BLOCKED — Real Browser Batch 3 E2E prerequisites are not available in this environment:");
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
  const hashMod = await import(pathToFileURL(join(BACKEND_DIST, "contracts", "canonical-hash.js")).href);
  const mediaMod = await import(pathToFileURL(join(BACKEND_DIST, "security", "media-validator.js")).href);
  const aiMod = await import(pathToFileURL(join(BACKEND_DIST, "security", "server-ai-gateway.js")).href);

  const parsedDb = new URL(dbUrl);
  const tempDbName = `mizan_b3_e2e_${randomBytes(4).toString("hex")}`.toLowerCase();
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

  const tempMediaDir = mkdtempSync(join(tmpdir(), "mizan-b3-e2e-media-"));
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

    // Provision TWO distinct Firebase Auth Emulator users:
    //   Maker   = accountant (creates/submits Batch 3 docs, cannot approve/reopen/lock or create bank/cash accounts)
    //   Checker = owner      (creates bank/cash accounts, approves/reviews/reopens/locks/annual-closes)
    const suffix = randomBytes(3).toString("hex");
    const makerEmail = `maker.b3.${suffix}@mizan.test`;
    const checkerEmail = `checker.b3.${suffix}@mizan.test`;
    const e2ePassword = "MizanB3E2e#2026!";

    const makerAuth = await createEmulatorUserAndVerify({
      authEmulatorHost,
      email: makerEmail,
      password: e2ePassword,
      displayName: "Tariq Batch3 Maker",
    });
    const checkerAuth = await createEmulatorUserAndVerify({
      authEmulatorHost,
      email: checkerEmail,
      password: e2ePassword,
      displayName: "Salma Batch3 Checker",
    });

    // Seed authoritative SAR + EUR entity with April (2026-04) & May (2026-05) open fiscal periods
    const wsId = randomUUID();
    const aeId = randomUUID();
    const legalId = randomUUID();
    const siteId = randomUUID();
    const aprilPeriodId = randomUUID();
    const mayPeriodId = randomUUID();
    const makerId = randomUUID();
    const checkerId = randomUUID();

    const cashGlId = randomUUID();
    const bankSarGlId = randomUUID();
    const bankEurGlId = randomUUID();
    const fxClearingId = randomUUID();
    const arAccId = randomUUID();
    const invAccId = randomUUID();
    const taxInputAccId = randomUUID();
    const faCostAccId = randomUUID();
    const faAccumAccId = randomUUID();
    const apAccId = randomUUID();
    const grniAccId = randomUUID();
    const expPayableId = randomUUID();
    const taxOutAccId = randomUUID();
    const openingEquityId = randomUUID();
    const retainedEarningsId = randomUUID();
    const revAccId = randomUUID();
    const intIncomeId = randomUUID();
    const fxGainId = randomUUID();
    const cogsAccId = randomUUID();
    const expAccId = randomUUID();
    const bankFeeExpId = randomUUID();
    const faDeprExpId = randomUUID();
    const faDispGlId = randomUUID();
    const fxLossId = randomUUID();

    const recTaxRateId = randomUUID();
    const nonRecTaxRateId = randomUUID();

    await adminExec.query(
      `INSERT INTO public.principals (id, firebase_uid, username, display_name, email, status) VALUES
         ($1, $2, 'b3_maker', 'Tariq Batch3 Maker', $3, 'active'),
         ($4, $5, 'b3_checker', 'Salma Batch3 Checker', $6, 'active')`,
      [makerId, makerAuth.firebaseUid, makerEmail, checkerId, checkerAuth.firebaseUid, checkerEmail]
    );
    await adminExec.query(
      `INSERT INTO public.workspaces (
         id, workspace_type, display_name,
         created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
       ) VALUES ($1, 'organization', 'Mizan Batch 3 Browser E2E Workspace', $2, 'Salma Batch3 Checker', $2, 'Salma Batch3 Checker')`,
      [wsId, checkerId]
    );
    await adminExec.query(
      `INSERT INTO public.accounting_entities (
         id, workspace_id, entity_type, display_name, setup_state, base_currency_code, entity_timezone,
         created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
       ) VALUES ($1, $2, 'business', 'Al-Mizan Batch 3 Holding SA', 'configured', 'SAR', 'Asia/Riyadh', $3, 'Salma Batch3 Checker', $3, 'Salma Batch3 Checker')`,
      [aeId, wsId, checkerId]
    );
    await adminExec.query(
      `INSERT INTO public.legal_entities (id, workspace_id, legal_name, country_code)
       VALUES ($1, $2, 'Al-Mizan Holding LLC', 'SA')`,
      [legalId, wsId]
    );
    await adminExec.query(
      `INSERT INTO public.accounting_entity_legal_entity_links (accounting_entity_id, legal_entity_id)
       VALUES ($1, $2)`,
      [aeId, legalId]
    );
    await adminExec.query(
      `INSERT INTO public.sites (id, accounting_entity_id, code, display_name, is_main, is_active)
       VALUES ($1, $2, 'RUH', 'Riyadh HQ', true, true)`,
      [siteId, aeId]
    );
    await adminExec.query(
      `INSERT INTO public.accounting_entity_memberships (accounting_entity_id, principal_id, role_code, status) VALUES
         ($1, $2, 'accountant', 'active'),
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
      `INSERT INTO public.fiscal_periods (id, accounting_entity_id, code, name, start_date, end_date, status) VALUES
         ($1, $3, '2026-04', 'April 2026', '2026-04-01', '2026-04-30', 'open'),
         ($2, $3, '2026-05', 'May 2026', '2026-05-01', '2026-05-31', 'open')`,
      [aprilPeriodId, mayPeriodId, aeId]
    );

    const coaRows = [
      [cashGlId, "1010", "Main Safe Cash SAR", "asset", "debit", "SAR"],
      [bankSarGlId, "1020", "Operating Bank SAR", "asset", "debit", "SAR"],
      [bankEurGlId, "1025", "Operating Bank EUR", "asset", "debit", "EUR"],
      [fxClearingId, "1090", "FX Clearing Transit", "asset", "debit", "SAR"],
      [arAccId, "1200", "Accounts Receivable", "asset", "debit", "SAR"],
      [invAccId, "1300", "Inventory Control", "asset", "debit", "SAR"],
      [taxInputAccId, "1410", "Recoverable Input VAT", "asset", "debit", "SAR"],
      [faCostAccId, "1510", "IT Equipment Cost", "asset", "debit", "SAR"],
      [faAccumAccId, "1590", "Accumulated Depreciation IT", "asset", "credit", "SAR"],
      [apAccId, "2010", "Accounts Payable", "liability", "credit", "SAR"],
      [grniAccId, "2020", "GRNI Control", "liability", "credit", "SAR"],
      [expPayableId, "2030", "Staff Expense Payable", "liability", "credit", "SAR"],
      [taxOutAccId, "2200", "Output VAT Payable", "liability", "credit", "SAR"],
      [openingEquityId, "3010", "Opening Capital", "equity", "credit", "SAR"],
      [retainedEarningsId, "3100", "Retained Earnings", "equity", "credit", "SAR"],
      [revAccId, "4010", "Service Revenue", "revenue", "credit", "SAR"],
      [intIncomeId, "4200", "Bank Interest Income", "revenue", "credit", "SAR"],
      [fxGainId, "4300", "FX Revaluation & Realized Gain", "revenue", "credit", "SAR"],
      [cogsAccId, "5010", "COGS", "expense", "debit", "SAR"],
      [expAccId, "6010", "Operating & Courier Expense", "expense", "debit", "SAR"],
      [bankFeeExpId, "6050", "Bank Charges", "expense", "debit", "SAR"],
      [faDeprExpId, "6100", "Depreciation Expense", "expense", "debit", "SAR"],
      [faDispGlId, "6150", "Asset Disposal Gain/Loss", "expense", "debit", "SAR"],
      [fxLossId, "6300", "FX Loss", "expense", "debit", "SAR"],
    ];
    for (const [id, code, name, cls, side, curr] of coaRows) {
      await adminExec.query(
        `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable, is_fx_position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, true, false)`,
        [id, aeId, code, name, cls, side, curr]
      );
    }

    const postingMaps = [
      ["ar_control", arAccId],
      ["ap_control", apAccId],
      ["inventory_control", invAccId],
      ["grni_control", grniAccId],
      ["cash_control", cashGlId],
      ["bank_control", bankSarGlId],
      ["sales_revenue", revAccId],
      ["cogs", cogsAccId],
      ["tax_output", taxOutAccId],
      ["tax_input", taxInputAccId],
      ["fx_clearing", fxClearingId],
      ["realized_fx_gain_loss", fxGainId],
      ["unrealized_fx_gain_loss", fxGainId],
      ["fx_gain_loss", fxLossId],
      ["expense_payable", expPayableId],
      ["bank_charges", bankFeeExpId],
      ["interest_income", intIncomeId],
      ["retained_earnings", retainedEarningsId],
      ["fixed_asset_control", faCostAccId],
      ["accumulated_depreciation", faAccumAccId],
      ["depreciation_expense", faDeprExpId],
      ["asset_disposal_gain_loss", faDispGlId],
    ];
    for (const [k, accId] of postingMaps) {
      await adminExec.query(
        `INSERT INTO public.posting_maps (accounting_entity_id, mapping_key, account_id, is_active, updated_by_user_id)
         VALUES ($1, $2, $3, true, $4)`,
        [aeId, k, accId, checkerId]
      );
    }

    await adminExec.query(
      `INSERT INTO public.tax_rates (id, accounting_entity_id, code, name, rate_bps, country_code, is_input_recoverable, is_active, created_by_user_id) VALUES
         ($1, $3, 'VAT15-REC', 'VAT 15% Recoverable', 1500, 'SA', true, true, $4),
         ($2, $3, 'VAT15-NONREC', 'VAT 15% Non-Recoverable', 1500, 'SA', false, true, $4)`,
      [recTaxRateId, nonRecTaxRateId, aeId, checkerId]
    );

    await adminExec.query(
      `INSERT INTO public.exchange_rates (
         id, accounting_entity_id, document_number, from_currency, to_currency, effective_date, rate, source, revision,
         created_by_user_id, created_by_name, created_by_role
       ) VALUES ($1, $2, 'FXR-SEED-000001', 'EUR', 'SAR', '2026-04-01', 4.000000, 'SAMA Seed Rate', 1, $3, 'Salma Batch3 Checker', 'owner')`,
      [randomUUID(), aeId, checkerId]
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
    const unexpectedServerErrors = [];

    const attachDiagnostics = (targetPage) => {
      targetPage.on("pageerror", (err) => {
        const msg = sanitizeDiagnosticText(err.message);
        pageErrors.push(msg);
        console.error("SAFE_BATCH3_PAGEERROR:", JSON.stringify({ error: msg }));
      });
      targetPage.on("console", (msg) => {
        if (msg.type() === "error") {
          const text = sanitizeDiagnosticText(msg.text());
          consoleErrors.push(text);
          if (!/40[39]\b/.test(text)) {
            console.error("SAFE_BATCH3_CONSOLE_ERROR:", JSON.stringify({ text }));
          }
        }
      });
      targetPage.on("requestfailed", (req) => {
        const entry = {
          method: req.method(),
          url: sanitizeDiagnosticUrl(req.url()),
          error: sanitizeDiagnosticText(req.failure()?.errorText ?? "REQUEST_FAILED"),
        };
        failedRequests.push(entry);
        console.error("SAFE_BATCH3_REQUEST_FAILED:", JSON.stringify(entry));
      });
      targetPage.on("response", (res) => {
        if (res.status() >= 500) {
          const msg = `${res.status()} ${sanitizeDiagnosticUrl(res.url())}`;
          unexpectedServerErrors.push(msg);
          console.error("SAFE_BATCH3_HTTP_5XX:", JSON.stringify({ response: msg }));
        }
      });
    };

    const makerContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const checkerContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const makerPage = await makerContext.newPage();
    const checkerPage = await checkerContext.newPage();
    attachDiagnostics(makerPage);
    attachDiagnostics(checkerPage);

    const emitSafeDiag = async (targetPage, stage, err) => {
      let domState = null;
      try {
        const rawFeedback = await targetPage.evaluate(() => document.querySelector('[data-testid="batch3-feedback"]')?.textContent ?? null);
        domState = {
          hasAuthEmailInput: Boolean(await targetPage.evaluate(() => document.querySelector('[data-testid="auth-email-input"]'))),
          hasAuthSignedIn: Boolean(await targetPage.evaluate(() => document.querySelector('[data-testid="auth-signed-in"]'))),
          feedbackText: rawFeedback ? sanitizeDiagnosticText(rawFeedback) : null,
        };
      } catch {
        domState = null;
      }
      console.error(
        "SAFE_BATCH3_DIAGNOSTICS:",
        JSON.stringify({
          event: "mizan.e2e.batch3_diagnostic",
          stage,
          error: sanitizeDiagnosticText(err?.message ?? err),
          dom: domState,
          pageErrors: pageErrors.slice(-10),
          consoleErrors: consoleErrors.slice(-10),
          failedRequests: failedRequests.slice(-10),
        })
      );
    };

    const signedApiRequest = async (idToken, method, subPath, payload) => {
      const fullPath = `/api/v1/entities/${aeId}${subPath}`;
      const headers = {
        Authorization: `Bearer ${idToken}`,
      };
      let body;
      if (method !== "GET") {
        const { requestHash } = hashMod.computeCanonicalRequestHash({
          method,
          path: fullPath,
          accountingEntityId: aeId,
          payload,
        });
        headers["Content-Type"] = "application/json";
        headers["Idempotency-Key"] = `b3-e2e-${randomUUID()}`;
        headers["X-Request-Hash"] = requestHash;
        body = JSON.stringify({
          command_id: randomUUID(),
          execution_mode: "CLOUD_LINKED_ONLINE_CENTRAL",
          schema_version: 1,
          payload,
        });
      }
      const res = await fetch(`${apiBaseUrl}${fullPath}`, { method, headers, body });
      const json = await res.json().catch(() => ({}));
      return { status: res.status, json };
    };

    const waitBatch3Mutation = async (targetPage, urlFragment, expectedStatus, actionFn, options = {}) => {
      const { expectRefresh = expectedStatus < 400, extraGetFragment = null } = options;
      const waiters = [
        targetPage.waitForResponse(
          (r) =>
            r.url().includes("/api/v1/") &&
            r.url().includes(urlFragment) &&
            r.request().method() !== "GET" &&
            r.request().method() !== "OPTIONS"
        ),
      ];
      if (expectRefresh) {
        waiters.push(
          targetPage.waitForResponse(
            (r) => r.url().includes(`/api/v1/entities/${aeId}/fiscal-periods`) && r.request().method() === "GET" && r.status() === 200
          )
        );
      }
      if (extraGetFragment) {
        waiters.push(
          targetPage.waitForResponse(
            (r) => r.url().includes(extraGetFragment) && r.request().method() === "GET" && r.status() === 200
          )
        );
      }

      try {
        const [res] = await Promise.all([...waiters, actionFn()]);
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
          console.error(
            "SAFE_BATCH3_API_MISMATCH:",
            JSON.stringify({
              method: res.request().method(),
              url: sanitizeDiagnosticUrl(res.url()),
              expected_status: expectedStatus,
              actual_status: res.status(),
              error_code: errObj?.code ?? null,
              error_message: sanitizeDiagnosticText(errObj?.message ?? rawBody),
              conflict_reason: errObj?.conflict_reason ?? errObj?.details?.conflict_reason ?? null,
              field_errors: errObj?.field_errors ?? errObj?.details?.field_errors ?? null,
            })
          );
          assert.equal(res.status(), expectedStatus, `Expected HTTP ${expectedStatus} on ${urlFragment}, got ${res.status()}`);
        }
        await targetPage.waitForSelector('[data-testid="batch3-feedback"]');
        return res;
      } catch (err) {
        await emitSafeDiag(targetPage, `mutation:${urlFragment}`, err);
        throw err;
      }
    };

    const signInAndSync = async (targetPage, email) => {
      try {
        await targetPage.waitForSelector('[data-testid="auth-email-input"]');
      } catch (err) {
        await emitSafeDiag(targetPage, "wait_auth_email_input", err);
        throw err;
      }
      await targetPage.fill('[data-testid="auth-email-input"]', email);
      await targetPage.fill('[data-testid="auth-password-input"]', e2ePassword);
      await targetPage.click('[data-testid="auth-submit-btn"]');
      await targetPage.waitForSelector('[data-testid="auth-signed-in"]');

      await targetPage.fill('[data-testid="config-api-url"]', apiBaseUrl);
      await targetPage.fill('[data-testid="config-entity-id"]', aeId);
      await targetPage.fill('[data-testid="config-period-id"]', aprilPeriodId);
      await Promise.all([
        targetPage.waitForResponse((r) => r.url().includes(`/api/v1/entities/${aeId}/context`) && r.status() === 200),
        targetPage.waitForResponse((r) => r.url().includes(`/api/v1/entities/${aeId}/fiscal-periods`) && r.status() === 200),
        targetPage.click('[data-testid="connect-refresh-btn"]'),
      ]);
      await targetPage.waitForSelector('[data-testid="connect-refresh-btn"]:not([disabled])');
      await targetPage.waitForFunction(
        () => document.querySelector('[data-testid="loaded-currency-summary"]')?.textContent?.includes("SAR (10^2)")
      );
      await targetPage.waitForFunction(
        () => document.querySelector('[data-testid="sync-status-msg"]')?.textContent?.includes("Al-Mizan Batch 3 Holding SA")
      );
    };

    const syncPageToTab = async (targetPage, navTabTestId) => {
      await targetPage.click('[data-testid="nav-overview"]');
      await targetPage.waitForSelector('[data-testid="connect-refresh-btn"]:not([disabled])');
      await Promise.all([
        targetPage.waitForResponse((r) => r.url().includes(`/api/v1/entities/${aeId}/fiscal-periods`) && r.status() === 200),
        targetPage.click('[data-testid="connect-refresh-btn"]'),
      ]);
      await targetPage.waitForSelector('[data-testid="connect-refresh-btn"]:not([disabled])');
      await targetPage.click(`[data-testid="${navTabTestId}"]`);
    };

    // 1) Sign in Maker (accountant) & Checker (owner)
    await makerPage.goto(viteOrigin, { waitUntil: "networkidle" });
    await signInAndSync(makerPage, makerEmail);
    await checkerPage.goto(viteOrigin, { waitUntil: "networkidle" });
    await signInAndSync(checkerPage, checkerEmail);

    const topbarText = await makerPage.textContent('[data-testid="topbar-context"]');
    assert.ok(topbarText?.includes(aeId.slice(0, 8)), "Topbar must show entity prefix");
    assert.ok(topbarText?.includes("SAR (10^2)"), "Topbar must show SAR (10^2)");

    // 2) Checker creates Cash & Bank accounts (CSH-SAR, BNK-SAR, BNK-EUR) in Treasury UI
    // Verify accountant Maker does NOT render cash/bank create forms (RBAC least-privilege)
    await makerPage.click('[data-testid="nav-treasury"]');
    assert.equal(await makerPage.locator('[data-testid="create-cash-btn"]').count(), 0, "Accountant must not see create-cash-btn");

    await checkerPage.click('[data-testid="nav-treasury"]');
    await checkerPage.fill('[data-testid="cash-code-input"]', "CSH-SAR");
    await checkerPage.fill('[data-testid="cash-name-input"]', "Main Safe Cash SAR");
    await checkerPage.selectOption('[data-testid="cash-ledger-select"]', cashGlId);
    await checkerPage.selectOption('[data-testid="cash-currency-select"]', "SAR");
    await waitBatch3Mutation(checkerPage, "/cash-accounts", 201, () =>
      checkerPage.click('[data-testid="create-cash-btn"]')
    );

    await checkerPage.fill('[data-testid="bank-code-input"]', "BNK-SAR");
    await checkerPage.fill('[data-testid="bank-name-input"]', "Operating Bank SAR");
    await checkerPage.fill('[data-testid="bank-institution-input"]', "Alinma Bank");
    await checkerPage.fill('[data-testid="bank-iban-input"]', "****4401");
    await checkerPage.selectOption('[data-testid="bank-ledger-select"]', bankSarGlId);
    await checkerPage.selectOption('[data-testid="bank-currency-select"]', "SAR");
    await waitBatch3Mutation(checkerPage, "/bank-accounts", 201, () =>
      checkerPage.click('[data-testid="create-bank-btn"]')
    );

    await checkerPage.fill('[data-testid="bank-code-input"]', "BNK-EUR");
    await checkerPage.fill('[data-testid="bank-name-input"]', "Euro Operating Bank");
    await checkerPage.fill('[data-testid="bank-institution-input"]', "Deutsche Treasury");
    await checkerPage.fill('[data-testid="bank-iban-input"]', "****9920");
    await checkerPage.selectOption('[data-testid="bank-ledger-select"]', bankEurGlId);
    await checkerPage.selectOption('[data-testid="bank-currency-select"]', "EUR");
    await waitBatch3Mutation(checkerPage, "/bank-accounts", 201, () =>
      checkerPage.click('[data-testid="create-bank-btn"]')
    );

    const accountsDb = await pgRepo.withTenantAppTransaction(runner, aeId, async (tx) => {
      const ca = await tx.query(`SELECT id FROM public.cash_accounts WHERE accounting_entity_id = $1 AND code = 'CSH-SAR'`, [aeId]);
      const bs = await tx.query(`SELECT id FROM public.bank_accounts WHERE accounting_entity_id = $1 AND code = 'BNK-SAR'`, [aeId]);
      const be = await tx.query(`SELECT id FROM public.bank_accounts WHERE accounting_entity_id = $1 AND code = 'BNK-EUR'`, [aeId]);
      return {
        cshSarId: ca.rows[0].id,
        bnkSarId: bs.rows[0].id,
        bnkEurId: be.rows[0].id,
      };
    });

    // 3) Fund CSH-SAR cleanly via closed O2C flow (2,000,000 minor = 20,000.00 SAR, 0% tax) -> keeps AR = 0, CASH = 0
    const custRes = await signedApiRequest(checkerAuth.idToken, "POST", "/customers", {
      code: "CUST-B3-01",
      display_name: "Horizon Capital SA",
      party_role: "customer",
      credit_limit_minor: "5000000",
      payment_terms_days: 30,
    });
    assert.equal(custRes.status, 201, `Seed customer failed: ${JSON.stringify(custRes.json)}`);
    const customerId = custRes.json.resource_id;

    const uomRes = await signedApiRequest(checkerAuth.idToken, "POST", "/uoms", {
      code: "SRV",
      name: "Service Unit",
      unit_scale: 2,
    });
    assert.equal(uomRes.status, 201);
    const uomId = uomRes.json.resource_id;

    const itemRes = await signedApiRequest(checkerAuth.idToken, "POST", "/items", {
      sku: "SRV-CLOUD-01",
      name: "Annual Enterprise License",
      item_type: "service",
      uom_id: uomId,
      valuation_method: "fifo",
      default_unit_price_minor: "2000000",
      revenue_account_id: revAccId,
    });
    assert.equal(itemRes.status, 201);
    const svcItemId = itemRes.json.resource_id;

    const sinvRes = await signedApiRequest(makerAuth.idToken, "POST", "/sales-invoices", {
      party_id: customerId,
      fiscal_period_id: aprilPeriodId,
      site_id: siteId,
      issue_date: "2026-04-01",
      due_date: "2026-04-30",
      currency_code: "SAR",
      exchange_rate: "1.000000",
      lines: [
        {
          item_id: svcItemId,
          description: "Annual Enterprise License",
          quantity_scaled: "100",
          unit_scale: 2,
          unit_price_minor: "2000000",
          tax_rate_bps: 0,
        },
      ],
    });
    assert.equal(sinvRes.status, 201);
    const sinvDraftId = sinvRes.json.resource_id;
    const sinvPostRes = await signedApiRequest(
      makerAuth.idToken,
      "POST",
      `/sales-invoices/${sinvDraftId}/post`,
      { confirm_post: true }
    );
    assert.equal(sinvPostRes.status, 200);
    const sinvId = sinvPostRes.json.resource_id;

    const crRes = await signedApiRequest(makerAuth.idToken, "POST", "/cash-receipts", {
      party_id: customerId,
      fiscal_period_id: aprilPeriodId,
      site_id: siteId,
      receipt_date: "2026-04-01",
      currency_code: "SAR",
      exchange_rate: "1.000000",
      amount_minor: "2000000",
      cash_account_id: accountsDb.cshSarId,
      reference: "OPEN-DEP-01",
    });
    assert.equal(crRes.status, 201);
    const crPostRes = await signedApiRequest(
      makerAuth.idToken,
      "POST",
      `/cash-receipts/${crRes.json.resource_id}/post`,
      { confirm_post: true }
    );
    assert.equal(crPostRes.status, 200);
    assert.equal(
      (
        await signedApiRequest(makerAuth.idToken, "POST", "/allocations", {
          cash_receipt_id: crPostRes.json.resource_id,
          allocations: [{ sales_invoice_id: sinvId, allocated_minor: "2000000" }],
        })
      ).status,
      201
    );

    // 4) Treasury Transfers (Dual-Leg, Cross-Currency with Realized FX Gain, and Independent Reversal)
    await syncPageToTab(makerPage, "nav-treasury");
    await makerPage.click('[data-testid="treasury-tab-transfers"]');

    // 4a. Cash SAR -> Bank SAR: 1,500,000 minor on 2026-04-01 (CSH-SAR = 500,000, BNK-SAR = 1,500,000)
    await makerPage.selectOption('[data-testid="transfer-period-select"]', aprilPeriodId);
    await makerPage.fill('[data-testid="transfer-date-input"]', "2026-04-01");
    await makerPage.selectOption('[data-testid="transfer-from-select"]', `cash:${accountsDb.cshSarId}`);
    await makerPage.selectOption('[data-testid="transfer-to-select"]', `bank:${accountsDb.bnkSarId}`);
    await makerPage.fill('[data-testid="transfer-from-amount-input"]', "1500000");
    await makerPage.fill('[data-testid="transfer-ref-input"]', "CASH-DEP-01");
    await waitBatch3Mutation(makerPage, "/treasury-transfers", 201, () =>
      makerPage.click('[data-testid="submit-transfer-btn"]')
    );

    // 4b. Bank SAR -> Bank EUR: 400,000 SAR @ 1.000000 -> 100,000 EUR @ 4.000000 on 2026-04-02 (BNK-SAR = 1,100,000, BNK-EUR = +100,000 EUR)
    await makerPage.fill('[data-testid="transfer-date-input"]', "2026-04-02");
    await makerPage.selectOption('[data-testid="transfer-from-select"]', `bank:${accountsDb.bnkSarId}`);
    await makerPage.selectOption('[data-testid="transfer-to-select"]', `bank:${accountsDb.bnkEurId}`);
    await makerPage.fill('[data-testid="transfer-from-amount-input"]', "400000");
    await makerPage.fill('[data-testid="transfer-from-rate-input"]', "1.000000");
    await makerPage.fill('[data-testid="transfer-to-amount-input"]', "100000");
    await makerPage.fill('[data-testid="transfer-to-rate-input"]', "4.000000");
    await makerPage.fill('[data-testid="transfer-ref-input"]', "FUND-EUR-01");
    await waitBatch3Mutation(makerPage, "/treasury-transfers", 201, () =>
      makerPage.click('[data-testid="submit-transfer-btn"]')
    );

    // 4c. Cross-currency Bank EUR -> Bank SAR: 50,000 EUR @ 4.100000 (205,000 SAR) -> 210,000 SAR @ 1.000000 (Realized FX Gain = +5,000 SAR)
    await makerPage.fill('[data-testid="transfer-date-input"]', "2026-04-05");
    await makerPage.selectOption('[data-testid="transfer-from-select"]', `bank:${accountsDb.bnkEurId}`);
    await makerPage.selectOption('[data-testid="transfer-to-select"]', `bank:${accountsDb.bnkSarId}`);
    await makerPage.fill('[data-testid="transfer-from-amount-input"]', "50000");
    await makerPage.fill('[data-testid="transfer-from-rate-input"]', "4.100000");
    await makerPage.fill('[data-testid="transfer-to-amount-input"]', "210000");
    await makerPage.fill('[data-testid="transfer-to-rate-input"]', "1.000000");
    await makerPage.fill('[data-testid="transfer-ref-input"]', "WIRE-FX-01");
    await waitBatch3Mutation(makerPage, "/treasury-transfers", 201, () =>
      makerPage.click('[data-testid="submit-transfer-btn"]')
    );

    // 4d. Same-currency Cash -> Bank 10,000 on 2026-04-06 then reverse independently (net 0)
    await makerPage.fill('[data-testid="transfer-date-input"]', "2026-04-06");
    await makerPage.selectOption('[data-testid="transfer-from-select"]', `cash:${accountsDb.cshSarId}`);
    await makerPage.selectOption('[data-testid="transfer-to-select"]', `bank:${accountsDb.bnkSarId}`);
    await makerPage.fill('[data-testid="transfer-from-amount-input"]', "10000");
    await makerPage.fill('[data-testid="transfer-from-rate-input"]', "1.000000");
    await makerPage.fill('[data-testid="transfer-ref-input"]', "REV-SLIP-01");
    await waitBatch3Mutation(makerPage, "/treasury-transfers", 201, () =>
      makerPage.click('[data-testid="submit-transfer-btn"]')
    );

    const revTargetTransfer = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT document_number FROM public.treasury_transfers
         WHERE accounting_entity_id = $1 AND reference = 'REV-SLIP-01' LIMIT 1`,
        [aeId]
      )
    );
    const revTransferDoc = revTargetTransfer.rows[0].document_number;
    await waitBatch3Mutation(makerPage, "/reverse", 201, () =>
      makerPage.click(`[data-testid="reverse-transfer-${revTransferDoc}"]`)
    );

    // 5) Operating Expenses BEFORE Bank Recon Close (Recoverable vs Non-Recoverable Tax, Duplicate Warning, 403 Maker-Checker, Bank Reimbursement)
    await makerPage.click('[data-testid="nav-expenses"]');
    await makerPage.selectOption('[data-testid="expense-period-select"]', aprilPeriodId);
    await makerPage.fill('[data-testid="expense-date-input"]', "2026-04-08");
    await makerPage.fill('[data-testid="expense-payee-input"]', "City Courier");
    await makerPage.selectOption('[data-testid="expense-source-select"]', "payable");
    await makerPage.selectOption('[data-testid="expense-currency-select"]', "SAR");
    await makerPage.fill('[data-testid="expense-rate-input"]', "1.000000");
    await makerPage.fill('[data-testid="expense-desc-input"]', "April Courier & Hospitality");

    // Line 0: Recoverable tax (10000 + 1500)
    await makerPage.selectOption('[data-testid="expense-line-account-0"]', expAccId);
    await makerPage.fill('[data-testid="expense-line-desc-0"]', "Express Delivery (Rec Tax)");
    await makerPage.fill('[data-testid="expense-line-ref-0"]', "REC-8801");
    await makerPage.fill('[data-testid="expense-line-amount-0"]', "10000");
    await makerPage.selectOption('[data-testid="expense-line-taxrate-0"]', recTaxRateId);
    await makerPage.fill('[data-testid="expense-line-tax-0"]', "1500");

    // Line 1: Non-Recoverable tax (20000 + 3000) -> 3000 capitalized into expense!
    await makerPage.click('[data-testid="expense-add-line-btn"]');
    await makerPage.selectOption('[data-testid="expense-line-account-1"]', expAccId);
    await makerPage.fill('[data-testid="expense-line-desc-1"]', "Client Catering (Non-Rec Tax)");
    await makerPage.fill('[data-testid="expense-line-ref-1"]', "REC-8802");
    await makerPage.fill('[data-testid="expense-line-amount-1"]', "20000");
    await makerPage.selectOption('[data-testid="expense-line-taxrate-1"]', nonRecTaxRateId);
    await makerPage.fill('[data-testid="expense-line-tax-1"]', "3000");

    await waitBatch3Mutation(makerPage, "/expenses", 201, () =>
      makerPage.click('[data-testid="create-expense-btn"]')
    );

    // Duplicate expense claim (same payee + date + net 30000) -> duplicate_warning_flag = true!
    await makerPage.fill('[data-testid="expense-payee-input"]', "City Courier");
    await makerPage.fill('[data-testid="expense-desc-input"]', "Duplicate Courier Attempt");
    await makerPage.selectOption('[data-testid="expense-line-account-0"]', expAccId);
    await makerPage.fill('[data-testid="expense-line-desc-0"]', "Combined Duplicate");
    await makerPage.fill('[data-testid="expense-line-amount-0"]', "30000");
    await makerPage.fill('[data-testid="expense-line-tax-0"]', "4500");
    await waitBatch3Mutation(makerPage, "/expenses", 201, () =>
      makerPage.click('[data-testid="create-expense-btn"]')
    );

    const expDb = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT id, document_number, duplicate_warning_flag
         FROM public.expenses
         WHERE accounting_entity_id = $1
         ORDER BY created_at_utc ASC`,
        [aeId]
      )
    );
    assert.equal(expDb.rows.length, 2);
    const expDoc = expDb.rows[0].document_number;
    const dupDoc = expDb.rows[1].document_number;
    assert.equal(expDb.rows[1].duplicate_warning_flag, true, "Duplicate claim MUST set duplicate_warning_flag=true");

    // Negative Maker-Checker check: Maker (accountant) self-approval MUST return 403!
    await waitBatch3Mutation(
      makerPage,
      "/transition",
      403,
      () => makerPage.click(`[data-testid="approve-expense-${expDoc}"]`),
      { expectRefresh: false }
    );

    // Checker rejects duplicate, approves & posts valid claim
    await syncPageToTab(checkerPage, "nav-expenses");
    await waitBatch3Mutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="reject-expense-${dupDoc}"]`)
    );
    await waitBatch3Mutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="approve-expense-${expDoc}"]`)
    );
    await waitBatch3Mutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="post-expense-${expDoc}"]`)
    );

    // Maker reimburses from BNK-SAR (-34,500 SAR -> BNK-SAR now 1,275,500 before bank fee)
    await syncPageToTab(makerPage, "nav-expenses");
    await makerPage.selectOption('[data-testid="reimburse-bank-select"]', accountsDb.bnkSarId);
    await waitBatch3Mutation(makerPage, "/reimburse", 201, () =>
      makerPage.click(`[data-testid="reimburse-expense-${expDoc}"]`)
    );

    // 6) Bank Statement Import (SHA-256 dup 409) + Session + Fee Adj (-2500 -> GL = 1,273,000, variance = 0) + Match/Unmatch/Rematch + Maker-Checker Close/Reopen
    await makerPage.click('[data-testid="nav-treasury"]');
    await makerPage.click('[data-testid="treasury-tab-recon"]');

    const csvText = [
      "txn_date,description,amount_minor,reference",
      "2026-04-05,FX Wire Deposit,210000,WIRE-FX-01",
      "2026-04-07,Monthly Bank Fee,-2500,FEE-APR",
    ].join("\n");

    await makerPage.selectOption('[data-testid="import-bank-select"]', accountsDb.bnkSarId);
    await makerPage.fill('[data-testid="import-filename-input"]', "apr2026_sar.csv");
    await makerPage.fill('[data-testid="import-csv-textarea"]', csvText);
    await waitBatch3Mutation(makerPage, "/bank-reconciliations/imports", 201, () =>
      makerPage.click('[data-testid="import-statement-btn"]')
    );

    // Re-importing identical SHA-256 CSV MUST fail 409!
    await makerPage.fill('[data-testid="import-filename-input"]', "apr2026_sar_duplicate.csv");
    await waitBatch3Mutation(
      makerPage,
      "/bank-reconciliations/imports",
      409,
      () => makerPage.click('[data-testid="import-statement-btn"]'),
      { expectRefresh: false }
    );

    // Open recon session on BNK-SAR for 2026-04 (closing statement balance = 1,273,000 matches GL after 2,500 bank fee!)
    await makerPage.selectOption('[data-testid="recon-bank-select"]', accountsDb.bnkSarId);
    await makerPage.selectOption('[data-testid="recon-period-select"]', aprilPeriodId);
    await makerPage.fill('[data-testid="recon-start-input"]', "2026-04-01");
    await makerPage.fill('[data-testid="recon-end-input"]', "2026-04-30");
    await makerPage.fill('[data-testid="recon-open-bal-input"]', "0");
    await makerPage.fill('[data-testid="recon-close-bal-input"]', "1273000");
    await waitBatch3Mutation(makerPage, "/bank-reconciliations", 201, () =>
      makerPage.click('[data-testid="create-recon-session-btn"]')
    );

    const reconDb = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT id, document_number FROM public.bank_reconciliation_sessions
         WHERE accounting_entity_id = $1 ORDER BY created_at_utc DESC LIMIT 1`,
        [aeId]
      )
    );
    const reconSessionId = reconDb.rows[0].id;
    const reconDoc = reconDb.rows[0].document_number;

    await Promise.all([
      makerPage.waitForResponse((r) => r.url().includes(`/bank-reconciliations/${reconSessionId}`) && r.status() === 200),
      makerPage.click(`[data-testid="open-recon-detail-${reconDoc}"]`),
    ]);
    await makerPage.waitForSelector('[data-testid="recon-detail-status"]');

    // Post Bank Fee adjustment (-2500 Bank / +2500 Bank Charges)
    await makerPage.selectOption('[data-testid="recon-adj-type-select"]', "bank_fee");
    await makerPage.fill('[data-testid="recon-adj-amount-input"]', "2500");
    await makerPage.selectOption('[data-testid="recon-adj-offset-select"]', bankFeeExpId);
    await makerPage.fill('[data-testid="recon-adj-desc-input"]', "April monthly bank fee");
    await waitBatch3Mutation(
      makerPage,
      "/adjustments",
      201,
      () => makerPage.click('[data-testid="recon-adj-submit-btn"]'),
      { extraGetFragment: `/bank-reconciliations/${reconSessionId}` }
    );

    const stmtTable = makerPage.locator('div:has(> h4:text-matches("Statement Lines|بنود الكشف البنكي")) table');
    const glTable = makerPage.locator('div:has(> h4:text-matches("Ledger Bank Postings|قيود الأستاذ العام للبنك")) table');

    // Match 210000 -> Unmatch -> Rematch 210000
    await stmtTable.locator("tbody tr", { hasText: "FX Wire Deposit" }).click();
    await glTable.locator("tbody tr", { hasText: "210000" }).click();
    await makerPage.fill('[data-testid="recon-match-amount-input"]', "210000");
    await waitBatch3Mutation(
      makerPage,
      "/match",
      200,
      () => makerPage.click('[data-testid="recon-match-btn"]'),
      { extraGetFragment: `/bank-reconciliations/${reconSessionId}` }
    );

    await makerPage.waitForSelector('[data-testid^="recon-unmatch-"]');
    await waitBatch3Mutation(
      makerPage,
      "/unmatch",
      200,
      () => makerPage.locator('[data-testid^="recon-unmatch-"]').first().click(),
      { extraGetFragment: `/bank-reconciliations/${reconSessionId}` }
    );

    await stmtTable.locator("tbody tr", { hasText: "FX Wire Deposit" }).click();
    await glTable.locator("tbody tr", { hasText: "210000" }).click();
    await makerPage.fill('[data-testid="recon-match-amount-input"]', "210000");
    await waitBatch3Mutation(
      makerPage,
      "/match",
      200,
      () => makerPage.click('[data-testid="recon-match-btn"]'),
      { extraGetFragment: `/bank-reconciliations/${reconSessionId}` }
    );

    // Match -2500 fee line
    await stmtTable.locator("tbody tr", { hasText: "Monthly Bank Fee" }).click();
    await glTable.locator("tbody tr", { hasText: "-2500" }).click();
    await makerPage.fill('[data-testid="recon-match-amount-input"]', "2500");
    await waitBatch3Mutation(
      makerPage,
      "/match",
      200,
      () => makerPage.click('[data-testid="recon-match-btn"]'),
      { extraGetFragment: `/bank-reconciliations/${reconSessionId}` }
    );

    // Negative Maker-Checker check: Maker (session creator) cannot close self-created session -> 403!
    await waitBatch3Mutation(
      makerPage,
      "/transition",
      403,
      () => makerPage.click('[data-testid="recon-close-btn"]'),
      { expectRefresh: false }
    );

    // Checker reviews, closes, reopens, re-reviews, and re-closes with Variance = 0
    await syncPageToTab(checkerPage, "nav-treasury");
    await checkerPage.click('[data-testid="treasury-tab-recon"]');
    await Promise.all([
      checkerPage.waitForResponse((r) => r.url().includes(`/bank-reconciliations/${reconSessionId}`) && r.status() === 200),
      checkerPage.click(`[data-testid="open-recon-detail-${reconDoc}"]`),
    ]);
    await waitBatch3Mutation(
      checkerPage,
      "/transition",
      200,
      () => checkerPage.click('[data-testid="recon-review-btn"]'),
      { extraGetFragment: `/bank-reconciliations/${reconSessionId}` }
    );
    await waitBatch3Mutation(
      checkerPage,
      "/transition",
      200,
      () => checkerPage.click('[data-testid="recon-close-btn"]'),
      { extraGetFragment: `/bank-reconciliations/${reconSessionId}` }
    );
    assert.match((await checkerPage.textContent('[data-testid="recon-detail-status"]'))?.trim() ?? "", /^closed$/i);

    await checkerPage.fill('[data-testid="recon-reopen-reason-input"]', "Verify audit reopen");
    await waitBatch3Mutation(
      checkerPage,
      "/transition",
      200,
      () => checkerPage.click('[data-testid="recon-reopen-btn"]'),
      { extraGetFragment: `/bank-reconciliations/${reconSessionId}` }
    );
    await waitBatch3Mutation(
      checkerPage,
      "/transition",
      200,
      () => checkerPage.click('[data-testid="recon-review-btn"]'),
      { extraGetFragment: `/bank-reconciliations/${reconSessionId}` }
    );
    await waitBatch3Mutation(
      checkerPage,
      "/transition",
      200,
      () => checkerPage.click('[data-testid="recon-close-btn"]'),
      { extraGetFragment: `/bank-reconciliations/${reconSessionId}` }
    );

    // 7) Fixed Assets, Deduplicated Capitalization (409 dup), April Depreciation (403 self-approve & 409 dup) & FA Recon
    await makerPage.click('[data-testid="nav-assets"]');
    await makerPage.fill('[data-testid="fa-cat-code-input"]', "IT-EQ");
    await makerPage.fill('[data-testid="fa-cat-name-input"]', "IT & Servers");
    await makerPage.fill('[data-testid="fa-cat-life-input"]', "12");
    await makerPage.selectOption('[data-testid="fa-cat-asset-acc"]', faCostAccId);
    await makerPage.selectOption('[data-testid="fa-cat-accum-acc"]', faAccumAccId);
    await makerPage.selectOption('[data-testid="fa-cat-depr-acc"]', faDeprExpId);
    await makerPage.selectOption('[data-testid="fa-cat-disp-acc"]', faDispGlId);
    await waitBatch3Mutation(makerPage, "/fixed-assets/categories", 201, () =>
      makerPage.click('[data-testid="create-fa-cat-btn"]')
    );

    await makerPage.fill('[data-testid="fa-code-input"]', "FA-SRV-01");
    await makerPage.fill('[data-testid="fa-name-input"]', "Primary Core Server");
    await makerPage.fill('[data-testid="fa-acq-date-input"]', "2026-04-02");
    await makerPage.fill('[data-testid="fa-cost-input"]', "120000");
    await makerPage.fill('[data-testid="fa-salvage-input"]', "0");
    await makerPage.fill('[data-testid="fa-life-input"]', "12");
    await makerPage.selectOption('[data-testid="fa-source-type-select"]', "supplier_invoice_line");
    await makerPage.fill('[data-testid="fa-source-id-input"]', "PINV-LINE-100");
    await waitBatch3Mutation(makerPage, "/fixed-assets", 201, () =>
      makerPage.click('[data-testid="create-fa-btn"]')
    );

    // Duplicate capitalization source MUST return 409!
    await makerPage.fill('[data-testid="fa-code-input"]', "FA-SRV-DUP");
    await makerPage.fill('[data-testid="fa-name-input"]', "Duplicate Core Server");
    await makerPage.fill('[data-testid="fa-cost-input"]', "120000");
    await waitBatch3Mutation(
      makerPage,
      "/fixed-assets",
      409,
      () => makerPage.click('[data-testid="create-fa-btn"]'),
      { expectRefresh: false }
    );

    // Capitalize FA-SRV-01 from CSH-SAR in 2026-04
    await makerPage.selectOption('[data-testid="fa-cap-period-select"]', aprilPeriodId);
    await makerPage.selectOption('[data-testid="fa-cap-cash-select"]', accountsDb.cshSarId);
    await waitBatch3Mutation(makerPage, "/capitalize", 200, () =>
      makerPage.click('[data-testid="capitalize-fa-FA-SRV-01"]')
    );

    // Run April Depreciation (120000 / 12 = 10000)
    await makerPage.click('[data-testid="assets-tab-depreciation"]');
    await makerPage.selectOption('[data-testid="depr-period-select"]', aprilPeriodId);
    await makerPage.fill('[data-testid="depr-run-date-input"]', "2026-04-30");
    await waitBatch3Mutation(makerPage, "/depreciation-runs", 201, () =>
      makerPage.click('[data-testid="create-depr-run-btn"]')
    );

    const deprDb = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT id, document_number FROM public.depreciation_runs
         WHERE accounting_entity_id = $1 AND fiscal_period_id = $2 LIMIT 1`,
        [aeId, aprilPeriodId]
      )
    );
    const aprilDeprId = deprDb.rows[0].id;
    const aprilDeprDoc = deprDb.rows[0].document_number;

    // Self-approval on depreciation run MUST return 403!
    const selfApproveDepr = await signedApiRequest(makerAuth.idToken, "POST", `/depreciation-runs/${aprilDeprId}/transition`, {
      action: "approve",
    });
    assert.equal(selfApproveDepr.status, 403, "Maker self-approving depreciation run must fail 403");

    // Checker reviews, approves & posts April depreciation
    await syncPageToTab(checkerPage, "nav-assets");
    await checkerPage.click('[data-testid="assets-tab-depreciation"]');
    await waitBatch3Mutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="review-depr-${aprilDeprDoc}"]`)
    );
    await waitBatch3Mutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="approve-depr-${aprilDeprDoc}"]`)
    );
    await waitBatch3Mutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="post-depr-${aprilDeprDoc}"]`)
    );

    const faReconVarText = (await checkerPage.textContent('[data-testid="fa-reconciliation-variance"]'))?.trim() ?? "";
    assert.equal(faReconVarText, "0", `Expected FA reconciliation variance to be "0", got: ${faReconVarText}`);

    // Duplicate period depreciation MUST return 409!
    await syncPageToTab(makerPage, "nav-assets");
    await makerPage.click('[data-testid="assets-tab-depreciation"]');
    await makerPage.selectOption('[data-testid="depr-period-select"]', aprilPeriodId);
    await makerPage.fill('[data-testid="depr-run-date-input"]', "2026-04-30");
    await waitBatch3Mutation(
      makerPage,
      "/depreciation-runs",
      409,
      () => makerPage.click('[data-testid="create-depr-run-btn"]'),
      { expectRefresh: false }
    );

    // 8) April FX Rate Proposal (Maker-Checker) & Monetary-Only Revaluation (50,000 EUR @ 4.20 = 210,000 vs carrying 195,000 -> +15,000)
    await makerPage.click('[data-testid="nav-fx"]');
    await makerPage.selectOption('[data-testid="fx-from-currency-select"]', "EUR");
    await makerPage.fill('[data-testid="fx-effective-date-input"]', "2026-04-30");
    await makerPage.fill('[data-testid="fx-rate-input"]', "4.200000");
    await makerPage.fill('[data-testid="fx-source-input"]', "SAMA Closing Spot");
    await waitBatch3Mutation(makerPage, "/exchange-rate-proposals", 201, () =>
      makerPage.click('[data-testid="submit-fx-proposal-btn"]')
    );

    const fxProp1Db = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT document_number FROM public.exchange_rate_proposals
         WHERE accounting_entity_id = $1 ORDER BY proposed_at_utc DESC LIMIT 1`,
        [aeId]
      )
    );
    const aprilFxPropDoc = fxProp1Db.rows[0].document_number;

    await syncPageToTab(checkerPage, "nav-fx");
    await waitBatch3Mutation(checkerPage, "/review", 200, () =>
      checkerPage.click(`[data-testid="approve-fx-${aprilFxPropDoc}"]`)
    );

    await syncPageToTab(makerPage, "nav-fx");
    await makerPage.selectOption('[data-testid="fx-reval-period-select"]', aprilPeriodId);
    await makerPage.fill('[data-testid="fx-reval-date-input"]', "2026-04-30");
    await waitBatch3Mutation(makerPage, "/fx-revaluations", 201, () =>
      makerPage.click('[data-testid="create-fx-reval-btn"]')
    );

    const fxBatch1Db = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT id, document_number, total_gain_loss_base_minor::text AS gl_minor
         FROM public.fx_revaluation_batches WHERE accounting_entity_id = $1 AND fiscal_period_id = $2 LIMIT 1`,
        [aeId, aprilPeriodId]
      )
    );
    const aprilFxBatchDoc = fxBatch1Db.rows[0].document_number;
    assert.equal(fxBatch1Db.rows[0].gl_minor, "15000", "500 EUR revalued @ 4.200000 = 210000 vs carrying 195000 => +15000 SAR");

    await syncPageToTab(checkerPage, "nav-fx");
    await waitBatch3Mutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="review-fx-batch-${aprilFxBatchDoc}"]`)
    );
    await waitBatch3Mutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="approve-fx-batch-${aprilFxBatchDoc}"]`)
    );
    await waitBatch3Mutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="post-fx-batch-${aprilFxBatchDoc}"]`)
    );

    // 9) April Period Checklist -> Close -> 409 JE Blocked -> Reopen Request -> Checker Reopen -> Re-close -> 403 Non-Owner Lock -> Owner Lock -> 409 Locked Reopen
    await syncPageToTab(makerPage, "nav-period_close");
    await Promise.all([
      makerPage.waitForResponse((r) => r.url().includes(`/fiscal-periods/${aprilPeriodId}/close-preview`) && r.status() === 200),
      makerPage.click('[data-testid="preview-close-2026-04"]'),
    ]);
    await makerPage.waitForSelector('[data-testid="period-close-checklist-card"]');
    const checklistText = await makerPage.textContent('[data-testid="period-close-checklist-card"]');
    assert.ok(checklistText?.includes("READY TO CLOSE"), `Expected 2026-04 checklist READY TO CLOSE, got: ${checklistText}`);

    await Promise.all([
      makerPage.waitForResponse((r) => r.url().includes(`/fiscal-periods/${aprilPeriodId}/close`) && r.status() === 201),
      makerPage.waitForResponse((r) => r.url().includes(`/fiscal-periods/${aprilPeriodId}/close-preview`) && r.status() === 200),
      makerPage.click('[data-testid="close-period-2026-04"]'),
    ]);
    assert.match((await makerPage.textContent('[data-testid="period-status-2026-04"]'))?.trim() ?? "", /^closed$/i);

    // Posting into closed period MUST fail with 409 PERIOD_CLOSED
    const postClosedRes = await signedApiRequest(makerAuth.idToken, "POST", "/journal-entries", {
      fiscal_period_id: aprilPeriodId,
      entry_date: "2026-04-15",
      description: "Blocked closed-period entry",
      lines: [
        { account_id: cashGlId, currency_code: "SAR", amount_minor: "100", exchange_rate: "1.000000" },
        { account_id: revAccId, currency_code: "SAR", amount_minor: "-100", exchange_rate: "1.000000" },
      ],
    });
    assert.equal(postClosedRes.status, 409, "Posting JE into closed period must fail 409");

    // Maker requests reopen -> Checker approves reopen -> Maker re-closes
    await makerPage.fill('[data-testid="period-reopen-reason-input"]', "Verify audited period reopen");
    await waitBatch3Mutation(makerPage, "/reopen-requests", 201, () =>
      makerPage.click('[data-testid="request-reopen-2026-04"]')
    );

    await syncPageToTab(checkerPage, "nav-period_close");
    await checkerPage.fill('[data-testid="period-reopen-reason-input"]', "Approved audited reopen");
    await waitBatch3Mutation(checkerPage, "/reopen", 200, () =>
      checkerPage.click('[data-testid="approve-reopen-2026-04"]')
    );
    assert.match((await checkerPage.textContent('[data-testid="period-status-2026-04"]'))?.trim() ?? "", /^open$/i);

    await syncPageToTab(makerPage, "nav-period_close");
    await Promise.all([
      makerPage.waitForResponse((r) => r.url().includes(`/fiscal-periods/${aprilPeriodId}/close`) && r.status() === 201),
      makerPage.waitForResponse((r) => r.url().includes(`/fiscal-periods/${aprilPeriodId}/close-preview`) && r.status() === 200),
      makerPage.click('[data-testid="close-period-2026-04"]'),
    ]);

    // Non-owner lock MUST fail 403
    const nonOwnerLock = await signedApiRequest(makerAuth.idToken, "POST", `/fiscal-periods/${aprilPeriodId}/lock`, {
      confirm_lock: true,
    });
    assert.equal(nonOwnerLock.status, 403);

    // Owner locks 2026-04 permanently
    await syncPageToTab(checkerPage, "nav-period_close");
    await waitBatch3Mutation(checkerPage, "/lock", 200, () =>
      checkerPage.click('[data-testid="lock-period-2026-04"]')
    );
    assert.match((await checkerPage.textContent('[data-testid="period-status-2026-04"]'))?.trim() ?? "", /^locked$/i);

    const reopenLocked = await signedApiRequest(checkerAuth.idToken, "POST", `/fiscal-periods/${aprilPeriodId}/reopen`, {
      reason: "Attempt locked reopen",
    });
    assert.equal(reopenLocked.status, 409, "Locked period cannot be reopened even by Owner");

    // 10) May 2026: Dispose Asset (Gain +10,000, Dup Disposal 409) + May FX Proposal & Reval + May Annual Close
    await syncPageToTab(makerPage, "nav-assets");
    await makerPage.selectOption('[data-testid="fa-cap-period-select"]', mayPeriodId);
    await makerPage.selectOption('[data-testid="fa-disp-bank-select"]', accountsDb.bnkSarId);
    await makerPage.fill('[data-testid="fa-disp-proceeds-input"]', "120000");
    await waitBatch3Mutation(makerPage, "/dispose", 201, () =>
      makerPage.click('[data-testid="dispose-fa-FA-SRV-01"]')
    );

    const fa1Row = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT id, status FROM public.fixed_assets WHERE accounting_entity_id = $1 AND asset_code = 'FA-SRV-01'`, [aeId])
    );
    assert.equal(fa1Row.rows[0].status, "disposed");
    const dupDispose = await signedApiRequest(makerAuth.idToken, "POST", `/fixed-assets/${fa1Row.rows[0].id}/dispose`, {
      fiscal_period_id: mayPeriodId,
      disposal_date: "2026-05-31",
      disposal_type: "scrap",
      currency_code: "SAR",
      exchange_rate: "1.000000",
      proceeds_minor: "0",
    });
    assert.equal(dupDispose.status, 409, "Double disposal of FA-SRV-01 must fail 409");

    // May FX rate proposal + revaluation batch (required by period close checklist for non-zero BNK-EUR!)
    await makerPage.click('[data-testid="nav-fx"]');
    await makerPage.selectOption('[data-testid="fx-from-currency-select"]', "EUR");
    await makerPage.fill('[data-testid="fx-effective-date-input"]', "2026-05-31");
    await makerPage.fill('[data-testid="fx-rate-input"]', "4.250000");
    await makerPage.fill('[data-testid="fx-source-input"]', "May SAMA Closing");
    await waitBatch3Mutation(makerPage, "/exchange-rate-proposals", 201, () =>
      makerPage.click('[data-testid="submit-fx-proposal-btn"]')
    );

    const fxProp2Db = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT document_number FROM public.exchange_rate_proposals
         WHERE accounting_entity_id = $1 ORDER BY proposed_at_utc DESC LIMIT 1`,
        [aeId]
      )
    );
    const mayFxPropDoc = fxProp2Db.rows[0].document_number;

    await syncPageToTab(checkerPage, "nav-fx");
    await waitBatch3Mutation(checkerPage, "/review", 200, () =>
      checkerPage.click(`[data-testid="approve-fx-${mayFxPropDoc}"]`)
    );

    await syncPageToTab(makerPage, "nav-fx");
    await makerPage.selectOption('[data-testid="fx-reval-period-select"]', mayPeriodId);
    await makerPage.fill('[data-testid="fx-reval-date-input"]', "2026-05-31");
    await waitBatch3Mutation(makerPage, "/fx-revaluations", 201, () =>
      makerPage.click('[data-testid="create-fx-reval-btn"]')
    );

    const fxBatch2Db = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT document_number FROM public.fx_revaluation_batches
         WHERE accounting_entity_id = $1 AND fiscal_period_id = $2 LIMIT 1`,
        [aeId, mayPeriodId]
      )
    );
    const mayFxBatchDoc = fxBatch2Db.rows[0].document_number;

    await syncPageToTab(checkerPage, "nav-fx");
    await waitBatch3Mutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="review-fx-batch-${mayFxBatchDoc}"]`)
    );
    await waitBatch3Mutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="approve-fx-batch-${mayFxBatchDoc}"]`)
    );
    await waitBatch3Mutation(checkerPage, "/transition", 200, () =>
      checkerPage.click(`[data-testid="post-fx-batch-${mayFxBatchDoc}"]`)
    );

    // Annual Close on 2026-05
    await checkerPage.click('[data-testid="nav-period_close"]');
    await Promise.all([
      checkerPage.waitForResponse((r) => r.url().includes(`/fiscal-periods/${mayPeriodId}/close-preview`) && r.status() === 200),
      checkerPage.click('[data-testid="preview-close-2026-05"]'),
    ]);
    const mayChecklistText = await checkerPage.textContent('[data-testid="period-close-checklist-card"]');
    assert.ok(mayChecklistText?.includes("READY TO CLOSE"), `Expected 2026-05 checklist READY TO CLOSE, got: ${mayChecklistText}`);

    await waitBatch3Mutation(checkerPage, "/annual-close", 201, () =>
      checkerPage.click('[data-testid="annual-close-2026-05"]')
    );
    assert.match((await checkerPage.textContent('[data-testid="period-status-2026-05"]'))?.trim() ?? "", /^closed$/i);

    // 11) Core Financial Reports + Audited CSV Export + Browser Reload + Subledger Reconciliation + Direct PG Integrity Checks
    await checkerPage.click('[data-testid="nav-reports"]');
    await checkerPage.fill('[data-testid="report-start-date"]', "2026-04-01");
    await checkerPage.fill('[data-testid="report-end-date"]', "2026-05-31");

    await checkerPage.click('[data-testid="report-tab-trial_balance"]');
    await Promise.all([
      checkerPage.waitForResponse((r) => r.url().includes("/reports/trial-balance/extended") && r.status() === 200),
      checkerPage.click('[data-testid="run-report-btn"]'),
    ]);
    await checkerPage.waitForSelector('[data-testid="report-tb-section"]');
    const tbStatus = (await checkerPage.textContent('[data-testid="report-tb-balance-status"]'))?.trim() ?? (await checkerPage.textContent('[data-testid="report-tb-section"]')) ?? "";
    assert.ok(tbStatus.includes("BALANCED") && !tbStatus.includes("UNBALANCED"), `Expected TB BALANCED, got: ${tbStatus}`);

    await checkerPage.click('[data-testid="report-tab-income_statement"]');
    await Promise.all([
      checkerPage.waitForResponse((r) => r.url().includes("/reports/income-statement") && r.status() === 200),
      checkerPage.click('[data-testid="run-report-btn"]'),
    ]);
    await checkerPage.waitForSelector('[data-testid="report-is-section"]');

    await checkerPage.click('[data-testid="report-tab-balance_sheet"]');
    await checkerPage.fill('[data-testid="report-asof-date"]', "2026-05-31");
    await Promise.all([
      checkerPage.waitForResponse((r) => r.url().includes("/reports/balance-sheet") && r.status() === 200),
      checkerPage.click('[data-testid="run-report-btn"]'),
    ]);
    await checkerPage.waitForSelector('[data-testid="report-bs-section"]');
    const bsStatus = (await checkerPage.textContent('[data-testid="report-bs-balance-status"]'))?.trim() ?? (await checkerPage.textContent('[data-testid="report-bs-section"]')) ?? "";
    assert.ok(bsStatus.includes("Assets = Liabilities + Equity + Current P&L") || (bsStatus.includes("BALANCED") && !bsStatus.includes("UNBALANCED")), `Expected BS balanced, got: ${bsStatus}`);

    await checkerPage.click('[data-testid="report-tab-general_ledger"]');
    await checkerPage.selectOption('[data-testid="report-gl-account-select"]', bankSarGlId);
    await Promise.all([
      checkerPage.waitForResponse((r) => r.url().includes("/reports/general-ledger") && r.status() === 200),
      checkerPage.click('[data-testid="run-report-btn"]'),
    ]);
    await checkerPage.waitForSelector('[data-testid="report-gl-section"]');

    await checkerPage.click('[data-testid="report-tab-cash_flow"]');
    await Promise.all([
      checkerPage.waitForResponse((r) => r.url().includes("/reports/cash-flow") && r.status() === 200),
      checkerPage.click('[data-testid="run-report-btn"]'),
    ]);
    await checkerPage.waitForSelector('[data-testid="report-cf-section"]');
    const cfText = (await checkerPage.textContent('[data-testid="report-cf-reconciled-status"]'))?.trim() ?? (await checkerPage.textContent('[data-testid="report-cf-section"]')) ?? "";
    assert.ok(cfText.includes("RECONCILED TO GL CASH"), `Expected cash flow reconciled, got: ${cfText}`);

    // Audited Safe CSV Export with UTF-8 BOM
    const [csvRes] = await Promise.all([
      checkerPage.waitForResponse((r) => r.url().includes("/reports/export-csv") && r.status() === 200),
      checkerPage.click('[data-testid="export-report-csv-btn"]'),
    ]);
    const csvPayload = await csvRes.json();
    assert.ok(String(csvPayload?.data?.csv_content ?? "").startsWith("\uFEFF"), "Exported CSV MUST start with UTF-8 BOM");
    await checkerPage.waitForSelector('[data-testid="batch3-feedback"]');

    // Browser reload persistence check + Subledger-to-GL Reconciliation screen
    await checkerPage.reload({ waitUntil: "networkidle" });
    await signInAndSync(checkerPage, checkerEmail);
    await checkerPage.click('[data-testid="nav-reconciliation"]');
    await Promise.all([
      checkerPage.waitForResponse((r) => r.url().includes(`/api/v1/entities/${aeId}/reconciliation`) && r.status() === 200),
      checkerPage.click('[data-testid="recon-refresh-btn"]'),
    ]);
    await checkerPage.waitForSelector('[data-testid="recon-overall-status"]');
    const overallRecon = await checkerPage.textContent('[data-testid="recon-overall-status"]');
    assert.ok(overallRecon?.includes("RECONCILED"), `Expected RECONCILED, got: ${overallRecon}`);
    for (const code of ["AR", "AP", "INVENTORY", "CASH"]) {
      const rowText = await checkerPage.textContent(`[data-testid="recon-row-${code}"]`);
      assert.ok(rowText?.includes("0.00 SAR"), `Expected ${code} variance 0.00 SAR, got: ${rowText}`);
    }

    // Direct PostgreSQL Zero-Variance & Audit Log Assertions
    const pgCheck = await pgRepo.withTenantAppTransaction(runner, aeId, async (tx) => {
      const ar = await tx.query(`SELECT variance_minor::text FROM public.v_reconciliation_ap WHERE accounting_entity_id = $1`, [aeId]);
      const recAr = await tx.query(`SELECT variance_minor::text FROM public.v_reconciliation_ar WHERE accounting_entity_id = $1`, [aeId]);
      const inv = await tx.query(`SELECT variance_minor::text FROM public.v_reconciliation_inventory WHERE accounting_entity_id = $1`, [aeId]);
      const cash = await tx.query(`SELECT variance_minor::text FROM public.v_reconciliation_cash WHERE accounting_entity_id = $1`, [aeId]);
      const fa = await tx.query(`SELECT variance_minor::text FROM public.v_reconciliation_fixed_assets WHERE accounting_entity_id = $1`, [aeId]);
      const audits = await tx.query(`SELECT action FROM public.audit_logs WHERE accounting_entity_id = $1`, [aeId]);
      return {
        ap: ar.rows[0]?.variance_minor,
        ar: recAr.rows[0]?.variance_minor,
        inv: inv.rows[0]?.variance_minor,
        cash: cash.rows[0]?.variance_minor,
        fa: fa.rows[0]?.variance_minor,
        actions: audits.rows.map((r) => r.action),
      };
    });

    assert.equal(pgCheck.ar, "0", `Direct PG AR variance must be 0, got ${pgCheck.ar}`);
    assert.equal(pgCheck.ap, "0", `Direct PG AP variance must be 0, got ${pgCheck.ap}`);
    assert.equal(pgCheck.inv, "0", `Direct PG INVENTORY variance must be 0, got ${pgCheck.inv}`);
    assert.equal(pgCheck.cash, "0", `Direct PG CASH variance must be 0, got ${pgCheck.cash}`);
    assert.equal(pgCheck.fa, "0", `Direct PG FIXED_ASSETS variance must be 0, got ${pgCheck.fa}`);
    assert.ok(pgCheck.actions.includes("export.csv"), "Audit log must contain export.csv");
    assert.ok(pgCheck.actions.includes("fiscal_period.lock"), "Audit log must contain fiscal_period.lock");
    assert.ok(pgCheck.actions.includes("fiscal_period.annual_close"), "Audit log must contain fiscal_period.annual_close");

    assert.equal(pageErrors.length, 0, `Uncaught browser page errors: ${pageErrors.join("; ")}`);
    assert.equal(unexpectedServerErrors.length, 0, `Unexpected HTTP 5xx responses: ${unexpectedServerErrors.join("; ")}`);
    assert.ok(diagnosticLogs.length >= 6, "Expected structured internal diagnostics for 403/409 negative checks");
    for (const d of diagnosticLogs) {
      const serialized = JSON.stringify(d);
      assert.equal(d.event, "mizan.http.error");
      assert.ok(d.request_id && d.correlation_id && d.trace_id);
      assert.equal(/SELECT|INSERT|UPDATE|Bearer|password|MizanB3E2e/i.test(serialized), false, `Diagnostic leaked sensitive data: ${serialized}`);
    }

    console.log("PASS: Real Browser Batch 3 E2E completed (Dual Maker/Checker Chromium -> Vite -> node:http -> PostgreSQL -> UI) with 0.00 AR/AP/INVENTORY/CASH/FIXED_ASSETS variance.");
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
      throw new Error(`Unexpected pg.Pool errors during Batch 3 Browser E2E teardown: ${unexpectedPoolErrors.map((e) => e.message).join("; ")}`);
    }
    if (remaining > 0) {
      throw new Error(`CONNECTION_LEAK_DETECTED: ${remaining} session(s) remained on ${tempDbName}`);
    }
  }
}

main().catch((err) => {
  console.error("BATCH 3 BROWSER E2E FAILED:", err);
  process.exit(1);
});
