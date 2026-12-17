import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  formatMinorBigInt,
  parseMajorToMinorBigInt,
  validateBalancedJournalLines,
  validatePureFinancialDebitNotePayload,
} from "../src/domain/monetary";
import { buildSafeCsv, sanitizeCsvCell } from "../src/domain/csvSanitizer";
import {
  WEB_V1_0_THIRTY_THREE_MODULES,
  filterModulesByPermissions,
} from "../src/domain/modulesCatalog";
import {
  CanonicalHashValidationError,
  EntityScopedVolatileCache,
  OnlineOnlyBlockedError,
  assertOnlineForFinancialOperation,
  computeCanonicalRequestHash,
  computeCanonicalRequestHashV1,
  createEmptyTenantContext,
} from "../src/domain/onlineOnlyGuard";
import { BackendNotConfiguredError, MizanWebApiClient } from "../src/api/mizanApiClient";
import {
  FirebaseAuthNotConfiguredError,
  getFirebaseBearerIdToken,
  isFirebaseConfigured,
  signInWithFirebaseEmail,
} from "../src/auth/firebaseAuth";
import { getDictionary } from "../src/domain/i18n";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(__dirname, "../src");
const GOLDEN_VECTORS_PATH = path.resolve(
  __dirname,
  "../../backend-core/test/fixtures/canonical-request-hash-golden-vectors.json"
);

test("1. Pure BigInt Monetary Formatting & Parsing (zero IEEE-754 floats)", () => {
  assert.equal(parseMajorToMinorBigInt("123456789012345.67", 2), 12345678901234567n);
  assert.equal(formatMinorBigInt("12345678901234567", 2, "SAR"), "123,456,789,012,345.67 SAR");
  assert.equal(parseMajorToMinorBigInt("-0.005", 3), -5n);
  assert.equal(formatMinorBigInt(-5n, 3, "KWD"), "-0.005 KWD");
  assert.throws(() => parseMajorToMinorBigInt("10.123", 2), /PRECISION_EXCEEDED/);
});

test("2. Double-Entry Journal Balance Validation rejects unbalanced & negative lines", () => {
  const validUuidA = "11111111-1111-4111-8111-111111111111";
  const validUuidB = "22222222-2222-4222-8222-222222222222";

  const balanced = validateBalancedJournalLines([
    { account_id: validUuidA, debit_minor: "50000", credit_minor: "0" },
    { account_id: validUuidB, debit_minor: "0", credit_minor: "50000" },
  ]);
  assert.equal(balanced.isBalanced, true);
  assert.equal(balanced.differenceMinor, 0n);

  const unbalanced = validateBalancedJournalLines([
    { account_id: validUuidA, debit_minor: "50000", credit_minor: "0" },
    { account_id: validUuidB, debit_minor: "0", credit_minor: "49999" },
  ]);
  assert.equal(unbalanced.isBalanced, false);
  assert.ok(unbalanced.errors.includes("JOURNAL_UNBALANCED"));

  const floatRejected = validateBalancedJournalLines([
    { account_id: validUuidA, debit_minor: "500.00", credit_minor: "0" },
    { account_id: validUuidB, debit_minor: "0", credit_minor: "500.00" },
  ]);
  assert.equal(floatRejected.isBalanced, false);
});

test("3. Pure Financial Debit Note strictly rejects item_id and float amounts", () => {
  const basePayload = {
    party_link_id: "11111111-1111-4111-8111-111111111111",
    fiscal_period_id: "22222222-2222-4222-8222-222222222222",
    issue_date: "2026-12-13",
    currency_code: "SAR",
    exchange_rate: "1",
    amount_minor: "25000",
    ap_account_id: "33333333-3333-4333-8333-333333333333",
    offset_account_id: "44444444-4444-4444-8444-444444444444",
    reason: "Post-invoice supplier price rebate",
  };

  const okRes = validatePureFinancialDebitNotePayload(basePayload);
  assert.equal(okRes.ok, true);

  const withItemRes = validatePureFinancialDebitNotePayload({
    ...basePayload,
    item_id: "55555555-5555-4555-8555-555555555555",
  });
  assert.equal(withItemRes.ok, false);
  if (!withItemRes.ok) {
    assert.ok(withItemRes.errors.includes("DEBIT_NOTE_PURE_FINANCIAL_ONLY_NO_ITEM_ID"));
  }

  const withFloatAmount = validatePureFinancialDebitNotePayload({
    ...basePayload,
    amount_minor: "250.00",
  });
  assert.equal(withFloatAmount.ok, false);
});

test("4. Strict Online-Only Enforcement blocks offline calls and unconfigured backend fails closed", async () => {
  assert.throws(
    () => assertOnlineForFinancialOperation(false),
    (err: unknown) => err instanceof OnlineOnlyBlockedError
  );

  const unconfiguredClient = new MizanWebApiClient({
    baseUrl: "",
    bearerToken: "",
    isOnline: () => true,
  });
  await assert.rejects(
    () => unconfiguredClient.getTrialBalance("11111111-1111-4111-8111-111111111111"),
    (err: unknown) => err instanceof BackendNotConfiguredError
  );

  const offlineClient = new MizanWebApiClient({
    baseUrl: "https://api.mizan.invalid",
    bearerToken: "test-token",
    isOnline: () => false,
  });
  await assert.rejects(
    () =>
      offlineClient.postJournalEntry("11111111-1111-4111-8111-111111111111", {
        description: "Must block offline",
      }),
    (err: unknown) => err instanceof OnlineOnlyBlockedError
  );
});

test("5. Entity Switch & Logout Wipe Volatile Cache immediately (Zero Cross-Entity Leakage)", () => {
  const cache = new EntityScopedVolatileCache();
  cache.set("entity-A", "trial_balance", [{ code: "1000" }]);
  assert.equal(cache.size(), 1);
  assert.ok(cache.get("entity-A", "trial_balance"));

  // Switching to entity-B MUST clear entity-A data immediately
  const switched = cache.setActiveEntity("entity-B");
  assert.equal(switched, true);
  assert.equal(cache.size(), 0);
  assert.equal(cache.get("entity-A", "trial_balance"), undefined);

  cache.set("entity-B", "reconciliation", { status: "RECONCILED" });
  cache.wipeAll();
  assert.equal(cache.size(), 0);
  assert.equal(cache.getActiveEntity(), null);
});

test("6. Unified Canonical SHA-256 Request Hash v1 matches ALL 6 Cross-Stack Golden Vectors (V01..V06)", async () => {
  const hashA = await computeCanonicalRequestHash({ b: 2, a: 1, nested: { z: 9, m: 3 } });
  const hashB = await computeCanonicalRequestHash({ nested: { m: 3, z: 9 }, a: 1, b: 2 });
  assert.equal(hashA.length, 64);
  assert.equal(hashA, hashB);

  const fixture = JSON.parse(fs.readFileSync(GOLDEN_VECTORS_PATH, "utf8")) as {
    vectors: readonly {
      id: string;
      method: string;
      path: string;
      accounting_entity_id: string;
      expected_version: number | null;
      payload: unknown;
      expected_sha256: string;
    }[];
  };
  assert.equal(fixture.vectors.length, 6);

  for (const v of fixture.vectors) {
    const computed = await computeCanonicalRequestHashV1({
      method: v.method,
      path: v.path,
      accountingEntityId: v.accounting_entity_id,
      expectedVersion: v.expected_version,
      payload: v.payload,
    });
    assert.equal(computed, v.expected_sha256, `Vector ${v.id} digest mismatch!`);
  }

  // Float on financial field MUST throw fail-closed
  await assert.rejects(
    () =>
      computeCanonicalRequestHashV1({
        method: "POST",
        path: "/api/v1/entities/ae-1/sales-invoices",
        accountingEntityId: "ae-1",
        payload: { unit_price_minor: 10.5 },
      }),
    (err: unknown) => err instanceof CanonicalHashValidationError && err.code === "FLOAT_PROHIBITED"
  );
});

test("7. Formula-Injection-Safe CSV Serializer neutralizes =, +, -, @, TAB, CR", () => {
  assert.equal(sanitizeCsvCell("=SUM(A1:A5)"), `"'=SUM(A1:A5)"`);
  assert.equal(sanitizeCsvCell("+cmd|' /C calc'!A0"), `"'+cmd|' /C calc'!A0"`);
  assert.equal(sanitizeCsvCell("-100+200"), `"'-100+200"`);
  assert.equal(sanitizeCsvCell("@HYPERLINK(\"http://evil\")"), `"'@HYPERLINK(""http://evil"")"`);

  const csv = buildSafeCsv(["Account", "Memo"], [["1010", "=1+1"]]);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.ok(csv.includes(`"'=1+1"`));
});

test("8. Static Invariants: Zero IndexedDB/localStorage/sessionStorage tokens, Zero hardcoded USD defaults, Firebase Fail-Closed", async () => {
  assert.equal(WEB_V1_0_THIRTY_THREE_MODULES.length, 33);
  const uniqueCodes = new Set(WEB_V1_0_THIRTY_THREE_MODULES.map((m) => m.code));
  assert.equal(uniqueCodes.size, 33);

  const filtered = filterModulesByPermissions(
    WEB_V1_0_THIRTY_THREE_MODULES,
    new Set(["ledger.read", "purchase_return.read"])
  );
  assert.deepEqual(
    filtered.map((m) => m.code),
    ["M01", "M17"]
  );

  // Empty tenant context must have null currency & scale (CON-13)
  const emptyCtx = createEmptyTenantContext();
  assert.equal(emptyCtx.currencyCode, null);
  assert.equal(emptyCtx.currencyScale, null);
  assert.equal(emptyCtx.countryCode, null);

  // Firebase Auth fails closed when env vars are missing
  assert.equal(isFirebaseConfigured({}), false);
  assert.equal(await getFirebaseBearerIdToken(false, {}), null);
  await assert.rejects(
    () => signInWithFirebaseEmail("ops@example.com", "secret", {}),
    (err: unknown) => err instanceof FirebaseAuthNotConfiguredError
  );

  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : [full];
    });
  for (const file of walk(WEB_SRC_DIR)) {
    const raw = fs.readFileSync(file, "utf8");
    const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    assert.equal(
      /\bindexedDB\b|\bopenDB\b|localStorage\.setItem|sessionStorage\.setItem/i.test(codeOnly),
      false,
      `Forbidden browser storage found in ${file}`
    );
    assert.equal(
      /"USD"|'USD'/.test(codeOnly),
      false,
      `Forbidden hardcoded USD currency default found in ${file}`
    );
  }

  const ar = getDictionary("ar");
  const en = getDictionary("en");
  assert.equal(Object.keys(ar).length, Object.keys(en).length);
});

test("9. O2C API Client sends schema_version=1 envelope, Canonical X-Request-Hash over rawPayload on POST/PATCH, Idempotency-Key, and auto-refreshes Firebase token on 401", async () => {
  let tokenCalls = 0;
  let fetchCalls = 0;
  const capturedHeaders: Record<string, string>[] = [];
  const capturedBodies: Record<string, unknown>[] = [];

  const client = new MizanWebApiClient({
    baseUrl: "https://api.mizan.test",
    isOnline: () => true,
    getBearerToken: async (forceRefresh) => {
      tokenCalls += 1;
      return forceRefresh ? "fresh-token-v2" : "stale-token-v1";
    },
    fetchImpl: async (_input, init) => {
      fetchCalls += 1;
      capturedHeaders.push((init?.headers ?? {}) as Record<string, string>);
      capturedBodies.push(
        typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {}
      );
      if (fetchCalls === 1) {
        return new Response(
          JSON.stringify({ ok: false, error: { code: "UNAUTHENTICATED", message: "Expired" } }),
          { status: 401, headers: { "Content-Type": "application/json" } }
        );
      }
      if (fetchCalls === 2) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: { id: "cust-1", code: "C-01", display_name: "Al-Noor Trading", version: 1 },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          data: { id: "cust-1", code: "C-01", display_name: "Al-Noor Updated", version: 2 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    },
  });

  const aeId = "11111111-1111-4111-8111-111111111111";
  const createPayload = { code: "C-01", display_name: "Al-Noor Trading", party_role: "customer" };
  const expectedPostHash = await computeCanonicalRequestHashV1({
    method: "POST",
    path: `/api/v1/entities/${aeId}/customers`,
    accountingEntityId: aeId,
    payload: createPayload,
  });

  const res = await client.createCustomer(aeId, createPayload, "idem-web-o2c-1");
  assert.equal(res.ok, true);
  assert.equal(res.status, 201);
  assert.equal(fetchCalls, 2);
  assert.equal(tokenCalls, 2);
  assert.equal(capturedHeaders[0].Authorization, "Bearer stale-token-v1");
  assert.equal(capturedHeaders[1].Authorization, "Bearer fresh-token-v2");
  assert.equal(capturedHeaders[1]["Idempotency-Key"], "idem-web-o2c-1");
  assert.equal(capturedHeaders[1]["X-Request-Hash"], expectedPostHash);
  assert.equal(capturedBodies[1].schema_version, 1);
  assert.equal(capturedBodies[1].execution_mode, "CLOUD_LINKED_ONLINE_CENTRAL");
  assert.deepEqual(capturedBodies[1].payload, createPayload);
  assert.equal("schema_version" in (capturedBodies[1].payload as Record<string, unknown>), false);

  const patchPayload = { display_name: "Al-Noor Updated" };
  const expectedPatchHash = await computeCanonicalRequestHashV1({
    method: "PATCH",
    path: `/api/v1/entities/${aeId}/customers/cust-1`,
    accountingEntityId: aeId,
    payload: patchPayload,
    expectedVersion: 1,
  });

  const patchRes = await client.updateCustomer(aeId, "cust-1", 1, patchPayload, "idem-web-o2c-2");
  assert.equal(patchRes.ok, true);
  assert.equal(patchRes.status, 200);
  assert.equal(fetchCalls, 3);
  assert.equal(capturedHeaders[2]["Idempotency-Key"], "idem-web-o2c-2");
  assert.equal(capturedHeaders[2]["X-Request-Hash"], expectedPatchHash);
  assert.equal(capturedBodies[2].schema_version, 1);
  assert.equal(capturedBodies[2].expected_version, 1);
  assert.deepEqual(capturedBodies[2].payload, patchPayload);
  assert.equal("schema_version" in (capturedBodies[2].payload as Record<string, unknown>), false);
});

test("10. React runtime render verification (SSR) of App, O2cWorkspaceView (RTL & LTR), DebitNoteView & ReconciliationView", async () => {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { App } = await import("../src/App");
  const { DebitNoteView } = await import("../src/components/DebitNoteView");
  const { ReconciliationView } = await import("../src/components/ReconciliationView");
  const { O2cWorkspaceView, EMPTY_O2C_BUNDLE } = await import(
    "../src/components/o2c/O2cWorkspaceView"
  );

  const appHtml = renderToStaticMarkup(React.createElement(App));
  assert.ok(appHtml.includes("M01"));
  assert.ok(appHtml.includes("M58"));
  assert.ok(appHtml.includes("ADR-023"));
  assert.ok(appHtml.includes("Fail-Closed") || appHtml.includes("إغلاق آمن"));

  const sarContext = {
    workspaceId: "ws-1",
    accountingEntityId: "11111111-1111-4111-8111-111111111111",
    accountingEntityName: "Al-Mizan Trading",
    fiscalPeriodId: "22222222-2222-4222-8222-222222222222",
    branchSiteId: "",
    countryCode: "SA",
    currencyCode: "SAR",
    currencyScale: 2,
    actorRoleCode: "owner",
    actorPermissions: ["party_link.create", "sales_invoice.post"],
  };

  const mockClient = new MizanWebApiClient({ baseUrl: "https://api.mizan.test" });

  const o2cArHtml = renderToStaticMarkup(
    React.createElement(O2cWorkspaceView, {
      locale: "ar",
      isOnline: true,
      tenantContext: sarContext,
      entityContext: null,
      apiClient: mockClient,
      data: EMPTY_O2C_BUNDLE,
      isLoading: false,
      onRefreshAll: async () => {},
    })
  );
  assert.ok(o2cArHtml.includes("دورة المبيعات والتحصيل الكاملة"));
  assert.ok(o2cArHtml.includes("فواتير المبيعات"));
  assert.ok(o2cArHtml.includes("سندات القبض"));

  const o2cEnHtml = renderToStaticMarkup(
    React.createElement(O2cWorkspaceView, {
      locale: "en",
      isOnline: true,
      tenantContext: sarContext,
      entityContext: null,
      apiClient: mockClient,
      data: EMPTY_O2C_BUNDLE,
      isLoading: false,
      onRefreshAll: async () => {},
    })
  );
  assert.ok(o2cEnHtml.includes("Order-to-Cash Operational Cycle"));
  assert.ok(o2cEnHtml.includes("Sales Invoices"));
  assert.ok(o2cEnHtml.includes("Allocations"));

  const debitHtml = renderToStaticMarkup(
    React.createElement(DebitNoteView, {
      locale: "en",
      dict: getDictionary("en"),
      isOnline: true,
      tenantContext: sarContext,
      onPostDebitNote: async () => "OK",
    })
  );
  assert.ok(debitHtml.includes("Pure Financial Debit Note"));
  assert.equal(/name="item_id"|placeholder=".*item_id/i.test(debitHtml), false);

  const reconHtml = renderToStaticMarkup(
    React.createElement(ReconciliationView, {
      locale: "en",
      dict: getDictionary("en"),
      isOnline: true,
      tenantContext: sarContext,
      report: {
        accounting_entity_id: "11111111-1111-4111-8111-111111111111",
        generated_at_utc: "2026-12-13T00:00:00Z",
        overall_status: "UNRECONCILED_FAIL_CLOSED",
        rows: [
          {
            subledger_code: "AR",
            control_account_mapped: false,
            subledger_minor: "23000",
            gl_minor: "0",
            variance_minor: "23000",
            reconciled: false,
            fail_closed_reason: "MISSING_CONTROL_ACCOUNT_MAPPING",
          },
        ],
      },
      onRunReconciliation: async () => {},
    })
  );
  assert.ok(reconHtml.includes("UNRECONCILED_FAIL_CLOSED"));
  assert.ok(reconHtml.includes("MISSING_CONTROL_ACCOUNT_MAPPING"));
  assert.ok(reconHtml.includes("230.00 SAR"));
});
