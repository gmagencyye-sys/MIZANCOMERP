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
 * MIZAN ERP — Real Browser O2C End-to-End Acceptance Runner
 *
 * Architecture exercised end-to-end:
 *   Real Headless Chromium (Playwright)
 *     -> Real Vite Production Preview Server (web-app/dist)
 *     -> Real Firebase Auth Emulator (volatile In-Memory ID Token)
 *     -> Real Node.js HTTP Server (node:http + Hono + strict CORS + Canonical Hash v1)
 *     -> Live PostgreSQL Database (Migrations 0001..0013 + ENABLE/FORCE RLS)
 *     -> REST JSON Response -> Real Browser UI Assertions + PG State Assertions
 *
 * Fails honestly with explicit "BLOCKED:" status if Chromium/Playwright,
 * PostgreSQL (DATABASE_URL), Firebase Auth Emulator, or built bundles are unavailable.
 */

const REPO_ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..");
const BACKEND_DIST = resolve(REPO_ROOT, "backend-core", "dist");
const WEB_APP_DIR = resolve(REPO_ROOT, "web-app");
const MIGRATIONS_DIR = resolve(REPO_ROOT, "backend-core", "src", "db", "migrations");
const EMULATOR_API_KEY = process.env["VITE_FIREBASE_API_KEY"]?.trim() || "demo-mizan-api-key";
const EMULATOR_PROJECT_ID = process.env["VITE_FIREBASE_PROJECT_ID"]?.trim() || "demo-mizan-erp";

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
    console.error("STATUS: BLOCKED — Real Browser O2C E2E prerequisites are not available in this environment:");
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
  const tempDbName = `mizan_web_e2e_${randomBytes(4).toString("hex")}`.toLowerCase();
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
  const pool = new Pool({ connectionString: parsedDb.toString(), max: 8 });
  pool.on("connect", (c) => livePoolClients.add(c));
  pool.on("remove", (c) => livePoolClients.delete(c));
  pool.on("error", (err) => {
    if (!(isClosing && err?.code === "57P01")) unexpectedPoolErrors.push(err);
  });

  const tempMediaDir = mkdtempSync(join(tmpdir(), "mizan-e2e-media-"));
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

    // Provision real Firebase Auth Emulator user
    const e2eEmail = `o2c.e2e.${randomBytes(3).toString("hex")}@mizan.test`;
    const e2ePassword = "MizanE2ePass#2026!";
    const emulatorUser = await createEmulatorUserAndVerify({
      authEmulatorHost,
      email: e2eEmail,
      password: e2ePassword,
      displayName: "Nadia E2E Owner",
    });

    // Seed authoritative PostgreSQL entity, legal entity (SA), SAR currency, period 2026-04, GL accounts & cashbox
    const wsId = randomUUID();
    const aeId = randomUUID();
    const legalId = randomUUID();
    const siteId = randomUUID();
    const openPeriodId = randomUUID();
    const ownerId = randomUUID();
    const arAccId = randomUUID();
    const cashGlId = randomUUID();
    const revAccId = randomUUID();
    const taxAccId = randomUUID();
    const cogsAccId = randomUUID();
    const invAccId = randomUUID();
    const eqAccId = randomUUID();
    const apAccId = randomUUID();
    const cashAccountId = randomUUID();

    await adminExec.query(
      `INSERT INTO public.principals (id, firebase_uid, username, display_name, email, status)
       VALUES ($1, $2, 'e2e_owner', 'Nadia E2E Owner', $3, 'active')`,
      [ownerId, emulatorUser.firebaseUid, e2eEmail]
    );
    await adminExec.query(
      `INSERT INTO public.workspaces (
         id, workspace_type, display_name,
         created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
       ) VALUES ($1, 'organization', 'Mizan Browser E2E Workspace', $2, 'Nadia E2E Owner', $2, 'Nadia E2E Owner')`,
      [wsId, ownerId]
    );
    await adminExec.query(
      `INSERT INTO public.accounting_entities (
         id, workspace_id, entity_type, display_name, setup_state, base_currency_code, entity_timezone,
         created_by_user_id, created_by_name, updated_by_user_id, updated_by_name
       ) VALUES ($1, $2, 'business', 'Al-Mizan Trading SA', 'configured', 'SAR', 'Asia/Riyadh', $3, 'Nadia E2E Owner', $3, 'Nadia E2E Owner')`,
      [aeId, wsId, ownerId]
    );
    await adminExec.query(
      `INSERT INTO public.legal_entities (id, workspace_id, legal_name, country_code)
       VALUES ($1, $2, 'Al-Mizan Trading LLC', 'SA')`,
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
      `INSERT INTO public.accounting_entity_memberships (accounting_entity_id, principal_id, role_code, status)
       VALUES ($1, $2, 'owner', 'active')`,
      [aeId, ownerId]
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
    await adminExec.query(
      `INSERT INTO public.ledger_accounts (id, accounting_entity_id, code, name, account_class, normal_side, currency_code, is_postable, is_active) VALUES
         ($1, $9, '1100', 'Accounts Receivable', 'asset', 'debit', 'SAR', true, true),
         ($2, $9, '1010', 'Main Cash SAR', 'asset', 'debit', 'SAR', true, true),
         ($3, $9, '4100', 'Sales Revenue', 'revenue', 'credit', 'SAR', true, true),
         ($4, $9, '2200', 'VAT Output', 'liability', 'credit', 'SAR', true, true),
         ($5, $9, '5100', 'Cost of Goods Sold', 'expense', 'debit', 'SAR', true, true),
         ($6, $9, '1300', 'Inventory Control', 'asset', 'debit', 'SAR', true, true),
         ($7, $9, '3100', 'Opening Equity', 'equity', 'credit', 'SAR', true, true),
         ($8, $9, '2100', 'Accounts Payable', 'liability', 'credit', 'SAR', true, true)`,
      [arAccId, cashGlId, revAccId, taxAccId, cogsAccId, invAccId, eqAccId, apAccId, aeId]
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
      [aeId, arAccId, cashGlId, revAccId, taxAccId, cogsAccId, invAccId, apAccId, ownerId]
    );
    await adminExec.query(
      `INSERT INTO public.cash_accounts (id, accounting_entity_id, code, name, ledger_account_id, currency_code, is_active)
       VALUES ($1, $2, 'CSH-SAR', 'Main Cashbox SAR', $3, 'SAR', true)`,
      [cashAccountId, aeId, cashGlId]
    );
    await adminExec.query(
      `INSERT INTO public.tax_rates (accounting_entity_id, code, name, rate_bps, country_code, is_zatca_applicable, is_active, created_by_user_id)
       VALUES ($1, 'VAT-15', 'Saudi VAT 15%', 1500, 'SA', true, true, $2)`,
      [aeId, ownerId]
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
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const page = await context.newPage();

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
    page.on("pageerror", (err) => pageErrors.push(sanitizeDiagnosticText(err.message)));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(sanitizeDiagnosticText(msg.text()));
      }
    });
    page.on("requestfailed", (req) => {
      failedRequests.push({
        method: req.method(),
        url: sanitizeDiagnosticUrl(req.url()),
        error: sanitizeDiagnosticText(req.failure()?.errorText ?? "REQUEST_FAILED"),
      });
    });
    page.on("response", (res) => {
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

    const emitSafeAuthDiagnostics = async (stage, err) => {
      let domState = null;
      try {
        domState = await page.evaluate(() => {
          const root = document.querySelector("#root");
          const rootText = (root?.textContent ?? "").trim();
          const authSection =
            document.querySelector('[data-testid="auth-email-input"]')?.closest("section") ??
            document.querySelector('[data-testid="auth-signed-in"]')?.closest("section") ??
            Array.from(document.querySelectorAll("section")).find((s) =>
              /firebase|fail-closed|إغلاق آمن|تسجيل الدخول/i.test(s.textContent ?? "")
            ) ??
            null;
          return {
            hasAuthEmailInput: Boolean(document.querySelector('[data-testid="auth-email-input"]')),
            hasAuthSignedIn: Boolean(document.querySelector('[data-testid="auth-signed-in"]')),
            hasFailClosedNotice: /fail-closed|إغلاق آمن/i.test(document.body?.innerText ?? ""),
            rootHasContent: rootText.length > 0,
            rootChildElementCount: root?.childElementCount ?? 0,
            authRegionText: (authSection?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 350),
          };
        });
      } catch (evalErr) {
        domState = { evalError: sanitizeDiagnosticText(evalErr?.message ?? evalErr) };
      }

      const safeSummary = {
        event: "mizan.e2e.auth_diagnostic",
        stage,
        error: sanitizeDiagnosticText(err?.message ?? err),
        dom:
          domState && typeof domState === "object" && "authRegionText" in domState
            ? {
                ...domState,
                authRegionText: sanitizeDiagnosticText(domState.authRegionText),
              }
            : domState,
        pageErrors: pageErrors.slice(-10),
        consoleErrors: consoleErrors.slice(-10),
        failedRequests: failedRequests.slice(-10),
        httpErrorResponses: httpErrorResponses.slice(-10),
      };
      console.error("SAFE_AUTH_DIAGNOSTICS:", JSON.stringify(safeSummary));
    };

    const waitApiMutation = async (urlFragment, expectedStatus, actionFn) => {
      const [res] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.url().includes("/api/v1/") &&
            r.url().includes(urlFragment) &&
            r.request().method() !== "GET" &&
            r.request().method() !== "OPTIONS"
        ),
        actionFn(),
      ]);
      assert.equal(res.status(), expectedStatus, `Expected HTTP ${expectedStatus} on ${urlFragment}, got ${res.status()}`);
      return res;
    };

    const signInAndSync = async () => {
      try {
        await page.waitForSelector('[data-testid="auth-email-input"]');
      } catch (err) {
        await emitSafeAuthDiagnostics("wait_auth_email_input", err);
        throw err;
      }
      await page.fill('[data-testid="auth-email-input"]', e2eEmail);
      await page.fill('[data-testid="auth-password-input"]', e2ePassword);
      await page.click('[data-testid="auth-submit-btn"]');
      try {
        await page.waitForSelector('[data-testid="auth-signed-in"]');
      } catch (err) {
        await emitSafeAuthDiagnostics("wait_auth_signed_in", err);
        throw err;
      }

      await page.fill('[data-testid="config-api-url"]', apiBaseUrl);
      await page.fill('[data-testid="config-entity-id"]', aeId);
      await page.fill('[data-testid="config-period-id"]', openPeriodId);
      await Promise.all([
        page.waitForResponse((r) => r.url().includes(`/api/v1/entities/${aeId}/context`) && r.status() === 200),
        page.click('[data-testid="connect-refresh-btn"]'),
      ]);
      await page.waitForFunction(
        () => document.querySelector('[data-testid="loaded-currency-summary"]')?.textContent?.includes("SAR (10^2)")
      );
      await page.waitForFunction(
        () => document.querySelector('[data-testid="sync-status-msg"]')?.textContent?.includes("Al-Mizan Trading SA")
      );
    };

    const confirmPostDialog = async (postUrlFragment) => {
      await page.waitForSelector('[data-testid="o2c-confirm-post-dialog"]');
      await page.check('[data-testid="o2c-confirm-post-checkbox"]');
      await waitApiMutation(postUrlFragment, 200, () => page.click('[data-testid="o2c-confirm-post-btn"]'));
      await page.waitForSelector('[data-testid="o2c-feedback-success"]');
    };

    // 1) Initial load + Firebase Emulator Sign-In + Load Entity Context
    try {
      await page.goto(viteOrigin, { waitUntil: "networkidle" });
    } catch (err) {
      await emitSafeAuthDiagnostics("initial_page_goto", err);
      throw err;
    }
    await signInAndSync();
    const topbarText = await page.textContent('[data-testid="topbar-context"]');
    const syncMsgText = await page.textContent('[data-testid="sync-status-msg"]');
    const currencySummaryText = await page.textContent('[data-testid="loaded-currency-summary"]');
    assert.ok(syncMsgText?.includes("Al-Mizan Trading SA"), "Sync banner must show authoritative entity name");
    assert.ok(topbarText?.includes(aeId.slice(0, 8)), "Topbar must show active accounting entity ID prefix");
    assert.ok(topbarText?.includes(openPeriodId.slice(0, 8)), "Topbar must show active fiscal period ID prefix");
    assert.ok(topbarText?.includes("SAR (10^2)"), "Topbar must show authoritative currency and scale");
    assert.ok(currencySummaryText?.includes("SA"), "Context summary must show authoritative country code");

    // 2) Create Customer
    await page.click('[data-testid="nav-commercial"]');
    await page.waitForSelector('[data-testid="cust-code-input"]');
    await page.fill('[data-testid="cust-code-input"]', "CUST-E2E-01");
    await page.fill('[data-testid="cust-name-input"]', "Al-Noor E2E Customer");
    await page.fill('[data-testid="cust-tax-input"]', "300111222300003");
    await page.fill('[data-testid="cust-phone-input"]', "+966500000001");
    await page.fill('[data-testid="cust-credit-input"]', "500000");
    await waitApiMutation("/customers", 201, () => page.click('[data-testid="cust-submit-btn"]'));
    await page.waitForSelector('[data-testid="o2c-feedback-success"]');

    // 3) Create UOM, Stock Item (FIFO), and Active Warehouse
    await page.click('[data-testid="o2c-tab-catalog"]');
    await page.fill('[data-testid="uom-code-input"]', "PCS");
    await page.fill('[data-testid="uom-name-input"]', "Piece");
    await page.selectOption('[data-testid="uom-scale-select"]', "2");
    await waitApiMutation("/uoms", 201, () => page.click('[data-testid="uom-submit-btn"]'));
    await page.waitForSelector('[data-testid="o2c-feedback-success"]');

    await page.fill('[data-testid="item-sku-input"]', "E2E-SKU-01");
    await page.fill('[data-testid="item-name-input"]', "Solar Battery E2E");
    await page.selectOption('[data-testid="item-type-select"]', "stock");
    await page.selectOption('[data-testid="item-uom-select"]', { index: 1 });
    await page.fill('[data-testid="item-price-input"]', "5000");
    await page.selectOption('[data-testid="item-rev-acc-select"]', revAccId);
    await page.selectOption('[data-testid="item-inv-acc-select"]', invAccId);
    await page.selectOption('[data-testid="item-cogs-acc-select"]', cogsAccId);
    await waitApiMutation("/items", 201, () => page.click('[data-testid="item-submit-btn"]'));
    await page.waitForSelector('[data-testid="o2c-feedback-success"]');

    await page.fill('[data-testid="wh-code-input"]', "WH-E2E-01");
    await page.fill('[data-testid="wh-name-input"]', "Main Warehouse E2E");
    await page.selectOption('[data-testid="wh-status-select"]', "active");
    await waitApiMutation("/warehouses", 201, () => page.click('[data-testid="wh-submit-btn"]'));
    await page.waitForSelector('[data-testid="o2c-feedback-success"]');

    // Seed opening inventory in PG for UI-created item & warehouse: 6.00 units (600) @ 2000 minor = 12000 minor
    const itemWhRes = await pgRepo.withTenantAppTransaction(runner, aeId, async (tx) => {
      const itRow = await tx.query(`SELECT id FROM public.items WHERE accounting_entity_id = $1 AND sku = 'E2E-SKU-01'`, [aeId]);
      const whRow = await tx.query(`SELECT id FROM public.warehouses WHERE accounting_entity_id = $1 AND code = 'WH-E2E-01'`, [aeId]);
      const stockItemId = itRow.rows[0].id;
      const warehouseId = whRow.rows[0].id;
      const openJeId = randomUUID();
      const seqRes = await tx.query(
        `SELECT public.fn_allocate_document_sequence($1::uuid, 'GLOBAL', 'JE_ENTRY_NUM')::text AS seq`,
        [aeId]
      );
      await tx.query(
        `INSERT INTO public.journal_entries (
           id, accounting_entity_id, site_id, document_number, entry_number, fiscal_period_id,
           entry_date, description, idempotency_key, request_hash, entity_name_snapshot,
           created_by_user_id, created_by_name, created_by_role, updated_by_user_id, updated_by_name
         ) VALUES ($1,$2,$3,'JE-OPEN-E2E',$6,$4,'2026-04-01','Opening Stock E2E',
                   'idem-open-e2e-01',repeat('b',64),'Al-Mizan Trading SA',$5,'Nadia E2E Owner','owner',$5,'Nadia E2E Owner')`,
        [openJeId, aeId, siteId, openPeriodId, ownerId, seqRes.rows[0].seq]
      );
      await tx.query(
        `INSERT INTO public.postings (
           accounting_entity_id, journal_entry_id, line_no, account_id, currency_code,
           amount_minor, exchange_rate, base_amount_minor, memo
         ) VALUES
           ($1,$2,1,$3,'SAR', 12000,1.000000, 12000,'Opening Inventory E2E'),
           ($1,$2,2,$4,'SAR',-12000,1.000000,-12000,'Opening Equity E2E')`,
        [aeId, openJeId, invAccId, eqAccId]
      );
      const mvId = randomUUID();
      await tx.query(
        `INSERT INTO public.stock_movements (
           id, accounting_entity_id, document_number, item_id, warehouse_id, movement_type,
           quantity_scaled, unit_scale, unit_cost_minor, total_cost_minor,
           journal_entry_id, created_by_user_id, created_by_name, created_at_utc
         ) VALUES ($1,$2,'OPEN-E2E-001',$3,$4,'receipt',600,2,2000,12000,$5,$6,'Nadia E2E Owner','2026-04-01T00:00:00Z')`,
        [mvId, aeId, stockItemId, warehouseId, openJeId, ownerId]
      );
      await tx.query(
        `INSERT INTO public.inventory_fifo_layers (
           accounting_entity_id, item_id, warehouse_id, source_movement_id,
           received_at_utc, initial_qty_scaled, remaining_qty_scaled, unit_scale, unit_cost_minor
         ) VALUES ($1,$2,$3,$4,'2026-04-01T00:00:00Z',600,600,2,2000)`,
        [aeId, stockItemId, warehouseId, mvId]
      );
      await tx.query(
        `INSERT INTO public.warehouse_stock (
           accounting_entity_id, warehouse_id, item_id, on_hand_qty_scaled, reserved_qty_scaled
         ) VALUES ($1,$2,$3,600,0)`,
        [aeId, warehouseId, stockItemId]
      );
      return { stockItemId, warehouseId };
    });

    // 4) Create Draft Invoice #1 via UI (200 scaled @ 5000 minor = 10000 minor) -> Reload -> Validate -> Post
    await page.click('[data-testid="o2c-tab-invoices"]');
    await page.selectOption('[data-testid="inv-party-select"]', { index: 1 });
    await page.fill('[data-testid="inv-issue-date-input"]', "2026-04-15");
    await page.fill('[data-testid="inv-due-date-input"]', "2026-05-15");
    await page.selectOption('[data-testid="inv-line-item-select-0"]', itemWhRes.stockItemId);
    await page.selectOption('[data-testid="inv-line-wh-select-0"]', itemWhRes.warehouseId);
    await page.fill('[data-testid="inv-line-desc-input-0"]', "Solar Battery E2E Lot 1");
    await page.fill('[data-testid="inv-line-qty-input-0"]', "200");
    await page.fill('[data-testid="inv-line-price-input-0"]', "5000");
    await waitApiMutation("/sales-invoices", 201, () => page.click('[data-testid="inv-submit-btn"]'));
    await page.waitForSelector('[data-testid="o2c-feedback-success"]');

    const inv1Rows = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT id, document_number FROM public.sales_invoices WHERE accounting_entity_id = $1 ORDER BY created_at_utc ASC`, [aeId])
    );
    assert.equal(inv1Rows.rows.length, 1);
    const inv1Doc = inv1Rows.rows[0].document_number;

    // Real Browser Page Reload proving draft persisted in PostgreSQL (zero localStorage/IndexedDB)
    await page.reload({ waitUntil: "networkidle" });
    await signInAndSync();
    await page.click('[data-testid="nav-commercial"]');
    await page.click('[data-testid="o2c-tab-invoices"]');
    await page.waitForSelector(`[data-testid="inv-row-${inv1Doc}"]`);
    const inv1DraftText = await page.textContent(`[data-testid="inv-row-${inv1Doc}"]`);
    assert.ok(inv1DraftText?.toLowerCase().includes("draft"), "Reloaded Invoice #1 must persist as draft in PostgreSQL");

    await waitApiMutation("/validate", 200, () => page.click(`[data-testid="inv-validate-${inv1Doc}"]`));
    await page.waitForSelector('[data-testid="o2c-feedback-success"]');
    await page.waitForFunction(
      (doc) => document.querySelector(`[data-testid="inv-row-${doc}"]`)?.textContent?.toLowerCase().includes("validated"),
      inv1Doc
    );

    await page.click(`[data-testid="inv-post-${inv1Doc}"]`);
    await confirmPostDialog("/sales-invoices/");
    await page.waitForFunction(
      (doc) => document.querySelector(`[data-testid="inv-row-${doc}"]`)?.textContent?.toLowerCase().includes("posted"),
      inv1Doc
    );

    await page.click(`[data-testid="inv-inspect-${inv1Doc}"]`);
    await page.waitForSelector('[data-testid="inv-detail-panel"]');
    const inv1DetailText = await page.textContent('[data-testid="inv-detail-panel"]');
    assert.ok(inv1DetailText && !inv1DetailText.includes("JE: —"), "Posted invoice must display live GL Journal Entry ID");

    // Verify PG stock deducted to 400 (600 - 200)
    const stockAfterInv1 = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT on_hand_qty_scaled::text AS qty FROM public.warehouse_stock WHERE accounting_entity_id = $1`, [aeId])
    );
    assert.equal(stockAfterInv1.rows[0].qty, "400");

    // 5) Partial Return (100) -> Complete Remaining Return (100) -> Reject Over-Return (100)
    await page.click('[data-testid="o2c-tab-returns"]');
    const createAndPostReturn = async (qtyScaled, reason, expectDocIndex) => {
      await page.selectOption('[data-testid="ret-invoice-select"]', inv1Rows.rows[0].id);
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="ret-line-select"] option').length > 1);
      await page.selectOption('[data-testid="ret-line-select"]', { index: 1 });
      await page.fill('[data-testid="ret-qty-input"]', qtyScaled);
      await page.fill('[data-testid="ret-date-input"]', "2026-04-15");
      await page.fill('[data-testid="ret-reason-input"]', reason);
      await waitApiMutation("/sales-returns", 201, () => page.click('[data-testid="ret-submit-btn"]'));
      await page.waitForSelector('[data-testid="o2c-feedback-success"]');

      const retRows = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
        tx.query(`SELECT document_number FROM public.sales_returns WHERE accounting_entity_id = $1 ORDER BY created_at_utc ASC`, [aeId])
      );
      const retDoc = retRows.rows[expectDocIndex].document_number;
      await page.click(`[data-testid="ret-post-${retDoc}"]`);
      await confirmPostDialog("/sales-returns/");
      await page.waitForFunction(
        (doc) => document.querySelector(`[data-testid="ret-row-${doc}"]`)?.textContent?.toLowerCase().includes("posted"),
        retDoc
      );
    };

    await createAndPostReturn("100", "Partial damage E2E", 0);
    await createAndPostReturn("100", "Remaining return E2E", 1);

    // Over-return rejection via UI + assert PG count unchanged (2)
    await page.selectOption('[data-testid="ret-invoice-select"]', inv1Rows.rows[0].id);
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="ret-line-select"] option').length > 1);
    await page.selectOption('[data-testid="ret-line-select"]', { index: 1 });
    await page.fill('[data-testid="ret-qty-input"]', "100");
    await page.fill('[data-testid="ret-date-input"]', "2026-04-15");
    await page.fill('[data-testid="ret-reason-input"]', "Illegal over return");
    await waitApiMutation("/sales-returns", 409, () => page.click('[data-testid="ret-submit-btn"]'));
    await page.waitForSelector('[data-testid="o2c-feedback-error"]');
    const retCountAfterReject = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT count(*)::int AS cnt FROM public.sales_returns WHERE accounting_entity_id = $1`, [aeId])
    );
    assert.equal(retCountAfterReject.rows[0].cnt, 2, "Rejected over-return must create 0 DB rows");

    // 6) Create & Post Invoice #2 (200 @ 5000 = 10000 minor) and Invoice #3 (100 @ 5000 = 5000 minor)
    await page.click('[data-testid="o2c-tab-invoices"]');
    const createAndPostInvoice = async (qtyScaled, desc, expectIndex) => {
      await page.selectOption('[data-testid="inv-party-select"]', { index: 1 });
      await page.fill('[data-testid="inv-issue-date-input"]', "2026-04-15");
      await page.fill('[data-testid="inv-due-date-input"]', "2026-05-15");
      await page.selectOption('[data-testid="inv-line-item-select-0"]', itemWhRes.stockItemId);
      await page.selectOption('[data-testid="inv-line-wh-select-0"]', itemWhRes.warehouseId);
      await page.fill('[data-testid="inv-line-desc-input-0"]', desc);
      await page.fill('[data-testid="inv-line-qty-input-0"]', qtyScaled);
      await page.fill('[data-testid="inv-line-price-input-0"]', "5000");
      await waitApiMutation("/sales-invoices", 201, () => page.click('[data-testid="inv-submit-btn"]'));
      await page.waitForSelector('[data-testid="o2c-feedback-success"]');

      const rows = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
        tx.query(`SELECT id, document_number FROM public.sales_invoices WHERE accounting_entity_id = $1 ORDER BY created_at_utc ASC`, [aeId])
      );
      const doc = rows.rows[expectIndex].document_number;
      await page.click(`[data-testid="inv-post-${doc}"]`);
      await confirmPostDialog("/sales-invoices/");
      return rows.rows[expectIndex];
    };

    const inv2 = await createAndPostInvoice("200", "Solar Battery Lot 2", 1);
    const inv3 = await createAndPostInvoice("100", "Solar Battery Lot 3", 2);

    // 7) Create & Post Cash Receipt (12000 minor = 120.00 SAR)
    await page.click('[data-testid="o2c-tab-receipts"]');
    await page.selectOption('[data-testid="rcpt-party-select"]', { index: 1 });
    await page.selectOption('[data-testid="rcpt-channel-select"]', "cash");
    await page.selectOption('[data-testid="rcpt-account-select"]', cashAccountId);
    await page.fill('[data-testid="rcpt-date-input"]', "2026-04-15");
    await page.fill('[data-testid="rcpt-amount-input"]', "12000");
    await page.fill('[data-testid="rcpt-ref-input"]', "E2E-RCPT-001");
    await waitApiMutation("/cash-receipts", 201, () => page.click('[data-testid="rcpt-submit-btn"]'));
    await page.waitForSelector('[data-testid="o2c-feedback-success"]');

    const rcptDraftRows = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT id, document_number FROM public.cash_receipt_drafts WHERE accounting_entity_id = $1 ORDER BY created_at_utc ASC`, [aeId])
    );
    assert.equal(rcptDraftRows.rows.length, 1, "Expected 1 draft cash receipt in cash_receipt_drafts");
    const draftRcpt = rcptDraftRows.rows[0];
    await page.waitForFunction(
      (doc) => document.querySelector(`[data-testid="rcpt-row-${doc}"]`)?.textContent?.toLowerCase().includes("draft"),
      draftRcpt.document_number
    );
    await page.click(`[data-testid="rcpt-post-${draftRcpt.document_number}"]`);
    await confirmPostDialog("/cash-receipts/");

    const postedRcptRows = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(
        `SELECT id, document_number FROM public.cash_receipts WHERE accounting_entity_id = $1 AND draft_id = $2`,
        [aeId, draftRcpt.id]
      )
    );
    assert.equal(postedRcptRows.rows.length, 1, "Expected posted cash receipt linked to draft_id in cash_receipts");
    const postedRcpt = postedRcptRows.rows[0];
    await page.waitForFunction(
      (doc) => document.querySelector(`[data-testid="rcpt-row-${doc}"]`)?.textContent?.toLowerCase().includes("posted"),
      postedRcpt.document_number
    );

    // 8) Allocations: First reject over-allocation (10000 + 6000 > 12000), then apply valid multi-invoice (7000 + 5000 = 12000)
    await page.click('[data-testid="o2c-tab-allocations"]');
    await page.selectOption('[data-testid="alloc-receipt-select"]', postedRcpt.id);
    await page.selectOption('[data-testid="alloc-inv-select-0"]', inv2.id);
    await page.fill('[data-testid="alloc-amount-input-0"]', "10000");
    await page.click('[data-testid="alloc-add-row-btn"]');
    await page.selectOption('[data-testid="alloc-inv-select-1"]', inv3.id);
    await page.fill('[data-testid="alloc-amount-input-1"]', "6000");
    await waitApiMutation("/allocations", 409, () => page.click('[data-testid="alloc-submit-btn"]'));
    await page.waitForSelector('[data-testid="o2c-feedback-error"]');

    const allocCountAfterOver = await pgRepo.withTenantAppTransaction(runner, aeId, (tx) =>
      tx.query(`SELECT count(*)::int AS cnt FROM public.invoice_payment_allocations WHERE accounting_entity_id = $1`, [aeId])
    );
    assert.equal(allocCountAfterOver.rows[0].cnt, 0, "Over-allocation rejection must commit 0 rows");

    await page.fill('[data-testid="alloc-amount-input-0"]', "7000");
    await page.fill('[data-testid="alloc-amount-input-1"]', "5000");
    await waitApiMutation("/allocations", 201, () => page.click('[data-testid="alloc-submit-btn"]'));
    await page.waitForSelector('[data-testid="o2c-feedback-success"]');

    // 9) Reconciliation View + Reload Verification + PG Zero-Variance Verification
    const assertReconciliationInBrowser = async () => {
      await page.click('[data-testid="nav-reconciliation"]');
      await page.click('[data-testid="recon-refresh-btn"]');
      await page.waitForSelector('[data-testid="recon-overall-status"]');
      const overall = await page.textContent('[data-testid="recon-overall-status"]');
      assert.ok(overall?.includes("RECONCILED"), `Expected RECONCILED, got: ${overall}`);
      const arRowText = await page.textContent('[data-testid="recon-row-AR"]');
      const invRowText = await page.textContent('[data-testid="recon-row-INVENTORY"]');
      const cashRowText = await page.textContent('[data-testid="recon-row-CASH"]');
      assert.ok(arRowText?.includes("30.00") && arRowText?.includes("0.00 SAR"), `Unexpected AR recon row: ${arRowText}`);
      assert.ok(invRowText?.includes("60.00") && invRowText?.includes("0.00 SAR"), `Unexpected Inventory recon row: ${invRowText}`);
      assert.ok(cashRowText?.includes("120.00") && cashRowText?.includes("0.00 SAR"), `Unexpected Cash recon row: ${cashRowText}`);
    };

    await assertReconciliationInBrowser();
    await page.reload({ waitUntil: "networkidle" });
    await signInAndSync();
    await assertReconciliationInBrowser();

    // Direct PostgreSQL ledger & diagnostic hygiene verification
    const pgRecon = await pgRepo.withTenantAppTransaction(runner, aeId, async (tx) => {
      const ar = await tx.query(`SELECT subledger_minor::text, gl_minor::text, variance_minor::text FROM public.v_reconciliation_ar WHERE accounting_entity_id = $1`, [aeId]);
      const inv = await tx.query(`SELECT subledger_minor::text, gl_minor::text, variance_minor::text FROM public.v_reconciliation_inventory WHERE accounting_entity_id = $1`, [aeId]);
      const cash = await tx.query(`SELECT subledger_minor::text, gl_minor::text, variance_minor::text FROM public.v_reconciliation_cash WHERE accounting_entity_id = $1`, [aeId]);
      const allocCnt = await tx.query(`SELECT count(*)::int AS cnt FROM public.invoice_payment_allocations WHERE accounting_entity_id = $1`, [aeId]);
      return { ar: ar.rows[0], inv: inv.rows[0], cash: cash.rows[0], allocCnt: allocCnt.rows[0].cnt };
    });

    assert.equal(pgRecon.allocCnt, 2);
    assert.deepEqual(pgRecon.ar, { subledger_minor: "3000", gl_minor: "3000", variance_minor: "0" });
    assert.deepEqual(pgRecon.inv, { subledger_minor: "6000", gl_minor: "6000", variance_minor: "0" });
    assert.deepEqual(pgRecon.cash, { subledger_minor: "12000", gl_minor: "12000", variance_minor: "0" });

    assert.equal(pageErrors.length, 0, `Uncaught browser page errors: ${pageErrors.join("; ")}`);
    assert.equal(unexpectedServerErrors.length, 0, `Unexpected HTTP 5xx responses: ${unexpectedServerErrors.join("; ")}`);
    assert.ok(diagnosticLogs.length >= 2, "Expected structured internal diagnostics for negative over-return & over-allocation rejections");
    for (const d of diagnosticLogs) {
      const serialized = JSON.stringify(d);
      assert.equal(d.event, "mizan.http.error");
      assert.ok(d.request_id && d.correlation_id && d.trace_id);
      assert.equal(/SELECT|INSERT|UPDATE|Bearer|password|12000|16000/i.test(serialized), false, `Diagnostic leaked sensitive data: ${serialized}`);
    }

    console.log("PASS: Real Browser O2C E2E completed (Chromium -> Vite -> node:http -> PostgreSQL -> UI) with 0.00 variance.");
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
      throw new Error(`Unexpected pg.Pool errors during Browser E2E teardown: ${unexpectedPoolErrors.map((e) => e.message).join("; ")}`);
    }
    if (remaining > 0) {
      throw new Error(`CONNECTION_LEAK_DETECTED: ${remaining} session(s) remained on ${tempDbName}`);
    }
  }
}

main().catch((err) => {
  console.error("BROWSER E2E FAILED:", err);
  process.exit(1);
});
