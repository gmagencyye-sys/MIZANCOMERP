import { z } from "zod";
import { DocumentAttributionSchema } from "./attribution.js";

/**
 * MIZAN ERP — Canonical Command & Response Envelopes (OPENAPI_REST_ZOD_CONTRACT_CATALOG §§2-3)
 *
 * Aligns with:
 * - CON-02 (Web React PWA is strictly CLOUD_LINKED_ONLINE_CENTRAL)
 * - Owner Decision 2 (TD-06, 2026-12-13): Offline operations may be saved ONLY as local drafts
 *   (CLOUD_LINKED_LOCAL_DRAFT), NEVER treated as posted entries or approved balances, and NEVER
 *   auto-posted prior to server sync policy, RBAC, and idempotency verification.
 */

export const ExecutionModeSchema = z.enum([
  "STANDALONE_LOCAL",
  "CLOUD_LINKED_LOCAL_DRAFT",
  "CLOUD_LINKED_ONLINE_CENTRAL",
]);

export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const OperationStateSchema = z.enum([
  "CLOUD_POSTED",
  "SERVER_ACCEPTED",
  "LOCAL_DRAFT_STORED",
]);

export type OperationState = z.infer<typeof OperationStateSchema>;

export const ResponseMetaSchema = z.strictObject({
  correlation_id: z.string().min(4).max(128),
  trace_id: z.string().min(4).max(128),
  request_id: z.string().min(4).max(128),
});

/**
 * Builds a strict Zod Command Envelope schema wrapping a specific domain payload schema.
 * Enforces:
 * - additionalProperties: false (`z.strictObject`)
 * - CLOUD_LINKED_ONLINE_CENTRAL forbids `local_operation_id` and `base_server_version`
 * - `resource_id` requires `expected_version`
 * - Payload MUST NOT duplicate `Idempotency-Key` / `idempotency_key` (header is single source of truth)
 */
export function createCommandEnvelopeSchema<TPayload extends z.ZodType>(payloadSchema: TPayload) {
  return z
    .strictObject({
      command_id: z.string().uuid(),
      execution_mode: ExecutionModeSchema,
      local_operation_id: z.string().uuid().optional(),
      resource_id: z.string().uuid().optional(),
      expected_version: z.number().int().min(1).optional(),
      base_server_version: z.number().int().min(1).optional(),
      schema_version: z.number().int().min(1),
      payload: payloadSchema,
    })
    .superRefine((env, ctx) => {
      if (env.execution_mode === "CLOUD_LINKED_ONLINE_CENTRAL") {
        if (env.local_operation_id !== undefined) {
          ctx.addIssue({
            code: "custom",
            path: ["local_operation_id"],
            message: "CLOUD_LINKED_ONLINE_CENTRAL forbids local_operation_id.",
          });
        }
        if (env.base_server_version !== undefined) {
          ctx.addIssue({
            code: "custom",
            path: ["base_server_version"],
            message: "CLOUD_LINKED_ONLINE_CENTRAL forbids base_server_version.",
          });
        }
      }
      if (env.resource_id !== undefined && env.expected_version === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["expected_version"],
          message: "expected_version is mandatory whenever resource_id is provided.",
        });
      }
      const payloadVal = (env as Record<string, unknown>)["payload"];
      if (payloadVal && typeof payloadVal === "object" && !Array.isArray(payloadVal)) {
        const rec = payloadVal as Record<string, unknown>;
        if ("idempotency_key" in rec || "Idempotency-Key" in rec || "idempotencyKey" in rec) {
          ctx.addIssue({
            code: "custom",
            path: ["payload", "idempotency_key"],
            message: "Idempotency-Key header is the sole source of truth; duplicating it inside payload is forbidden.",
          });
        }
      }
    });
}

export function createSuccessResponseEnvelopeSchema<TData extends z.ZodType>(dataSchema: TData) {
  return z.strictObject({
    ok: z.literal(true),
    command_id: z.string().uuid(),
    resource_id: z.string().uuid(),
    result_version: z.number().int().min(1),
    operation_state: OperationStateSchema,
    attribution: DocumentAttributionSchema,
    data: dataSchema,
    effects: z.array(
      z.strictObject({
        type: z.string().min(1),
        resource_id: z.string().min(1),
      })
    ),
    meta: ResponseMetaSchema,
  });
}

export const ErrorResponseEnvelopeSchema = z.strictObject({
  ok: z.literal(false),
  command_id: z.string().uuid().optional(),
  resource_id: z.string().uuid().optional(),
  current_version: z.number().int().min(1).optional(),
  error: z.strictObject({
    code: z.string().min(1),
    http_status: z.number().int().min(400).max(599),
    retryable: z.boolean(),
    editable_resubmit: z.boolean(),
    message: z.string().min(1),
    details: z.record(z.string(), z.unknown()),
  }),
  meta: ResponseMetaSchema,
});
