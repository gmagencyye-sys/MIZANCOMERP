import { createHash } from "node:crypto";
import { MizanApiError } from "./error-catalog.js";

/**
 * MIZAN ERP — Canonical Request Hash Engine (SHA-256, Version 1)
 *
 * Rules per OPENAPI_REST_ZOD_CONTRACT_CATALOG §2:
 * - UTF-8 encoding, Unicode NFC normalization on all strings.
 * - Object keys sorted lexicographically (recursive); array ordering preserved.
 * - Undefined values omitted; BigInt values serialized as canonical decimal integer strings.
 * - Non-finite numbers (NaN, Infinity) and JS floating-point numbers in financial fields
 *   are strictly rejected fail-closed with 422 VALIDATION_FAILED.
 * - Blank or missing stored request_hash on idempotency verification MUST fail closed
 *   with 409 IDEMPOTENCY_CONFLICT (never bypassed).
 */

export const REQUEST_HASH_VERSION = 1 as const;

const FINANCIAL_KEY_PATTERN =
  /(amount|minor|rate|price|cost|tax|total|balance|subtotal|discount|quantity|qty|margin)/i;
const INTEGER_METADATA_KEY_PATTERN = /(_bps|_scale)$/i;

function canonicalizeValue(value: unknown, path: string): string {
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
      throw new MizanApiError("VALIDATION_FAILED", `Non-finite numeric value at '${path}'.`, {
        field_errors: [{ path, code: "NON_FINITE_NUMBER", message: "Non-finite numbers are forbidden." }],
      });
    }
    const leafKey = path.split(".").at(-1) ?? "";
    const isAllowedIntMetadata = Number.isInteger(value) && INTEGER_METADATA_KEY_PATTERN.test(leafKey);
    if (!Number.isInteger(value) || (FINANCIAL_KEY_PATTERN.test(leafKey) && !isAllowedIntMetadata)) {
      throw new MizanApiError(
        "VALIDATION_FAILED",
        `Floating-point or JS Number value is prohibited for financial/canonical field '${path}'. Use decimal string.`,
        {
          field_errors: [
            {
              path,
              code: "FLOAT_PROHIBITED",
              message: "Monetary, FX, tax, and quantity fields must be serialized as canonical strings.",
            },
          ],
        }
      );
    }
    return String(value);
  }
  if (Array.isArray(value)) {
    const serializedItems = value.map((item, idx) => canonicalizeValue(item, `${path}[${idx}]`));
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
      return `${JSON.stringify(normalizedKey)}:${canonicalizeValue(val, childPath)}`;
    });
    return `{${entries.join(",")}}`;
  }
  throw new MizanApiError("VALIDATION_FAILED", `Unsupported value type at '${path}'.`, {
    field_errors: [{ path, code: "UNSUPPORTED_TYPE", message: `Unsupported type: ${typeof value}` }],
  });
}

export function serializeCanonicalJson(input: unknown): string {
  return canonicalizeValue(input, "");
}

export function computeCanonicalRequestHash(params: {
  readonly method: string;
  readonly path: string;
  readonly accountingEntityId: string;
  readonly payload: unknown;
  readonly expectedVersion?: number;
}): { readonly requestHash: string; readonly requestHashVersion: typeof REQUEST_HASH_VERSION } {
  const canonicalPayload = serializeCanonicalJson({
    v: REQUEST_HASH_VERSION,
    method: params.method.toUpperCase(),
    path: params.path,
    accounting_entity_id: params.accountingEntityId,
    expected_version: params.expectedVersion ?? null,
    payload: params.payload,
  });
  const digest = createHash("sha256").update(canonicalPayload, "utf8").digest("hex");
  return {
    requestHash: digest,
    requestHashVersion: REQUEST_HASH_VERSION,
  };
}

/**
 * Verifies an optional client-supplied `X-Request-Hash` header against the
 * authoritative server-computed canonical SHA-256 request hash.
 * Fails closed with 422 VALIDATION_FAILED on format or digest mismatch.
 */
export function verifyOptionalClientRequestHash(
  clientHashHeader: string | undefined,
  serverHash: string
): void {
  if (clientHashHeader === undefined) return;
  const trimmed = clientHashHeader.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(trimmed) || trimmed !== serverHash) {
    throw new MizanApiError(
      "VALIDATION_FAILED",
      "Header 'X-Request-Hash' does not match server-computed canonical request hash (v1).",
      {
        field_errors: [
          {
            path: "header.X-Request-Hash",
            code: "REQUEST_HASH_MISMATCH",
            message: "Client X-Request-Hash must match canonical v1 SHA-256 digest.",
          },
        ],
        request_hash_version: REQUEST_HASH_VERSION,
      }
    );
  }
}

/**
 * Fail-closed idempotency hash verification.
 * Rejects blank/null stored hashes AND mismatched hashes with 409 IDEMPOTENCY_CONFLICT.
 */
export function assertIdempotencyHashMatches(params: {
  readonly storedHash: string | null | undefined;
  readonly incomingHash: string;
  readonly requestHashVersion?: number;
}): void {
  const stored = params.storedHash?.trim() ?? "";
  if (stored.length !== 64 || stored !== params.incomingHash) {
    throw new MizanApiError(
      "IDEMPOTENCY_CONFLICT",
      "Idempotency-Key was previously used with a different or missing canonical request hash.",
      {
        conflict: "KEY_REUSE",
        request_hash_version: params.requestHashVersion ?? REQUEST_HASH_VERSION,
      }
    );
  }
}
