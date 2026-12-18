import { randomUUID } from "node:crypto";
import {
  buildExactReversalLines,
  computeLineGrossMinor,
  computeTaxMinor,
  convertMinorToBase,
  normalizeExchangeRate,
  parseBigIntMinorString,
  safeAdd,
  safeSubtract,
  validateDoubleEntryPostings,
  type ValidatedPostingLine,
} from "../accounting/money-engine.js";
import {
  buildServerDocumentAttribution,
  type DocumentAttribution,
} from "../contracts/attribution.js";
import {
  assertIdempotencyHashMatches,
  REQUEST_HASH_VERSION,
} from "../contracts/canonical-hash.js";
import { z } from "zod";
import {
  AppendExchangeRatePayloadSchema,
  CreateSalesInvoicePayloadSchema,
  ExchangeRateOutputSchema,
  JournalEntryOutputSchema,
  PostJournalEntryPayloadSchema,
  ReverseJournalEntryPayloadSchema,
  SalesInvoiceOutputSchema,
} from "../contracts/domain-schemas.js";
import {
  DebitNoteOutputSchema,
  SubledgerReconciliationReportSchema,
  type CreateDebitNotePayload,
  type SubledgerReconciliationReport,
} from "../contracts/v1-module-schemas.js";

export type AppendExchangeRatePayload = z.infer<typeof AppendExchangeRatePayloadSchema>;
export type PostJournalEntryPayload = z.infer<typeof PostJournalEntryPayloadSchema>;
export type ReverseJournalEntryPayload = z.infer<typeof ReverseJournalEntryPayloadSchema>;
export type CreateSalesInvoicePayload = z.infer<typeof CreateSalesInvoicePayloadSchema>;
import { MizanApiError, type ResponseMeta } from "../contracts/error-catalog.js";
import type { AllowedImageMimeType } from "../security/media-validator.js";
import { projectSensitiveFields } from "../security/permissions.js";
import type { AuthenticatedPrincipalContext, TrustedRequestContext } from "../security/trusted-context.js";
import type { MizanO2cPersistencePort } from "./o2c-port.js";
import type { MizanOnboardingPersistencePort } from "./onboarding-port.js";
import type { MizanP2pPersistencePort } from "./p2p-port.js";
import type { MizanBatch3PersistencePort } from "./batch3-port.js";
import { createInMemoryWave2bPersistencePort, type MizanWave2bPersistencePort } from "./wave2b-port.js";

/**
 * MIZAN ERP — Hexagonal Persistence Port (ADR-023 / Batch 4)
 *
 * Implemented by both:
 *  - `InMemoryPersistencePort` (fast deterministic unit tests)
 *  - `PgPersistencePort` (real PostgreSQL 16/17/18 transactional adapter with
 *    `SET LOCAL ROLE mizan_app`, `FORCE ROW LEVEL SECURITY`, and `DEFERRABLE` triggers)
 */

export interface StoredExchangeRate {
  readonly id: string;
  readonly accountingEntityId: string;
  readonly fromCurrency: string;
  readonly toCurrency: string;
  readonly effectiveDate: string;
  readonly rate: string;
  readonly source: string;
  readonly revision: number;
  readonly supersedesId: string | null;
  readonly attribution: DocumentAttribution;
}

export interface StoredFiscalPeriod {
  readonly id: string;
  readonly accountingEntityId: string;
  readonly status: "open" | "closing" | "closed" | "locked";
  readonly startDate: string;
  readonly endDate: string;
}

export interface StoredAccount {
  readonly id: string;
  readonly accountingEntityId: string;
  readonly currencyCode: string;
  readonly currencyMinorUnitScale: number;
  readonly isPostable: boolean;
  readonly isFxPosition: boolean;
}

export interface StoredJournalEntry {
  readonly id: string;
  readonly accountingEntityId: string;
  readonly documentNumber: string;
  readonly entryNumber: number;
  readonly fiscalPeriodId: string;
  readonly entryDate: string;
  readonly description: string;
  readonly reversalOfId: string | null;
  readonly lines: readonly (ValidatedPostingLine & { readonly lineNo: number; readonly memo: string })[];
  readonly attribution: DocumentAttribution;
}

export interface StoredIdempotencyRecord {
  readonly accountingEntityId: string;
  readonly key: string;
  readonly requestHash: string;
  readonly requestHashVersion: number;
  readonly resourceId: string;
  readonly actorPrincipalId?: string | null;
  readonly responseBody: Record<string, unknown>;
}

export interface StoredMediaAsset {
  readonly id: string;
  readonly scopeType: "user_avatar" | "entity_logo" | "legal_entity_logo" | "site_logo";
  readonly accountingEntityId: string | null;
  readonly ownerPrincipalId: string;
  readonly storageKey: string;
  readonly mimeType: AllowedImageMimeType;
  readonly sizeBytes: number;
  readonly sha256Hex: string;
  readonly widthPx: number | null;
  readonly heightPx: number | null;
  readonly createdAtUtc: string;
}

export interface BackendCoreRepository {
  readonly baseCurrencyCodeByEntity: Map<string, { readonly code: string; readonly minorUnitScale: number }>;
  readonly periods: Map<string, StoredFiscalPeriod>;
  readonly accounts: Map<string, StoredAccount>;
  readonly exchangeRates: StoredExchangeRate[];
  readonly journalEntries: Map<string, StoredJournalEntry>;
  readonly reversalsByOriginalId: Map<string, string>;
  readonly idempotencyRecords: Map<string, StoredIdempotencyRecord>;
  readonly salesInvoices: Map<string, Record<string, unknown>>;
  readonly mediaAssets: Map<string, StoredMediaAsset>;
  readonly itemExpiryPolicies?: Map<string, "ALLOW" | "WARN" | "BLOCK">;
  readonly securityAuditEvents?: { readonly id: string; readonly accountingEntityId: string; readonly action: string; readonly summary: string }[];
  nextSequenceNumber(accountingEntityId: string, seriesCode: string, siteCode: string | null): number;
}

export interface CommandExecutionResult {
  readonly statusCode: 200 | 201;
  readonly body: Record<string, unknown>;
}

export interface MizanPersistencePort {
  getIdempotencyRecord(
    accountingEntityId: string,
    idempotencyKey: string
  ): Promise<StoredIdempotencyRecord | null>;

  appendExchangeRate(params: {
    readonly ctx: TrustedRequestContext;
    readonly commandId: string;
    readonly idempotencyKey: string;
    readonly requestHash: string;
    readonly payload: AppendExchangeRatePayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;

  postJournalEntry(params: {
    readonly ctx: TrustedRequestContext;
    readonly commandId: string;
    readonly idempotencyKey: string;
    readonly requestHash: string;
    readonly payload: PostJournalEntryPayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;

  reverseJournalEntry(params: {
    readonly ctx: TrustedRequestContext;
    readonly commandId: string;
    readonly entryId: string;
    readonly idempotencyKey: string;
    readonly requestHash: string;
    readonly payload: ReverseJournalEntryPayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;

  createSalesInvoice(params: {
    readonly ctx: TrustedRequestContext;
    readonly commandId: string;
    readonly executionMode: string;
    readonly idempotencyKey: string;
    readonly requestHash: string;
    readonly payload: CreateSalesInvoicePayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;

  upsertProfileAvatar?(params: {
    readonly principal: AuthenticatedPrincipalContext;
    readonly assetId: string;
    readonly storageKey: string;
    readonly mimeType: AllowedImageMimeType;
    readonly sizeBytes: number;
    readonly sha256Hex: string;
    readonly widthPx: number | null;
    readonly heightPx: number | null;
    readonly nowUtcIso: string;
  }): Promise<StoredMediaAsset>;

  upsertEntityLogo?(params: {
    readonly ctx: TrustedRequestContext;
    readonly assetId: string;
    readonly scopeType: "entity_logo" | "legal_entity_logo" | "site_logo";
    readonly siteId: string | null;
    readonly storageKey: string;
    readonly mimeType: AllowedImageMimeType;
    readonly sizeBytes: number;
    readonly sha256Hex: string;
    readonly widthPx: number | null;
    readonly heightPx: number | null;
    readonly nowUtcIso: string;
    readonly requestId: string;
  }): Promise<StoredMediaAsset>;

  getPrivateMediaAsset?(params: {
    readonly accountingEntityId: string;
    readonly principalId: string;
    readonly assetId: string;
  }): Promise<StoredMediaAsset | null>;

  getProfileAvatar?(principalId: string): Promise<StoredMediaAsset | null>;

  postDebitNote?(params: {
    readonly ctx: TrustedRequestContext;
    readonly commandId: string;
    readonly idempotencyKey: string;
    readonly requestHash: string;
    readonly payload: CreateDebitNotePayload;
    readonly nowUtcIso: string;
    readonly meta: ResponseMeta;
  }): Promise<CommandExecutionResult>;

  getSubledgerReconciliation?(params: {
    readonly accountingEntityId: string;
    readonly nowUtcIso: string;
  }): Promise<SubledgerReconciliationReport>;

  getTrialBalance?(params: {
    readonly accountingEntityId: string;
  }): Promise<readonly Record<string, unknown>[]>;

  listAuditEvents?(params: {
    readonly accountingEntityId: string;
    readonly limit: number;
  }): Promise<readonly Record<string, unknown>[]>;

  readonly o2c?: MizanO2cPersistencePort;
  readonly p2p?: MizanP2pPersistencePort;
  readonly batch3?: MizanBatch3PersistencePort;
  readonly onboarding?: MizanOnboardingPersistencePort;
  readonly wave2b?: MizanWave2bPersistencePort;
}

export function formatDocumentNumber(seriesCode: string, siteCode: string | null, seq: number | bigint): string {
  const sitePart = siteCode ? `${siteCode}-` : "";
  return `${seriesCode}-${sitePart}${String(seq).padStart(6, "0")}`;
}

export function extractActorPrincipalIdFromBody(body: Record<string, unknown>): string | null {
  const attr = body["attribution"];
  if (attr && typeof attr === "object" && !Array.isArray(attr)) {
    const createdBy = (attr as Record<string, unknown>)["created_by"];
    if (createdBy && typeof createdBy === "object" && !Array.isArray(createdBy)) {
      const uid = (createdBy as Record<string, unknown>)["user_id"];
      if (typeof uid === "string" && uid.length > 0) return uid;
    }
  }
  const data = body["data"];
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const dataAttr = (data as Record<string, unknown>)["attribution"];
    if (dataAttr && typeof dataAttr === "object" && !Array.isArray(dataAttr)) {
      const createdBy = (dataAttr as Record<string, unknown>)["created_by"];
      if (createdBy && typeof createdBy === "object" && !Array.isArray(createdBy)) {
        const uid = (createdBy as Record<string, unknown>)["user_id"];
        if (typeof uid === "string" && uid.length > 0) return uid;
      }
    }
  }
  return null;
}

export function assertIdempotencyActorMatches(
  storedActorId: string | null | undefined,
  currentActorId: string
): void {
  if (!storedActorId || storedActorId !== currentActorId) {
    throw new MizanApiError(
      "FORBIDDEN",
      "Idempotency record belongs to a different actor.",
      { conflict_reason: "IDEMPOTENCY_ACTOR_MISMATCH" }
    );
  }
}

export function createInMemoryCoreRepository(): BackendCoreRepository {
  const counters = new Map<string, number>();
  return {
    baseCurrencyCodeByEntity: new Map(),
    periods: new Map(),
    accounts: new Map(),
    exchangeRates: [],
    journalEntries: new Map(),
    reversalsByOriginalId: new Map(),
    idempotencyRecords: new Map(),
    salesInvoices: new Map(),
    mediaAssets: new Map(),
    itemExpiryPolicies: new Map(),
    securityAuditEvents: [],
    nextSequenceNumber(accountingEntityId: string, seriesCode: string, siteCode: string | null): number {
      const k = `${accountingEntityId}|${siteCode ?? "GLOBAL"}|${seriesCode}`;
      const next = (counters.get(k) ?? 0) + 1;
      counters.set(k, next);
      return next;
    },
  };
}

export function createInMemoryPersistencePort(repo: BackendCoreRepository): MizanPersistencePort {
  return {
    async getIdempotencyRecord(aeId, key) {
      return repo.idempotencyRecords.get(`${aeId}|${key}`) ?? null;
    },

    async appendExchangeRate({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      const idemComposite = `${aeId}|${idempotencyKey}`;
      const existingIdem = repo.idempotencyRecords.get(idemComposite);
      if (existingIdem) {
        assertIdempotencyActorMatches(
          existingIdem.actorPrincipalId ?? extractActorPrincipalIdFromBody(existingIdem.responseBody),
          ctx.actor.user_id
        );
        assertIdempotencyHashMatches({
          storedHash: existingIdem.requestHash,
          incomingHash: requestHash,
          requestHashVersion: existingIdem.requestHashVersion,
        });
        return { statusCode: 200, body: existingIdem.responseBody };
      }

      const normalizedRate = normalizeExchangeRate(payload.rate);
      const matchingPrior = repo.exchangeRates
        .filter(
          (r) =>
            r.accountingEntityId === aeId &&
            r.fromCurrency === payload.from_currency &&
            r.toCurrency === payload.to_currency
        )
        .sort((a, b) => b.revision - a.revision);
      const latest = matchingPrior[0] ?? null;
      const nextRevision = (latest?.revision ?? 0) + 1;
      const rateId = randomUUID();
      const seq = repo.nextSequenceNumber(aeId, "FXR", ctx.entity.site_code);
      const docNum = formatDocumentNumber("FXR", ctx.entity.site_code, seq);

      const attribution = buildServerDocumentAttribution({
        documentNumber: docNum,
        entity: ctx.entity,
        actor: ctx.actor,
        nowUtcIso,
      });

      const stored: StoredExchangeRate = {
        id: rateId,
        accountingEntityId: aeId,
        fromCurrency: payload.from_currency,
        toCurrency: payload.to_currency,
        effectiveDate: payload.effective_date,
        rate: normalizedRate,
        source: payload.source,
        revision: nextRevision,
        supersedesId: latest?.id ?? null,
        attribution,
      };
      repo.exchangeRates.push(stored);

      const data = ExchangeRateOutputSchema.parse({
        id: stored.id,
        from_currency: stored.fromCurrency,
        to_currency: stored.toCurrency,
        effective_date: stored.effectiveDate,
        rate: stored.rate,
        source: stored.source,
        revision: stored.revision,
        supersedes_id: stored.supersedesId,
        attribution: stored.attribution,
      });

      const responseBody = {
        ok: true as const,
        command_id: commandId,
        resource_id: stored.id,
        result_version: stored.revision,
        operation_state: "SERVER_ACCEPTED" as const,
        attribution,
        data,
        effects: [{ type: "exchange_rate.appended", resource_id: stored.id }],
        meta,
      };

      repo.idempotencyRecords.set(idemComposite, {
        accountingEntityId: aeId,
        key: idempotencyKey,
        requestHash,
        requestHashVersion: REQUEST_HASH_VERSION,
        resourceId: stored.id,
        actorPrincipalId: ctx.actor.user_id,
        responseBody,
      });

      return { statusCode: 201, body: responseBody };
    },

    async postJournalEntry({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      const idemComposite = `${aeId}|${idempotencyKey}`;
      const existingIdem = repo.idempotencyRecords.get(idemComposite);
      if (existingIdem) {
        assertIdempotencyActorMatches(
          existingIdem.actorPrincipalId ?? extractActorPrincipalIdFromBody(existingIdem.responseBody),
          ctx.actor.user_id
        );
        assertIdempotencyHashMatches({
          storedHash: existingIdem.requestHash,
          incomingHash: requestHash,
          requestHashVersion: existingIdem.requestHashVersion,
        });
        const replayedData = {
          ...(existingIdem.responseBody["data"] as Record<string, unknown>),
          replayed: true,
        };
        return { statusCode: 200, body: { ...existingIdem.responseBody, data: replayedData } };
      }

      const baseCurrency = repo.baseCurrencyCodeByEntity.get(aeId);
      if (!baseCurrency) {
        throw new MizanApiError("CONFLICT", "Accounting entity base currency is not configured.", {
          conflict_reason: "BASE_CURRENCY_UNSET",
        });
      }

      const period = repo.periods.get(payload.fiscal_period_id);
      if (!period || period.accountingEntityId !== aeId) {
        throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fiscal period not found in entity.", {
          resource_type: "fiscal_period",
        });
      }
      if (period.status !== "open") {
        throw new MizanApiError(
          "PERIOD_CLOSED",
          `Cannot post to fiscal period in status '${period.status}'.`,
          {
            period_id: period.id,
            period_status: period.status,
            accounting_date: payload.entry_date,
          }
        );
      }
      if (payload.entry_date < period.startDate || payload.entry_date > period.endDate) {
        throw new MizanApiError(
          "PERIOD_CLOSED",
          `Entry date ${payload.entry_date} falls outside fiscal period ${period.startDate}..${period.endDate}.`,
          {
            period_id: period.id,
            period_status: period.status,
            accounting_date: payload.entry_date,
          }
        );
      }

      const normalizedLines: (ValidatedPostingLine & { readonly lineNo: number; readonly memo: string })[] =
        payload.lines.map((line, index) => {
          const account = repo.accounts.get(line.account_id);
          if (!account || account.accountingEntityId !== aeId) {
            throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", `Account ${line.account_id} not found in entity.`, {
              resource_type: "ledger_account",
            });
          }
          if (!account.isPostable) {
            throw new MizanApiError("VALIDATION_FAILED", `Account ${line.account_id} is not postable.`, {
              field_errors: [
                {
                  path: `payload.lines[${index}].account_id`,
                  code: "NON_POSTABLE_ACCOUNT",
                  message: "Group/header account cannot be posted to.",
                },
              ],
            });
          }
          if (account.currencyCode !== line.currency_code) {
            throw new MizanApiError(
              "VALIDATION_FAILED",
              `Line ${index + 1}: account currency (${account.currencyCode}) does not match line currency (${line.currency_code}).`
            );
          }
          const amountMinor = parseBigIntMinorString(line.amount_minor, `lines[${index}].amount_minor`);
          const rate = normalizeExchangeRate(line.exchange_rate);
          const baseAmountMinor = convertMinorToBase(
            amountMinor,
            rate,
            account.currencyMinorUnitScale,
            baseCurrency.minorUnitScale
          );
          return {
            lineNo: index + 1,
            accountId: account.id,
            currencyCode: line.currency_code,
            amountMinor,
            exchangeRate: rate,
            baseAmountMinor,
            isFxPosition: account.isFxPosition,
            memo: line.memo?.trim() ?? "",
          };
        });

      validateDoubleEntryPostings(baseCurrency.code, normalizedLines);

      const entryId = randomUUID();
      const seq = repo.nextSequenceNumber(aeId, "JE", ctx.entity.site_code);
      const docNum = formatDocumentNumber("JE", ctx.entity.site_code, seq);
      const attribution = buildServerDocumentAttribution({
        documentNumber: docNum,
        entity: ctx.entity,
        actor: ctx.actor,
        nowUtcIso,
        markApproved: true,
      });

      const stored: StoredJournalEntry = {
        id: entryId,
        accountingEntityId: aeId,
        documentNumber: docNum,
        entryNumber: seq,
        fiscalPeriodId: period.id,
        entryDate: payload.entry_date,
        description: payload.description.trim(),
        reversalOfId: null,
        lines: normalizedLines,
        attribution,
      };
      repo.journalEntries.set(entryId, stored);

      const data = JournalEntryOutputSchema.parse({
        id: stored.id,
        document_number: stored.documentNumber,
        entry_number: stored.entryNumber,
        fiscal_period_id: stored.fiscalPeriodId,
        entry_date: stored.entryDate,
        description: stored.description,
        reversal_of_id: null,
        replayed: false,
        lines: stored.lines.map((l) => ({
          line_no: l.lineNo,
          account_id: l.accountId,
          currency_code: l.currencyCode,
          amount_minor: l.amountMinor.toString(),
          exchange_rate: l.exchangeRate,
          base_amount_minor: l.baseAmountMinor.toString(),
          memo: l.memo,
        })),
        attribution,
      });

      const responseBody = {
        ok: true as const,
        command_id: commandId,
        resource_id: stored.id,
        result_version: 1,
        operation_state: "CLOUD_POSTED" as const,
        attribution,
        data,
        effects: [{ type: "journal_entry.posted", resource_id: stored.id }],
        meta,
      };

      repo.idempotencyRecords.set(idemComposite, {
        accountingEntityId: aeId,
        key: idempotencyKey,
        requestHash,
        requestHashVersion: REQUEST_HASH_VERSION,
        resourceId: stored.id,
        actorPrincipalId: ctx.actor.user_id,
        responseBody,
      });

      return { statusCode: 201, body: responseBody };
    },

    async reverseJournalEntry({ ctx, commandId, entryId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      const idemComposite = `${aeId}|${idempotencyKey}`;
      const existingIdem = repo.idempotencyRecords.get(idemComposite);
      if (existingIdem) {
        assertIdempotencyActorMatches(
          existingIdem.actorPrincipalId ?? extractActorPrincipalIdFromBody(existingIdem.responseBody),
          ctx.actor.user_id
        );
        assertIdempotencyHashMatches({
          storedHash: existingIdem.requestHash,
          incomingHash: requestHash,
          requestHashVersion: existingIdem.requestHashVersion,
        });
        const replayedData = {
          ...(existingIdem.responseBody["data"] as Record<string, unknown>),
          replayed: true,
        };
        return { statusCode: 200, body: { ...existingIdem.responseBody, data: replayedData } };
      }

      const original = repo.journalEntries.get(entryId);
      if (!original || original.accountingEntityId !== aeId) {
        throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Original journal entry not found.", {
          resource_type: "journal_entry",
        });
      }
      if (original.reversalOfId !== null) {
        throw new MizanApiError("CONFLICT", "Cannot reverse an entry that is already a reversal.", {
          conflict_reason: "DOUBLE_REVERSAL_FORBIDDEN",
        });
      }
      if (repo.reversalsByOriginalId.has(original.id)) {
        throw new MizanApiError("CONFLICT", "Journal entry has already been reversed.", {
          conflict_reason: "ALREADY_REVERSED",
        });
      }
      if (payload.reversal_date < original.entryDate) {
        throw new MizanApiError("VALIDATION_FAILED", "Reversal date cannot precede original entry date.", {
          field_errors: [
            {
              path: "payload.reversal_date",
              code: "REVERSAL_DATE_BEFORE_ORIGINAL",
              message: `Must be on or after ${original.entryDate}.`,
            },
          ],
        });
      }

      const period = repo.periods.get(payload.fiscal_period_id);
      if (!period || period.accountingEntityId !== aeId) {
        throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fiscal period not found.");
      }
      if (period.status !== "open") {
        throw new MizanApiError("PERIOD_CLOSED", "Cannot post reversal into a closed/locked fiscal period.", {
          period_id: period.id,
          period_status: period.status,
          accounting_date: payload.reversal_date,
        });
      }

      const mirrorLines = buildExactReversalLines(original.lines).map((l, idx) => ({
        ...l,
        lineNo: idx + 1,
        memo: `Reversal of ${original.documentNumber}: ${payload.reason.trim()}`,
      }));

      const reversalId = randomUUID();
      const seq = repo.nextSequenceNumber(aeId, "JE", ctx.entity.site_code);
      const docNum = formatDocumentNumber("JE", ctx.entity.site_code, seq);
      const attribution = buildServerDocumentAttribution({
        documentNumber: docNum,
        entity: ctx.entity,
        actor: ctx.actor,
        nowUtcIso,
        markApproved: true,
      });

      const stored: StoredJournalEntry = {
        id: reversalId,
        accountingEntityId: aeId,
        documentNumber: docNum,
        entryNumber: seq,
        fiscalPeriodId: period.id,
        entryDate: payload.reversal_date,
        description: `Reversal (${original.documentNumber}): ${payload.reason.trim()}`,
        reversalOfId: original.id,
        lines: mirrorLines,
        attribution,
      };
      repo.journalEntries.set(reversalId, stored);
      repo.reversalsByOriginalId.set(original.id, reversalId);

      const data = JournalEntryOutputSchema.parse({
        id: stored.id,
        document_number: stored.documentNumber,
        entry_number: stored.entryNumber,
        fiscal_period_id: stored.fiscalPeriodId,
        entry_date: stored.entryDate,
        description: stored.description,
        reversal_of_id: stored.reversalOfId,
        replayed: false,
        lines: stored.lines.map((l) => ({
          line_no: l.lineNo,
          account_id: l.accountId,
          currency_code: l.currencyCode,
          amount_minor: l.amountMinor.toString(),
          exchange_rate: l.exchangeRate,
          base_amount_minor: l.baseAmountMinor.toString(),
          memo: l.memo,
        })),
        attribution,
      });

      const responseBody = {
        ok: true as const,
        command_id: commandId,
        resource_id: stored.id,
        result_version: 1,
        operation_state: "CLOUD_POSTED" as const,
        attribution,
        data,
        effects: [{ type: "journal_entry.reversed", resource_id: original.id }],
        meta,
      };

      repo.idempotencyRecords.set(idemComposite, {
        accountingEntityId: aeId,
        key: idempotencyKey,
        requestHash,
        requestHashVersion: REQUEST_HASH_VERSION,
        resourceId: stored.id,
        actorPrincipalId: ctx.actor.user_id,
        responseBody,
      });

      return { statusCode: 201, body: responseBody };
    },

    async createSalesInvoice({ ctx, commandId, executionMode, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      const idemComposite = `${aeId}|${idempotencyKey}`;
      const existingIdem = repo.idempotencyRecords.get(idemComposite);
      if (existingIdem) {
        assertIdempotencyActorMatches(
          existingIdem.actorPrincipalId ?? extractActorPrincipalIdFromBody(existingIdem.responseBody),
          ctx.actor.user_id
        );
        assertIdempotencyHashMatches({
          storedHash: existingIdem.requestHash,
          incomingHash: requestHash,
          requestHashVersion: existingIdem.requestHashVersion,
        });
        return { statusCode: 200, body: existingIdem.responseBody };
      }

      let subtotal = 0n;
      let taxTotal = 0n;
      let totalCost = 0n;
      for (const line of payload.lines) {
        const qtyScaled = parseBigIntMinorString(line.quantity_scaled, "quantity_scaled");
        const unitPrice = parseBigIntMinorString(line.unit_price_minor, "unit_price_minor");
        const lineGross = computeLineGrossMinor(qtyScaled, unitPrice, line.unit_scale);
        const lineTax = computeTaxMinor(lineGross, line.tax_rate_bps);
        subtotal = safeAdd(subtotal, lineGross);
        taxTotal = safeAdd(taxTotal, lineTax);
        if (line.unit_cost_minor !== undefined) {
          const unitCost = parseBigIntMinorString(line.unit_cost_minor, "unit_cost_minor");
          totalCost = safeAdd(totalCost, computeLineGrossMinor(qtyScaled, unitCost, line.unit_scale));
        }
      }
      const grandTotal = safeAdd(subtotal, taxTotal);
      const grossMargin = safeSubtract(subtotal, totalCost);

      const invoiceId = randomUUID();
      const seq = repo.nextSequenceNumber(aeId, "SINV", ctx.entity.site_code);
      const docNum = formatDocumentNumber("SINV", ctx.entity.site_code, seq);
      const attribution = buildServerDocumentAttribution({
        documentNumber: docNum,
        entity: ctx.entity,
        actor: ctx.actor,
        nowUtcIso,
      });

      const isLocalDraft = executionMode === "CLOUD_LINKED_LOCAL_DRAFT";
      const fullRecord: Record<string, unknown> = {
        id: invoiceId,
        document_number: docNum,
        status: "draft",
        party_id: payload.party_id,
        issue_date: payload.issue_date,
        due_date: payload.due_date,
        currency_code: payload.currency_code,
        subtotal_minor: subtotal.toString(),
        tax_total_minor: taxTotal.toString(),
        grand_total_minor: grandTotal.toString(),
        total_cost_minor: totalCost.toString(),
        gross_margin_minor: grossMargin.toString(),
        attribution,
        created_at_utc: nowUtcIso,
      };

      repo.salesInvoices.set(invoiceId, fullRecord);
      const projected = SalesInvoiceOutputSchema.parse(projectSensitiveFields(ctx.actor.role_code, fullRecord));

      const responseBody = {
        ok: true as const,
        command_id: commandId,
        resource_id: invoiceId,
        result_version: 1,
        operation_state: isLocalDraft ? ("LOCAL_DRAFT_STORED" as const) : ("SERVER_ACCEPTED" as const),
        attribution,
        data: projected,
        effects: [{ type: "sales_invoice.draft_saved", resource_id: invoiceId }],
        meta,
      };

      repo.idempotencyRecords.set(idemComposite, {
        accountingEntityId: aeId,
        key: idempotencyKey,
        requestHash,
        requestHashVersion: REQUEST_HASH_VERSION,
        resourceId: invoiceId,
        actorPrincipalId: ctx.actor.user_id,
        responseBody,
      });

      return { statusCode: 201, body: responseBody };
    },

    async upsertProfileAvatar(params) {
      const stored: StoredMediaAsset = {
        id: params.assetId,
        scopeType: "user_avatar",
        accountingEntityId: null,
        ownerPrincipalId: params.principal.principalId,
        storageKey: params.storageKey,
        mimeType: params.mimeType,
        sizeBytes: params.sizeBytes,
        sha256Hex: params.sha256Hex,
        widthPx: params.widthPx,
        heightPx: params.heightPx,
        createdAtUtc: params.nowUtcIso,
      };
      repo.mediaAssets.set(stored.id, stored);
      return stored;
    },

    async upsertEntityLogo(params) {
      const stored: StoredMediaAsset = {
        id: params.assetId,
        scopeType: params.scopeType,
        accountingEntityId: params.ctx.entity.accounting_entity_id,
        ownerPrincipalId: params.ctx.actor.user_id,
        storageKey: params.storageKey,
        mimeType: params.mimeType,
        sizeBytes: params.sizeBytes,
        sha256Hex: params.sha256Hex,
        widthPx: params.widthPx,
        heightPx: params.heightPx,
        createdAtUtc: params.nowUtcIso,
      };
      repo.mediaAssets.set(stored.id, stored);
      return stored;
    },

    async getPrivateMediaAsset({ accountingEntityId, principalId, assetId }) {
      const asset = repo.mediaAssets.get(assetId);
      if (!asset) return null;
      if (asset.scopeType === "user_avatar") {
        return asset.ownerPrincipalId === principalId ? asset : null;
      }
      return asset.accountingEntityId === accountingEntityId ? asset : null;
    },

    async getProfileAvatar(principalId) {
      let latest: StoredMediaAsset | null = null;
      for (const asset of repo.mediaAssets.values()) {
        if (asset.scopeType === "user_avatar" && asset.ownerPrincipalId === principalId) {
          latest = asset;
        }
      }
      return latest;
    },

    async postDebitNote({ ctx, commandId, idempotencyKey, requestHash, payload, nowUtcIso, meta }) {
      const aeId = ctx.entity.accounting_entity_id;
      const idemKey = `${aeId}|${idempotencyKey}`;
      const existing = repo.idempotencyRecords.get(idemKey);
      if (existing) {
        assertIdempotencyActorMatches(
          existing.actorPrincipalId ?? extractActorPrincipalIdFromBody(existing.responseBody),
          ctx.actor.user_id
        );
        assertIdempotencyHashMatches({
          storedHash: existing.requestHash,
          incomingHash: requestHash,
          requestHashVersion: existing.requestHashVersion,
        });
        const replayedBody = {
          ...existing.responseBody,
          data: { ...(existing.responseBody["data"] as Record<string, unknown>), replayed: true },
        };
        return { statusCode: 200, body: replayedBody };
      }

      const baseCurr = repo.baseCurrencyCodeByEntity.get(aeId);
      if (!baseCurr) {
        throw new MizanApiError("VALIDATION_FAILED", "Base currency is not configured for this accounting entity.");
      }

      const period = repo.periods.get(payload.fiscal_period_id);
      if (!period || period.accountingEntityId !== aeId) {
        throw new MizanApiError("NOT_FOUND_OR_FORBIDDEN", "Fiscal period not found.");
      }
      if (period.status !== "open" || payload.issue_date < period.startDate || payload.issue_date > period.endDate) {
        throw new MizanApiError("PERIOD_CLOSED", "Cannot post debit note into a closed or out-of-range fiscal period.");
      }

      const apAcc = repo.accounts.get(payload.ap_account_id);
      const offsetAcc = repo.accounts.get(payload.offset_account_id);
      if (!apAcc || apAcc.accountingEntityId !== aeId || !apAcc.isPostable) {
        throw new MizanApiError("VALIDATION_FAILED", "AP account must exist and be postable.");
      }
      if (!offsetAcc || offsetAcc.accountingEntityId !== aeId || !offsetAcc.isPostable) {
        throw new MizanApiError("VALIDATION_FAILED", "Offset account must exist and be postable.");
      }
      if (payload.ap_account_id === payload.offset_account_id) {
        throw new MizanApiError("VALIDATION_FAILED", "ap_account_id and offset_account_id must differ.");
      }

      const amountMinor = parseBigIntMinorString(payload.amount_minor, "amount_minor");
      const rateNorm = normalizeExchangeRate(payload.exchange_rate);
      const baseAmountMinor = convertMinorToBase(
        amountMinor,
        rateNorm,
        apAcc.currencyMinorUnitScale,
        baseCurr.minorUnitScale
      );

      // Balanced Double-Entry: DR AP (+amountMinor, reduces AP liability), CR Offset (-amountMinor)
      const validatedLines: ValidatedPostingLine[] = [
        {
          accountId: payload.ap_account_id,
          currencyCode: payload.currency_code,
          amountMinor,
          exchangeRate: rateNorm,
          baseAmountMinor,
          isFxPosition: false,
        },
        {
          accountId: payload.offset_account_id,
          currencyCode: payload.currency_code,
          amountMinor: -amountMinor,
          exchangeRate: rateNorm,
          baseAmountMinor: -baseAmountMinor,
          isFxPosition: false,
        },
      ];
      validateDoubleEntryPostings(baseCurr.code, validatedLines);

      const jeSeq = repo.nextSequenceNumber(aeId, "JE", ctx.entity.site_code);
      const dnSeq = repo.nextSequenceNumber(aeId, "DN", ctx.entity.site_code);
      const jeDocNum = formatDocumentNumber("JE", ctx.entity.site_code, jeSeq);
      const dnDocNum = formatDocumentNumber("DN", ctx.entity.site_code, dnSeq);
      const jeId = randomUUID();
      const dnId = randomUUID();

      const jeAttribution = buildServerDocumentAttribution({
        documentNumber: jeDocNum,
        entity: ctx.entity,
        actor: ctx.actor,
        nowUtcIso,
      });
      const dnAttribution = buildServerDocumentAttribution({
        documentNumber: dnDocNum,
        entity: ctx.entity,
        actor: ctx.actor,
        nowUtcIso,
      });

      repo.journalEntries.set(jeId, {
        id: jeId,
        accountingEntityId: aeId,
        documentNumber: jeDocNum,
        entryNumber: jeSeq,
        fiscalPeriodId: payload.fiscal_period_id,
        entryDate: payload.issue_date,
        description: `Debit Note ${dnDocNum}: ${payload.reason}`,
        reversalOfId: null,
        lines: validatedLines.map((l, i) => ({
          ...l,
          lineNo: i + 1,
          memo: i === 0 ? `AP Reduction (${dnDocNum})` : payload.reason,
        })),
        attribution: jeAttribution,
      });

      const data = DebitNoteOutputSchema.parse({
        id: dnId,
        document_number: dnDocNum,
        party_link_id: payload.party_link_id,
        supplier_invoice_id: payload.supplier_invoice_id ?? null,
        fiscal_period_id: payload.fiscal_period_id,
        issue_date: payload.issue_date,
        currency_code: payload.currency_code,
        exchange_rate: rateNorm,
        amount_minor: amountMinor.toString(),
        base_amount_minor: baseAmountMinor.toString(),
        status: "posted",
        reason: payload.reason,
        journal_entry_id: jeId,
        replayed: false,
        attribution: dnAttribution,
      });

      const responseBody = {
        ok: true,
        command_id: commandId,
        resource_id: dnId,
        operation_state: "CLOUD_POSTED",
        data,
        attribution: dnAttribution,
        meta,
      };

      repo.idempotencyRecords.set(idemKey, {
        accountingEntityId: aeId,
        key: idempotencyKey,
        requestHash,
        requestHashVersion: REQUEST_HASH_VERSION,
        resourceId: dnId,
        actorPrincipalId: ctx.actor.user_id,
        responseBody,
      });

      return { statusCode: 201, body: responseBody };
    },

    async getSubledgerReconciliation({ accountingEntityId, nowUtcIso }) {
      // Fail-closed in-memory report: unmapped control accounts NEVER pretend to be reconciled
      const rows = (["AR", "AP", "INVENTORY", "CASH"] as const).map((code) => ({
        subledger_code: code,
        control_account_mapped: false,
        subledger_minor: "0",
        gl_minor: "0",
        variance_minor: "0",
        reconciled: false,
        fail_closed_reason: `Control account posting_map for ${code} is not configured.`,
      }));
      return SubledgerReconciliationReportSchema.parse({
        accounting_entity_id: accountingEntityId,
        generated_at_utc: nowUtcIso,
        overall_status: "UNRECONCILED_FAIL_CLOSED",
        rows,
      });
    },

    async getTrialBalance({ accountingEntityId }) {
      const totals = new Map<string, { account_id: string; currency_code: string; debit: bigint; credit: bigint; net_base: bigint }>();
      for (const je of repo.journalEntries.values()) {
        if (je.accountingEntityId !== accountingEntityId) continue;
        for (const l of je.lines) {
          const k = `${l.accountId}|${l.currencyCode}`;
          const cur = totals.get(k) ?? { account_id: l.accountId, currency_code: l.currencyCode, debit: 0n, credit: 0n, net_base: 0n };
          if (l.amountMinor > 0n) cur.debit = safeAdd(cur.debit, l.amountMinor);
          else cur.credit = safeAdd(cur.credit, -l.amountMinor);
          cur.net_base = safeAdd(cur.net_base, l.baseAmountMinor);
          totals.set(k, cur);
        }
      }
      return Array.from(totals.values()).map((r) => ({
        account_id: r.account_id,
        currency_code: r.currency_code,
        debit_minor: r.debit.toString(),
        credit_minor: r.credit.toString(),
        net_base_minor: r.net_base.toString(),
      }));
    },

    async listAuditEvents() {
      return [];
    },

    wave2b: createInMemoryWave2bPersistencePort(repo),
  };
}
