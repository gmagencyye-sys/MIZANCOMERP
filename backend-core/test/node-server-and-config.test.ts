import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { parseMizanRuntimeConfig } from "../src/config/runtime-config.js";
import { createMizanBackendApp } from "../src/http/app.js";
import { createMizanNodeHttpServer, createProductionMizanRuntime } from "../src/http/node-server.js";
import {
  buildSafePrivateStorageKey,
  createLocalFilesystemPrivateMediaStorage,
} from "../src/security/media-validator.js";
import type { MembershipStore, TokenVerifier } from "../src/security/trusted-context.js";

/**
 * MIZAN ERP — Phase C Fail-Closed Node.js Server, Runtime Config & Private Filesystem Media Tests
 */

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

describe("Phase C: Fail-Closed Runtime Configuration (parseMizanRuntimeConfig)", () => {
  const validProdEnv: Record<string, string> = {
    MIZAN_APP_ENV: "production",
    HOST: "127.0.0.1",
    PORT: "3000",
    DATABASE_URL: "postgresql://mizan_app:secret@127.0.0.1:5432/mizan_prod",
    FIREBASE_PROJECT_ID: "mizan-erp-prod",
    ALLOWED_CORS_ORIGINS: "https://erp.mizan.example, https://app.mizan.example",
    PRIVATE_MEDIA_STORAGE_DIR: "/var/lib/mizan/private-media",
    MAX_REQUEST_BODY_BYTES: "2097152",
  };

  it("parses valid production configuration and keeps cloud AI fail-closed by default", () => {
    const cfg = parseMizanRuntimeConfig(validProdEnv);
    assert.equal(cfg.appEnv, "production");
    assert.equal(cfg.port, 3000);
    assert.deepEqual(cfg.allowedCorsOrigins, ["https://erp.mizan.example", "https://app.mizan.example"]);
    assert.equal(cfg.maxRequestBodyBytes, 2097152);
    assert.equal(cfg.serverAiEnabled, false);
  });

  it("fails closed when DATABASE_URL, FIREBASE_PROJECT_ID, ALLOWED_CORS_ORIGINS, or PRIVATE_MEDIA_STORAGE_DIR is missing", () => {
    assert.throws(() => parseMizanRuntimeConfig({ ...validProdEnv, DATABASE_URL: "" }), /DATABASE_URL/);
    assert.throws(() => parseMizanRuntimeConfig({ ...validProdEnv, DATABASE_URL: "mysql://host/db" }), /postgres/);
    assert.throws(() => parseMizanRuntimeConfig({ ...validProdEnv, FIREBASE_PROJECT_ID: "" }), /FIREBASE_PROJECT_ID/);
    assert.throws(() => parseMizanRuntimeConfig({ ...validProdEnv, ALLOWED_CORS_ORIGINS: "" }), /ALLOWED_CORS_ORIGINS/);
    assert.throws(
      () => parseMizanRuntimeConfig({ ...validProdEnv, PRIVATE_MEDIA_STORAGE_DIR: "" }),
      /PRIVATE_MEDIA_STORAGE_DIR/
    );
  });

  it("strictly rejects wildcard CORS origins and non-HTTPS origins in production", () => {
    assert.throws(() => parseMizanRuntimeConfig({ ...validProdEnv, ALLOWED_CORS_ORIGINS: "*" }), /wildcard/);
    assert.throws(
      () => parseMizanRuntimeConfig({ ...validProdEnv, ALLOWED_CORS_ORIGINS: "https://*.mizan.example" }),
      /wildcard/
    );
    assert.throws(
      () => parseMizanRuntimeConfig({ ...validProdEnv, ALLOWED_CORS_ORIGINS: "http://erp.mizan.example" }),
      /https:\/\//
    );
    assert.throws(
      () => parseMizanRuntimeConfig({ ...validProdEnv, ALLOWED_CORS_ORIGINS: "https://erp.mizan.example/" }),
      /trailing slashes/
    );
  });
});

describe("Phase C: Production In-Memory Fallback Prohibition & Local Filesystem Private Media Storage", () => {
  let tempDir: string;

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "mizan-media-test-"));
  });

  after(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("throws immediately when strictProductionMode is enabled without injected persistence or mediaStorage", () => {
    const dummyVerifier: TokenVerifier = {
      async verifyBearerToken() {
        throw new Error("not used");
      },
    };
    const dummyStore: MembershipStore = {
      async resolveActivePrincipal() {
        return null;
      },
      async resolveLiveMembership() {
        return null;
      },
    };

    assert.throws(
      () =>
        createMizanBackendApp({
          tokenVerifier: dummyVerifier,
          membershipStore: dummyStore,
          strictProductionMode: true,
        }),
      /PROHIBITED_PRODUCTION_FALLBACK/
    );

    assert.throws(
      () =>
        createMizanBackendApp({
          tokenVerifier: dummyVerifier,
          membershipStore: dummyStore,
          allowedOrigins: ["*"],
        }),
      /PROHIBITED_CORS_WILDCARD/
    );
  });

  it("stores and retrieves validated private images on disk and blocks path traversal keys", async () => {
    const storage = createLocalFilesystemPrivateMediaStorage(tempDir);
    const key = buildSafePrivateStorageKey({
      scopeType: "entity_logo",
      ownerScopeId: "entity-12345678",
      assetId: "asset-12345678",
      extension: "png",
    });

    await storage.putObject(key, VALID_PNG_BYTES, "image/png");
    const loaded = await storage.getObject(key);
    assert.ok(loaded);
    assert.equal(loaded.mimeType, "image/png");
    assert.deepEqual(loaded.bytes, VALID_PNG_BYTES);

    // Negative: missing file returns null
    const missing = await storage.getObject(
      "private/entity_logo/entity-12345678/asset-99999999.png"
    );
    assert.equal(missing, null);

    // Negative: path traversal rejected
    await assert.rejects(
      () => storage.getObject("../../etc/passwd"),
      /Rejected unsafe private media storage key/
    );
    await assert.rejects(
      () => storage.putObject("private/entity_logo/../../escape/file.png", VALID_PNG_BYTES, "image/png"),
      /Rejected unsafe private media storage key/
    );
  });
});

describe("Phase C: Real Node.js HTTP Server (Health, CORS Preflight, 413 Body Limit, 422 Malformed JSON, Graceful Shutdown)", () => {
  let tempDir: string;

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "mizan-node-srv-"));
  });

  after(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("binds and serves real HTTP requests via createProductionMizanRuntime and shuts down cleanly", async () => {
    const runtime = createProductionMizanRuntime({
      MIZAN_APP_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "0",
      DATABASE_URL: "postgresql://postgres:unused@127.0.0.1:5432/mizan_test",
      FIREBASE_PROJECT_ID: "mizan-erp-test",
      ALLOWED_CORS_ORIGINS: "https://erp.mizan.example",
      PRIVATE_MEDIA_STORAGE_DIR: tempDir,
      MAX_REQUEST_BODY_BYTES: "2048",
    });

    const { host, port } = await runtime.start();
    const baseUrl = `http://${host}:${port}`;

    try {
      // 1. Health endpoint + security headers
      const health = await fetch(`${baseUrl}/api/v1/health`, {
        headers: { Origin: "https://erp.mizan.example" },
      });
      assert.equal(health.status, 200);
      assert.equal(health.headers.get("access-control-allow-origin"), "https://erp.mizan.example");
      assert.equal(health.headers.get("x-content-type-options"), "nosniff");
      assert.equal(health.headers.get("x-frame-options"), "DENY");
      assert.equal(health.headers.get("referrer-policy"), "no-referrer");
      const healthBody = (await health.json()) as { ok: boolean; architecture: string };
      assert.equal(healthBody.ok, true);
      assert.equal(healthBody.architecture, "ADR-023");

      // 2. CORS preflight: allowlisted origin with all 8 headers -> 204; untrusted origin -> 403
      const expectedAllowedHeaders = [
        "Authorization",
        "Content-Type",
        "Idempotency-Key",
        "X-Request-Id",
        "X-Correlation-Id",
        "X-Request-Hash",
        "X-Mizan-Client-Platform",
        "X-Mizan-Ledger-Mode",
      ];
      const preflightOk = await fetch(`${baseUrl}/api/v1/health`, {
        method: "OPTIONS",
        headers: {
          Origin: "https://erp.mizan.example",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": expectedAllowedHeaders.join(", "),
        },
      });
      assert.equal(preflightOk.status, 204);
      assert.equal(preflightOk.headers.get("access-control-allow-origin"), "https://erp.mizan.example");
      const allowedHeaders = (preflightOk.headers.get("access-control-allow-headers") ?? "")
        .split(",")
        .map((h) => h.trim().toLowerCase());
      for (const headerName of expectedAllowedHeaders) {
        assert.ok(
          allowedHeaders.includes(headerName.toLowerCase()),
          `Expected Access-Control-Allow-Headers to include ${headerName}, got: ${preflightOk.headers.get("access-control-allow-headers")}`
        );
      }

      const preflightBlocked = await fetch(`${baseUrl}/api/v1/health`, {
        method: "OPTIONS",
        headers: {
          Origin: "https://evil.example",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": expectedAllowedHeaders.join(", "),
        },
      });
      assert.equal(preflightBlocked.status, 403);
      assert.equal(preflightBlocked.headers.get("access-control-allow-origin"), null);
      assert.equal(preflightBlocked.headers.get("access-control-allow-headers"), null);

      // 3. Body size limit enforcement -> 413 JSON envelope
      const hugePayload = "x".repeat(4096);
      const tooLarge = await fetch(`${baseUrl}/api/v1/profile/avatar`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: hugePayload,
      });
      assert.equal(tooLarge.status, 413);
      const tooLargeJson = (await tooLarge.json()) as { ok: boolean; error: { code: string } };
      assert.equal(tooLargeJson.ok, false);
      assert.equal(tooLargeJson.error.code, "VALIDATION_FAILED");

      // 4. Malformed JSON -> clean 422 VALIDATION_FAILED (never 500 stack leak)
      const malformed = await fetch(`${baseUrl}/api/v1/profile/avatar`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: "{not-valid-json",
      });
      assert.equal(malformed.status, 422);
      const malformedJson = (await malformed.json()) as { ok: boolean; error: { code: string } };
      assert.equal(malformedJson.ok, false);
      assert.equal(malformedJson.error.code, "VALIDATION_FAILED");
    } finally {
      await runtime.stop();
    }
  });

  it("enforces streaming byte cap even when Content-Length is omitted (chunked transfer)", async () => {
    const app = createMizanBackendApp({
      tokenVerifier: {
        async verifyBearerToken() {
          throw new Error("unauthorized");
        },
      },
      membershipStore: {
        async resolveActivePrincipal() {
          return null;
        },
        async resolveLiveMembership() {
          return null;
        },
      },
    });
    const server = createMizanNodeHttpServer({ app, maxBodyBytes: 1024 });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;

    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/v1/profile/avatar`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content_base64: "A".repeat(2000) }),
      });
      assert.equal(res.status, 413);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
