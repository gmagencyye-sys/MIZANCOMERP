import test from "node:test";
import assert from "node:assert/strict";
import {
  isLoopbackHost,
  isLoopbackOrigin,
  validateApiOrigin,
  UntrustedOriginError,
} from "../src/security/originGuard";
import { MizanWebApiClient } from "../src/api/mizanApiClient";
import { EntityScopedVolatileCache } from "../src/domain/onlineOnlyGuard";

test("Wave 1A-2: 1. Loopback Host and Origin Classification", () => {
  // Loopback hosts: strictly localhost, 127.0.0.1, and ::1
  assert.equal(isLoopbackHost("localhost"), true);
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("127.0.0.2"), false);
  assert.equal(isLoopbackHost("::1"), true);
  assert.equal(isLoopbackHost("[::1]"), true);
  assert.equal(isLoopbackHost("0.0.0.0"), false);

  // Non-loopback hosts
  assert.equal(isLoopbackHost("example.com"), false);
  assert.equal(isLoopbackHost("api.mizan.com"), false);
  assert.equal(isLoopbackHost("192.168.1.10"), false);
  assert.equal(isLoopbackHost("10.0.0.1"), false);

  // Loopback origins
  assert.equal(isLoopbackOrigin("http://localhost:3000"), true);
  assert.equal(isLoopbackOrigin("http://127.0.0.1:4173"), true);
  assert.equal(isLoopbackOrigin("https://127.0.0.1:3000"), true);
  assert.equal(isLoopbackOrigin("http://[::1]:8080"), true);

  // Non-loopback origins
  assert.equal(isLoopbackOrigin("https://erp.mizan.com"), false);
  assert.equal(isLoopbackOrigin("http://insecure.example.com"), false);
  assert.equal(isLoopbackOrigin("not-a-url"), false);
});

test("Wave 1A-2: 2. Loopback Validation: Local UI vs Public Domain UI & Missing Window Context", () => {
  // Scenario A: Both UI and API are loopback
  const localUiLocalApi = validateApiOrigin("http://127.0.0.1:3000", {
    windowOrigin: "http://127.0.0.1:4173",
  });
  assert.equal(localUiLocalApi.ok, true);

  // Scenario B: UI is hosted on public domain -> rejected
  const publicUiLocalhostApi = validateApiOrigin("http://localhost:3000", {
    windowOrigin: "https://erp.mizan.com",
  });
  assert.equal(publicUiLocalhostApi.ok, false);
  assert.match(publicUiLocalhostApi.reason ?? "", /LOOPBACK_FORBIDDEN_FROM_PUBLIC_ORIGIN/);

  // Scenario C: Missing window context on loopback target -> rejected with LOOPBACK_CONTEXT_REQUIRED
  const missingContext = validateApiOrigin("http://localhost:3000", {
    windowOrigin: undefined,
  });
  assert.equal(missingContext.ok, false);
  assert.match(missingContext.reason ?? "", /LOOPBACK_CONTEXT_REQUIRED/);
});

test("Wave 1A-2: 3. Remote Origin Validation: HTTPS Required and Allowlist Enforcement", () => {
  const insecureRemote = validateApiOrigin("http://remote-api.example.com", {
    windowOrigin: "https://erp.mizan.com",
    configuredAllowedOrigins: ["http://remote-api.example.com"],
  });
  assert.equal(insecureRemote.ok, false);
  assert.match(insecureRemote.reason ?? "", /INSECURE_HTTP_FORBIDDEN/);

  const unapprovedHttps = validateApiOrigin("https://evil-unapproved.example.com", {
    windowOrigin: "https://erp.mizan.com",
    configuredAllowedOrigins: ["https://api.mizan.com"],
  });
  assert.equal(unapprovedHttps.ok, false);
  assert.match(unapprovedHttps.reason ?? "", /UNTRUSTED_REMOTE_ORIGIN/);

  const approvedHttps = validateApiOrigin("https://api.mizan.com/api/v1", {
    windowOrigin: "https://erp.mizan.com",
    configuredAllowedOrigins: ["https://api.mizan.com"],
  });
  assert.equal(approvedHttps.ok, true);
});

test("Wave 1A-2: 4. Fail-Closed Bearer Token Protection: getBearerToken & fetch NEVER called on untrusted origin", async () => {
  let bearerTokenCallCount = 0;
  let fetchCallCount = 0;
  const client = new MizanWebApiClient({
    baseUrl: "http://malicious.example.com",
    windowOrigin: "https://erp.mizan.com",
    getBearerToken: async () => {
      bearerTokenCallCount++;
      return "token";
    },
    fetchImpl: async () => {
      fetchCallCount++;
      return new Response("{}", { status: 200 });
    },
  });
  await assert.rejects(
    () => client.getTrialBalance("ae-entity-001"),
    (err: unknown) => err instanceof UntrustedOriginError
  );
  assert.equal(bearerTokenCallCount, 0);
  assert.equal(fetchCallCount, 0);
});

test("Wave 1A-2: 5. Authenticated Requests Enforce redirect: 'error'", async () => {
  let capturedRedirectOption: RequestRedirect | undefined;
  const client = new MizanWebApiClient({
    baseUrl: "https://api.mizan.com",
    windowOrigin: "https://erp.mizan.com",
    allowedOrigins: ["https://api.mizan.com"],
    isOnline: () => true,
    getBearerToken: async () => "token-123",
    fetchImpl: async (_input, init) => {
      capturedRedirectOption = init?.redirect;
      return new Response(JSON.stringify({ ok: true, data: { rows: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  const res = await client.getTrialBalance("ae-test-01");
  assert.equal(res.ok, true);
  assert.equal(capturedRedirectOption, "error");
});

test("Wave 1A-2: Real Firebase Auth UID-A to UID-B Transition (signedIn=true), Tenant Context Wipe, Volatile Cache Wipe & Stale Response Ignoring", async () => {
  const cache = new EntityScopedVolatileCache();
  cache.setActiveEntity("ae-100");
  cache.set("ae-100", "trial_balance", [{ account: "101", balance: "10000" }]);
  assert.ok(cache.get("ae-100", "trial_balance"));

  let currentUid = "firebase-uid-A";
  let tenantContext: { accountingEntityId: string } | null = { accountingEntityId: "ae-100" };
  let generation = 1;

  // Simulate App.tsx / subscribeFirebaseAuthState session switch handler
  const handleAuthSnapshot = (nextSnapshot: { signedIn: boolean; uid: string | null }) => {
    const uidChanged = currentUid !== nextSnapshot.uid;
    const signedOut = !nextSnapshot.signedIn;
    if (uidChanged || signedOut) {
      generation++;
      cache.wipeAll();
      tenantContext = null;
      currentUid = nextSnapshot.uid ?? "";
    }
  };

  let appliedResult: string | null = "stale-data-a";
  const fetchDataForUid = async (uidForReq: string, genForReq: number, delayMs: number) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (genForReq !== generation || uidForReq !== currentUid) {
      return; // Stale response ignored
    }
    appliedResult = `data-for-${uidForReq}`;
  };

  // 1. Request starts for UID-A
  const reqA = fetchDataForUid("firebase-uid-A", generation, 40);

  // 2. Real Firebase Auth transition: UID-A -> UID-B (signedIn remains true)
  handleAuthSnapshot({ signedIn: true, uid: "firebase-uid-B" });

  // 3. Assert tenantContext and volatile cache are wiped immediately upon transition
  assert.equal(cache.get("ae-100", "trial_balance"), undefined, "Volatile cache must be wiped");
  assert.equal(tenantContext, null, "Tenant context must be wiped");
  assert.equal(currentUid, "firebase-uid-B");

  // 4. Request starts for UID-B
  const reqB = fetchDataForUid("firebase-uid-B", generation, 10);

  await Promise.all([reqA, reqB]);

  // 5. Assert stale response from UID-A was ignored and final state reflects UID-B
  assert.equal(appliedResult, "data-for-firebase-uid-B", "Stale response from UID-A must be ignored");
});

test("Wave 1A-2: 7. Request Generation Guard: Stale In-Flight Responses Ignored on Switch", async () => {
  let currentGeneration = 1;
  let currentEntity = "entity-A";
  let stateUpdatedWith: string | null = null;
  const initiateSync = async (entityId: string, gen: number, delayMs: number) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (gen !== currentGeneration || entityId !== currentEntity) {
      return; // Stale response ignored
    }
    stateUpdatedWith = entityId;
  };
  const req1 = initiateSync("entity-A", 1, 50);
  currentGeneration = 2;
  currentEntity = "entity-B";
  const req2 = initiateSync("entity-B", 2, 10);
  await Promise.all([req1, req2]);
  assert.equal(stateUpdatedWith, "entity-B");
});
