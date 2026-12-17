import type { z } from "zod";
import type {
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
import type { ResponseMeta } from "../contracts/error-catalog.js";
import type { TrustedRequestContext } from "../security/trusted-context.js";
import type { CommandExecutionResult } from "./persistence-port.js";

export interface Batch3CommandBase<TPayload> {
  readonly ctx: TrustedRequestContext;
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly expectedVersion?: number;
  readonly payload: TPayload;
  readonly nowUtcIso: string;
  readonly meta: ResponseMeta;
}

export interface MizanBatch3PersistencePort {
  // 1. Treasury & Bank Reconciliation
  listCashAccounts(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  createCashAccount(params: Batch3CommandBase<z.infer<typeof CreateCashAccountPayloadSchema>>): Promise<CommandExecutionResult>;
  listBankAccounts(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  createBankAccount(params: Batch3CommandBase<z.infer<typeof CreateBankAccountPayloadSchema>>): Promise<CommandExecutionResult>;

  listTreasuryTransfers(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  createTreasuryTransfer(params: Batch3CommandBase<z.infer<typeof CreateTreasuryTransferPayloadSchema>>): Promise<CommandExecutionResult>;
  postTreasuryTransfer(params: Batch3CommandBase<z.infer<typeof PostTreasuryTransferPayloadSchema>> & { readonly transferId: string }): Promise<CommandExecutionResult>;
  reverseTreasuryTransfer(params: Batch3CommandBase<z.infer<typeof ReverseTreasuryTransferPayloadSchema>> & { readonly transferId: string }): Promise<CommandExecutionResult>;

  listBankStatementImports(params: { readonly ctx: TrustedRequestContext; readonly bankAccountId?: string }): Promise<readonly Record<string, unknown>[]>;
  importBankStatement(params: Batch3CommandBase<z.infer<typeof ImportBankStatementPayloadSchema>>): Promise<CommandExecutionResult>;
  listBankReconciliations(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  getBankReconciliation(params: { readonly ctx: TrustedRequestContext; readonly sessionId: string }): Promise<Record<string, unknown> | null>;
  createBankReconciliationSession(params: Batch3CommandBase<z.infer<typeof CreateBankReconciliationSessionPayloadSchema>>): Promise<CommandExecutionResult>;
  matchBankStatementLine(params: Batch3CommandBase<z.infer<typeof MatchBankStatementLinePayloadSchema>> & { readonly sessionId: string }): Promise<CommandExecutionResult>;
  unmatchBankStatementLine(params: Batch3CommandBase<z.infer<typeof UnmatchBankStatementPayloadSchema>> & { readonly sessionId: string }): Promise<CommandExecutionResult>;
  createBankReconciliationAdjustment(params: Batch3CommandBase<z.infer<typeof CreateBankReconciliationAdjustmentPayloadSchema>> & { readonly sessionId: string }): Promise<CommandExecutionResult>;
  transitionBankReconciliation(params: Batch3CommandBase<z.infer<typeof TransitionBankReconciliationPayloadSchema>> & { readonly sessionId: string }): Promise<CommandExecutionResult>;

  // 2. Operating Expenses
  listExpenses(params: { readonly ctx: TrustedRequestContext; readonly status?: string }): Promise<readonly Record<string, unknown>[]>;
  getExpense(params: { readonly ctx: TrustedRequestContext; readonly expenseId: string }): Promise<Record<string, unknown> | null>;
  createExpenseClaim(params: Batch3CommandBase<z.infer<typeof CreateExpenseClaimPayloadSchema>>): Promise<CommandExecutionResult>;
  transitionExpenseClaim(params: Batch3CommandBase<z.infer<typeof TransitionExpenseClaimPayloadSchema>> & { readonly expenseId: string }): Promise<CommandExecutionResult>;
  reimburseExpenseClaim(params: Batch3CommandBase<z.infer<typeof ReimburseExpenseClaimPayloadSchema>> & { readonly expenseId: string }): Promise<CommandExecutionResult>;
  reverseExpenseClaim(params: Batch3CommandBase<z.infer<typeof ReverseExpenseClaimPayloadSchema>> & { readonly expenseId: string }): Promise<CommandExecutionResult>;

  // 3. Fixed Assets & Depreciation
  listFixedAssetCategories(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  createFixedAssetCategory(params: Batch3CommandBase<z.infer<typeof CreateFixedAssetCategoryPayloadSchema>>): Promise<CommandExecutionResult>;
  listFixedAssets(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  getFixedAsset(params: { readonly ctx: TrustedRequestContext; readonly assetId: string }): Promise<Record<string, unknown> | null>;
  createFixedAsset(params: Batch3CommandBase<z.infer<typeof CreateFixedAssetPayloadSchema>>): Promise<CommandExecutionResult>;
  capitalizeFixedAsset(params: Batch3CommandBase<z.infer<typeof CapitalizeFixedAssetPayloadSchema>> & { readonly assetId: string }): Promise<CommandExecutionResult>;
  transitionFixedAssetStatus(params: Batch3CommandBase<z.infer<typeof TransitionFixedAssetStatusPayloadSchema>> & { readonly assetId: string }): Promise<CommandExecutionResult>;
  disposeFixedAsset(params: Batch3CommandBase<z.infer<typeof DisposeFixedAssetPayloadSchema>> & { readonly assetId: string }): Promise<CommandExecutionResult>;
  getFixedAssetsReconciliation(params: { readonly ctx: TrustedRequestContext }): Promise<Record<string, unknown>>;

  listDepreciationRuns(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  getDepreciationRun(params: { readonly ctx: TrustedRequestContext; readonly runId: string }): Promise<Record<string, unknown> | null>;
  createDepreciationRun(params: Batch3CommandBase<z.infer<typeof CreateDepreciationRunPayloadSchema>>): Promise<CommandExecutionResult>;
  transitionDepreciationRun(params: Batch3CommandBase<z.infer<typeof TransitionDepreciationRunPayloadSchema>> & { readonly runId: string }): Promise<CommandExecutionResult>;
  reverseDepreciationRun(params: Batch3CommandBase<z.infer<typeof ReverseDepreciationRunPayloadSchema>> & { readonly runId: string }): Promise<CommandExecutionResult>;

  // 4. FX Rates & Revaluation
  listExchangeRates(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  listExchangeRateProposals(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  proposeExchangeRate(params: Batch3CommandBase<z.infer<typeof ProposeExchangeRatePayloadSchema>>): Promise<CommandExecutionResult>;
  reviewExchangeRateProposal(params: Batch3CommandBase<z.infer<typeof ReviewExchangeRateProposalPayloadSchema>> & { readonly proposalId: string }): Promise<CommandExecutionResult>;

  listFxRevaluationBatches(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  getFxRevaluationBatch(params: { readonly ctx: TrustedRequestContext; readonly batchId: string }): Promise<Record<string, unknown> | null>;
  createFxRevaluationBatch(params: Batch3CommandBase<z.infer<typeof CreateFxRevaluationBatchPayloadSchema>>): Promise<CommandExecutionResult>;
  transitionFxRevaluationBatch(params: Batch3CommandBase<z.infer<typeof TransitionFxRevaluationBatchPayloadSchema>> & { readonly batchId: string }): Promise<CommandExecutionResult>;
  reverseFxRevaluationBatch(params: Batch3CommandBase<z.infer<typeof ReverseFxRevaluationBatchPayloadSchema>> & { readonly batchId: string }): Promise<CommandExecutionResult>;

  // 5. Fiscal Period Close, Annual Close, Lock & Audited Reopen
  listFiscalPeriodsDetail(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  previewFiscalPeriodClose(params: { readonly ctx: TrustedRequestContext; readonly periodId: string }): Promise<Record<string, unknown>>;
  closeFiscalPeriod(params: Batch3CommandBase<z.infer<typeof CloseFiscalPeriodPayloadSchema>> & { readonly periodId: string }): Promise<CommandExecutionResult>;
  annualCloseFiscalPeriod(params: Batch3CommandBase<z.infer<typeof AnnualCloseFiscalPeriodPayloadSchema>> & { readonly periodId: string }): Promise<CommandExecutionResult>;
  requestReopenFiscalPeriod(params: Batch3CommandBase<z.infer<typeof RequestReopenFiscalPeriodPayloadSchema>> & { readonly periodId: string }): Promise<CommandExecutionResult>;
  reopenFiscalPeriod(params: Batch3CommandBase<z.infer<typeof ReopenFiscalPeriodPayloadSchema>> & { readonly periodId: string }): Promise<CommandExecutionResult>;
  lockFiscalPeriod(params: Batch3CommandBase<z.infer<typeof LockFiscalPeriodPayloadSchema>> & { readonly periodId: string }): Promise<CommandExecutionResult>;

  // 6. Core Financial Reports & Audited Safe CSV Export
  getExtendedTrialBalance(params: {
    readonly ctx: TrustedRequestContext;
    readonly fiscalPeriodId?: string;
    readonly startDate?: string;
    readonly endDate?: string;
    readonly asOfDate?: string;
  }): Promise<Record<string, unknown>>;
  getIncomeStatement(params: {
    readonly ctx: TrustedRequestContext;
    readonly fiscalPeriodId?: string;
    readonly startDate?: string;
    readonly endDate?: string;
  }): Promise<Record<string, unknown>>;
  getBalanceSheet(params: {
    readonly ctx: TrustedRequestContext;
    readonly asOfDate?: string;
    readonly fiscalPeriodId?: string;
  }): Promise<Record<string, unknown>>;
  getGeneralLedgerStatement(params: {
    readonly ctx: TrustedRequestContext;
    readonly accountId?: string;
    readonly startDate?: string;
    readonly endDate?: string;
  }): Promise<Record<string, unknown>>;
  getCashFlowStatement(params: {
    readonly ctx: TrustedRequestContext;
    readonly startDate?: string;
    readonly endDate?: string;
    readonly fiscalPeriodId?: string;
  }): Promise<Record<string, unknown>>;
  exportFinancialReportCsv(params: {
    readonly ctx: TrustedRequestContext;
    readonly query: z.infer<typeof FinancialReportExportCsvPayloadSchema>;
    readonly requestId: string;
    readonly nowUtcIso: string;
  }): Promise<{ readonly filename: string; readonly csvContent: string; readonly rowCount: number }>;
}
