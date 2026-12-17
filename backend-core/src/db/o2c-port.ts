import type { z } from "zod";
import type { ResponseMeta } from "../contracts/error-catalog.js";
import type {
  ApplyAllocationsPayloadSchema,
  CreateCashReceiptDraftPayloadSchema,
  CreateCustomerPayloadSchema,
  CreateItemPayloadSchema,
  CreateSalesReturnPayloadSchema,
  CreateUomPayloadSchema,
  CreateWarehousePayloadSchema,
  CustomerLifecyclePayloadSchema,
  EntityContextOutputSchema,
  ItemLifecyclePayloadSchema,
  PostCashReceiptPayloadSchema,
  PostSalesInvoicePayloadSchema,
  PostSalesReturnPayloadSchema,
  UpdateCashReceiptDraftPayloadSchema,
  UpdateCustomerPayloadSchema,
  UpdateItemPayloadSchema,
  UpdateSalesInvoiceDraftPayloadSchema,
  UpdateSalesReturnDraftPayloadSchema,
  UpdateWarehousePayloadSchema,
  ValidateSalesInvoicePayloadSchema,
  WarehouseLifecyclePayloadSchema,
} from "../contracts/o2c-schemas.js";
import type { TrustedRequestContext } from "../security/trusted-context.js";
import type { CommandExecutionResult } from "./persistence-port.js";

export type EntityContextOutput = z.infer<typeof EntityContextOutputSchema>;
export type CreateCustomerPayload = z.infer<typeof CreateCustomerPayloadSchema>;
export type UpdateCustomerPayload = z.infer<typeof UpdateCustomerPayloadSchema>;
export type CustomerLifecyclePayload = z.infer<typeof CustomerLifecyclePayloadSchema>;
export type CreateUomPayload = z.infer<typeof CreateUomPayloadSchema>;
export type CreateItemPayload = z.infer<typeof CreateItemPayloadSchema>;
export type UpdateItemPayload = z.infer<typeof UpdateItemPayloadSchema>;
export type ItemLifecyclePayload = z.infer<typeof ItemLifecyclePayloadSchema>;
export type CreateWarehousePayload = z.infer<typeof CreateWarehousePayloadSchema>;
export type UpdateWarehousePayload = z.infer<typeof UpdateWarehousePayloadSchema>;
export type WarehouseLifecyclePayload = z.infer<typeof WarehouseLifecyclePayloadSchema>;
export type UpdateSalesInvoiceDraftPayload = z.infer<typeof UpdateSalesInvoiceDraftPayloadSchema>;
export type ValidateSalesInvoicePayload = z.infer<typeof ValidateSalesInvoicePayloadSchema>;
export type PostSalesInvoicePayload = z.infer<typeof PostSalesInvoicePayloadSchema>;
export type CreateSalesReturnPayload = z.infer<typeof CreateSalesReturnPayloadSchema>;
export type UpdateSalesReturnDraftPayload = z.infer<typeof UpdateSalesReturnDraftPayloadSchema>;
export type PostSalesReturnPayload = z.infer<typeof PostSalesReturnPayloadSchema>;
export type CreateCashReceiptDraftPayload = z.infer<typeof CreateCashReceiptDraftPayloadSchema>;
export type UpdateCashReceiptDraftPayload = z.infer<typeof UpdateCashReceiptDraftPayloadSchema>;
export type PostCashReceiptPayload = z.infer<typeof PostCashReceiptPayloadSchema>;
export type ApplyAllocationsPayload = z.infer<typeof ApplyAllocationsPayloadSchema>;

export interface O2cCommandBase<TPayload> {
  readonly ctx: TrustedRequestContext;
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly expectedVersion?: number;
  readonly payload: TPayload;
  readonly nowUtcIso: string;
  readonly meta: ResponseMeta;
}

export interface MizanO2cPersistencePort {
  getEntityContext(params: { readonly ctx: TrustedRequestContext }): Promise<EntityContextOutput>;

  // Customers
  listCustomers(params: { readonly ctx: TrustedRequestContext; readonly includeInactive?: boolean }): Promise<readonly Record<string, unknown>[]>;
  getCustomer(params: { readonly ctx: TrustedRequestContext; readonly customerId: string }): Promise<Record<string, unknown> | null>;
  createCustomer(params: O2cCommandBase<CreateCustomerPayload>): Promise<CommandExecutionResult>;
  updateCustomer(params: O2cCommandBase<UpdateCustomerPayload> & { readonly customerId: string }): Promise<CommandExecutionResult>;
  setCustomerActive(params: O2cCommandBase<CustomerLifecyclePayload> & { readonly customerId: string; readonly isActive: boolean }): Promise<CommandExecutionResult>;

  // UOMs & Items
  listUoms(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  createUom(params: O2cCommandBase<CreateUomPayload>): Promise<CommandExecutionResult>;
  listItems(params: { readonly ctx: TrustedRequestContext; readonly includeInactive?: boolean }): Promise<readonly Record<string, unknown>[]>;
  getItem(params: { readonly ctx: TrustedRequestContext; readonly itemId: string }): Promise<Record<string, unknown> | null>;
  createItem(params: O2cCommandBase<CreateItemPayload>): Promise<CommandExecutionResult>;
  updateItem(params: O2cCommandBase<UpdateItemPayload> & { readonly itemId: string }): Promise<CommandExecutionResult>;
  deactivateItem(params: O2cCommandBase<ItemLifecyclePayload> & { readonly itemId: string }): Promise<CommandExecutionResult>;

  // Warehouses
  listWarehouses(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  getWarehouse(params: { readonly ctx: TrustedRequestContext; readonly warehouseId: string }): Promise<Record<string, unknown> | null>;
  createWarehouse(params: O2cCommandBase<CreateWarehousePayload>): Promise<CommandExecutionResult>;
  updateWarehouse(params: O2cCommandBase<UpdateWarehousePayload> & { readonly warehouseId: string }): Promise<CommandExecutionResult>;
  transitionWarehouseLifecycle(params: O2cCommandBase<WarehouseLifecyclePayload> & { readonly warehouseId: string }): Promise<CommandExecutionResult>;

  // Sales Invoices (Read, Draft Update, Validate, Post)
  listSalesInvoices(params: { readonly ctx: TrustedRequestContext; readonly status?: string }): Promise<readonly Record<string, unknown>[]>;
  getSalesInvoice(params: { readonly ctx: TrustedRequestContext; readonly invoiceId: string }): Promise<Record<string, unknown> | null>;
  updateSalesInvoiceDraft(params: O2cCommandBase<UpdateSalesInvoiceDraftPayload> & { readonly invoiceId: string }): Promise<CommandExecutionResult>;
  validateSalesInvoice(params: O2cCommandBase<ValidateSalesInvoicePayload> & { readonly invoiceId: string }): Promise<CommandExecutionResult>;
  postSalesInvoice(params: O2cCommandBase<PostSalesInvoicePayload> & { readonly invoiceId: string }): Promise<CommandExecutionResult>;

  // Sales Returns
  listSalesReturns(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  getSalesReturn(params: { readonly ctx: TrustedRequestContext; readonly returnId: string }): Promise<Record<string, unknown> | null>;
  createSalesReturnDraft(params: O2cCommandBase<CreateSalesReturnPayload>): Promise<CommandExecutionResult>;
  updateSalesReturnDraft(params: O2cCommandBase<UpdateSalesReturnDraftPayload> & { readonly returnId: string }): Promise<CommandExecutionResult>;
  postSalesReturn(params: O2cCommandBase<PostSalesReturnPayload> & { readonly returnId: string }): Promise<CommandExecutionResult>;

  // Cash Receipts
  listCashReceipts(params: { readonly ctx: TrustedRequestContext }): Promise<readonly Record<string, unknown>[]>;
  getCashReceipt(params: { readonly ctx: TrustedRequestContext; readonly receiptId: string }): Promise<Record<string, unknown> | null>;
  createCashReceiptDraft(params: O2cCommandBase<CreateCashReceiptDraftPayload>): Promise<CommandExecutionResult>;
  updateCashReceiptDraft(params: O2cCommandBase<UpdateCashReceiptDraftPayload> & { readonly receiptId: string }): Promise<CommandExecutionResult>;
  postCashReceipt(params: O2cCommandBase<PostCashReceiptPayload> & { readonly draftId: string }): Promise<CommandExecutionResult>;

  // Allocations
  listAllocations(params: { readonly ctx: TrustedRequestContext; readonly cashReceiptId?: string; readonly salesInvoiceId?: string }): Promise<readonly Record<string, unknown>[]>;
  applyAllocations(params: O2cCommandBase<ApplyAllocationsPayload>): Promise<CommandExecutionResult>;
}
