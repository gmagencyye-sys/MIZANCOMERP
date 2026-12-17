/**
 * MIZAN ERP — Strict Online-Only Policy, Unified Canonical SHA-256 Request Hashing (v1),
 * and Entity-Scoped Volatile Memory Cache (ADR-023)
 *
 * Security invariants:
 *  - ZERO local financial ledger, ZERO IndexedDB financial tables, ZERO offline outbox.
 *  - All cached API query snapshots live strictly in volatile in-memory Map keyed by
 *    accounting_entity_id and are wiped immediately on entity switch or sign-out.
 *  - Mutating requests fail closed if browser/runtime is offline.
 *  - Canonical Request Hash v1 matches Backend (`backend-core/src/contracts/canonical-hash.ts`)
 *    and Android (`MizanCanonicalRequestHashV1`) bit-for-bit across Golden Vectors V01..V06.
 *  - ZERO hardcoded currency, scale, country, or tax defaults (CON-13).
 */

export const REQUEST_HASH_VERSION = 1 as const;

const FINANCIAL_KEY_PATTERN =
  /(amount|minor|rate|price|cost|tax|total|balance|subtotal|discount|quantity|qty|margin)/i;
const INTEGER_METADATA_KEY_PATTERN = /(_bps|_scale)$/i;

export class OnlineOnlyBlockedError extends Error {
  readonly code = "ONLINE_ONLY_OFFLINE_BLOCKED";
  constructor(
    message = "MIZAN Web ERP is strictly Online-Only. Reconnect to post financial operations."
  ) {
    super(message);
    this.name = "OnlineOnlyBlockedError";
  }
}

export class CanonicalHashValidationError extends Error {
  readonly code: string;
  readonly fieldPath: string;
  constructor(code: string, fieldPath: string, message: string) {
    super(message);
    this.name = "CanonicalHashValidationError";
    this.code = code;
    this.fieldPath = fieldPath;
  }
}

export function assertOnlineForFinancialOperation(isOnline: boolean): void {
  if (!isOnline) {
    throw new OnlineOnlyBlockedError();
  }
}

function canonicalizeValueV1(value: unknown, path: string): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "bigint") {
    return JSON.stringify(value.toString());
  }
  if (typeof value === "string") {
    return JSON.stringify(value.normalize("NFC"));
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new CanonicalHashValidationError(
        "NON_FINITE_NUMBER",
        path,
        `Non-finite numeric value at '${path}'.`
      );
    }
    const leafKey = path.split(".").at(-1) ?? "";
    const isAllowedIntMetadata =
      Number.isInteger(value) && INTEGER_METADATA_KEY_PATTERN.test(leafKey);
    if (!Number.isInteger(value) || (FINANCIAL_KEY_PATTERN.test(leafKey) && !isAllowedIntMetadata)) {
      throw new CanonicalHashValidationError(
        "FLOAT_PROHIBITED",
        path,
        `Floating-point or JS Number value is prohibited for financial/canonical field '${path}'. Use decimal string.`
      );
    }
    return String(value);
  }
  if (Array.isArray(value)) {
    const serializedItems = value.map((item, idx) => canonicalizeValueV1(item, `${path}[${idx}]`));
    return `[${serializedItems.join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const normalizedEntries: [string, unknown][] = [];
    for (const key of Object.keys(record)) {
      if (record[key] === undefined) continue;
      normalizedEntries.push([key.normalize("NFC"), record[key]]);
    }
    normalizedEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const entries = normalizedEntries.map(([normalizedKey, val]) => {
      const childPath = path ? `${path}.${normalizedKey}` : normalizedKey;
      return `${JSON.stringify(normalizedKey)}:${canonicalizeValueV1(val, childPath)}`;
    });
    return `{${entries.join(",")}}`;
  }
  throw new CanonicalHashValidationError(
    "UNSUPPORTED_TYPE",
    path,
    `Unsupported value type '${typeof value}' at '${path}'.`
  );
}

export function canonicalizeJson(value: unknown): string {
  return canonicalizeValueV1(value, "");
}

async function sha256HexUtf8(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(bytes).digest("hex");
}

export async function computeCanonicalRequestHashV1(params: {
  readonly method: string;
  readonly path: string;
  readonly accountingEntityId: string;
  readonly payload: unknown;
  readonly expectedVersion?: number | null;
}): Promise<string> {
  const canonicalEnvelope = canonicalizeValueV1(
    {
      v: REQUEST_HASH_VERSION,
      method: params.method.toUpperCase(),
      path: params.path,
      accounting_entity_id: params.accountingEntityId,
      expected_version: params.expectedVersion ?? null,
      payload: params.payload,
    },
    ""
  );
  return sha256HexUtf8(canonicalEnvelope);
}

export async function computeCanonicalRequestHash(payload: unknown): Promise<string> {
  const normalized = canonicalizeJson(payload);
  return sha256HexUtf8(normalized);
}

export function generateIdempotencyKey(): string {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `mizan-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export interface ActiveTenantContext {
  readonly workspaceId: string;
  readonly accountingEntityId: string;
  readonly accountingEntityName: string | null;
  readonly fiscalPeriodId: string;
  readonly branchSiteId: string;
  readonly countryCode: string | null;
  readonly currencyCode: string | null;
  readonly currencyScale: number | null;
  readonly actorRoleCode: string | null;
  readonly actorPermissions: readonly string[];
}

export function createEmptyTenantContext(): ActiveTenantContext {
  return {
    workspaceId: "",
    accountingEntityId: "",
    accountingEntityName: null,
    fiscalPeriodId: "",
    branchSiteId: "",
    countryCode: null,
    currencyCode: null,
    currencyScale: null,
    actorRoleCode: null,
    actorPermissions: [],
  };
}

export class EntityScopedVolatileCache {
  private activeEntityId: string | null = null;
  private readonly store = new Map<string, unknown>();

  setActiveEntity(entityId: string | null): boolean {
    if (this.activeEntityId !== entityId) {
      this.store.clear();
      this.activeEntityId = entityId;
      return true;
    }
    return false;
  }

  getActiveEntity(): string | null {
    return this.activeEntityId;
  }

  set<T>(entityId: string, cacheKey: string, value: T): void {
    if (this.activeEntityId !== entityId) {
      this.store.clear();
      this.activeEntityId = entityId;
    }
    this.store.set(`${entityId}::${cacheKey}`, value);
  }

  get<T>(entityId: string, cacheKey: string): T | undefined {
    if (this.activeEntityId !== entityId) {
      return undefined;
    }
    return this.store.get(`${entityId}::${cacheKey}`) as T | undefined;
  }

  wipeAll(): void {
    this.store.clear();
    this.activeEntityId = null;
  }

  size(): number {
    return this.store.size;
  }
}
