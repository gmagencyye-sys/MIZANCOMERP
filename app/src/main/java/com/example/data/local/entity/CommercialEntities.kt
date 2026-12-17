package com.example.data.local.entity

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

@Entity(
    tableName = "tax_rates",
    indices = [Index(value = ["companyId", "code"], unique = true)]
)
data class TaxRateEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val code: String,
    val nameAr: String,
    val nameEn: String,
    val rateBps: Int, // Basis points: 500 = 5.00%, 1500 = 15.00%
    val taxAccountId: String?,
    val isActive: Boolean = true
)

@Entity(
    tableName = "parties",
    indices = [Index(value = ["companyId", "code"], unique = true)]
)
data class PartyEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val partyType: String, // customer | supplier | both
    val code: String,
    val nameAr: String,
    val nameEn: String,
    val taxNumber: String,
    val phone: String,
    val email: String,
    val address: String,
    val currencyCode: String,
    val creditLimitMinor: Long,
    val ledgerAccountId: String,
    val isActive: Boolean = true,
    val priceTierCode: String = "retail",
    val isArchived: Boolean = false
)

@Entity(
    tableName = "warehouses",
    indices = [Index(value = ["companyId", "code"], unique = true)]
)
data class WarehouseEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val code: String,
    val nameAr: String,
    val nameEn: String,
    val location: String,
    val allowNegativeStock: Boolean = false,
    val isActive: Boolean = true,
    val branchId: String? = null
)

@Entity(
    tableName = "inventory_items",
    indices = [Index(value = ["companyId", "sku"], unique = true)]
)
data class InventoryItemEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val sku: String,
    val barcode: String,
    val nameAr: String,
    val nameEn: String,
    val categoryAr: String,
    val unitAr: String,
    val valuationMethod: String, // weighted_avg | fifo
    val currencyCode: String,
    val salePriceMinor: Long,
    val weightedAvgCostMinor: Long,
    val qtyOnHandScaled: Long, // 100L = 1.00 unit
    val reorderLevelScaled: Long,
    val inventoryAccountId: String,
    val cogsAccountId: String,
    val revenueAccountId: String,
    val isActive: Boolean = true
)

@Entity(
    tableName = "warehouse_stock",
    primaryKeys = ["companyId", "itemId", "warehouseId"]
)
data class WarehouseStockEntity(
    val companyId: String,
    val itemId: String,
    val warehouseId: String,
    val qtyScaled: Long
)

@Entity(
    tableName = "fifo_layers",
    indices = [Index(value = ["companyId", "itemId", "warehouseId", "layerDate"])]
)
data class FifoLayerEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val itemId: String,
    val warehouseId: String,
    val qtyRemainingScaled: Long,
    val unitCostMinor: Long,
    val layerDate: String,
    val createdSeq: Long
)

@Entity(
    tableName = "stock_movements",
    indices = [
        Index(value = ["companyId", "itemId"]),
        Index(value = ["companyId", "idempotencyKey"], unique = true)
    ]
)
data class StockMovementEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val itemId: String,
    val warehouseId: String,
    val targetWarehouseId: String?,
    val movementType: String,
    val movementDate: String,
    val qtyDeltaScaled: Long,
    val unitCostMinor: Long,
    val totalCostMinor: Long,
    val referenceNo: String,
    val journalEntryId: String?,
    val idempotencyKey: String,
    val createdAt: String
)

@Entity(
    tableName = "invoices",
    indices = [
        Index(value = ["companyId", "invoiceNumber"], unique = true),
        Index(value = ["companyId", "idempotencyKey"], unique = true),
        Index(name = "idx_invoices_near_dup", value = ["companyId", "invoiceType", "partyId", "currencyCode", "totalMinor", "issueDate"])
    ]
)
data class InvoiceEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val invoiceType: String,
    val invoiceNumber: String,
    val partyId: String,
    val fiscalPeriodId: String,
    val issueDate: String,
    val dueDate: String,
    val currencyCode: String,
    val exchangeRate: String,
    val paymentMethod: String,
    val subtotalMinor: Long,
    val discountMinor: Long,
    val taxMinor: Long,
    val totalMinor: Long,
    val paidMinor: Long,
    val status: String, // draft | posted | partially_paid | paid | void
    val journalEntryId: String?,
    val idempotencyKey: String,
    val requestHash: String = "",
    val notes: String,
    val createdAt: String,
    val branchId: String? = null,
    val originalInvoiceId: String? = null,
    val additionalChargesMinor: Long = 0L,
    val chargesAccountId: String? = null,
    val overpaymentPolicy: String = "reject",
    val changeGivenMinor: Long = 0L,
    val advanceCreditMinor: Long = 0L
)

@Entity(
    tableName = "invoice_lines",
    indices = [Index(value = ["companyId", "invoiceId"])]
)
data class InvoiceLineEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val invoiceId: String,
    val lineNo: Int,
    val itemId: String?,
    val warehouseId: String?,
    val description: String,
    val qtyScaled: Long,
    val unitPriceMinor: Long,
    val discountMinor: Long,
    val taxRateBps: Int,
    val taxMinor: Long,
    val lineTotalMinor: Long,
    val freeQtyScaled: Long = 0L,
    val taxRateId: String? = null,
    val taxAccountId: String? = null,
    val revenueAccountId: String? = null,
    val inventoryAccountId: String? = null,
    val lineChargeMinor: Long = 0L,
    val originalInvoiceLineId: String? = null
)

@Entity(
    tableName = "treasury_accounts",
    indices = [Index(value = ["companyId", "ledgerAccountId"])]
)
data class TreasuryAccountEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val accountKind: String, // cashbox | bank
    val nameAr: String,
    val nameEn: String,
    val bankNameAr: String,
    val ibanOrAccountNo: String,
    val currencyCode: String,
    val ledgerAccountId: String,
    val isActive: Boolean = true,
    val branchId: String? = null
)

@Entity(
    tableName = "vouchers",
    indices = [
        Index(value = ["companyId", "voucherNumber"], unique = true),
        Index(value = ["companyId", "idempotencyKey"], unique = true),
        Index(name = "idx_vouchers_near_dup", value = ["companyId", "voucherType", "partyId", "currencyCode", "amountMinor", "voucherDate"])
    ]
)
data class VoucherEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val voucherType: String, // receipt | payment | transfer | expense
    val voucherNumber: String,
    val voucherDate: String,
    val fiscalPeriodId: String,
    val treasuryAccountId: String,
    val targetTreasuryAccountId: String?,
    val counterpartyAccountId: String,
    val partyId: String?,
    val currencyCode: String,
    val exchangeRate: String,
    val amountMinor: Long,
    val description: String,
    val journalEntryId: String,
    val idempotencyKey: String,
    val requestHash: String = "",
    val reconciled: Boolean = false,
    val createdAt: String,
    val branchId: String? = null,
    val targetCurrencyCode: String? = null,
    val targetAmountMinor: Long? = null,
    val targetExchangeRate: String? = null,
    val feeMinor: Long = 0L,
    val feeAccountId: String? = null,
    val allocationMode: String = "fifo",
    val advanceMinor: Long = 0L
)

@Entity(
    tableName = "bank_reconciliations",
    indices = [Index(value = ["companyId", "treasuryAccountId"])]
)
data class BankReconciliationEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val treasuryAccountId: String,
    val statementDate: String,
    val statementBalanceMinor: Long,
    val bookBalanceMinor: Long,
    val differenceMinor: Long,
    val status: String, // open | reconciled
    val createdAt: String
)

@Entity(
    tableName = "fixed_assets",
    indices = [Index(value = ["companyId", "assetCode"], unique = true)]
)
data class FixedAssetEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val assetCode: String,
    val nameAr: String,
    val nameEn: String,
    val categoryAr: String,
    val acquisitionDate: String,
    val currencyCode: String,
    val acquisitionCostMinor: Long,
    val salvageValueMinor: Long,
    val usefulLifeMonths: Int,
    val depreciationMethod: String,
    val accumulatedDepreciationMinor: Long,
    val assetAccountId: String,
    val accumDeprAccountId: String,
    val deprExpenseAccountId: String,
    val status: String, // active | fully_depreciated | disposed
    val disposalDate: String? = null,
    val disposalProceedsMinor: Long? = null
)

@Entity(
    tableName = "depreciation_runs",
    indices = [
        Index(value = ["companyId", "assetId", "periodMonth"], unique = true),
        Index(value = ["companyId", "idempotencyKey"], unique = true)
    ]
)
data class DepreciationRunEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val assetId: String,
    val periodMonth: String, // YYYY-MM
    val amountMinor: Long,
    val journalEntryId: String,
    val idempotencyKey: String,
    val createdAt: String
)
