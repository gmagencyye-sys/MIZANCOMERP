import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Hono } from "hono";
import { Pool } from "pg";
import { parseMizanRuntimeConfig, type MizanRuntimeConfig } from "../config/runtime-config.js";
import { buildErrorResponseEnvelope, MizanApiError } from "../contracts/error-catalog.js";
import {
  createNodePgRunner,
  createPgMembershipStore,
  createPgPersistencePort,
} from "../db/pg-repository.js";
import {
  createFirebaseAdminTokenRevocationChecker,
  FirebaseIdTokenVerifier,
  type TokenRevocationChecker,
} from "../security/firebase-jwt-verifier.js";
import { createLocalFilesystemPrivateMediaStorage } from "../security/media-validator.js";
import { createServerAiGateway } from "../security/server-ai-gateway.js";
import type { TokenVerifier } from "../security/trusted-context.js";
import { createMizanBackendApp } from "./app.js";

/**
 * MIZAN ERP — Fail-Closed Node.js HTTP Server & Production Runtime Wiring (ADR-023 / Phase C / Wave 1A-1)
 *
 * Architecture Note (CONF-05):
 * - Runs natively on Node.js 20/22 using `node:http` directly bridged to Hono's
 *   standard Web Fetch API (`app.fetch(Request)`), with ZERO Cloudflare Workers runtime coupling.
 * - Strictly enforces streaming request body byte limits (`413 Payload Too Large` on overflow).
 * - Explicitly injects PostgreSQL (`pg.Pool` + `PgPersistencePort` + `PgMembershipStore`),
 *   server-side RS256 `FirebaseIdTokenVerifier` with fail-closed token revocation checking (SEC-02),
 *   filesystem `PrivateMediaStoragePort`, and fail-closed `ServerAiGateway` (zero In-Memory fallback in production).
 * - Rejects `FIREBASE_AUTH_EMULATOR_HOST` in production and staging environments fail-closed.
 * - NEVER auto-runs database migrations on startup (separation of migrator vs runtime role).
 */

class BodyTooLargeError extends Error {
  constructor(readonly limitBytes: number) {
    super(`Request body exceeded maximum allowed size of ${limitBytes} bytes.`);
  }
}

async function readBoundedBody(req: IncomingMessage, maxBodyBytes: number): Promise<Buffer | undefined> {
  const method = (req.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return undefined;
  }

  const contentLengthHeader = req.headers["content-length"];
  if (typeof contentLengthHeader === "string" && contentLengthHeader.trim().length > 0) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
      req.resume();
      throw new BodyTooLargeError(maxBodyBytes);
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const rawChunk of req) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    totalBytes += chunk.length;
    if (totalBytes > maxBodyBytes) {
      req.resume();
      throw new BodyTooLargeError(maxBodyBytes);
    }
    chunks.push(chunk);
  }

  return totalBytes === 0 ? undefined : Buffer.concat(chunks, totalBytes);
}

function toWebHeaders(rawHeaders: IncomingMessage["headers"]): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v);
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

function writeJsonEnvelope(
  res: ServerResponse,
  statusCode: number,
  error: MizanApiError,
  req: IncomingMessage
): void {
  const reqIdHeader = req.headers["x-request-id"];
  const corrIdHeader = req.headers["x-correlation-id"];
  const meta = {
    correlation_id: typeof corrIdHeader === "string" && corrIdHeader.trim() ? corrIdHeader.trim() : `corr_${randomUUID()}`,
    trace_id: `trace_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
    request_id: typeof reqIdHeader === "string" && reqIdHeader.trim() ? reqIdHeader.trim() : `req_${randomUUID()}`,
  };
  const body = JSON.stringify(buildErrorResponseEnvelope({ error, meta }));
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
}

export function createMizanNodeHttpServer(options: {
  readonly app: Hono;
  readonly maxBodyBytes: number;
}): Server {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const host = req.headers.host ?? "127.0.0.1";
      const url = new URL(req.url ?? "/", `http://${host}`);
      const headers = toWebHeaders(req.headers);
      const method = (req.method ?? "GET").toUpperCase();
      const bodyBuffer = await readBoundedBody(req, options.maxBodyBytes);

      const requestInit: RequestInit = {
        method,
        headers,
      };
      if (bodyBuffer !== undefined) {
        requestInit.body = new Uint8Array(bodyBuffer);
      }

      const webRequest = new Request(url.toString(), requestInit);
      const webResponse = await options.app.fetch(webRequest);

      res.statusCode = webResponse.status;
      webResponse.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      if (method === "HEAD" || webResponse.status === 204) {
        res.end();
        return;
      }

      const responseBytes = Buffer.from(await webResponse.arrayBuffer());
      res.end(responseBytes);
    } catch (err: unknown) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof BodyTooLargeError) {
        const apiErr = new MizanApiError("VALIDATION_FAILED", err.message, {
          max_body_bytes: err.limitBytes,
        });
        writeJsonEnvelope(res, 413, apiErr, req);
        return;
      }
      const internalErr = new MizanApiError("INTERNAL", "An unexpected HTTP transport error occurred.");
      writeJsonEnvelope(res, 500, internalErr, req);
    }
  });
}

export interface MizanNodeServerRuntime {
  readonly config: MizanRuntimeConfig;
  readonly app: Hono;
  readonly server: Server;
  readonly pool: Pool;
  start(): Promise<{ readonly host: string; readonly port: number }>;
  stop(): Promise<void>;
}

export interface ProductionMizanRuntimeOverrides {
  readonly tokenVerifier?: TokenVerifier;
  readonly revocationChecker?: TokenRevocationChecker;
  readonly adminAuth?: any;
}

/**
 * Constructs the full fail-closed production Node.js runtime for `backend-core`:
 *  - PostgreSQL Pool -> `PgPersistencePort` + `PgMembershipStore`
 *  - RS256 `FirebaseIdTokenVerifier` with server-side revocation check (SEC-02)
 *  - Rejection of `FIREBASE_AUTH_EMULATOR_HOST` in production and staging
 *  - Path-traversal-proof filesystem `PrivateMediaStoragePort`
 *  - Fail-closed `ServerAiGateway` (`enabled: false` per CON-06 / CON-07)
 *  - Zero In-Memory fallbacks (`strictProductionMode: true`)
 *  - Zero automatic DB migrations
 */
export function createProductionMizanRuntime(
  env: Readonly<Record<string, string | undefined>>,
  overrides?: ProductionMizanRuntimeOverrides
): MizanNodeServerRuntime {
  const config = parseMizanRuntimeConfig(env);

  const isStrictEnv = config.appEnv === "production" || config.appEnv === "staging";
  if (isStrictEnv) {
    if (env["FIREBASE_AUTH_EMULATOR_HOST"]) {
      throw new Error(
        "FIREBASE_AUTH_EMULATOR_HOST is strictly forbidden in production and staging environments."
      );
    }
    if (overrides?.tokenVerifier) {
      throw new Error(
        "overrides.tokenVerifier is strictly forbidden in production and staging environments (fail-closed security)."
      );
    }
    if (overrides?.revocationChecker) {
      throw new Error(
        "overrides.revocationChecker is strictly forbidden in production and staging environments (fail-closed security)."
      );
    }
  }

  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: config.pgPoolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  const runner = createNodePgRunner(pool);
  const persistence = createPgPersistencePort(runner);
  const membershipStore = createPgMembershipStore(runner);

  let revocationChecker: TokenRevocationChecker | undefined;
  if (isStrictEnv) {
    revocationChecker = createFirebaseAdminTokenRevocationChecker({
      projectId: config.firebaseProjectId,
      auth: overrides?.adminAuth,
    });
  } else {
    revocationChecker = overrides?.revocationChecker;
  }

  const tokenVerifier =
    (isStrictEnv ? undefined : overrides?.tokenVerifier) ??
    new FirebaseIdTokenVerifier({
      projectId: config.firebaseProjectId,
      revocationChecker,
    });
  const mediaStorage = createLocalFilesystemPrivateMediaStorage(config.privateMediaStorageDir);
  const aiGateway = createServerAiGateway({ enabled: false });

  const app = createMizanBackendApp({
    tokenVerifier,
    membershipStore,
    persistence,
    mediaStorage,
    aiGateway,
    allowedOrigins: config.allowedCorsOrigins,
    strictProductionMode: true,
  });

  const server = createMizanNodeHttpServer({
    app,
    maxBodyBytes: config.maxRequestBodyBytes,
  });

  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 65_000;

  let started = false;
  let stopped = false;

  return {
    config,
    app,
    server,
    pool,
    async start() {
      if (started) {
        const addr = server.address() as AddressInfo;
        return { host: addr.address, port: addr.port };
      }
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          server.off("listening", onListening);
          reject(err);
        };
        const onListening = () => {
          server.off("error", onError);
          started = true;
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(config.port, config.host);
      });
      const addr = server.address() as AddressInfo;
      return { host: addr.address, port: addr.port };
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      if (started) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            server.closeAllConnections?.();
            resolve();
          }, config.shutdownTimeoutMs);
          timer.unref();
          server.close(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      await pool.end();
    },
  };
}
