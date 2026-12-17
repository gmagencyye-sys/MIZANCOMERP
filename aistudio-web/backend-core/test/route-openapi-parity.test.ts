import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildMizanOpenApi31Document,
  validateOpenApiContractInvariants,
} from "../src/contracts/openapi-generator.js";
import { createInMemoryCoreRepository, createInMemoryPersistencePort } from "../src/db/persistence-port.js";
import { createMizanBackendApp } from "../src/http/app.js";
import type { MembershipStore, TokenVerifier } from "../src/security/trusted-context.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const openApiDiskPath = resolve(__dirname, "../openapi/mizan-v2.openapi.json");

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

function normalizePathPattern(rawPath: string): string {
  const withoutBase = rawPath.startsWith("/api/v1") ? rawPath.slice("/api/v1".length) || "/" : rawPath;
  // Normalize both Hono `:paramName` and OpenAPI `{param_name}` to positional `{param}` for exact structural parity
  return withoutBase
    .replace(/:([A-Za-z0-9_]+)/g, "{param}")
    .replace(/\{([A-Za-z0-9_]+)\}/g, "{param}");
}

describe("Phase 2-D P0-D — Automated 1:1 Route / OpenAPI 3.1 Parity Gate", () => {
  const dummyVerifier: TokenVerifier = {
    async verifyBearerToken() {
      throw new Error("not used in route introspection");
    },
  };
  const dummyMembership: MembershipStore = {
    async resolveLiveMembership() {
      return null;
    },
    async resolveActivePrincipal() {
      return null;
    },
  };

  it("matches every live Hono route 1:1 with buildMizanOpenApi31Document() (zero phantom paths, zero undocumented runtime routes)", () => {
    const app = createMizanBackendApp({
      tokenVerifier: dummyVerifier,
      membershipStore: dummyMembership,
      persistence: createInMemoryPersistencePort(createInMemoryCoreRepository()),
    });

    const runtimeRoutes = new Set<string>();
    for (const r of app.routes) {
      const method = r.method.toUpperCase();
      if (!HTTP_METHODS.has(method)) continue;
      if (r.path === "/*" || r.path === "*") continue;
      runtimeRoutes.add(`${method} ${normalizePathPattern(r.path)}`);
    }

    const spec = buildMizanOpenApi31Document();
    validateOpenApiContractInvariants(spec);
    const pathsObj = spec["paths"] as Record<string, Record<string, unknown>>;

    const openApiRoutes = new Set<string>();
    for (const [pathKey, operations] of Object.entries(pathsObj)) {
      for (const opKey of Object.keys(operations)) {
        const method = opKey.toUpperCase();
        if (!HTTP_METHODS.has(method)) continue;
        openApiRoutes.add(`${method} ${normalizePathPattern(pathKey)}`);
      }
    }

    const phantomInOpenApi = [...openApiRoutes].filter((r) => !runtimeRoutes.has(r)).sort();
    const undocumentedInRuntime = [...runtimeRoutes].filter((r) => !openApiRoutes.has(r)).sort();

    assert.deepEqual(
      phantomInOpenApi,
      [],
      `OpenAPI declares phantom route(s) not registered in runtime app.ts: ${phantomInOpenApi.join(", ")}`
    );
    assert.deepEqual(
      undocumentedInRuntime,
      [],
      `Runtime app.ts exposes undocumented route(s) missing from OpenAPI: ${undocumentedInRuntime.join(", ")}`
    );
    assert.ok(runtimeRoutes.size >= 22, `Expected at least 22 verified runtime route operations, got ${runtimeRoutes.size}`);
  });

  it("keeps backend-core/openapi/mizan-v2.openapi.json on disk 100% synchronized and free of deferred phantom routes", () => {
    const generated = buildMizanOpenApi31Document();
    const diskJson = JSON.parse(readFileSync(openApiDiskPath, "utf8")) as Record<string, unknown>;
    assert.deepEqual(diskJson, generated, "Disk OpenAPI artifact is out of sync — run `npm run openapi:generate`.");

    const diskPaths = Object.keys((diskJson["paths"] as Record<string, unknown>) ?? {});
    const deferredPhantomPaths = [
      "/entities/{ae_id}/purchase-returns",
      "/entities/{ae_id}/supplier-invoices",
      "/entities/{ae_id}/payments",
    ];
    for (const phantom of deferredPhantomPaths) {
      assert.equal(
        diskPaths.includes(phantom),
        false,
        `Deferred unimplemented route '${phantom}' must NOT appear in OpenAPI until runtime handler exists.`
      );
    }
  });
});
