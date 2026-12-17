package com.example.domain.model

enum class AccountType(val dbValue: String) {
    ASSET("asset"),
    LIABILITY("liability"),
    EQUITY("equity"),
    REVENUE("revenue"),
    EXPENSE("expense"),
    FX_POSITION("fx_position");

    companion object {
        fun fromDb(value: String): AccountType =
            entries.firstOrNull { it.dbValue == value } ?: ASSET
    }
}

enum class NormalBalance(val dbValue: String) {
    DEBIT("debit"),
    CREDIT("credit");

    companion object {
        fun fromDb(value: String): NormalBalance =
            entries.firstOrNull { it.dbValue == value } ?: DEBIT
    }
}

enum class FiscalPeriodStatus(val dbValue: String) {
    OPEN("open"),
    CLOSED("closed"),
    LOCKED("locked");

    companion object {
        fun fromDb(value: String): FiscalPeriodStatus =
            entries.firstOrNull { it.dbValue == value } ?: OPEN
    }
}

enum class PartyType(val dbValue: String) {
    CUSTOMER("customer"),
    SUPPLIER("supplier"),
    BOTH("both");

    companion object {
        fun fromDb(value: String): PartyType =
            entries.firstOrNull { it.dbValue == value } ?: CUSTOMER
    }
}

enum class InvoiceType(val dbValue: String) {
    SALES("sales"),
    SALES_RETURN("sales_return"),
    PURCHASE("purchase"),
    PURCHASE_RETURN("purchase_return"),
    QUOTE("quote");

    companion object {
        fun fromDb(value: String): InvoiceType =
            entries.firstOrNull { it.dbValue == value } ?: SALES
    }
}

enum class PaymentMethod(val dbValue: String) {
    CASH("cash"),
    BANK("bank"),
    CREDIT("credit");

    companion object {
        fun fromDb(value: String): PaymentMethod =
            entries.firstOrNull { it.dbValue == value } ?: CASH
    }
}

enum class ValuationMethod(val dbValue: String) {
    WEIGHTED_AVG("weighted_avg"),
    FIFO("fifo");

    companion object {
        fun fromDb(value: String): ValuationMethod =
            entries.firstOrNull { it.dbValue == value } ?: WEIGHTED_AVG
    }
}

enum class VoucherType(val dbValue: String) {
    RECEIPT("receipt"),
    PAYMENT("payment"),
    TRANSFER("transfer"),
    EXPENSE("expense");

    companion object {
        fun fromDb(value: String): VoucherType =
            entries.firstOrNull { it.dbValue == value } ?: RECEIPT
    }
}

enum class DepreciationMethod(val dbValue: String) {
    STRAIGHT_LINE("straight_line"),
    DECLINING_BALANCE("declining_balance");

    companion object {
        fun fromDb(value: String): DepreciationMethod =
            entries.firstOrNull { it.dbValue == value } ?: STRAIGHT_LINE
    }
}

enum class TradeOrderType(val dbValue: String) {
    QUOTATION("quotation"),
    SALES_ORDER("sales_order"),
    PURCHASE_ORDER("purchase_order"),
    GOODS_RECEIPT("goods_receipt");

    companion object {
        fun fromDb(value: String): TradeOrderType =
            entries.firstOrNull { it.dbValue == value } ?: QUOTATION
    }
}

enum class CreditDebitNoteType(val dbValue: String) {
    CREDIT_NOTE("credit_note"),
    DEBIT_NOTE("debit_note");

    companion object {
        fun fromDb(value: String): CreditDebitNoteType =
            entries.firstOrNull { it.dbValue == value } ?: CREDIT_NOTE
    }
}

object PostingMapKeys {
    const val SALES_REVENUE = "SALES_REVENUE"
    const val AR_CONTROL = "AR_CONTROL"
    const val AP_CONTROL = "AP_CONTROL"
    const val INVENTORY_ASSET = "INVENTORY_ASSET"
    const val COGS_EXPENSE = "COGS_EXPENSE"
    const val VAT_PAYABLE = "VAT_PAYABLE"
    const val FX_GAIN_LOSS = "FX_GAIN_LOSS"
    const val RETAINED_EARNINGS = "RETAINED_EARNINGS"
    const val OPENING_EQUITY = "OPENING_EQUITY"
    const val PAYROLL_EXPENSE = "PAYROLL_EXPENSE"
    const val PAYROLL_PAYABLE = "PAYROLL_PAYABLE"
    const val CASH_VARIANCE = "CASH_VARIANCE"
    const val ASSET_DISPOSAL_GAIN_LOSS = "ASSET_DISPOSAL_GAIN_LOSS"
    const val EXPENSE_PAYABLE = "EXPENSE_PAYABLE"
    // Rental & Lease-to-Own ERP keys (v3.0)
    const val RENTAL_RECEIVABLE = "RENTAL_RECEIVABLE"               // 1125
    const val LEASE_TO_OWN_RECEIVABLE = "LEASE_TO_OWN_RECEIVABLE"   // 1128
    const val RENTABLE_ASSETS = "RENTABLE_ASSETS"                   // 1250
    const val TENANT_SECURITY_DEPOSITS = "TENANT_SECURITY_DEPOSITS" // 2150 (Liability — never revenue)
    const val UNEARNED_RENTAL_REVENUE = "UNEARNED_RENTAL_REVENUE"   // 2160
    const val DEFERRED_LEASE_REVENUE = "DEFERRED_LEASE_REVENUE"     // 2165
    const val OPERATING_RENTAL_REVENUE = "OPERATING_RENTAL_REVENUE" // 4150
    const val LEASE_TO_OWN_REVENUE = "LEASE_TO_OWN_REVENUE"         // 4155
    const val RENTAL_MAINTENANCE_EXPENSE = "RENTAL_MAINTENANCE_EXPENSE" // 5250
    const val RENTAL_OWNERSHIP_TRANSFER_COST = "RENTAL_OWNERSHIP_TRANSFER_COST" // 5260
    const val CUSTOMER_ADVANCES = "CUSTOMER_ADVANCES"
    const val SUPPLIER_ADVANCES = "SUPPLIER_ADVANCES"
    const val INVENTORY_VARIANCE = "INVENTORY_VARIANCE"
    const val BANK_CHARGES = "BANK_CHARGES"
    const val FREIGHT_AND_CHARGES = "FREIGHT_AND_CHARGES"
}

enum class OverpaymentPolicy(val dbValue: String) {
    REJECT("reject"),
    RECORD_AS_ADVANCE("record_as_advance");

    companion object {
        fun fromDb(value: String): OverpaymentPolicy =
            entries.firstOrNull { it.dbValue == value } ?: REJECT
    }
}

enum class VoucherAllocationMode(val dbValue: String) {
    FIFO("fifo"),
    MANUAL("manual"),
    ADVANCE("advance");

    companion object {
        fun fromDb(value: String): VoucherAllocationMode =
            entries.firstOrNull { it.dbValue == value } ?: FIFO
    }
}

data class PaymentSplitCommand(
    val method: PaymentMethod,
    val amountMinor: Long,
    val tenderedMinor: Long = amountMinor,
    val treasuryAccountId: String? = null,
    val ledgerAccountId: String? = null,
    val isCard: Boolean = false
)

data class VoucherLineCommand(
    val accountId: String,
    val partyId: String? = null,
    val description: String,
    val amountMinor: Long,
    val costCenterCode: String = ""
)

data class VoucherAllocationCommand(
    val invoiceId: String,
    val amountMinor: Long
)

data class NearDuplicateMatch(
    val documentId: String,
    val documentNumber: String,
    val documentDate: String,
    val amountMinor: Long,
    val currencyCode: String,
    val summary: String
)

data class PostingDraftLine(
    val accountId: String,
    val currencyCode: String,
    val amountMinor: Long,
    val exchangeRate: String,
    val memo: String = ""
)

data class PostJournalEntryCommand(
    val companyId: String,
    val fiscalPeriodId: String,
    val entryDate: String,
    val description: String,
    val idempotencyKey: String,
    val reversalOfId: String? = null,
    val actorUserId: String,
    val lines: List<PostingDraftLine>
)

data class SaveJournalDraftCommand(
    val draftId: String? = null,
    val companyId: String,
    val fiscalPeriodId: String,
    val draftDate: String,
    val description: String,
    val actorUserId: String,
    val lines: List<PostingDraftLine>
)

data class InvoiceLineCommand(
    val itemId: String?,
    val warehouseId: String?,
    val description: String,
    val qtyScaled: Long,
    val unitPriceMinor: Long,
    val discountMinor: Long = 0L,
    val taxRateBps: Int = 0,
    val freeQtyScaled: Long = 0L,
    val taxRateId: String? = null,
    val taxAccountId: String? = null,
    val revenueAccountId: String? = null,
    val inventoryAccountId: String? = null,
    val lineChargeMinor: Long = 0L,
    val originalInvoiceLineId: String? = null
)

data class PostInvoiceCommand(
    val companyId: String,
    val invoiceType: InvoiceType,
    val partyId: String,
    val fiscalPeriodId: String,
    val issueDate: String,
    val dueDate: String,
    val currencyCode: String,
    val exchangeRate: String,
    val paymentMethod: PaymentMethod,
    val settlementAccountId: String?,
    val notes: String = "",
    val idempotencyKey: String,
    val actorUserId: String,
    val lines: List<InvoiceLineCommand>,
    val branchId: String? = null,
    val draftInvoiceId: String? = null,
    val originalInvoiceId: String? = null,
    val additionalChargesMinor: Long = 0L,
    val chargesAccountId: String? = null,
    val paymentSplits: List<PaymentSplitCommand> = emptyList(),
    val overpaymentPolicy: OverpaymentPolicy = OverpaymentPolicy.REJECT,
    val allowCashChange: Boolean = false,
    val cashSessionId: String? = null,
    val nearDuplicateOverrideReason: String? = null
)

data class SaveInvoiceDraftCommand(
    val draftId: String? = null,
    val companyId: String,
    val branchId: String? = null,
    val invoiceType: InvoiceType,
    val partyId: String,
    val fiscalPeriodId: String,
    val issueDate: String,
    val dueDate: String,
    val currencyCode: String,
    val exchangeRate: String,
    val paymentMethod: PaymentMethod,
    val originalInvoiceId: String? = null,
    val additionalChargesMinor: Long = 0L,
    val chargesAccountId: String? = null,
    val notes: String = "",
    val actorUserId: String,
    val lines: List<InvoiceLineCommand>
)

data class PosCartLine(
    val itemId: String,
    val warehouseId: String,
    val description: String,
    val qtyScaled: Long,
    val unitPriceMinor: Long,
    val discountMinor: Long = 0L,
    val taxRateBps: Int = 500,
    val freeQtyScaled: Long = 0L,
    val taxRateId: String? = null
)

data class PosCheckoutCommand(
    val companyId: String,
    val sessionId: String,
    val partyId: String,
    val fiscalPeriodId: String,
    val saleDate: String,
    val currencyCode: String,
    val cashTenderMinor: Long,
    val cardTenderMinor: Long,
    val bankAccountId: String?,
    val notes: String = "",
    val actorUserId: String,
    val idempotencyKey: String,
    val lines: List<PosCartLine>,
    val branchId: String? = null,
    val allowCreditRemainder: Boolean = true
)

data class TradeOrderLineCommand(
    val itemId: String?,
    val warehouseId: String?,
    val description: String,
    val uomCode: String = "EA",
    val qtyScaled: Long,
    val unitPriceMinor: Long,
    val discountMinor: Long = 0L,
    val taxRateBps: Int = 500
)

data class CreateTradeOrderCommand(
    val companyId: String,
    val orderType: TradeOrderType,
    val partyId: String,
    val sourceOrderId: String? = null,
    val orderDate: String,
    val validUntilDate: String,
    val currencyCode: String,
    val exchangeRate: String = "1.000000",
    val notes: String = "",
    val actorUserId: String,
    val lines: List<TradeOrderLineCommand>
)

data class PostVoucherCommand(
    val companyId: String,
    val voucherType: VoucherType,
    val voucherDate: String,
    val fiscalPeriodId: String,
    val treasuryAccountId: String,
    val targetTreasuryAccountId: String? = null,
    val counterpartyAccountId: String,
    val partyId: String? = null,
    val currencyCode: String,
    val exchangeRate: String,
    val amountMinor: Long,
    val description: String,
    val idempotencyKey: String,
    val actorUserId: String,
    val branchId: String? = null,
    val lines: List<VoucherLineCommand> = emptyList(),
    val allocationMode: VoucherAllocationMode = VoucherAllocationMode.FIFO,
    val manualAllocations: List<VoucherAllocationCommand> = emptyList(),
    val targetCurrencyCode: String? = null,
    val targetAmountMinor: Long? = null,
    val targetExchangeRate: String? = null,
    val feeMinor: Long = 0L,
    val feeAccountId: String? = null,
    val nearDuplicateOverrideReason: String? = null
)

data class TrialBalanceRow(
    val accountId: String,
    val accountCode: String,
    val accountNameAr: String,
    val accountNameEn: String,
    val accountType: AccountType,
    val currencyCode: String,
    val minorUnitScale: Int,
    val displayScale: Int,
    val totalDebitMinor: Long,
    val totalCreditMinor: Long,
    val netBalanceMinor: Long,
    val netBaseBalanceMinor: Long,
    val postingCount: Int,
    val openingBalanceMinor: Long = 0L,
    val openingBaseBalanceMinor: Long = 0L
)

data class CurrencyEquilibriumRow(
    val currencyCode: String,
    val minorUnitScale: Int,
    val displayScale: Int,
    val grossDebitMinor: Long,
    val grossCreditMinor: Long,
    val ledgerNetMinor: Long,
    val fxPositionMinor: Long,
    val fxPositionBaseMinor: Long,
    val isBalanced: Boolean
)

data class AccountStatementLine(
    val entryNumber: Long,
    val entryDate: String,
    val description: String,
    val memo: String,
    val currencyCode: String,
    val exchangeRate: String,
    val amountMinor: Long,
    val baseAmountMinor: Long,
    val runningBalanceMinor: Long
)

data class AccountStatementReport(
    val openingBalanceMinor: Long = 0L,
    val openingBaseBalanceMinor: Long = 0L,
    val lines: List<AccountStatementLine> = emptyList(),
    val closingBalanceMinor: Long = openingBalanceMinor
)

data class AgingBucketRow(
    val partyId: String,
    val partyCode: String,
    val partyName: String,
    val partyType: PartyType,
    val currencyCode: String,
    val currentMinor: Long,
    val days31To60Minor: Long,
    val days61To90Minor: Long,
    val over90DaysMinor: Long,
    val totalOpenMinor: Long
)

data class IncomeStatementSummary(
    val baseCurrencyCode: String,
    val baseScale: Int,
    val baseDisplayScale: Int,
    val revenueRows: List<TrialBalanceRow>,
    val expenseRows: List<TrialBalanceRow>,
    val totalRevenueBaseMinor: Long,
    val totalExpenseBaseMinor: Long,
    val netIncomeBaseMinor: Long
)

data class BalanceSheetSummary(
    val baseCurrencyCode: String,
    val baseScale: Int,
    val baseDisplayScale: Int,
    val assetRows: List<TrialBalanceRow>,
    val liabilityRows: List<TrialBalanceRow>,
    val equityRows: List<TrialBalanceRow>,
    val totalAssetsBaseMinor: Long,
    val totalLiabilitiesBaseMinor: Long,
    val totalEquityWithNetIncomeBaseMinor: Long,
    val retainedNetIncomeBaseMinor: Long,
    val isBalanced: Boolean
)

data class CashFlowSummary(
    val baseCurrencyCode: String,
    val baseScale: Int,
    val baseDisplayScale: Int,
    val operatingBaseMinor: Long,
    val investingBaseMinor: Long,
    val financingBaseMinor: Long,
    val netCashChangeBaseMinor: Long,
    val endingCashBaseMinor: Long,
    val isReconciled: Boolean
)

data class SubledgerReconciliationItem(
    val key: String,
    val titleAr: String,
    val titleEn: String,
    val subledgerMinor: Long,
    val glControlMinor: Long,
    val varianceMinor: Long
) {
    val isMatched: Boolean get() = varianceMinor == 0L
}

data class PeriodCloseChecklist(
    val periodId: String,
    val openDraftCount: Int,
    val globalBaseImbalanceMinor: Long,
    val subledgerItems: List<SubledgerReconciliationItem>
) {
    val canCloseCleanly: Boolean
        get() = openDraftCount == 0 && globalBaseImbalanceMinor == 0L
}

data class PartyStatementEntry(
    val date: String,
    val docType: String, // invoice | return | credit_note | debit_note | voucher | advance
    val docNumber: String,
    val description: String,
    val currencyCode: String,
    val debitMinor: Long,
    val creditMinor: Long,
    val runningBalanceMinor: Long,
    val allocationSummary: String = ""
)

data class PartyStatementReport(
    val partyId: String,
    val partyNameAr: String,
    val partyNameEn: String,
    val partyType: PartyType,
    val currencyCode: String,
    val creditLimitMinor: Long,
    val totalInvoicedMinor: Long,
    val totalCollectedOrPaidMinor: Long,
    val totalReturnsAndNotesMinor: Long,
    val openInvoicesBalanceMinor: Long,
    val advanceCreditBalanceMinor: Long,
    val closingBalanceMinor: Long,
    val entries: List<PartyStatementEntry>
)

