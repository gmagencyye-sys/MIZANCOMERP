import { z } from "zod";

/**
 * MIZAN ERP — Fail-Closed Node.js Backend Runtime Configuration (ADR-023 / Phase C)
 *
 * Security & Governance Guarantees:
 * - Fails closed immediately on startup if required production dependencies
 *   (`DATABASE_URL`, `FIREBASE_PROJECT_ID`, `ALLOWED_CORS_ORIGINS`, `PRIVATE_MEDIA_STORAGE_DIR`)
 *   are missing or malformed.
 * - Strictly prohibits wildcard `*` CORS origins in all environments.
 * - Requires HTTPS CORS origins in `production` and `staging`.
 * - Enforces bounded request body limits and graceful shutdown timeouts.
 * - Never auto-enables cloud Gemini AI without explicit Owner approval (`CON-06 / CON-07`).
 */

export type MizanAppEnv = "production" | "staging" | "development" | "test";

export interface MizanRuntimeConfig {
  readonly appEnv: MizanAppEnv;
  readonly host: string;
  readonly port: number;
  readonly databaseUrl: string;
  readonly firebaseProjectId: string;
  readonly allowedCorsOrigins: readonly string[];
  readonly privateMediaStorageDir: string;
  readonly maxRequestBodyBytes: number;
  readonly shutdownTimeoutMs: number;
  readonly pgPoolMax: number;
  readonly serverAiEnabled: false;
}

const DEFAULT_MAX_REQUEST_BODY_BYTES = 7 * 1024 * 1024; // 7 MiB (accommodates 5 MiB base64 media + envelope)
const MIN_REQUEST_BODY_BYTES = 1024;
const MAX_ALLOWED_REQUEST_BODY_BYTES = 10 * 1024 * 1024; // 10 MiB hard ceiling

const RawEnvSchema = z.object({
  MIZAN_APP_ENV: z.enum(["production", "staging", "development", "test"]).default("production"),
  HOST: z.string().trim().min(1).default("127.0.0.1"),
  PORT: z.string().trim().optional(),
  DATABASE_URL: z.string().trim().min(1, "DATABASE_URL is required (PostgreSQL is the sole cloud financial truth)."),
  FIREBASE_PROJECT_ID: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{4,62}$/, "FIREBASE_PROJECT_ID must be a valid Firebase project identifier."),
  ALLOWED_CORS_ORIGINS: z.string().optional().default(""),
  PRIVATE_MEDIA_STORAGE_DIR: z
    .string()
    .trim()
    .min(1, "PRIVATE_MEDIA_STORAGE_DIR is required (In-Memory media fallback is prohibited in production)."),
  MAX_REQUEST_BODY_BYTES: z.string().trim().optional(),
  SHUTDOWN_TIMEOUT_MS: z.string().trim().optional(),
  PG_POOL_MAX: z.string().trim().optional(),
});

function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string
): number {
  if (raw === undefined || raw === "") {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid integer value for ${name}: must contain digits only.`);
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${name}: must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function validateDatabaseUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid DATABASE_URL: must be a valid postgresql:// or postgres:// URI.");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("Invalid DATABASE_URL protocol: only postgres:// and postgresql:// are supported (ADR-023).");
  }
  if (!parsed.hostname) {
    throw new Error("Invalid DATABASE_URL: hostname is required.");
  }
  return rawUrl;
}

function parseAndValidateCorsOrigins(raw: string, appEnv: MizanAppEnv): readonly string[] {
  const parts = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const isStrictEnv = appEnv === "production" || appEnv === "staging";
  if (isStrictEnv && parts.length === 0) {
    throw new Error(
      `ALLOWED_CORS_ORIGINS is required in '${appEnv}' mode (explicit HTTPS origin allowlist; wildcard '*' is forbidden).`
    );
  }

  const normalized: string[] = [];
  for (const item of parts) {
    if (item === "*" || item.includes("*")) {
      throw new Error("ALLOWED_CORS_ORIGINS MUST NOT contain wildcard '*'.");
    }
    let parsed: URL;
    try {
      parsed = new URL(item);
    } catch {
      throw new Error(`Invalid origin in ALLOWED_CORS_ORIGINS: '${item}'.`);
    }
    if (parsed.origin !== item) {
      throw new Error(
        `Invalid origin in ALLOWED_CORS_ORIGINS: '${item}' must not include trailing slashes, paths, or queries.`
      );
    }
    if (isStrictEnv && parsed.protocol !== "https:") {
      throw new Error(`Origin '${item}' must use https:// in '${appEnv}' mode.`);
    }
    if (!isStrictEnv && parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error(`Origin '${item}' must use http:// or https://.`);
    }
    if (!normalized.includes(parsed.origin)) {
      normalized.push(parsed.origin);
    }
  }
  return normalized;
}

export function parseMizanRuntimeConfig(
  env: Readonly<Record<string, string | undefined>>
): MizanRuntimeConfig {
  const parsed = RawEnvSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`).join("; ");
    throw new Error(`MIZAN_CONFIG_ERROR (Fail-Closed Startup): ${details}`);
  }

  const data = parsed.data;
  const isStrictEnv = data.MIZAN_APP_ENV === "production" || data.MIZAN_APP_ENV === "staging";
  const minPort = isStrictEnv ? 1 : 0;
  const port = parseBoundedInt(data.PORT, 3000, minPort, 65535, "PORT");
  const maxRequestBodyBytes = parseBoundedInt(
    data.MAX_REQUEST_BODY_BYTES,
    DEFAULT_MAX_REQUEST_BODY_BYTES,
    MIN_REQUEST_BODY_BYTES,
    MAX_ALLOWED_REQUEST_BODY_BYTES,
    "MAX_REQUEST_BODY_BYTES"
  );
  const shutdownTimeoutMs = parseBoundedInt(data.SHUTDOWN_TIMEOUT_MS, 10_000, 500, 60_000, "SHUTDOWN_TIMEOUT_MS");
  const pgPoolMax = parseBoundedInt(data.PG_POOL_MAX, 10, 1, 100, "PG_POOL_MAX");

  const databaseUrl = validateDatabaseUrl(data.DATABASE_URL);
  const allowedCorsOrigins = parseAndValidateCorsOrigins(data.ALLOWED_CORS_ORIGINS, data.MIZAN_APP_ENV);

  if (data.PRIVATE_MEDIA_STORAGE_DIR.includes("\0")) {
    throw new Error("MIZAN_CONFIG_ERROR: PRIVATE_MEDIA_STORAGE_DIR contains invalid null bytes.");
  }

  return {
    appEnv: data.MIZAN_APP_ENV,
    host: data.HOST,
    port,
    databaseUrl,
    firebaseProjectId: data.FIREBASE_PROJECT_ID,
    allowedCorsOrigins,
    privateMediaStorageDir: data.PRIVATE_MEDIA_STORAGE_DIR,
    maxRequestBodyBytes,
    shutdownTimeoutMs,
    pgPoolMax,
    // CON-06 / CON-07: Cloud Gemini remains fail-closed until Owner authorizes provisioning
    serverAiEnabled: false,
  };
}
