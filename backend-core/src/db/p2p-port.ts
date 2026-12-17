import type { z } from "zod";
import type { ResponseMeta } from "../contracts/error-catalog.js";
import type {
  ApplyPayableAllocationsPayloadSchema,
  ApproveStockTransferPayloadSchema,
  ApproveSupplierInvoicePayloadSchema,
  ApproveSupplierPaymentPayloadSchema,
  CancelStockTransferPayloadSchema,
  CreateGoodsReceiptPayloadSchema,
  CreatePurchaseReturnPayloadSchema,
  CreateStockAdjustmentPayloadSchema,
  CreateStockCountPayloadSchema,
  CreateStockTransferPayloadSchema,
  CreateSupplierDebitNotePayloadSchema,
  CreateSupplierInvoicePayloadSchema,
  CreateSupplierPayloadSchema,
  CreateSupplierPaymentPayloadSchema,
  DecideGoodsReceiptPayloadSchema,
  DispatchStockTransferPayloadSchema,
  DisputeOrVoidSupplierInvoicePayloadSchema,
  InspectGoodsReceiptPayloadSchema,
  MatchSupplierInvoicePayloadSchema,
  PostGoodsReceiptPayloadSchema,
  PostPurchaseReturnPayloadSchema,
  PostStockCountPayloadSchema,
  PostSupplierInvoicePayloadSchema,
  PostSupplierPaymentPayloadSchema,
  PreviewPayableAllocationPayloadSchema,
  ReceiveStockTransferPayloadSchema,
  RecordStockCountLinesPayloadSchema,
  RequestSupplierRemittanceChangePayloadSchema,
  ReverseGoodsReceiptPayloadSchema,
  ReviewOrApproveStockCountPayloadSchema,
  ReviewSupplierRemittanceChangePayloadSchema,
  SupplierLifecyclePayloadSchema,
  TransitionPurchaseReturnPayloadSchema,
  UpdateSupplierInvoiceDraftPayloadSchema,
  UpdateSupplierPayloadSchema,
  UpsertP2pMatchingTolerancesPayloadSchema,
} from "../contracts/p2p-schemas.js";
import type { TrustedRequestContext } from "../security/trusted-context.js";
import type { CommandExecutionResult } from "./persistence-port.js";

export type CreateSupplierPayload = z.infer<typeof CreateSupplierPayloadSchema>;
export type UpdateSupplierPayload = z.infer<typeof UpdateSupplierPayloadSchema>;
export type SupplierLifecyclePayload = z.infer<typeof SupplierLifecyclePayloadSchema>;
export type RequestSupplierRemittanceChangePayload = z.infer<typeof RequestSupplierRemittanceChangePayloadSchema>;
export type ReviewSupplierRemittanceChangePayload = z.infer<typeof ReviewSupplierRemittanceChangePayloadSchema>;
export type UpsertP2pMatchingTolerancesPayload = z.infer<typeof UpsertP2pMatchingTolerancesPayloadSchema>;
export type CreateGoodsReceiptPayload = z.infer<typeof CreateGoodsReceiptPayloadSchema>;
export type InspectGoodsReceiptPayload = z.infer<typeof InspectGoodsReceiptPayloadSchema>;
export type DecideGoodsReceiptPayload = z.infer<typeof DecideGoodsReceiptPayloadSchema>;
export type PostGoodsReceiptPayload = z.infer<typeof PostGoodsReceiptPayloadSchema>;
export type ReverseGoodsReceiptPayload = z.infer<typeof ReverseGoodsReceiptPayloadSchema>;
export type CreateSupplierInvoicePayload = z.infer<typeof CreateSupplierInvoicePayloadSchema>;
export type UpdateSupplierInvoiceDraftPayload = z.infer<typeof UpdateSupplierInvoiceDraftPayloadSchema>;
export type MatchSupplierInvoicePayload = z.infer<typeof MatchSupplierInvoicePayloadSchema>;
export type ApproveSupplierInvoicePayload = z.infer<typeof ApproveSupplierInvoicePayloadSchema>;
export type PostSupplierInvoicePayload = z.infer<typeof PostSupplierInvoicePayloadSchema>;
export type DisputeOrVoidSupplierInvoicePayload = z.infer<typeof DisputeOrVoidSupplierInvoicePayloadSchema>;
export type CreatePurchaseReturnPayload = z.infer<typeof CreatePurchaseReturnPayloadSchema>;
export type TransitionPurchaseReturnPayload = z.infer<typeof TransitionPurchaseReturnPayloadSchema>;
export type PostPurchaseReturnPayload = z.infer<typeof PostPurchaseReturnPayloadSchema>;
export type CreateSupplierDebitNotePayload = z.infer<typeof CreateSupplierDebitNotePayloadSchema>;
export type CreateSupplierPaymentPayload = z.infer<typeof CreateSupplierPaymentPayloadSchema>;
export type ApproveSupplierPaymentPayload = z.infer<typeof ApproveSupplierPaymentPayloadSchema>;
export type PostSupplierPaymentPayload = z.infer<typeof PostSupplierPaymentPayloadSchema>;
export type PreviewPayableAllocationPayload = z.infer<typeof PreviewPayableAllocationPayloadSchema>;
export type ApplyPayableAllocationsPayload = z.infer<typeof ApplyPayableAllocationsPayloadSchema>;
export type CreateStockTransferPayload = z.infer<typeof CreateStockTransferPayloadSchema>;
export type ApproveStockTransferPayload = z.infer<typeof ApproveStockTransferPayloadSchema>;
export type DispatchStockTransferPayload = z.infer<typeof DispatchStockTransferPayloadSchema>;
export type ReceiveStockTransferPayload = z.infer<typeof ReceiveStockTransferPayloadSchema>;
export type CancelStockTransferPayload = z.infer<typeof CancelStockTransferPayloadSchema>;
export type CreateStockCountPayload = z.infer<typeof CreateStockCountPayloadSchema>;
export type RecordStockCountLinesPayload = z.infer<typeof RecordStockCountLinesPayloadSchema>;
export type ReviewOrApproveStockCountPayload = z.infer<typeof ReviewOrApproveStockCountPayloadSchema>;
export type PostStockCountPayload = z.infer<typeof PostStockCountPayloadSchema>;
export type CreateStockAdjustmentPayload = z.infer<typeof CreateStockAdjustmentPayloadSchema>;

export interface P2pCommandBase<TPayload> {
  readonly ctx: TrustedRequestContext;
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly expectedVersion?: number;
  readonly payload: TPayload;
  readonly nowUtcIso: string;
  readonly meta: ResponseMeta;
}

export interface MizanP2pPersistencePort {
  // A. Suppliers & Remittance Maker-Checker
  listSuppliers(params: {
    readonly ctx: TrustedRequestContext;
    readonly search?: string;
    readonly status?: string;
  }): Promise<readonly Record<string, unknown>[]>;
  getSupplier(params: {
    readonly ctx: TrustedRequestContext;
    readonly supplierId: string;
  }): Promise<Record<string, unknown> | null>;
  createSupplier(params: P2pCommandBase<CreateSupplierPayload>): Promise<CommandExecutionResult>;
  updateSupplier(params: P2pCommandBase<UpdateSupplierPayload> & { readonly supplierId: string }): Promise<CommandExecutionResult>;
  transitionSupplierLifecycle(
    params: P2pCommandBase<SupplierLifecyclePayload> & { readonly supplierId: string }
  ): Promise<CommandExecutionResult>;
  requestRemittanceChange(
    params: P2pCommandBase<RequestSupplierRemittanceChangePayload> & { readonly supplierId: string }
  ): Promise<CommandExecutionResult>;
  reviewRemittanceChange(
    params: P2pCommandBase<ReviewSupplierRemittanceChangePayload> & { readonly requestId: string }
  ): Promise<CommandExecutionResult>;
  getSupplierStatement(params: {
    readonly ctx: TrustedRequestContext;
    readonly supplierId: string;
  }): Promise<Record<string, unknown>>;

  // B. Matching Tolerances Config
  getMatchingTolerances(params: { readonly ctx: TrustedRequestContext }): Promise<Record<string, unknown>>;
  upsertMatchingTolerances(params: P2pCommandBase<UpsertP2pMatchingTolerancesPayload>): Promise<CommandExecutionResult>;

  // C. Goods Receipts
  listGoodsReceipts(params: {
    readonly ctx: TrustedRequestContext;
    readonly status?: string;
    readonly partyLinkId?: string;
  }): Promise<readonly Record<string, unknown>[]>;
  getGoodsReceipt(params: {
    readonly ctx: TrustedRequestContext;
    readonly receiptId: string;
  }): Promise<Record<string, unknown> | null>;
  createGoodsReceipt(params: P2pCommandBase<CreateGoodsReceiptPayload>): Promise<CommandExecutionResult>;
  inspectGoodsReceipt(
    params: P2pCommandBase<InspectGoodsReceiptPayload> & { readonly receiptId: string }
  ): Promise<CommandExecutionResult>;
  decideGoodsReceipt(
    params: P2pCommandBase<DecideGoodsReceiptPayload> & { readonly receiptId: string }
  ): Promise<CommandExecutionResult>;
  postGoodsReceipt(
    params: P2pCommandBase<PostGoodsReceiptPayload> & { readonly receiptId: string }
  ): Promise<CommandExecutionResult>;
  reverseGoodsReceipt(
    params: P2pCommandBase<ReverseGoodsReceiptPayload> & { readonly receiptId: string }
  ): Promise<CommandExecutionResult>;

  // D. Supplier Invoices
  listSupplierInvoices(params: {
    readonly ctx: TrustedRequestContext;
    readonly status?: string;
    readonly partyLinkId?: string;
  }): Promise<readonly Record<string, unknown>[]>;
  getSupplierInvoice(params: {
    readonly ctx: TrustedRequestContext;
    readonly invoiceId: string;
  }): Promise<Record<string, unknown> | null>;
  createSupplierInvoice(params: P2pCommandBase<CreateSupplierInvoicePayload>): Promise<CommandExecutionResult>;
  updateSupplierInvoiceDraft(
    params: P2pCommandBase<UpdateSupplierInvoiceDraftPayload> & { readonly invoiceId: string }
  ): Promise<CommandExecutionResult>;
  matchSupplierInvoice(
    params: P2pCommandBase<MatchSupplierInvoicePayload> & { readonly invoiceId: string }
  ): Promise<CommandExecutionResult>;
  approveSupplierInvoice(
    params: P2pCommandBase<ApproveSupplierInvoicePayload> & { readonly invoiceId: string }
  ): Promise<CommandExecutionResult>;
  postSupplierInvoice(
    params: P2pCommandBase<PostSupplierInvoicePayload> & { readonly invoiceId: string }
  ): Promise<CommandExecutionResult>;
  disputeOrVoidSupplierInvoice(
    params: P2pCommandBase<DisputeOrVoidSupplierInvoicePayload> & { readonly invoiceId: string }
  ): Promise<CommandExecutionResult>;

  // E. Purchase Returns & Supplier Debit Notes
  listPurchaseReturns(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  getPurchaseReturn(params: {
    readonly ctx: TrustedRequestContext;
    readonly returnId: string;
  }): Promise<Record<string, unknown> | null>;
  createPurchaseReturn(params: P2pCommandBase<CreatePurchaseReturnPayload>): Promise<CommandExecutionResult>;
  transitionPurchaseReturn(
    params: P2pCommandBase<TransitionPurchaseReturnPayload> & { readonly returnId: string }
  ): Promise<CommandExecutionResult>;
  postPurchaseReturn(
    params: P2pCommandBase<PostPurchaseReturnPayload> & { readonly returnId: string }
  ): Promise<CommandExecutionResult>;
  listSupplierDebitNotes(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  createSupplierDebitNote(params: P2pCommandBase<CreateSupplierDebitNotePayload>): Promise<CommandExecutionResult>;

  // F. Supplier Payments, Payables Aging & Payable Allocations
  listPayments(params: {
    readonly ctx: TrustedRequestContext;
    readonly partyLinkId?: string;
  }): Promise<readonly Record<string, unknown>[]>;
  getPayment(params: {
    readonly ctx: TrustedRequestContext;
    readonly paymentId: string;
  }): Promise<Record<string, unknown> | null>;
  createSupplierPayment(params: P2pCommandBase<CreateSupplierPaymentPayload>): Promise<CommandExecutionResult>;
  approveSupplierPayment(
    params: P2pCommandBase<ApproveSupplierPaymentPayload> & { readonly paymentId: string }
  ): Promise<CommandExecutionResult>;
  postSupplierPayment(
    params: P2pCommandBase<PostSupplierPaymentPayload> & { readonly paymentId: string }
  ): Promise<CommandExecutionResult>;
  getPayablesAging(params: {
    readonly ctx: TrustedRequestContext;
    readonly asOfDate?: string;
    readonly partyLinkId?: string;
  }): Promise<Record<string, unknown>>;
  listPayableAllocations(params: {
    readonly ctx: TrustedRequestContext;
    readonly paymentId?: string;
    readonly supplierInvoiceId?: string;
  }): Promise<readonly Record<string, unknown>[]>;
  previewPayableAllocations(params: {
    readonly ctx: TrustedRequestContext;
    readonly payload: PreviewPayableAllocationPayload;
  }): Promise<Record<string, unknown>>;
  applyPayableAllocations(params: P2pCommandBase<ApplyPayableAllocationsPayload>): Promise<CommandExecutionResult>;

  // G. Stock Transfers
  listStockTransfers(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  getStockTransfer(params: {
    readonly ctx: TrustedRequestContext;
    readonly transferId: string;
  }): Promise<Record<string, unknown> | null>;
  createStockTransfer(params: P2pCommandBase<CreateStockTransferPayload>): Promise<CommandExecutionResult>;
  approveStockTransfer(
    params: P2pCommandBase<ApproveStockTransferPayload> & { readonly transferId: string }
  ): Promise<CommandExecutionResult>;
  dispatchStockTransfer(
    params: P2pCommandBase<DispatchStockTransferPayload> & { readonly transferId: string }
  ): Promise<CommandExecutionResult>;
  receiveStockTransfer(
    params: P2pCommandBase<ReceiveStockTransferPayload> & { readonly transferId: string }
  ): Promise<CommandExecutionResult>;
  cancelStockTransfer(
    params: P2pCommandBase<CancelStockTransferPayload> & { readonly transferId: string }
  ): Promise<CommandExecutionResult>;

  // H. Stock Counts & Stock Adjustments
  listStockCounts(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  getStockCount(params: {
    readonly ctx: TrustedRequestContext;
    readonly countId: string;
  }): Promise<Record<string, unknown> | null>;
  createStockCount(params: P2pCommandBase<CreateStockCountPayload>): Promise<CommandExecutionResult>;
  recordStockCountLines(
    params: P2pCommandBase<RecordStockCountLinesPayload> & { readonly countId: string }
  ): Promise<CommandExecutionResult>;
  reviewOrApproveStockCount(
    params: P2pCommandBase<ReviewOrApproveStockCountPayload> & { readonly countId: string }
  ): Promise<CommandExecutionResult>;
  postStockCount(
    params: P2pCommandBase<PostStockCountPayload> & { readonly countId: string }
  ): Promise<CommandExecutionResult>;
  listStockAdjustments(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  createAndPostStockAdjustment(params: P2pCommandBase<CreateStockAdjustmentPayload>): Promise<CommandExecutionResult>;

  // I. Stock Card & Inventory Valuation (FIFO / WAVG)
  getStockCard(params: {
    readonly ctx: TrustedRequestContext;
    readonly warehouseId?: string;
    readonly itemId?: string;
  }): Promise<Record<string, unknown>>;
  getInventoryValuation(params: {
    readonly ctx: TrustedRequestContext;
    readonly warehouseId?: string;
    readonly itemId?: string;
  }): Promise<Record<string, unknown>>;
}
