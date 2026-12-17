import { z } from "zod";
import { MizanApiError } from "./error-catalog.js";

/**
 * MIZAN ERP — Mandatory Document & Operation Attribution Metadata
 *
 * Implements Owner Decision 3 (OD-2026-12-13-03, ratified 2026-12-13):
 * Every invoice, financial document, or operational record created/modified MUST carry:
 * 1. Company / Accounting Entity identity, Legal Entity & Branch/Site (when applicable)
 * 2. Actor User data (unique ID, username/display name, role)
 * 3. Creation & last-modification timestamps stored strictly in UTC (ISO-8601 Z),
 *    displayable in the user/entity configured IANA timezone
 * 4. Accountability trail: creator, last modifier, and approver (with UTC timestamp for each)
 * 5. Unique document number scoped to entity & branch per approved sequence system
 *
 * ANTI-SPOOFING RULE (BINDING):
 * User identity, role, timestamps, and document number MUST be extracted exclusively from
 * trusted server sources. Any client attempt to inject or override these fields in the
 * request body MUST fail closed with 422 VALIDATION_FAILED.
 */

const ISO_UTC_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

export const IsoUtcTimestampSchema = z
  .string()
  .regex(ISO_UTC_REGEX, "Timestamp must be strict ISO-8601 UTC ending with 'Z'.");

export const ActorSnapshotSchema = z.strictObject({
  user_id: z.string().uuid(),
  username: z.string().min(1).max(128),
  display_name: z.string().min(1).max(200),
  role_code: z.enum(["owner", "admin", "accountant", "operator", "viewer"]),
});

export type ActorSnapshot = z.infer<typeof ActorSnapshotSchema>;

export const EntityIdentitySnapshotSchema = z.strictObject({
  accounting_entity_id: z.string().uuid(),
  accounting_entity_name: z.string().min(1).max(255),
  legal_entity_id: z.string().uuid().nullable(),
  legal_entity_name: z.string().min(1).max(255).nullable(),
  legal_registration_no: z.string().max(120).nullable(),
  tax_registration_no: z.string().max(120).nullable(),
  site_id: z.string().uuid().nullable(),
  site_code: z.string().min(1).max(64).nullable(),
  site_name: z.string().min(1).max(200).nullable(),
  entity_timezone: z.string().min(1).max(64),
});

export type EntityIdentitySnapshot = z.infer<typeof EntityIdentitySnapshotSchema>;

export const DocumentAttributionSchema = z.strictObject({
  document_number: z.string().min(3).max(80),
  entity: EntityIdentitySnapshotSchema,
  created_by: ActorSnapshotSchema,
  created_at_utc: IsoUtcTimestampSchema,
  updated_by: ActorSnapshotSchema,
  updated_at_utc: IsoUtcTimestampSchema,
  approved_by: ActorSnapshotSchema.nullable(),
  approved_at_utc: IsoUtcTimestampSchema.nullable(),
});

export type DocumentAttribution = z.infer<typeof DocumentAttributionSchema>;

/**
 * Keys that clients/UIs are STRICTLY FORBIDDEN from supplying in request payloads.
 * Even if an endpoint uses a dynamic map, recursive inspection rejects any attempt
 * to spoof actor identity, role, timestamps, or document numbers.
 */
export const FORBIDDEN_CLIENT_ATTRIBUTION_KEYS = new Set<string>([
  "actor_user_id",
  "actor_username",
  "actor_display_name",
  "actor_role_code",
  "created_by",
  "created_by_user_id",
  "created_by_name",
  "created_at",
  "created_at_utc",
  "updated_by",
  "updated_by_user_id",
  "updated_by_name",
  "updated_at",
  "updated_at_utc",
  "approved_by",
  "approved_by_user_id",
  "approved_by_name",
  "approved_at",
  "approved_at_utc",
  "document_number",
  "attribution",
  "server_timestamp",
]);

/**
 * Recursively scans untrusted client JSON to reject any attempt to fabricate or spoof
 * server-owned attribution fields (Owner Decision 3).
 */
export function assertNoSpoofedAttributionFields(input: unknown, basePath = ""): void {
  if (input === null || typeof input !== "object") return;
  if (Array.isArray(input)) {
    input.forEach((item, idx) => assertNoSpoofedAttributionFields(item, `${basePath}[${idx}]`));
    return;
  }
  const obj = input as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    const normalized = key.toLowerCase();
    const fieldPath = basePath ? `${basePath}.${key}` : key;
    if (FORBIDDEN_CLIENT_ATTRIBUTION_KEYS.has(normalized)) {
      throw new MizanApiError(
        "VALIDATION_FAILED",
        `Client is forbidden from supplying server-owned attribution field '${fieldPath}'.`,
        {
          field_errors: [
            {
              path: fieldPath,
              code: "SERVER_OWNED_ATTRIBUTION_FORBIDDEN",
              message:
                "User identity, execution timestamps, approval metadata, and document numbers are strictly server-derived.",
            },
          ],
        }
      );
    }
    assertNoSpoofedAttributionFields(obj[key], fieldPath);
  }
}

export interface ServerClock {
  nowUtcIso(): string;
}

export const SystemUtcClock: ServerClock = {
  nowUtcIso(): string {
    return new Date().toISOString();
  },
};

/**
 * Builds server-authoritative DocumentAttribution strictly from verified server context
 * and trusted server UTC clock.
 */
export function buildServerDocumentAttribution(params: {
  readonly documentNumber: string;
  readonly entity: EntityIdentitySnapshot;
  readonly actor: ActorSnapshot;
  readonly nowUtcIso: string;
  readonly existing?: DocumentAttribution;
  readonly markApproved?: boolean;
}): DocumentAttribution {
  const createdBy = params.existing?.created_by ?? params.actor;
  const createdAtUtc = params.existing?.created_at_utc ?? params.nowUtcIso;
  const approvedBy = params.markApproved
    ? params.actor
    : (params.existing?.approved_by ?? null);
  const approvedAtUtc = params.markApproved
    ? params.nowUtcIso
    : (params.existing?.approved_at_utc ?? null);

  return DocumentAttributionSchema.parse({
    document_number: params.documentNumber,
    entity: params.entity,
    created_by: createdBy,
    created_at_utc: createdAtUtc,
    updated_by: params.actor,
    updated_at_utc: params.nowUtcIso,
    approved_by: approvedBy,
    approved_at_utc: approvedAtUtc,
  });
}

/**
 * Formats a stored UTC ISO timestamp for display in a user/entity configured IANA timezone
 * without ever mutating the underlying UTC storage value.
 */
export function formatUtcForDisplayTimezone(
  utcIso: string,
  timeZone: string,
  locale = "en-GB"
): string {
  IsoUtcTimestampSchema.parse(utcIso);
  const date = new Date(utcIso);
  if (Number.isNaN(date.getTime())) {
    throw new MizanApiError("VALIDATION_FAILED", `Invalid UTC timestamp '${utcIso}'.`);
  }
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
      timeZoneName: "shortOffset",
    }).format(date);
  } catch {
    throw new MizanApiError("VALIDATION_FAILED", `Unsupported IANA timezone '${timeZone}'.`, {
      field_errors: [{ path: "timezone", code: "INVALID_TIMEZONE", message: `Invalid timezone '${timeZone}'` }],
    });
  }
}
