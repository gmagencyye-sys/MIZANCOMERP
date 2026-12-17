import { createPublicKey, createVerify, type KeyObject } from "node:crypto";
import { MizanApiError } from "../contracts/error-catalog.js";
import type { TokenVerifier, VerifiedTokenClaims } from "./trusted-context.js";

/**
 * MIZAN ERP — Server-Side Firebase ID Token RS256 Verifier (ADR-023 / Batch 4)
 *
 * Strictly verifies Firebase Authentication ID tokens on the server using Node's native `crypto`:
 *  1. Rejects non-RS256 or missing `kid` headers (prevents `alg: none` & key confusion attacks).
 *  2. Verifies cryptographic RSA-SHA256 signature against Google's official X.509 certificates
 *     (or injected public key map for deterministic tests).
 *  3. Verifies `aud === projectId`, `iss === https://securetoken.google.com/${projectId}`,
 *     non-empty `sub`, `exp > now`, `iat <= now + clockSkew`, and `auth_time <= now + clockSkew`.
 *  4. Strictly rejects anonymous auth (`firebase.sign_in_provider === 'anonymous'`).
 *  5. Supports live `checkRevoked` callback (`tokensValidAfterTime` / Firebase Admin lookup).
 */

const GOOGLE_FIREBASE_CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

export interface PublicKeyResolver {
  getPublicKeyByKid(kid: string): Promise<KeyObject | null>;
}

export interface TokenRevocationChecker {
  isTokenRevoked(params: { readonly firebaseUid: string; readonly iatSeconds: number }): Promise<boolean>;
}

export interface FirebaseJwtVerifierOptions {
  readonly projectId: string;
  readonly keyResolver?: PublicKeyResolver;
  readonly revocationChecker?: TokenRevocationChecker;
  readonly nowSeconds?: () => number;
  readonly clockSkewSeconds?: number;
}

interface JwtHeader {
  readonly alg?: unknown;
  readonly kid?: unknown;
}

interface FirebaseJwtPayload {
  readonly aud?: unknown;
  readonly iss?: unknown;
  readonly sub?: unknown;
  readonly email?: unknown;
  readonly iat?: unknown;
  readonly exp?: unknown;
  readonly auth_time?: unknown;
  readonly firebase?: {
    readonly sign_in_provider?: unknown;
  };
}

function decodeBase64UrlJson<T>(segment: string, label: string): T {
  try {
    const raw = Buffer.from(segment, "base64url").toString("utf8");
    return JSON.parse(raw) as T;
  } catch {
    throw new MizanApiError("UNAUTHENTICATED", `Malformed JWT ${label}.`, {
      reason: "MALFORMED_JWT",
    });
  }
}

export class GoogleCertsPublicKeyResolver implements PublicKeyResolver {
  private cachedKeys = new Map<string, KeyObject>();
  private expiresAtMs = 0;

  async getPublicKeyByKid(kid: string): Promise<KeyObject | null> {
    const now = Date.now();
    if (now < this.expiresAtMs && this.cachedKeys.has(kid)) {
      return this.cachedKeys.get(kid) ?? null;
    }

    const res = await fetch(GOOGLE_FIREBASE_CERTS_URL, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      throw new MizanApiError("DEPENDENCY_UNAVAILABLE", "Unable to fetch Firebase public signing certificates.", {
        dependency: "firebase_public_certs",
      });
    }

    const cacheControl = res.headers.get("cache-control") ?? "";
    const maxAgeMatch = /max-age=(\d+)/i.exec(cacheControl);
    const maxAgeSeconds = maxAgeMatch ? Number(maxAgeMatch[1]) : 300;
    const certs = (await res.json()) as Record<string, string>;

    const nextKeys = new Map<string, KeyObject>();
    for (const [certKid, pem] of Object.entries(certs)) {
      nextKeys.set(certKid, createPublicKey(pem));
    }
    this.cachedKeys = nextKeys;
    this.expiresAtMs = now + Math.max(60, maxAgeSeconds) * 1000;
    return this.cachedKeys.get(kid) ?? null;
  }
}

export function createStaticPublicKeyResolver(pemByKid: Readonly<Record<string, string>>): PublicKeyResolver {
  const keys = new Map<string, KeyObject>();
  for (const [kid, pem] of Object.entries(pemByKid)) {
    keys.set(kid, createPublicKey(pem));
  }
  return {
    async getPublicKeyByKid(kid: string): Promise<KeyObject | null> {
      return keys.get(kid) ?? null;
    },
  };
}

export class FirebaseIdTokenVerifier implements TokenVerifier {
  private readonly projectId: string;
  private readonly keyResolver: PublicKeyResolver;
  private readonly revocationChecker: TokenRevocationChecker | undefined;
  private readonly nowSeconds: () => number;
  private readonly clockSkewSeconds: number;

  constructor(options: FirebaseJwtVerifierOptions) {
    const trimmedProjectId = options.projectId.trim();
    if (!trimmedProjectId) {
      throw new Error("FirebaseIdTokenVerifier requires a non-empty Firebase projectId.");
    }
    this.projectId = trimmedProjectId;
    this.keyResolver = options.keyResolver ?? new GoogleCertsPublicKeyResolver();
    this.revocationChecker = options.revocationChecker;
    this.nowSeconds = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
    this.clockSkewSeconds = options.clockSkewSeconds ?? 30;
  }

  async verifyBearerToken(token: string): Promise<VerifiedTokenClaims> {
    const parts = token.split(".");
    if (parts.length !== 3) {
      throw new MizanApiError("UNAUTHENTICATED", "Invalid JWT structure.", { reason: "INVALID_JWT_PARTS" });
    }
    const [headerB64, payloadB64, signatureB64] = parts as [string, string, string];
    const header = decodeBase64UrlJson<JwtHeader>(headerB64, "header");
    if (header.alg !== "RS256" || typeof header.kid !== "string" || header.kid.trim() === "") {
      throw new MizanApiError("UNAUTHENTICATED", "Unsupported JWT algorithm or missing key ID.", {
        reason: "UNSUPPORTED_JWT_HEADER",
      });
    }

    const publicKey = await this.keyResolver.getPublicKeyByKid(header.kid);
    if (!publicKey) {
      throw new MizanApiError("UNAUTHENTICATED", "Unknown JWT signing key ID.", {
        reason: "UNKNOWN_KID",
      });
    }

    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const signatureBuf = Buffer.from(signatureB64, "base64url");
    if (!verifier.verify(publicKey, signatureBuf)) {
      throw new MizanApiError("UNAUTHENTICATED", "JWT cryptographic signature verification failed.", {
        reason: "INVALID_SIGNATURE",
      });
    }

    const payload = decodeBase64UrlJson<FirebaseJwtPayload>(payloadB64, "payload");
    const expectedIssuer = `https://securetoken.google.com/${this.projectId}`;
    const now = this.nowSeconds();

    if (payload.aud !== this.projectId) {
      throw new MizanApiError("UNAUTHENTICATED", "JWT audience mismatch.", { reason: "AUDIENCE_MISMATCH" });
    }
    if (payload.iss !== expectedIssuer) {
      throw new MizanApiError("UNAUTHENTICATED", "JWT issuer mismatch.", { reason: "ISSUER_MISMATCH" });
    }
    if (typeof payload.sub !== "string" || payload.sub.trim() === "" || payload.sub.length > 128) {
      throw new MizanApiError("UNAUTHENTICATED", "JWT subject (firebaseUid) is missing or invalid.", {
        reason: "INVALID_SUBJECT",
      });
    }
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= now - this.clockSkewSeconds) {
      throw new MizanApiError("UNAUTHENTICATED", "JWT token has expired.", { reason: "TOKEN_EXPIRED" });
    }
    if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat) || payload.iat > now + this.clockSkewSeconds) {
      throw new MizanApiError("UNAUTHENTICATED", "JWT issued-at timestamp is invalid.", { reason: "INVALID_IAT" });
    }
    if (
      payload.auth_time !== undefined &&
      (typeof payload.auth_time !== "number" || payload.auth_time > now + this.clockSkewSeconds)
    ) {
      throw new MizanApiError("UNAUTHENTICATED", "JWT auth_time is in the future.", { reason: "INVALID_AUTH_TIME" });
    }

    const signInProvider =
      typeof payload.firebase?.sign_in_provider === "string" ? payload.firebase.sign_in_provider : "unknown";
    if (signInProvider.toLowerCase() === "anonymous") {
      throw new MizanApiError(
        "UNAUTHENTICATED",
        "Anonymous Firebase authentication is strictly prohibited.",
        { reason: "ANONYMOUS_AUTH_FORBIDDEN" }
      );
    }

    let revoked = false;
    if (this.revocationChecker) {
      revoked = await this.revocationChecker.isTokenRevoked({
        firebaseUid: payload.sub,
        iatSeconds: payload.iat,
      });
    }

    return {
      firebaseUid: payload.sub,
      email: typeof payload.email === "string" ? payload.email : "",
      signInProvider,
      revoked,
    };
  }
}
