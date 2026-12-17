import { createPublicKey, createVerify, type KeyObject } from "node:crypto";
import { getApps, initializeApp, type App } from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";
import { MizanApiError } from "../contracts/error-catalog.js";
import type { TokenVerifier, VerifiedTokenClaims } from "./trusted-context.js";

/**
 * MIZAN ERP — Server-Side Firebase ID Token RS256 Verifier (ADR-023 / Batch 4 / Wave 1A-1)
 *
 * Strictly verifies Firebase Authentication ID tokens on the server using Node's native `crypto`:
 *  1. Rejects non-RS256 or missing `kid` headers (prevents `alg: none` & key confusion attacks).
 *  2. Verifies cryptographic RSA-SHA256 signature against Google's official X.509 certificates
 *     (or injected public key map for deterministic tests).
 *  3. Hardened Google certificates resolver (SEC-03): Negative cache, rate-limited unknown-KID
 *     cooldown window, in-flight fetch deduplication, 5s timeout, and bounded exponential failure backoff.
 *  4. Verifies `aud === projectId`, `iss === https://securetoken.google.com/${projectId}`,
 *     non-empty `sub`, `exp > now`, `iat <= now + clockSkew`, and `auth_time <= now + clockSkew`.
 *  5. Strictly rejects anonymous auth (`firebase.sign_in_provider === 'anonymous'`).
 *  6. Fail-closed server-side token revocation & disabled-user checking (SEC-02).
 */

const GOOGLE_FIREBASE_CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

export interface PublicKeyResolver {
  getPublicKeyByKid(kid: string): Promise<KeyObject | null>;
}

export interface TokenRevocationChecker {
  isTokenRevoked(params: {
    readonly firebaseUid: string;
    readonly iatSeconds: number;
    readonly rawToken?: string;
  }): Promise<boolean>;
}

export interface GoogleCertsPublicKeyResolverOptions {
  readonly fetchImpl?: typeof fetch | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly negativeTtlMs?: number | undefined;
  readonly maxNegativeCacheEntries?: number | undefined;
  readonly maxUnknownKidRefetches?: number | undefined;
  readonly unknownKidWindowMs?: number | undefined;
  readonly fetchTimeoutMs?: number | undefined;
  readonly minFailureCooldownMs?: number | undefined;
  readonly maxFailureCooldownMs?: number | undefined;
  readonly certsUrl?: string | undefined;
}

export interface FirebaseJwtVerifierOptions {
  readonly projectId: string;
  readonly keyResolver?: PublicKeyResolver | undefined;
  readonly revocationChecker?: TokenRevocationChecker | undefined;
  readonly nowSeconds?: (() => number) | undefined;
  readonly clockSkewSeconds?: number | undefined;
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
  readonly email_verified?: unknown;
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

/**
 * Hardened Google X.509 Public Key Resolver (SEC-03 / Wave 1A-1.1)
 * Protects against unknown-KID resource exhaustion attacks:
 *  - Positive caching derived strictly from HTTP Cache-Control max-age header (or safe 300s default when absent).
 *  - Negative cache for unknown KIDs (default 60s TTL, bounded at 1000 entries FIFO).
 *  - Cache expiration evaluated BEFORE Negative Cache to allow expired cache refreshes directly on rotated KIDs.
 *  - Rate-limited unknown-KID refetch window (max 2 refetches per 60s window) while positive cache is fresh.
 *  - In-flight request deduplication across concurrent callers.
 *  - 5000ms fetch timeout with AbortSignal.
 *  - Exponential backoff on failure (5s -> 10s -> 20s up to max 60s).
 *  - Strictly forbids returning expired certificates on refresh failure or during backoff (fails closed with 503).
 *  - Safe key rotation: purges negative cache on new key introduction.
 */
export class GoogleCertsPublicKeyResolver implements PublicKeyResolver {
  private cachedKeys = new Map<string, KeyObject>();
  private expiresAtMs = 0;
  private negativeCache = new Map<string, number>();
  private unknownKidRefetchTimestamps: number[] = [];
  private inFlightFetch: Promise<Map<string, KeyObject>> | null = null;
  private failureCooldownUntilMs = 0;
  private currentFailureBackoffMs: number;

  private readonly fetchImpl: typeof fetch;
  private readonly nowMs: () => number;
  private readonly negativeTtlMs: number;
  private readonly maxNegativeCacheEntries: number;
  private readonly maxUnknownKidRefetches: number;
  private readonly unknownKidWindowMs: number;
  private readonly fetchTimeoutMs: number;
  private readonly minFailureCooldownMs: number;
  private readonly maxFailureCooldownMs: number;
  private readonly certsUrl: string;

  constructor(options: GoogleCertsPublicKeyResolverOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.negativeTtlMs = options.negativeTtlMs ?? 60_000;
    this.maxNegativeCacheEntries = options.maxNegativeCacheEntries ?? 1000;
    this.maxUnknownKidRefetches = options.maxUnknownKidRefetches ?? 2;
    this.unknownKidWindowMs = options.unknownKidWindowMs ?? 60_000;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? 5_000;
    this.minFailureCooldownMs = options.minFailureCooldownMs ?? 5_000;
    this.maxFailureCooldownMs = options.maxFailureCooldownMs ?? 60_000;
    this.currentFailureBackoffMs = this.minFailureCooldownMs;
    this.certsUrl = options.certsUrl ?? GOOGLE_FIREBASE_CERTS_URL;
  }

  private putNegativeCache(kid: string, expiryMs: number): void {
    if (this.negativeCache.size >= this.maxNegativeCacheEntries) {
      const oldestKey = this.negativeCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.negativeCache.delete(oldestKey);
      }
    }
    this.negativeCache.set(kid, expiryMs);
  }

  async getPublicKeyByKid(kid: string): Promise<KeyObject | null> {
    const trimmedKid = kid?.trim();
    if (!trimmedKid) return null;

    const now = this.nowMs();
    const isCacheFresh = now < this.expiresAtMs;

    // 1. Positive cache hit & still fresh: return valid key immediately
    if (isCacheFresh && this.cachedKeys.has(trimmedKid)) {
      return this.cachedKeys.get(trimmedKid) ?? null;
    }

    // 2. If positive cache is STILL FRESH, check negative cache and unknown-KID rate limit
    if (isCacheFresh) {
      if (this.negativeCache.has(trimmedKid)) {
        const negExpires = this.negativeCache.get(trimmedKid)!;
        if (now < negExpires) {
          return null;
        }
        this.negativeCache.delete(trimmedKid);
      }

      // Failure cooldown active from previous fetch failure while cache is still fresh
      if (now < this.failureCooldownUntilMs) {
        return null;
      }

      // Rate-limit unknown-KID triggered refetches while positive cache is valid
      this.unknownKidRefetchTimestamps = this.unknownKidRefetchTimestamps.filter(
        (ts) => now - ts < this.unknownKidWindowMs
      );
      if (this.unknownKidRefetchTimestamps.length >= this.maxUnknownKidRefetches) {
        this.putNegativeCache(trimmedKid, now + this.negativeTtlMs);
        return null;
      }
    } else {
      // 3. CACHE IS EXPIRED (now >= this.expiresAtMs):
      // Notice: we do NOT reject from Negative Cache here, because Google might have rotated keys
      // and this kid may now be available!
      // If we are currently in failure backoff cooldown:
      if (now < this.failureCooldownUntilMs) {
        throw new MizanApiError(
          "DEPENDENCY_UNAVAILABLE",
          "Firebase public signing certificates are expired and refresh is in failure cooldown.",
          { dependency: "firebase_public_certs", backoff_cooldown: true }
        );
      }
    }

    // 4. In-flight request deduplication across concurrent callers
    if (!this.inFlightFetch) {
      if (isCacheFresh && !this.cachedKeys.has(trimmedKid)) {
        this.unknownKidRefetchTimestamps.push(now);
      }
      this.inFlightFetch = this.fetchAndRotateCertificates(now);
    }

    try {
      await this.inFlightFetch;
    } catch (err) {
      if (!isCacheFresh) {
        // Cache was expired (now >= this.expiresAtMs) and refresh failed:
        // NEVER return stale expired keys! Fail closed with 503 DEPENDENCY_UNAVAILABLE!
        if (err instanceof MizanApiError) throw err;
        throw new MizanApiError(
          "DEPENDENCY_UNAVAILABLE",
          "Firebase public signing certificates are expired and refresh failed.",
          { dependency: "firebase_public_certs" }
        );
      }
      // If positive cache was still fresh and speculative fetch for an unknown kid failed:
      // Existing valid cached keys are preserved (not wiped). For this unknown kid, record negative cache and return null.
      this.putNegativeCache(trimmedKid, this.nowMs() + this.negativeTtlMs);
      return null;
    } finally {
      this.inFlightFetch = null;
    }

    // 5. Post-fetch evaluation: check if key is now in freshly rotated cachedKeys
    if (this.cachedKeys.has(trimmedKid)) {
      this.negativeCache.delete(trimmedKid);
      return this.cachedKeys.get(trimmedKid) ?? null;
    }

    // Unknown after fresh fetch -> record negative cache entry
    this.putNegativeCache(trimmedKid, this.nowMs() + this.negativeTtlMs);
    return null;
  }

  private async fetchAndRotateCertificates(now: number): Promise<Map<string, KeyObject>> {
    try {
      const res = await this.fetchImpl(this.certsUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(this.fetchTimeoutMs),
      });

      if (!res.ok) {
        throw new MizanApiError(
          "DEPENDENCY_UNAVAILABLE",
          `Unable to fetch Firebase public signing certificates: HTTP ${res.status}.`,
          { dependency: "firebase_public_certs", http_status: res.status }
        );
      }

      const cacheControl = res.headers.get("cache-control") ?? "";
      const maxAgeMatch = /max-age=(\d+)/i.exec(cacheControl);
      const maxAgeSeconds = maxAgeMatch ? Math.max(0, Number(maxAgeMatch[1])) : 300;
      const certs = (await res.json()) as Record<string, string>;

      if (typeof certs !== "object" || certs === null || Object.keys(certs).length === 0) {
        throw new MizanApiError(
          "DEPENDENCY_UNAVAILABLE",
          "Invalid or empty Firebase public signing certificates payload.",
          { dependency: "firebase_public_certs" }
        );
      }

      const nextKeys = new Map<string, KeyObject>();
      for (const [certKid, pem] of Object.entries(certs)) {
        nextKeys.set(certKid, createPublicKey(pem));
        this.negativeCache.delete(certKid); // purge negative cache for newly available kid
      }

      this.cachedKeys = nextKeys;
      this.expiresAtMs = this.nowMs() + maxAgeSeconds * 1000;
      this.failureCooldownUntilMs = 0;
      this.currentFailureBackoffMs = this.minFailureCooldownMs;
      return nextKeys;
    } catch (err: unknown) {
      const failureNow = this.nowMs();
      this.failureCooldownUntilMs = failureNow + this.currentFailureBackoffMs;
      this.currentFailureBackoffMs = Math.min(
        this.maxFailureCooldownMs,
        this.currentFailureBackoffMs * 2
      );

      if (err instanceof MizanApiError) throw err;
      throw new MizanApiError(
        "DEPENDENCY_UNAVAILABLE",
        "Failed to fetch Firebase public signing certificates.",
        { dependency: "firebase_public_certs", error: err instanceof Error ? err.message : String(err) }
      );
    }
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

export interface FirebaseAdminRevocationCheckerOptions {
  readonly auth?: Auth | undefined;
  readonly projectId?: string | undefined;
}

/**
 * Creates a server-side TokenRevocationChecker backed by Firebase Admin SDK (SEC-02).
 * Strictly enforces:
 *  - verifyIdToken(rawToken, checkRevoked = true).
 *  - Rejection of revoked tokens (`auth/id-token-revoked` -> returns true).
 *  - Rejection of disabled user accounts (`auth/user-disabled` -> UNAUTHENTICATED USER_DISABLED).
 *  - Subject UID matching (`decoded.uid === firebaseUid`).
 *  - Fail-Closed: 503 DEPENDENCY_UNAVAILABLE if Firebase Auth service is unreachable or errors.
 */
export function createFirebaseAdminTokenRevocationChecker(
  options: FirebaseAdminRevocationCheckerOptions = {}
): TokenRevocationChecker {
  let adminAuth: Auth;
  if (options.auth) {
    adminAuth = options.auth;
  } else {
    const existingApps = getApps();
    const app: App =
      existingApps.length > 0
        ? existingApps[0]!
        : initializeApp(options.projectId ? { projectId: options.projectId } : undefined);
    adminAuth = getAuth(app);
  }

  return {
    async isTokenRevoked(params: {
      readonly firebaseUid: string;
      readonly iatSeconds: number;
      readonly rawToken?: string;
    }): Promise<boolean> {
      if (!params.rawToken) {
        throw new MizanApiError("INTERNAL", "Raw token required for revocation checking.");
      }

      try {
        const decoded = await adminAuth.verifyIdToken(params.rawToken, true);
        if (decoded.uid !== params.firebaseUid) {
          throw new MizanApiError("UNAUTHENTICATED", "Token subject UID mismatch.", {
            reason: "UID_MISMATCH",
          });
        }
        return false;
      } catch (err: unknown) {
        if (err instanceof MizanApiError) throw err;

        const code = (err as { code?: string })?.code;
        if (code === "auth/id-token-revoked") {
          return true;
        }
        if (code === "auth/user-disabled") {
          throw new MizanApiError("UNAUTHENTICATED", "User account is disabled.", {
            reason: "USER_DISABLED",
          });
        }
        if (
          code === "auth/invalid-id-token" ||
          code === "auth/id-token-expired" ||
          code === "auth/argument-error"
        ) {
          throw new MizanApiError("UNAUTHENTICATED", "Invalid or expired Firebase ID token.", {
            reason: "INVALID_TOKEN",
          });
        }

        // Fail-Closed on network / dependency failure:
        throw new MizanApiError(
          "DEPENDENCY_UNAVAILABLE",
          "Firebase Auth service unavailable for revocation check.",
          { dependency: "firebase_auth", error_code: code ?? "unknown" }
        );
      }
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
        rawToken: token,
      });
    }

    return {
      firebaseUid: payload.sub,
      email: typeof payload.email === "string" ? payload.email : "",
      emailVerified: payload.email_verified === true,
      signInProvider,
      revoked,
    };
  }
}

