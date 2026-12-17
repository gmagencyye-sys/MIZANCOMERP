import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { createMizanBackendApp, createInMemoryCoreRepository } from "../src/http/app.js";
import {
  buildSafePrivateStorageKey,
  detectImageMimeFromMagicBytes,
  MAX_MEDIA_IMAGE_BYTES,
  validateBase64ImageUpload,
} from "../src/security/media-validator.js";
import { CANONICAL_PERMISSIONS_187, hasPermission } from "../src/security/permissions.js";
import type { MembershipStore, TokenVerifier } from "../src/security/trusted-context.js";

// Valid minimal magic-byte headers for PNG, JPEG, and WEBP
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
]);
const VALID_WEBP = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);
const SPOOFED_SVG = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");

describe("Batch 5 — Device Integration & User Media Services (OD-2026-12-13-04)", () => {
  it("enforces exact 187 canonical keys (OD-2026-12-13-05) including dedicated avatar & logo RBAC permissions", () => {
    assert.equal(CANONICAL_PERMISSIONS_187.length, 187);

    // Self avatar & media read available to all active roles
    for (const role of ["owner", "admin", "accountant", "operator", "viewer"] as const) {
      assert.equal(hasPermission(role, "profile.avatar.write"), true);
      assert.equal(hasPermission(role, "media_asset.read"), true);
    }

    // Entity logo strictly restricted to owner & admin (separate from generic attachment.upload)
    assert.equal(hasPermission("owner", "entity.logo.write"), true);
    assert.equal(hasPermission("admin", "entity.logo.write"), true);
    assert.equal(hasPermission("accountant", "entity.logo.write"), false);
    assert.equal(hasPermission("operator", "entity.logo.write"), false);
    assert.equal(hasPermission("viewer", "entity.logo.write"), false);
  });

  it("validates image magic bytes, rejects spoofed SVG/MIME mismatch, enforces 5 MiB cap, and prevents path traversal", () => {
    assert.equal(detectImageMimeFromMagicBytes(VALID_PNG), "image/png");
    assert.equal(detectImageMimeFromMagicBytes(VALID_JPEG), "image/jpeg");
    assert.equal(detectImageMimeFromMagicBytes(VALID_WEBP), "image/webp");
    assert.equal(detectImageMimeFromMagicBytes(SPOOFED_SVG), null);

    const pngSha = createHash("sha256").update(VALID_PNG).digest("hex");
    const ok = validateBase64ImageUpload({
      declaredMimeType: "image/png",
      contentBase64: VALID_PNG.toString("base64"),
      expectedSha256Hex: pngSha,
    });
    assert.equal(ok.detectedMimeType, "image/png");
    assert.equal(ok.extension, "png");
    assert.equal(ok.sha256Hex, pngSha);

    // Spoofed SVG claiming image/png -> rejected
    assert.throws(
      () =>
        validateBase64ImageUpload({
          declaredMimeType: "image/png",
          contentBase64: SPOOFED_SVG.toString("base64"),
        }),
      /Unsupported or spoofed image binary signature/
    );

    // JPEG bytes declaring image/png -> MIME mismatch rejected
    assert.throws(
      () =>
        validateBase64ImageUpload({
          declaredMimeType: "image/png",
          contentBase64: VALID_JPEG.toString("base64"),
        }),
      /does not match detected binary signature/
    );

    // Oversized image > 5 MiB -> rejected
    const oversized = Buffer.alloc(MAX_MEDIA_IMAGE_BYTES + 16, 0);
    VALID_PNG.copy(oversized, 0);
    assert.throws(
      () =>
        validateBase64ImageUpload({
          declaredMimeType: "image/png",
          contentBase64: oversized.toString("base64"),
        }),
      /maximum allowed size/
    );

    // Path traversal key rejected
    assert.throws(
      () =>
        buildSafePrivateStorageKey({
          scopeType: "entity_logo",
          ownerScopeId: "../escape",
          assetId: randomUUID(),
          extension: "png",
        }),
      /Invalid identifier/
    );
  });

  it("enforces HTTP auth, RBAC, and tenant isolation on /profile/avatar, /entities/:aeId/logo, and /media-assets/:assetId", async () => {
    const aeA = randomUUID();
    const aeB = randomUUID();
    const ownerA = randomUUID();
    const operatorA = randomUUID();
    const ownerB = randomUUID();
    const wsA = randomUUID();
    const wsB = randomUUID();

    const tokenVerifier: TokenVerifier = {
      async verifyBearerToken(token) {
        if (token === "token-owner-a-valid") {
          return { firebaseUid: "fb-owner-a", email: "owner.a@test", signInProvider: "google.com" };
        }
        if (token === "token-operator-a-valid") {
          return { firebaseUid: "fb-op-a", email: "op.a@test", signInProvider: "google.com" };
        }
        if (token === "token-owner-b-valid") {
          return { firebaseUid: "fb-owner-b", email: "owner.b@test", signInProvider: "google.com" };
        }
        throw new Error("bad token");
      },
    };

    const membershipStore: MembershipStore = {
      async resolveActivePrincipal(uid) {
        if (uid === "fb-owner-a") return { principalId: ownerA, username: "owner_a", displayName: "Owner A", isActive: true };
        if (uid === "fb-op-a") return { principalId: operatorA, username: "op_a", displayName: "Operator A", isActive: true };
        if (uid === "fb-owner-b") return { principalId: ownerB, username: "owner_b", displayName: "Owner B", isActive: true };
        return null;
      },
      async resolveLiveMembership(uid, aeId) {
        if (uid === "fb-owner-a" && aeId === aeA) {
          return {
            principalId: ownerA,
            username: "owner_a",
            displayName: "Owner A",
            accountingEntityId: aeA,
            workspaceId: wsA,
            roleCode: "owner",
            isActive: true,
            entitySnapshot: {
              accounting_entity_id: aeA,
              accounting_entity_name: "Alpha AE",
              legal_entity_id: null,
              legal_entity_name: null,
              legal_registration_no: null,
              tax_registration_no: null,
              site_id: null,
              site_code: null,
              site_name: null,
              entity_timezone: "UTC",
            },
          };
        }
        if (uid === "fb-op-a" && aeId === aeA) {
          return {
            principalId: operatorA,
            username: "op_a",
            displayName: "Operator A",
            accountingEntityId: aeA,
            workspaceId: wsA,
            roleCode: "operator",
            isActive: true,
            entitySnapshot: {
              accounting_entity_id: aeA,
              accounting_entity_name: "Alpha AE",
              legal_entity_id: null,
              legal_entity_name: null,
              legal_registration_no: null,
              tax_registration_no: null,
              site_id: null,
              site_code: null,
              site_name: null,
              entity_timezone: "UTC",
            },
          };
        }
        if (uid === "fb-owner-b" && aeId === aeB) {
          return {
            principalId: ownerB,
            username: "owner_b",
            displayName: "Owner B",
            accountingEntityId: aeB,
            workspaceId: wsB,
            roleCode: "owner",
            isActive: true,
            entitySnapshot: {
              accounting_entity_id: aeB,
              accounting_entity_name: "Beta AE",
              legal_entity_id: null,
              legal_entity_name: null,
              legal_registration_no: null,
              tax_registration_no: null,
              site_id: null,
              site_code: null,
              site_name: null,
              entity_timezone: "UTC",
            },
          };
        }
        return null;
      },
    };

    const app = createMizanBackendApp({
      tokenVerifier,
      membershipStore,
      repo: createInMemoryCoreRepository(),
      clock: { nowUtcIso: () => "2026-12-13T12:00:00.000Z" },
    });

    // 1. Operator can upload OWN profile avatar
    const opAvatar = await app.request("/api/v1/profile/avatar", {
      method: "PUT",
      headers: { Authorization: "Bearer token-operator-a-valid", "Content-Type": "application/json" },
      body: JSON.stringify({ mime_type: "image/png", content_base64: VALID_PNG.toString("base64") }),
    });
    assert.equal(opAvatar.status, 200);

    // 2. Operator CANNOT upload entity logo -> 403 FORBIDDEN (even though operator has attachment.upload!)
    const opLogo = await app.request(`/api/v1/entities/${aeA}/logo`, {
      method: "PUT",
      headers: { Authorization: "Bearer token-operator-a-valid", "Content-Type": "application/json" },
      body: JSON.stringify({ mime_type: "image/png", content_base64: VALID_PNG.toString("base64") }),
    });
    assert.equal(opLogo.status, 403);

    // 3. Owner uploads entity logo -> 200 with private download path (never public URL)
    const ownerLogo = await app.request(`/api/v1/entities/${aeA}/logo`, {
      method: "PUT",
      headers: { Authorization: "Bearer token-owner-a-valid", "Content-Type": "application/json" },
      body: JSON.stringify({ mime_type: "image/webp", content_base64: VALID_WEBP.toString("base64") }),
    });
    assert.equal(ownerLogo.status, 200);
    const logoJson = (await ownerLogo.json()) as { data: { id: string; private_download_path: string } };
    assert.equal(logoJson.data.private_download_path, `/api/v1/entities/${aeA}/media-assets/${logoJson.data.id}`);

    // 4. Tenant B Owner CANNOT read Tenant A's logo -> 404 NOT_FOUND_OR_FORBIDDEN
    const crossRead = await app.request(`/api/v1/entities/${aeB}/media-assets/${logoJson.data.id}`, {
      method: "GET",
      headers: { Authorization: "Bearer token-owner-b-valid" },
    });
    assert.equal(crossRead.status, 404);

    // 5. API-01: GET /api/v1/profile/avatar auth, 404 when missing, raw bytes + security headers, ignores spoofed ?uid
    const unauthGet = await app.request("/api/v1/profile/avatar", { method: "GET" });
    assert.equal(unauthGet.status, 401);

    const missingGet = await app.request("/api/v1/profile/avatar", {
      method: "GET",
      headers: { Authorization: "Bearer token-owner-a-valid" },
    });
    assert.equal(missingGet.status, 404);

    // Operator uploaded PNG in step 1 -> Operator retrieves own PNG (even when ?uid=other is supplied)
    const opGet = await app.request("/api/v1/profile/avatar?uid=fb-owner-a", {
      method: "GET",
      headers: { Authorization: "Bearer token-operator-a-valid" },
    });
    assert.equal(opGet.status, 200);
    assert.equal(opGet.headers.get("content-type"), "image/png");
    assert.equal(opGet.headers.get("x-content-type-options"), "nosniff");
    assert.equal(opGet.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(Buffer.from(await opGet.arrayBuffer()), VALID_PNG);
  });
});
