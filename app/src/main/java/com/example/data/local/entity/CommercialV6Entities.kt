package com.example.data.local.entity

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

/**
 * Atomic per-company / per-branch / per-docType / per-fiscalYear sequence counter.
 * Eliminates collision-prone `count + 1` numbering across multi-branch and offline multi-device setups.
 */
@Entity(
    tableName = "document_counters",
    primaryKeys = ["companyId", "branchScope", "docType", "fiscalYear"]
)
data class DocumentCounterEntity(
    val companyId: String,
    val branchScope: String, // "MAIN" or branch code
    val docType: String,     // INV | SRT | PINV | PRT | QT | RV | PV | TV | EV | CN | DN | SC | SO | PO | GR
    val fiscalYear: String,  // e.g. "2026"
    val deviceTag: String = "",
    val lastSeq: Long = 0L,
    val updatedAt: String
)

/**
 * Granular payment allocation record supporting mixed & partial payments (Cash + Card/Bank + Credit + Advance)
 * across Invoices, POS Checkout, and Multi-Line Vouchers.
 * Zero floating-point: all monetary values are Long minor units.
 */
@Entity(
    tableName = "payment_allocations",
    indices = [
        Index(name = "idx_pay_alloc_invoice", value = ["companyId", "invoiceId"]),
        Index(name = "idx_pay_alloc_voucher", value = ["companyId", "voucherId"]),
        Index(name = "idx_pay_alloc_party", value = ["companyId", "partyId"]),
        Index(name = "idx_pay_alloc_session", value = ["companyId", "cashSessionId"])
    ]
)
data class PaymentAllocationEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val branchId: String? = null,
    val sourceType: String, // invoice_checkout | pos_checkout | voucher | advance_apply
    val sourceId: String,
    val invoiceId: String? = null,
    val voucherId: String? = null,
    val cashSessionId: String? = null,
    val partyId: String? = null,
    val paymentMethod: String, // cash | bank | card | credit | advance_credit
    val treasuryAccountId: String? = null,
    val ledgerAccountId: String,
    val currencyCode: String,
    val exchangeRate: String,
    val amountMinor: Long,
    val tenderedMinor: Long = 0L,
    val changeMinor: Long = 0L,
    val isAdvance: Boolean = false,
    val createdAt: String
)

/**
 * Multi-line voucher breakdown allowing a single Receipt/Payment/Expense voucher
 * to distribute across multiple accounts/parties while preserving VoucherEntity backward compatibility.
 */
@Entity(
    tableName = "voucher_lines",
    indices = [
        Index(name = "idx_voucher_lines_voucher", value = ["companyId", "voucherId"])
    ]
)
data class VoucherLineEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val voucherId: String,
    val lineNo: Int,
    val accountId: String,
    val partyId: String? = null,
    val description: String,
    val amountMinor: Long,
    val costCenterCode: String = ""
)

/**
 * Multiple barcodes per inventory item (e.g. piece barcode, carton barcode, supplier barcode)
 * with exact scaled pack conversion factor (100L = 1.00 base unit).
 */
@Entity(
    tableName = "item_barcodes",
    indices = [
        Index(name = "idx_item_barcodes_unique", value = ["companyId", "barcode"], unique = true),
        Index(name = "idx_item_barcodes_item", value = ["companyId", "itemId"])
    ]
)
data class ItemBarcodeEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val itemId: String,
    val barcode: String,
    val uomCode: String = "EA",
    val packFactorScaled: Long = 100L, // 100L = 1.00 base unit, 1200L = 12.00 pack
    val labelAr: String = "",
    val isPrimary: Boolean = false,
    val createdAt: String
)

/**
 * Multi-tier item pricing (Retail, Wholesale, VIP, Min Sale) per currency and minimum quantity.
 */
@Entity(
    tableName = "item_price_tiers",
    indices = [
        Index(name = "idx_item_price_tiers_unique", value = ["companyId", "itemId", "tierCode", "currencyCode"], unique = true),
        Index(name = "idx_item_price_tiers_item", value = ["companyId", "itemId"])
    ]
)
data class ItemPriceTierEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val itemId: String,
    val tierCode: String, // retail | wholesale | vip | min_sale
    val tierNameAr: String,
    val tierNameEn: String,
    val currencyCode: String,
    val unitPriceMinor: Long,
    val minQtyScaled: Long = 100L,
    val isActive: Boolean = true,
    val updatedAt: String
)

/**
 * Physical inventory stock count session header with full Maker-Checker lifecycle:
 * draft -> counting -> pending_approval -> posted | rejected
 */
@Entity(
    tableName = "stock_count_sessions",
    indices = [
        Index(name = "idx_stock_count_number", value = ["companyId", "sessionNumber"], unique = true),
        Index(name = "idx_stock_count_status", value = ["companyId", "status"])
    ]
)
data class StockCountSessionEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val branchId: String? = null,
    val warehouseId: String,
    val fiscalPeriodId: String,
    val sessionNumber: String,
    val countDate: String,
    val status: String, // draft | counting | pending_approval | posted | rejected
    val totalItemsCount: Int = 0,
    val varianceItemsCount: Int = 0,
    val netVarianceValueMinor: Long = 0L,
    val journalEntryId: String? = null,
    val approvalRequestId: String? = null,
    val notes: String = "",
    val createdBy: String,
    val approvedBy: String? = null,
    val createdAt: String,
    val postedAt: String? = null
)

/**
 * Individual item snapshot and counted quantity line inside a physical StockCountSessionEntity.
 */
@Entity(
    tableName = "stock_count_lines",
    indices = [
        Index(name = "idx_stock_count_lines_session", value = ["companyId", "sessionId"])
    ]
)
data class StockCountLineEntity(
    @PrimaryKey val id: String,
    val companyId: String,
    val sessionId: String,
    val itemId: String,
    val sku: String,
    val itemNameAr: String,
    val systemQtyScaled: Long,
    val countedQtyScaled: Long,
    val varianceQtyScaled: Long,
    val unitCostMinor: Long,
    val varianceValueMinor: Long,
    val reason: String = ""
)
