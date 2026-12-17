import type { Context, Hono } from "hono";
import type { z } from "zod";
import { assertNoSpoofedAttributionFields, type ServerClock } from "../contracts/attribution.js";
import {
  AnnualCloseFiscalPeriodPayloadSchema,
  CapitalizeFixedAssetPayloadSchema,
  CloseFiscalPeriodPayloadSchema,
  CreateBankAccountPayloadSchema,
  CreateBankReconciliationAdjustmentPayloadSchema,
  CreateBankReconciliationSessionPayloadSchema,
  CreateCashAccountPayloadSchema,
  CreateDepreciationRunPayloadSchema,
  CreateExpenseClaimPayloadSchema,
  CreateFixedAssetCategoryPayloadSchema,
  CreateFixedAssetPayloadSchema,
  CreateFxRevaluationBatchPayloadSchema,
  CreateTreasuryTransferPayloadSchema,
  DisposeFixedAssetPayloadSchema,
  FinancialReportExportCsvPayloadSchema,
  ImportBankStatementPayloadSchema,
  LockFiscalPeriodPayloadSchema,
  MatchBankStatementLinePayloadSchema,
  PostTreasuryTransferPayloadSchema,
  ProposeExchangeRatePayloadSchema,
  ReimburseExpenseClaimPayloadSchema,
  ReopenFiscalPeriodPayloadSchema,
  RequestReopenFiscalPeriodPayloadSchema,
  ReverseDepreciationRunPayloadSchema,
  ReverseExpenseClaimPayloadSchema,
  ReverseFxRevaluationBatchPayloadSchema,
  ReverseTreasuryTransferPayloadSchema,
  ReviewExchangeRateProposalPayloadSchema,
  TransitionBankReconciliationPayloadSchema,
  TransitionDepreciationRunPayloadSchema,
  TransitionExpenseClaimPayloadSchema,
  TransitionFixedAssetStatusPayloadSchema,
  TransitionFxRevaluationBatchPayloadSchema,
  UnmatchBankStatementPayloadSchema,
} from "../contracts/batch3-schemas.js";
import {
  computeCanonicalRequestHash,
  verifyOptionalClientRequestHash,
} from "../contracts/canonical-hash.js";
import { createCommandEnvelopeSchema } from "../contracts/command-envelope.js";
import { MizanApiError, type ResponseMeta } from "../contracts/error-catalog.js";
import type { MizanBatch3PersistencePort } from "../db/batch3-port.js";
import type { MizanPersistencePort } from "../db/persistence-port.js";
import { assertPermission } from "../security/permissions.js";
import {
  authenticateAndResolveContext,
  type MembershipStore,
  type TokenVerifier,
} from "../security/trusted-context.js";

/**
 * MIZAN ERP — Batch 3 Final V1.0 REST Routes (Hono / ADR-023)
 *
 * Modules:
 * 1. Treasury & Bank Reconciliation (`/cash-accounts`, `/bank-accounts`, `/treasury-transfers`, `/bank-reconciliations`)
 * 2. Operating Expenses (`/expenses`)
 * 3. Fixed Assets & Depreciation (`/fixed-assets`, `/depreciation-runs`, `/reports/fixed-assets-reconciliation`)
 * 4. FX Rates, Maker-Checker Proposals & Revaluation (`/exchange-rates`, `/exchange-rate-proposals`, `/fx-revaluations`)
 * 5. Fiscal Period Close, Annual Close, Lock & Audited Reopen (`/fiscal-periods`)
 * 6. Core Financial Reports & Audited Safe CSV Export (`/reports/...`)
 *
 * Uses ONLY canonical keys from the frozen 187-permission catalog.
 */

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuidParam(value: string, paramName: string): string {
  if (!UUID_REGEX.test(value)) {
    throw new MizanApiError("VALIDATION_FAILED", `Invalid UUID path parameter '${paramName}'.`, {
      field_errors: [{ path: `param.${paramName}`, code: "INVALID_UUID", message: "Must be a valid UUID." }],
    });
  }
  return value;
}

function requireBatch3Port(persistence: MizanPersistencePort): MizanBatch3PersistencePort {
  if (!persistence.batch3) {
    throw new MizanApiError(
      "DEPENDENCY_UNAVAILABLE",
      "Batch 3 PostgreSQL persistence port is not configured on this runtime."
    );
  }
  return persistence.batch3;
}

async function parseCommandRequest<TSchema extends z.ZodTypeAny>(params: {
  readonly c: Context;
  readonly schema: TSchema;
  readonly method: "POST" | "PATCH" | "PUT";
  readonly path: string;
  readonly aeId: string;
  readonly label: string;
  readonly requireIdempotencyKeyHeader: (c: Context) => string;
  readonly forbidLocalDraft?: boolean;
}): Promise<{
  readonly idempotencyKey: string;
  readonly commandId: string;
  readonly executionMode: string;
  readonly expectedVersion?: number;
  readonly payload: z.infer<TSchema>;
  readonly requestHash: string;
}> {
  const idempotencyKey = params.requireIdempotencyKeyHeader(params.c);
  const rawBody: unknown = await params.c.req.json();
  assertNoSpoofedAttributionFields(rawBody);

  const parsed = createCommandEnvelopeSchema(params.schema).safeParse(rawBody);
  if (!parsed.success) {
    throw new MizanApiError("VALIDATION_FAILED", `Invalid ${params.label} command envelope.`, {
      field_errors: parsed.error.issues.map((i) => ({
        path: i.path.join("."),
        code: i.code,
        message: i.message,
      })),
    });
  }
  const env = parsed.data as {
    readonly command_id: string;
    readonly execution_mode: string;
    readonly expected_version?: number;
    readonly payload: z.infer<TSchema>;
  };

  if (params.forbidLocalDraft && env.execution_mode === "CLOUD_LINKED_LOCAL_DRAFT") {
    throw new MizanApiError(
      "CONFLICT",
      "TD-06 Policy: Offline local drafts cannot be auto-posted directly to central books.",
      { conflict_reason: "OFFLINE_DRAFT_AUTO_POST_FORBIDDEN" }
    );
  }

  const rawWirePayload =
    rawBody !== null && typeof rawBody === "object" && "payload" in (rawBody as Record<string, unknown>)
      ? (rawBody as Record<string, unknown>)["payload"]
      : env.payload;

  const { requestHash } = computeCanonicalRequestHash({
    method: params.method,
    path: params.path,
    accountingEntityId: params.aeId,
    payload: rawWirePayload,
    ...(env.expected_version !== undefined ? { expectedVersion: env.expected_version } : {}),
  });
  verifyOptionalClientRequestHash(params.c.req.header("X-Request-Hash"), requestHash);

  return {
    idempotencyKey,
    commandId: env.command_id,
    executionMode: env.execution_mode,
    ...(env.expected_version !== undefined ? { expectedVersion: env.expected_version } : {}),
    payload: env.payload,
    requestHash,
  };
}

export interface RegisterBatch3RoutesParams {
  readonly app: Hono;
  readonly tokenVerifier: TokenVerifier;
  readonly membershipStore: MembershipStore;
  readonly persistence: MizanPersistencePort;
  readonly clock: ServerClock;
  readonly buildMeta: (c: Context) => ResponseMeta;
  readonly requireIdempotencyKeyHeader: (c: Context) => string;
}

export function registerBatch3Routes(params: RegisterBatch3RoutesParams): void {
  const { app, tokenVerifier, membershipStore, persistence, clock, buildMeta, requireIdempotencyKeyHeader } = params;

  const authAndPerm = async (c: Context, permission: string, siteId?: string) => {
    const aeId = assertUuidParam(c.req.param("aeId") ?? "", "aeId");
    const ctx = await authenticateAndResolveContext({
      authorizationHeader: c.req.header("Authorization"),
      accountingEntityId: aeId,
      ...(siteId ? { siteId } : {}),
      tokenVerifier,
      membershipStore,
    });
    assertPermission(ctx.actor.role_code, permission);
    return { aeId, ctx, b3: requireBatch3Port(persistence) };
  };

  // =========================================================================
  // 1. TREASURY ACCOUNTS, TRANSFERS & BANK RECONCILIATION
  // =========================================================================

  app.get("/api/v1/entities/:aeId/cash-accounts", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "cash_account.read");
    const rows = await b3.listCashAccounts({ ctx });
    return c.json({ ok: true, data: rows, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/cash-accounts", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const cmd = await parseCommandRequest({
      c,
      schema: CreateCashAccountPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/cash-accounts`,
      aeId,
      label: "create cash account",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "cash_account.create", cmd.payload.site_id);
    const res = await b3.createCashAccount({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.get("/api/v1/entities/:aeId/bank-accounts", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "bank_account.read");
    const rows = await b3.listBankAccounts({ ctx });
    return c.json({ ok: true, data: rows, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/bank-accounts", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const cmd = await parseCommandRequest({
      c,
      schema: CreateBankAccountPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/bank-accounts`,
      aeId,
      label: "create bank account",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "bank_account.create", cmd.payload.site_id);
    const res = await b3.createBankAccount({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.get("/api/v1/entities/:aeId/treasury-transfers", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "treasury_transfer.read");
    const rows = await b3.listTreasuryTransfers({ ctx });
    return c.json({ ok: true, data: rows, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/treasury-transfers", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const cmd = await parseCommandRequest({
      c,
      schema: CreateTreasuryTransferPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/treasury-transfers`,
      aeId,
      label: "create treasury transfer",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const { ctx, b3 } = await authAndPerm(c, "treasury_transfer.create", cmd.payload.site_id);
    if (cmd.payload.post_immediately) {
      assertPermission(ctx.actor.role_code, "treasury_transfer.post");
    }
    const res = await b3.createTreasuryTransfer({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/treasury-transfers/:transferId/post", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const transferId = assertUuidParam(c.req.param("transferId"), "transferId");
    const cmd = await parseCommandRequest({
      c,
      schema: PostTreasuryTransferPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/treasury-transfers/${transferId}/post`,
      aeId,
      label: "post treasury transfer",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const { ctx, b3 } = await authAndPerm(c, "treasury_transfer.post");
    const res = await b3.postTreasuryTransfer({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      transferId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/treasury-transfers/:transferId/reverse", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const transferId = assertUuidParam(c.req.param("transferId"), "transferId");
    const cmd = await parseCommandRequest({
      c,
      schema: ReverseTreasuryTransferPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/treasury-transfers/${transferId}/reverse`,
      aeId,
      label: "reverse treasury transfer",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const { ctx, b3 } = await authAndPerm(c, "treasury_transfer.reverse");
    const res = await b3.reverseTreasuryTransfer({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      transferId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.get("/api/v1/entities/:aeId/bank-reconciliations/imports", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "bank_reconciliation.read");
    const bankAccountId = c.req.query("bank_account_id");
    if (bankAccountId) assertUuidParam(bankAccountId, "bank_account_id");
    const rows = await b3.listBankStatementImports({
      ctx,
      ...(bankAccountId ? { bankAccountId } : {}),
    });
    return c.json({ ok: true, data: rows, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/bank-reconciliations/imports", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const cmd = await parseCommandRequest({
      c,
      schema: ImportBankStatementPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/bank-reconciliations/imports`,
      aeId,
      label: "import bank statement",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "bank_reconciliation.import");
    const res = await b3.importBankStatement({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.get("/api/v1/entities/:aeId/bank-reconciliations", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "bank_reconciliation.read");
    const rows = await b3.listBankReconciliations({ ctx });
    return c.json({ ok: true, data: rows, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/bank-reconciliations", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const cmd = await parseCommandRequest({
      c,
      schema: CreateBankReconciliationSessionPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/bank-reconciliations`,
      aeId,
      label: "create bank reconciliation session",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "bank_reconciliation.match", cmd.payload.site_id);
    const res = await b3.createBankReconciliationSession({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.get("/api/v1/entities/:aeId/bank-reconciliations/:sessionId", async (c) => {
    const meta = buildMeta(c);
    const sessionId = assertUuidParam(c.req.param("sessionId"), "sessionId");
    const { ctx, b3 } = await authAndPerm(c, "bank_reconciliation.read");
    const detail = await b3.getBankReconciliation({ ctx, sessionId });
    if (!detail) {
      throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Bank reconciliation session not found.");
    }
    return c.json({ ok: true, data: detail, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/bank-reconciliations/:sessionId/match", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const sessionId = assertUuidParam(c.req.param("sessionId"), "sessionId");
    const cmd = await parseCommandRequest({
      c,
      schema: MatchBankStatementLinePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/bank-reconciliations/${sessionId}/match`,
      aeId,
      label: "match bank statement line",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "bank_reconciliation.match");
    const res = await b3.matchBankStatementLine({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      sessionId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/bank-reconciliations/:sessionId/unmatch", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const sessionId = assertUuidParam(c.req.param("sessionId"), "sessionId");
    const cmd = await parseCommandRequest({
      c,
      schema: UnmatchBankStatementPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/bank-reconciliations/${sessionId}/unmatch`,
      aeId,
      label: "unmatch bank statement line",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "bank_reconciliation.match");
    const res = await b3.unmatchBankStatementLine({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      sessionId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/bank-reconciliations/:sessionId/adjustments", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const sessionId = assertUuidParam(c.req.param("sessionId"), "sessionId");
    const cmd = await parseCommandRequest({
      c,
      schema: CreateBankReconciliationAdjustmentPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/bank-reconciliations/${sessionId}/adjustments`,
      aeId,
      label: "bank reconciliation adjustment",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const { ctx, b3 } = await authAndPerm(c, "bank_reconciliation.match");
    const res = await b3.createBankReconciliationAdjustment({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      sessionId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/bank-reconciliations/:sessionId/transition", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const sessionId = assertUuidParam(c.req.param("sessionId"), "sessionId");
    const cmd = await parseCommandRequest({
      c,
      schema: TransitionBankReconciliationPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/bank-reconciliations/${sessionId}/transition`,
      aeId,
      label: "transition bank reconciliation",
      requireIdempotencyKeyHeader,
    });
    const requiredPerm =
      cmd.payload.action === "review" ? "bank_reconciliation.match" : "bank_reconciliation.finalize";
    const { ctx, b3 } = await authAndPerm(c, requiredPerm);
    const res = await b3.transitionBankReconciliation({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      sessionId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  // =========================================================================
  // 2. OPERATING EXPENSES
  // =========================================================================

  app.get("/api/v1/entities/:aeId/expenses", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "expense_claim.read");
    const status = c.req.query("status");
    const rows = await b3.listExpenses({ ctx, ...(status ? { status } : {}) });
    return c.json({ ok: true, data: rows, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/expenses", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const cmd = await parseCommandRequest({
      c,
      schema: CreateExpenseClaimPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/expenses`,
      aeId,
      label: "create expense claim",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "expense_claim.submit", cmd.payload.site_id);
    const res = await b3.createExpenseClaim({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.get("/api/v1/entities/:aeId/expenses/:expenseId", async (c) => {
    const meta = buildMeta(c);
    const expenseId = assertUuidParam(c.req.param("expenseId"), "expenseId");
    const { ctx, b3 } = await authAndPerm(c, "expense_claim.read");
    const detail = await b3.getExpense({ ctx, expenseId });
    if (!detail) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Expense claim not found.");
    return c.json({ ok: true, data: detail, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/expenses/:expenseId/transition", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const expenseId = assertUuidParam(c.req.param("expenseId"), "expenseId");
    const cmd = await parseCommandRequest({
      c,
      schema: TransitionExpenseClaimPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/expenses/${expenseId}/transition`,
      aeId,
      label: "transition expense claim",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const perm =
      cmd.payload.action === "submit" ? "expense_claim.submit" : "expense_claim.approve";
    const { ctx, b3 } = await authAndPerm(c, perm);
    const res = await b3.transitionExpenseClaim({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      expenseId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/expenses/:expenseId/reimburse", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const expenseId = assertUuidParam(c.req.param("expenseId"), "expenseId");
    const cmd = await parseCommandRequest({
      c,
      schema: ReimburseExpenseClaimPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/expenses/${expenseId}/reimburse`,
      aeId,
      label: "reimburse expense claim",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const { ctx, b3 } = await authAndPerm(c, "expense_claim.reimburse");
    const res = await b3.reimburseExpenseClaim({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      expenseId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/expenses/:expenseId/reverse", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const expenseId = assertUuidParam(c.req.param("expenseId"), "expenseId");
    const cmd = await parseCommandRequest({
      c,
      schema: ReverseExpenseClaimPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/expenses/${expenseId}/reverse`,
      aeId,
      label: "reverse expense claim",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const { ctx, b3 } = await authAndPerm(c, "journal_entry.reverse");
    const res = await b3.reverseExpenseClaim({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      expenseId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  // =========================================================================
  // 3. FIXED ASSETS, CAPITALIZATION, DEPRECIATION RUNS & DISPOSAL
  // =========================================================================

  app.get("/api/v1/entities/:aeId/fixed-assets/categories", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "fixed_asset.read");
    const rows = await b3.listFixedAssetCategories({ ctx });
    return c.json({ ok: true, data: rows, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/fixed-assets/categories", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const cmd = await parseCommandRequest({
      c,
      schema: CreateFixedAssetCategoryPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/fixed-assets/categories`,
      aeId,
      label: "create fixed asset category",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "fixed_asset.create");
    const res = await b3.createFixedAssetCategory({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.get("/api/v1/entities/:aeId/fixed-assets", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "fixed_asset.read");
    const rows = await b3.listFixedAssets({ ctx });
    return c.json({ ok: true, data: rows, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/fixed-assets", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const cmd = await parseCommandRequest({
      c,
      schema: CreateFixedAssetPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/fixed-assets`,
      aeId,
      label: "create fixed asset",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "fixed_asset.create", cmd.payload.site_id);
    const res = await b3.createFixedAsset({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.get("/api/v1/entities/:aeId/fixed-assets/:assetId", async (c) => {
    const meta = buildMeta(c);
    const assetId = assertUuidParam(c.req.param("assetId"), "assetId");
    const { ctx, b3 } = await authAndPerm(c, "fixed_asset.read");
    const detail = await b3.getFixedAsset({ ctx, assetId });
    if (!detail) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fixed asset not found.");
    return c.json({ ok: true, data: detail, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/fixed-assets/:assetId/capitalize", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const assetId = assertUuidParam(c.req.param("assetId"), "assetId");
    const cmd = await parseCommandRequest({
      c,
      schema: CapitalizeFixedAssetPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/fixed-assets/${assetId}/capitalize`,
      aeId,
      label: "capitalize fixed asset",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const { ctx, b3 } = await authAndPerm(c, "fixed_asset.capitalize");
    const res = await b3.capitalizeFixedAsset({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      assetId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/fixed-assets/:assetId/status", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const assetId = assertUuidParam(c.req.param("assetId"), "assetId");
    const cmd = await parseCommandRequest({
      c,
      schema: TransitionFixedAssetStatusPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/fixed-assets/${assetId}/status`,
      aeId,
      label: "transition fixed asset status",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "fixed_asset.update");
    const res = await b3.transitionFixedAssetStatus({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      assetId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/fixed-assets/:assetId/dispose", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const assetId = assertUuidParam(c.req.param("assetId"), "assetId");
    const cmd = await parseCommandRequest({
      c,
      schema: DisposeFixedAssetPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/fixed-assets/${assetId}/dispose`,
      aeId,
      label: "dispose fixed asset",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const { ctx, b3 } = await authAndPerm(c, "fixed_asset.dispose");
    const res = await b3.disposeFixedAsset({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      assetId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.get("/api/v1/entities/:aeId/reports/fixed-assets-reconciliation", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "fixed_asset.read");
    const data = await b3.getFixedAssetsReconciliation({ ctx });
    return c.json({ ok: true, data, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/depreciation-runs", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "depreciation.read");
    const rows = await b3.listDepreciationRuns({ ctx });
    return c.json({ ok: true, data: rows, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/depreciation-runs", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const cmd = await parseCommandRequest({
      c,
      schema: CreateDepreciationRunPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/depreciation-runs`,
      aeId,
      label: "create depreciation run",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "depreciation.preview");
    const res = await b3.createDepreciationRun({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.get("/api/v1/entities/:aeId/depreciation-runs/:runId", async (c) => {
    const meta = buildMeta(c);
    const runId = assertUuidParam(c.req.param("runId"), "runId");
    const { ctx, b3 } = await authAndPerm(c, "depreciation.read");
    const detail = await b3.getDepreciationRun({ ctx, runId });
    if (!detail) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Depreciation run not found.");
    return c.json({ ok: true, data: detail, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/depreciation-runs/:runId/transition", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const runId = assertUuidParam(c.req.param("runId"), "runId");
    const cmd = await parseCommandRequest({
      c,
      schema: TransitionDepreciationRunPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/depreciation-runs/${runId}/transition`,
      aeId,
      label: "transition depreciation run",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const perm =
      cmd.payload.action === "post" || cmd.payload.action === "close"
        ? "depreciation.post"
        : "depreciation.preview";
    const { ctx, b3 } = await authAndPerm(c, perm);
    const res = await b3.transitionDepreciationRun({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      runId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/depreciation-runs/:runId/reverse", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const runId = assertUuidParam(c.req.param("runId"), "runId");
    const cmd = await parseCommandRequest({
      c,
      schema: ReverseDepreciationRunPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/depreciation-runs/${runId}/reverse`,
      aeId,
      label: "reverse depreciation run",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const { ctx, b3 } = await authAndPerm(c, "depreciation.reverse");
    const res = await b3.reverseDepreciationRun({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      runId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  // =========================================================================
  // 4. FX RATES, MAKER-CHECKER PROPOSALS & MONETARY REVALUATION
  // =========================================================================

  app.get("/api/v1/entities/:aeId/exchange-rates", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "exchange_rate.read");
    const rows = await b3.listExchangeRates({ ctx });
    return c.json({ ok: true, data: rows, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/exchange-rate-proposals", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "exchange_rate.read");
    const rows = await b3.listExchangeRateProposals({ ctx });
    return c.json({ ok: true, data: rows, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/exchange-rate-proposals", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const cmd = await parseCommandRequest({
      c,
      schema: ProposeExchangeRatePayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/exchange-rate-proposals`,
      aeId,
      label: "propose exchange rate",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "exchange_rate.append");
    const res = await b3.proposeExchangeRate({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/exchange-rate-proposals/:proposalId/review", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const proposalId = assertUuidParam(c.req.param("proposalId"), "proposalId");
    const cmd = await parseCommandRequest({
      c,
      schema: ReviewExchangeRateProposalPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/exchange-rate-proposals/${proposalId}/review`,
      aeId,
      label: "review exchange rate proposal",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "approval.approve");
    const res = await b3.reviewExchangeRateProposal({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      proposalId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.get("/api/v1/entities/:aeId/fx-revaluations", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "ledger.read");
    const rows = await b3.listFxRevaluationBatches({ ctx });
    return c.json({ ok: true, data: rows, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/fx-revaluations", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const cmd = await parseCommandRequest({
      c,
      schema: CreateFxRevaluationBatchPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/fx-revaluations`,
      aeId,
      label: "create FX revaluation batch",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "journal_entry.post");
    const res = await b3.createFxRevaluationBatch({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.get("/api/v1/entities/:aeId/fx-revaluations/:batchId", async (c) => {
    const meta = buildMeta(c);
    const batchId = assertUuidParam(c.req.param("batchId"), "batchId");
    const { ctx, b3 } = await authAndPerm(c, "ledger.read");
    const detail = await b3.getFxRevaluationBatch({ ctx, batchId });
    if (!detail) throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "FX revaluation batch not found.");
    return c.json({ ok: true, data: detail, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/fx-revaluations/:batchId/transition", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const batchId = assertUuidParam(c.req.param("batchId"), "batchId");
    const cmd = await parseCommandRequest({
      c,
      schema: TransitionFxRevaluationBatchPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/fx-revaluations/${batchId}/transition`,
      aeId,
      label: "transition FX revaluation batch",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const { ctx, b3 } = await authAndPerm(c, "journal_entry.post");
    const res = await b3.transitionFxRevaluationBatch({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      batchId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/fx-revaluations/:batchId/reverse", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const batchId = assertUuidParam(c.req.param("batchId"), "batchId");
    const cmd = await parseCommandRequest({
      c,
      schema: ReverseFxRevaluationBatchPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/fx-revaluations/${batchId}/reverse`,
      aeId,
      label: "reverse FX revaluation batch",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const { ctx, b3 } = await authAndPerm(c, "journal_entry.reverse");
    const res = await b3.reverseFxRevaluationBatch({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      batchId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  // =========================================================================
  // 5. FISCAL PERIOD CLOSE, ANNUAL CLOSE, LOCK & AUDITED REOPEN
  // =========================================================================

  app.get("/api/v1/entities/:aeId/fiscal-periods", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "fiscal_period.read");
    const rows = await b3.listFiscalPeriodsDetail({ ctx });
    return c.json({ ok: true, data: rows, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/fiscal-periods/:periodId/close-preview", async (c) => {
    const meta = buildMeta(c);
    const periodId = assertUuidParam(c.req.param("periodId"), "periodId");
    const { ctx, b3 } = await authAndPerm(c, "fiscal_period.read");
    const data = await b3.previewFiscalPeriodClose({ ctx, periodId });
    return c.json({ ok: true, data, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/fiscal-periods/:periodId/close", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const periodId = assertUuidParam(c.req.param("periodId"), "periodId");
    const cmd = await parseCommandRequest({
      c,
      schema: CloseFiscalPeriodPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/fiscal-periods/${periodId}/close`,
      aeId,
      label: "close fiscal period",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "fiscal_period.close");
    if (cmd.payload.exception_override) {
      assertPermission(ctx.actor.role_code, "fiscal_period.reopen");
    }
    const res = await b3.closeFiscalPeriod({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      periodId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/fiscal-periods/:periodId/annual-close", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const periodId = assertUuidParam(c.req.param("periodId"), "periodId");
    const cmd = await parseCommandRequest({
      c,
      schema: AnnualCloseFiscalPeriodPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/fiscal-periods/${periodId}/annual-close`,
      aeId,
      label: "annual close fiscal period",
      requireIdempotencyKeyHeader,
      forbidLocalDraft: true,
    });
    const { ctx, b3 } = await authAndPerm(c, "fiscal_period.close");
    const res = await b3.annualCloseFiscalPeriod({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      periodId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/fiscal-periods/:periodId/reopen-requests", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const periodId = assertUuidParam(c.req.param("periodId"), "periodId");
    const cmd = await parseCommandRequest({
      c,
      schema: RequestReopenFiscalPeriodPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/fiscal-periods/${periodId}/reopen-requests`,
      aeId,
      label: "request reopen fiscal period",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "fiscal_period.close");
    const res = await b3.requestReopenFiscalPeriod({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      periodId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/fiscal-periods/:periodId/reopen", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const periodId = assertUuidParam(c.req.param("periodId"), "periodId");
    const cmd = await parseCommandRequest({
      c,
      schema: ReopenFiscalPeriodPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/fiscal-periods/${periodId}/reopen`,
      aeId,
      label: "reopen fiscal period",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "fiscal_period.reopen");
    const res = await b3.reopenFiscalPeriod({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      periodId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  app.post("/api/v1/entities/:aeId/fiscal-periods/:periodId/lock", async (c) => {
    const meta = buildMeta(c);
    const aeId = assertUuidParam(c.req.param("aeId"), "aeId");
    const periodId = assertUuidParam(c.req.param("periodId"), "periodId");
    const cmd = await parseCommandRequest({
      c,
      schema: LockFiscalPeriodPayloadSchema,
      method: "POST",
      path: `/api/v1/entities/${aeId}/fiscal-periods/${periodId}/lock`,
      aeId,
      label: "lock fiscal period",
      requireIdempotencyKeyHeader,
    });
    const { ctx, b3 } = await authAndPerm(c, "fiscal_period.lock");
    const res = await b3.lockFiscalPeriod({
      ctx,
      commandId: cmd.commandId,
      idempotencyKey: cmd.idempotencyKey,
      requestHash: cmd.requestHash,
      payload: cmd.payload,
      periodId,
      nowUtcIso: clock.nowUtcIso(),
      meta,
    });
    return c.json(res.body, res.statusCode);
  });

  // =========================================================================
  // 6. CORE FINANCIAL REPORTS & AUDITED SAFE CSV EXPORT
  // =========================================================================

  app.get("/api/v1/entities/:aeId/reports/trial-balance/extended", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "ledger.trial_balance.read");
    const fiscalPeriodId = c.req.query("fiscal_period_id");
    if (fiscalPeriodId) assertUuidParam(fiscalPeriodId, "fiscal_period_id");
    const startDate = c.req.query("start_date");
    const endDate = c.req.query("end_date");
    const asOfDate = c.req.query("as_of_date");
    const data = await b3.getExtendedTrialBalance({
      ctx,
      ...(fiscalPeriodId ? { fiscalPeriodId } : {}),
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
      ...(asOfDate ? { asOfDate } : {}),
    });
    return c.json({ ok: true, data, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/reports/income-statement", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "report.financial.read");
    const fiscalPeriodId = c.req.query("fiscal_period_id");
    if (fiscalPeriodId) assertUuidParam(fiscalPeriodId, "fiscal_period_id");
    const startDate = c.req.query("start_date");
    const endDate = c.req.query("end_date");
    const data = await b3.getIncomeStatement({
      ctx,
      ...(fiscalPeriodId ? { fiscalPeriodId } : {}),
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
    });
    return c.json({ ok: true, data, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/reports/balance-sheet", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "report.financial.read");
    const fiscalPeriodId = c.req.query("fiscal_period_id");
    if (fiscalPeriodId) assertUuidParam(fiscalPeriodId, "fiscal_period_id");
    const asOfDate = c.req.query("as_of_date");
    const data = await b3.getBalanceSheet({
      ctx,
      ...(fiscalPeriodId ? { fiscalPeriodId } : {}),
      ...(asOfDate ? { asOfDate } : {}),
    });
    return c.json({ ok: true, data, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/reports/general-ledger", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "ledger.statement.read");
    const accountId = c.req.query("account_id");
    if (accountId) assertUuidParam(accountId, "account_id");
    const startDate = c.req.query("start_date");
    const endDate = c.req.query("end_date");
    const data = await b3.getGeneralLedgerStatement({
      ctx,
      ...(accountId ? { accountId } : {}),
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
    });
    return c.json({ ok: true, data, meta }, 200);
  });

  app.get("/api/v1/entities/:aeId/reports/cash-flow", async (c) => {
    const meta = buildMeta(c);
    const { ctx, b3 } = await authAndPerm(c, "report.financial.read");
    const fiscalPeriodId = c.req.query("fiscal_period_id");
    if (fiscalPeriodId) assertUuidParam(fiscalPeriodId, "fiscal_period_id");
    const startDate = c.req.query("start_date");
    const endDate = c.req.query("end_date");
    const data = await b3.getCashFlowStatement({
      ctx,
      ...(fiscalPeriodId ? { fiscalPeriodId } : {}),
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
    });
    return c.json({ ok: true, data, meta }, 200);
  });

  app.post("/api/v1/entities/:aeId/reports/export-csv", async (c) => {
    const meta = buildMeta(c);
    const rawBody: unknown = await c.req.json();
    assertNoSpoofedAttributionFields(rawBody);
    const parsed = FinancialReportExportCsvPayloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new MizanApiError("VALIDATION_FAILED", "Invalid CSV export query payload.", {
        field_errors: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          code: i.code,
          message: i.message,
        })),
      });
    }
    const { ctx, b3 } = await authAndPerm(c, "export.csv");
    const exported = await b3.exportFinancialReportCsv({
      ctx,
      query: parsed.data,
      requestId: meta.request_id,
      nowUtcIso: clock.nowUtcIso(),
    });
    return c.json(
      {
        ok: true,
        data: {
          filename: exported.filename,
          csv_content: exported.csvContent,
          row_count: exported.rowCount,
        },
        meta,
      },
      200
    );
  });
}
