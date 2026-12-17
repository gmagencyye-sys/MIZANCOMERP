import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import { describe, it } from "node:test";
import { MizanApiError } from "../src/contracts/error-catalog.js";
import {
  createFirebaseAdminTokenRevocationChecker,
  createStaticPublicKeyResolver,
  FirebaseIdTokenVerifier,
} from "../src/security/firebase-jwt-verifier.js";
import { createProductionMizanRuntime } from "../src/http/node-server.js";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const PROJECT_ID = "mizan-erp-test";
const KID = "test-key-2026-12";
const NOW_SEC = 1_765_600_000;

function signJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  signKeyPem: string = privateKey
): string {
  const h = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const p = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signer = createSign("RSA-SHA256");
  signer.update(`${h}.${p}`);
  signer.end();
  const sig = signer.sign(signKeyPem).toString("base64url");
  return `${h}.${p}.${sig}`;
}

function validClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    aud: PROJECT_ID,
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    sub: "uid-google-user-1",
    email: "owner@mizan.example",
    iat: NOW_SEC - 60,
    auth_time: NOW_SEC - 60,
    exp: NOW_SEC + 3600,
    firebase: { sign_in_provider: "google.com" },
    ...overrides,
  };
}

describe("SEC-02: Fail-Closed Firebase ID Token Revocation & Production Safety Suite", () => {
  it("1. confirms unrevoked status when Firebase Admin verifyIdToken succeeds", async () => {
    const mockAuth: any = {
      async verifyIdToken(token: string, checkRevoked: boolean) {
        assert.equal(checkRevoked, true);
        assert.ok(token);
        return { uid: "uid-google-user-1", email: "owner@mizan.example" };
      },
    };

    const checker = createFirebaseAdminTokenRevocationChecker({ auth: mockAuth });
    const isRevoked = await checker.isTokenRevoked({
      firebaseUid: "uid-google-user-1",
      iatSeconds: NOW_SEC - 60,
      rawToken: "valid.raw.jwt",
    });

    assert.equal(isRevoked, false);
  });

  it("2. returns true when Firebase Admin throws auth/id-token-revoked", async () => {
    const mockAuth: any = {
      async verifyIdToken() {
        const err: any = new Error("Token revoked");
        err.code = "auth/id-token-revoked";
        throw err;
      },
    };

    const checker = createFirebaseAdminTokenRevocationChecker({ auth: mockAuth });
    const isRevoked = await checker.isTokenRevoked({
      firebaseUid: "uid-revoked-user",
      iatSeconds: NOW_SEC - 60,
      rawToken: "revoked.raw.jwt",
    });

    assert.equal(isRevoked, true);
  });

  it("3. rejects disabled user account with 401 UNAUTHENTICATED (USER_DISABLED)", async () => {
    const mockAuth: any = {
      async verifyIdToken() {
        const err: any = new Error("User account disabled");
        err.code = "auth/user-disabled";
        throw err;
      },
    };

    const checker = createFirebaseAdminTokenRevocationChecker({ auth: mockAuth });
    await assert.rejects(
      () =>
        checker.isTokenRevoked({
          firebaseUid: "uid-disabled-user",
          iatSeconds: NOW_SEC - 60,
          rawToken: "disabled.raw.jwt",
        }),
      (err: unknown) =>
        err instanceof MizanApiError &&
        err.httpStatus === 401 &&
        err.code === "UNAUTHENTICATED" &&
        err.details["reason"] === "USER_DISABLED"
    );
  });

  it("4. rejects token when decoded UID does not match token subject UID (UID_MISMATCH)", async () => {
    const mockAuth: any = {
      async verifyIdToken() {
        return { uid: "spoofed-uid-99" };
      },
    };

    const checker = createFirebaseAdminTokenRevocationChecker({ auth: mockAuth });
    await assert.rejects(
      () =>
        checker.isTokenRevoked({
          firebaseUid: "uid-google-user-1",
          iatSeconds: NOW_SEC - 60,
          rawToken: "mismatched.raw.jwt",
        }),
      (err: unknown) =>
        err instanceof MizanApiError &&
        err.httpStatus === 401 &&
        err.code === "UNAUTHENTICATED" &&
        err.details["reason"] === "UID_MISMATCH"
    );
  });

  it("5. rejects invalid or expired tokens with 401 UNAUTHENTICATED (INVALID_TOKEN)", async () => {
    const mockAuth: any = {
      async verifyIdToken() {
        const err: any = new Error("Token invalid");
        err.code = "auth/invalid-id-token";
        throw err;
      },
    };

    const checker = createFirebaseAdminTokenRevocationChecker({ auth: mockAuth });
    await assert.rejects(
      () =>
        checker.isTokenRevoked({
          firebaseUid: "uid-google-user-1",
          iatSeconds: NOW_SEC - 60,
          rawToken: "bad.raw.jwt",
        }),
      (err: unknown) =>
        err instanceof MizanApiError &&
        err.httpStatus === 401 &&
        err.code === "UNAUTHENTICATED" &&
        err.details["reason"] === "INVALID_TOKEN"
    );
  });

  it("6. fails closed with 503 DEPENDENCY_UNAVAILABLE on Firebase network/connection failure", async () => {
    const mockAuth: any = {
      async verifyIdToken() {
        const err: any = new Error("Fetch failed: connect ECONNREFUSED");
        err.code = "auth/network-request-failed";
        throw err;
      },
    };

    const checker = createFirebaseAdminTokenRevocationChecker({ auth: mockAuth });
    await assert.rejects(
      () =>
        checker.isTokenRevoked({
          firebaseUid: "uid-google-user-1",
          iatSeconds: NOW_SEC - 60,
          rawToken: "netfail.raw.jwt",
        }),
      (err: unknown) =>
        err instanceof MizanApiError &&
        err.httpStatus === 503 &&
        err.code === "DEPENDENCY_UNAVAILABLE" &&
        err.details["dependency"] === "firebase_auth"
    );
  });

  it("7. fails closed with 503 DEPENDENCY_UNAVAILABLE on unexpected internal Firebase Admin error", async () => {
    const mockAuth: any = {
      async verifyIdToken() {
        throw new Error("Unexpected crash in auth provider");
      },
    };

    const checker = createFirebaseAdminTokenRevocationChecker({ auth: mockAuth });
    await assert.rejects(
      () =>
        checker.isTokenRevoked({
          firebaseUid: "uid-google-user-1",
          iatSeconds: NOW_SEC - 60,
          rawToken: "crash.raw.jwt",
        }),
      (err: unknown) =>
        err instanceof MizanApiError &&
        err.httpStatus === 503 &&
        err.code === "DEPENDENCY_UNAVAILABLE" &&
        err.details["dependency"] === "firebase_auth"
    );
  });

  it("8. integrates with FirebaseIdTokenVerifier and flags revoked tokens in claims", async () => {
    const mockAuth: any = {
      async verifyIdToken() {
        const err: any = new Error("Token revoked");
        err.code = "auth/id-token-revoked";
        throw err;
      },
    };

    const revocationChecker = createFirebaseAdminTokenRevocationChecker({ auth: mockAuth });
    const verifier = new FirebaseIdTokenVerifier({
      projectId: PROJECT_ID,
      keyResolver: createStaticPublicKeyResolver({ [KID]: publicKey }),
      revocationChecker,
      nowSeconds: () => NOW_SEC,
    });

    const token = signJwt({ alg: "RS256", typ: "JWT", kid: KID }, validClaims());
    const claims = await verifier.verifyBearerToken(token);
    assert.equal(claims.revoked, true);
  });

  it("9. integrates with FirebaseIdTokenVerifier and propagates disabled user rejection immediately", async () => {
    const mockAuth: any = {
      async verifyIdToken() {
        const err: any = new Error("User account disabled");
        err.code = "auth/user-disabled";
        throw err;
      },
    };

    const revocationChecker = createFirebaseAdminTokenRevocationChecker({ auth: mockAuth });
    const verifier = new FirebaseIdTokenVerifier({
      projectId: PROJECT_ID,
      keyResolver: createStaticPublicKeyResolver({ [KID]: publicKey }),
      revocationChecker,
      nowSeconds: () => NOW_SEC,
    });

    const token = signJwt({ alg: "RS256", typ: "JWT", kid: KID }, validClaims());
    await assert.rejects(
      () => verifier.verifyBearerToken(token),
      (err: unknown) =>
        err instanceof MizanApiError &&
        err.httpStatus === 401 &&
        err.code === "UNAUTHENTICATED" &&
        err.details["reason"] === "USER_DISABLED"
    );
  });

  it("10. createProductionMizanRuntime rejects FIREBASE_AUTH_EMULATOR_HOST fail-closed in production", () => {
    const prodEnvWithEmulator: Record<string, string> = {
      MIZAN_APP_ENV: "production",
      HOST: "127.0.0.1",
      PORT: "3000",
      DATABASE_URL: "postgresql://mizan_app:secret@127.0.0.1:5432/mizan_prod",
      FIREBASE_PROJECT_ID: "mizan-erp-prod",
      ALLOWED_CORS_ORIGINS: "https://erp.mizan.example",
      PRIVATE_MEDIA_STORAGE_DIR: "/var/lib/mizan/private-media",
      FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
    };

    assert.throws(
      () => createProductionMizanRuntime(prodEnvWithEmulator),
      /FIREBASE_AUTH_EMULATOR_HOST is strictly forbidden in production/
    );
  });

  it("11. createProductionMizanRuntime rejects FIREBASE_AUTH_EMULATOR_HOST fail-closed in staging", () => {
    const stagingEnvWithEmulator: Record<string, string> = {
      MIZAN_APP_ENV: "staging",
      HOST: "127.0.0.1",
      PORT: "3000",
      DATABASE_URL: "postgresql://mizan_app:secret@127.0.0.1:5432/mizan_staging",
      FIREBASE_PROJECT_ID: "mizan-erp-staging",
      ALLOWED_CORS_ORIGINS: "https://staging.mizan.example",
      PRIVATE_MEDIA_STORAGE_DIR: "/var/lib/mizan/private-media",
      FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
    };

    assert.throws(
      () => createProductionMizanRuntime(stagingEnvWithEmulator),
      /FIREBASE_AUTH_EMULATOR_HOST is strictly forbidden in production/
    );
  });

  it("12. createProductionMizanRuntime permits FIREBASE_AUTH_EMULATOR_HOST in test and dev modes", () => {
    const testEnvWithEmulator: Record<string, string> = {
      MIZAN_APP_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "0",
      DATABASE_URL: "postgresql://postgres:secret@127.0.0.1:5432/mizan_test",
      FIREBASE_PROJECT_ID: "mizan-erp-test",
      ALLOWED_CORS_ORIGINS: "https://test.mizan.example",
      PRIVATE_MEDIA_STORAGE_DIR: "/tmp/mizan-test",
      FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
    };

    // Should NOT throw on creation in test mode
    const runtime = createProductionMizanRuntime(testEnvWithEmulator);
    assert.ok(runtime);
    assert.equal(runtime.config.appEnv, "test");
  });

  it("13. createProductionMizanRuntime rejects overrides.tokenVerifier in production and staging fail-closed", () => {
    const prodEnv: Record<string, string> = {
      MIZAN_APP_ENV: "production",
      HOST: "127.0.0.1",
      PORT: "3000",
      DATABASE_URL: "postgresql://mizan_app:secret@127.0.0.1:5432/mizan_prod",
      FIREBASE_PROJECT_ID: "mizan-erp-prod",
      ALLOWED_CORS_ORIGINS: "https://erp.mizan.example",
      PRIVATE_MEDIA_STORAGE_DIR: "/var/lib/mizan/private-media",
    };
    const stagingEnv = { ...prodEnv, MIZAN_APP_ENV: "staging" };
    const dummyVerifier = { verifyIdToken: async () => ({}) } as any;

    assert.throws(
      () => createProductionMizanRuntime(prodEnv, { tokenVerifier: dummyVerifier }),
      /overrides\.tokenVerifier is strictly forbidden in production and staging/
    );
    assert.throws(
      () => createProductionMizanRuntime(stagingEnv, { tokenVerifier: dummyVerifier }),
      /overrides\.tokenVerifier is strictly forbidden in production and staging/
    );
  });

  it("14. createProductionMizanRuntime rejects overrides.revocationChecker in production and staging fail-closed", () => {
    const prodEnv: Record<string, string> = {
      MIZAN_APP_ENV: "production",
      HOST: "127.0.0.1",
      PORT: "3000",
      DATABASE_URL: "postgresql://mizan_app:secret@127.0.0.1:5432/mizan_prod",
      FIREBASE_PROJECT_ID: "mizan-erp-prod",
      ALLOWED_CORS_ORIGINS: "https://erp.mizan.example",
      PRIVATE_MEDIA_STORAGE_DIR: "/var/lib/mizan/private-media",
    };
    const stagingEnv = { ...prodEnv, MIZAN_APP_ENV: "staging" };
    const dummyChecker = { isTokenRevoked: async () => false } as any;

    assert.throws(
      () => createProductionMizanRuntime(prodEnv, { revocationChecker: dummyChecker }),
      /overrides\.revocationChecker is strictly forbidden in production and staging/
    );
    assert.throws(
      () => createProductionMizanRuntime(stagingEnv, { revocationChecker: dummyChecker }),
      /overrides\.revocationChecker is strictly forbidden in production and staging/
    );
  });
});

