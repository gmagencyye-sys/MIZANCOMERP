import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_APP_ROOT = path.resolve(__dirname, "..");

const TEST_FIREBASE_ENV = {
  VITE_FIREBASE_API_KEY: "demo-mizan-test-key",
  VITE_FIREBASE_AUTH_DOMAIN: "demo-mizan-test.firebaseapp.com",
  VITE_FIREBASE_PROJECT_ID: "demo-mizan-test",
  VITE_FIREBASE_APP_ID: "1:100000000000:web:0000000000000000000001",
  VITE_FIREBASE_AUTH_EMULATOR_URL: "http://127.0.0.1:9099",
} as const;

function buildFirebaseAuthLibWithEnv(
  outDir: string,
  envOverrides: Record<string, string | undefined>
): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(TEST_FIREBASE_ENV)) {
    delete env[key];
  }
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v !== undefined) env[k] = v;
  }

  const buildScript = `
    import { build } from "vite";
    await build({
      root: ${JSON.stringify(WEB_APP_ROOT)},
      configFile: false,
      logLevel: "silent",
      build: {
        outDir: ${JSON.stringify(outDir)},
        emptyOutDir: true,
        lib: {
          entry: ${JSON.stringify(path.join(WEB_APP_ROOT, "src/auth/firebaseAuth.ts"))},
          formats: ["es"],
          fileName: () => "firebaseAuth.mjs",
        },
      },
    });
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", buildScript], {
    cwd: WEB_APP_ROOT,
    env,
    stdio: "pipe",
  });
  return path.join(outDir, "firebaseAuth.mjs");
}

function buildFullWebAppWithEnv(
  outDir: string,
  envOverrides: Record<string, string | undefined>
): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(TEST_FIREBASE_ENV)) {
    delete env[key];
  }
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v !== undefined) env[k] = v;
  }

  const viteBin = path.join(WEB_APP_ROOT, "node_modules", ".bin", "vite");
  execFileSync(viteBin, ["build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "silent"], {
    cwd: WEB_APP_ROOT,
    env,
    stdio: "pipe",
  });
  const assetsDir = path.join(outDir, "assets");
  return fs
    .readdirSync(assetsDir)
    .filter((f) => f.endsWith(".js"))
    .map((f) => fs.readFileSync(path.join(assetsDir, f), "utf8"))
    .join("\n");
}

test("Vite 6 build inlines static VITE_FIREBASE_* env vars (configured=true, auth-email-input visible) and stays Fail-Closed when unset", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-vite-env-guard-"));
  const configuredAppDir = path.join(tmpRoot, "dist-configured");
  const configuredLibDir = path.join(tmpRoot, "lib-configured");
  const unconfiguredLibDir = path.join(tmpRoot, "lib-unconfigured");

  try {
    // 1. Full production Vite build with non-production test Firebase + Auth Emulator env vars
    const configuredJs = buildFullWebAppWithEnv(configuredAppDir, TEST_FIREBASE_ENV);
    assert.equal(configuredJs.includes(TEST_FIREBASE_ENV.VITE_FIREBASE_API_KEY), true);
    assert.equal(configuredJs.includes(TEST_FIREBASE_ENV.VITE_FIREBASE_AUTH_DOMAIN), true);
    assert.equal(configuredJs.includes(TEST_FIREBASE_ENV.VITE_FIREBASE_PROJECT_ID), true);
    assert.equal(configuredJs.includes(TEST_FIREBASE_ENV.VITE_FIREBASE_APP_ID), true);
    assert.equal(configuredJs.includes(TEST_FIREBASE_ENV.VITE_FIREBASE_AUTH_EMULATOR_URL), true);

    // 2. Execute real Vite-compiled firebaseAuth module (with ZERO envSource argument) -> configured === true
    const configuredLibPath = buildFirebaseAuthLibWithEnv(configuredLibDir, TEST_FIREBASE_ENV);
    const configuredMod = (await import(pathToFileURL(configuredLibPath).href)) as {
      isFirebaseConfigured: () => boolean;
      readFirebaseEnvConfig: () => Record<string, string> | null;
      readFirebaseAuthEmulatorUrl: () => string | null;
    };
    assert.equal(configuredMod.isFirebaseConfigured(), true);
    assert.notEqual(configuredMod.readFirebaseEnvConfig(), null);
    assert.equal(
      configuredMod.readFirebaseAuthEmulatorUrl(),
      TEST_FIREBASE_ENV.VITE_FIREBASE_AUTH_EMULATOR_URL
    );

    // 3. Execute real Vite-compiled firebaseAuth module with env vars unset -> Fail-Closed (configured === false)
    const unconfiguredLibPath = buildFirebaseAuthLibWithEnv(unconfiguredLibDir, {});
    const unconfiguredMod = (await import(pathToFileURL(unconfiguredLibPath).href)) as {
      isFirebaseConfigured: () => boolean;
      readFirebaseEnvConfig: () => Record<string, string> | null;
      readFirebaseAuthEmulatorUrl: () => string | null;
    };
    assert.equal(unconfiguredMod.isFirebaseConfigured(), false);
    assert.equal(unconfiguredMod.readFirebaseEnvConfig(), null);
    assert.equal(unconfiguredMod.readFirebaseAuthEmulatorUrl(), null);

    // 4. Verify rendered OverviewView UI for configured=true vs Fail-Closed (configured=false)
    const React = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { OverviewView } = await import("../src/components/OverviewView");
    const { getDictionary } = await import("../src/domain/i18n");
    const { createEmptyTenantContext } = await import("../src/domain/onlineOnlyGuard");

    const commonProps = {
      locale: "en" as const,
      dict: getDictionary("en"),
      apiBaseUrl: "",
      authError: null,
      authBusy: false,
      tenantContext: createEmptyTenantContext(),
      isSyncing: false,
      lastSyncMessage: null,
      onUpdateConfig: () => {},
      onSignInEmail: async () => {},
      onSignOut: async () => {},
      onTriggerSync: () => {},
      onNavigateSection: () => {},
    };

    const configuredHtml = renderToStaticMarkup(
      React.createElement(OverviewView, {
        ...commonProps,
        authSession: {
          configured: configuredMod.isFirebaseConfigured(),
          signedIn: false,
          uid: null,
          email: null,
          displayName: null,
          emailVerified: false,
        },
      })
    );
    assert.equal(configuredHtml.includes('data-testid="auth-email-input"'), true);
    assert.equal(configuredHtml.includes("Fail-Closed"), false);

    const failClosedHtml = renderToStaticMarkup(
      React.createElement(OverviewView, {
        ...commonProps,
        authSession: {
          configured: unconfiguredMod.isFirebaseConfigured(),
          signedIn: false,
          uid: null,
          email: null,
          displayName: null,
          emailVerified: false,
        },
      })
    );
    assert.equal(failClosedHtml.includes('data-testid="auth-email-input"'), false);
    assert.equal(failClosedHtml.includes("Fail-Closed"), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
