package com.example.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Update
import com.example.data.local.entity.CreditDebitNoteEntity
import com.example.data.local.entity.DocumentCounterEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.InvoiceLineEntity
import com.example.data.local.entity.ItemBarcodeEntity
import com.example.data.local.entity.ItemPriceTierEntity
import com.example.data.local.entity.PartyEntity
import com.example.data.local.entity.PaymentAllocationEntity
import com.example.data.local.entity.StockCountLineEntity
import com.example.data.local.entity.StockCountSessionEntity
import com.example.data.local.entity.VoucherEntity
import com.example.data.local.entity.VoucherLineEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface CommercialV6Dao {

    // --- Atomic Document Counters ---
    @Query(
        "SELECT * FROM document_counters WHERE companyId = :companyId " +
            "AND branchScope = :branchScope AND docType = :docType AND fiscalYear = :fiscalYear LIMIT 1"
    )
    suspend fun getDocumentCounter(
        companyId: String,
        branchScope: String,
        docType: String,
        fiscalYear: String
    ): DocumentCounterEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertDocumentCounter(counter: DocumentCounterEntity)

    @Query("SELECT invoiceNumber FROM invoices WHERE companyId = :companyId AND substr(issueDate, 1, 4) = :year")
    suspend fun getInvoiceNumbersForYear(companyId: String, year: String): List<String>

    @Query("SELECT voucherNumber FROM vouchers WHERE companyId = :companyId AND substr(voucherDate, 1, 4) = :year")
    suspend fun getVoucherNumbersForYear(companyId: String, year: String): List<String>

    @Query("SELECT noteNumber FROM credit_debit_notes WHERE companyId = :companyId AND substr(issueDate, 1, 4) = :year")
    suspend fun getCreditDebitNoteNumbersForYear(companyId: String, year: String): List<String>

    // --- Near-Duplicate Detection ---
    @Query(
        "SELECT * FROM invoices WHERE companyId = :companyId AND invoiceType = :invoiceType " +
            "AND partyId = :partyId AND currencyCode = :currencyCode AND totalMinor = :totalMinor " +
            "AND status != 'draft' AND status != 'void' AND issueDate BETWEEN :fromDate AND :toDate " +
            "ORDER BY createdAt DESC LIMIT 5"
    )
    suspend fun findNearDuplicateInvoices(
        companyId: String,
        invoiceType: String,
        partyId: String,
        currencyCode: String,
        totalMinor: Long,
        fromDate: String,
        toDate: String
    ): List<InvoiceEntity>

    @Query(
        "SELECT * FROM vouchers WHERE companyId = :companyId AND voucherType = :voucherType " +
            "AND currencyCode = :currencyCode AND amountMinor = :amountMinor " +
            "AND ((:partyId IS NOT NULL AND partyId = :partyId) OR (:partyId IS NULL AND counterpartyAccountId = :counterpartyAccountId)) " +
            "AND voucherDate BETWEEN :fromDate AND :toDate ORDER BY createdAt DESC LIMIT 5"
    )
    suspend fun findNearDuplicateVouchers(
        companyId: String,
        voucherType: String,
        partyId: String?,
        counterpartyAccountId: String,
        currencyCode: String,
        amountMinor: Long,
        fromDate: String,
        toDate: String
    ): List<VoucherEntity>

    // --- Invoice Drafts & Return Linking ---
    @Query("SELECT * FROM invoices WHERE companyId = :companyId AND id = :invoiceId LIMIT 1")
    suspend fun getInvoiceById(companyId: String, invoiceId: String): InvoiceEntity?

    @Query("SELECT * FROM invoice_lines WHERE companyId = :companyId AND invoiceId = :invoiceId ORDER BY lineNo ASC")
    suspend fun getInvoiceLines(companyId: String, invoiceId: String): List<InvoiceLineEntity>

    @Query("DELETE FROM invoice_lines WHERE companyId = :companyId AND invoiceId = :invoiceId")
    suspend fun deleteInvoiceLines(companyId: String, invoiceId: String)

    @Query("DELETE FROM invoices WHERE companyId = :companyId AND id = :invoiceId AND status = 'draft'")
    suspend fun deleteDraftInvoice(companyId: String, invoiceId: String)

    @Query(
        "SELECT * FROM invoices WHERE companyId = :companyId AND originalInvoiceId = :originalInvoiceId " +
            "AND status != 'draft' AND status != 'void'"
    )
    suspend fun getLinkedReturnInvoices(companyId: String, originalInvoiceId: String): List<InvoiceEntity>

    @Query(
        "SELECT il.* FROM invoice_lines il INNER JOIN invoices i ON i.id = il.invoiceId " +
            "WHERE i.companyId = :companyId AND i.originalInvoiceId = :originalInvoiceId " +
            "AND i.status != 'draft' AND i.status != 'void'"
    )
    suspend fun getLinkedReturnLines(companyId: String, originalInvoiceId: String): List<InvoiceLineEntity>

    @Query(
        "SELECT * FROM credit_debit_notes WHERE companyId = :companyId AND originalInvoiceId = :originalInvoiceId " +
            "AND status != 'rejected'"
    )
    suspend fun getActiveNotesForInvoice(companyId: String, originalInvoiceId: String): List<CreditDebitNoteEntity>

    @Query("SELECT * FROM credit_debit_notes WHERE companyId = :companyId AND idempotencyKey = :key AND idempotencyKey != '' LIMIT 1")
    suspend fun getCreditDebitNoteByKey(companyId: String, key: String): CreditDebitNoteEntity?

    // --- Payment Allocations ---
    @Query("SELECT * FROM payment_allocations WHERE companyId = :companyId ORDER BY createdAt DESC")
    fun observePaymentAllocations(companyId: String): Flow<List<PaymentAllocationEntity>>

    @Query("SELECT * FROM payment_allocations WHERE companyId = :companyId AND invoiceId = :invoiceId ORDER BY createdAt ASC")
    suspend fun getAllocationsForInvoice(companyId: String, invoiceId: String): List<PaymentAllocationEntity>

    @Query("SELECT * FROM payment_allocations WHERE companyId = :companyId AND voucherId = :voucherId ORDER BY createdAt ASC")
    suspend fun getAllocationsForVoucher(companyId: String, voucherId: String): List<PaymentAllocationEntity>

    @Query("SELECT * FROM payment_allocations WHERE companyId = :companyId AND partyId = :partyId ORDER BY createdAt ASC")
    suspend fun getAllocationsForParty(companyId: String, partyId: String): List<PaymentAllocationEntity>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertPaymentAllocation(allocation: PaymentAllocationEntity)

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertPaymentAllocations(allocations: List<PaymentAllocationEntity>)

    // --- Voucher Lines ---
    @Query("SELECT * FROM voucher_lines WHERE companyId = :companyId ORDER BY voucherId ASC, lineNo ASC")
    fun observeVoucherLines(companyId: String): Flow<List<VoucherLineEntity>>

    @Query("SELECT * FROM voucher_lines WHERE companyId = :companyId AND voucherId = :voucherId ORDER BY lineNo ASC")
    suspend fun getVoucherLines(companyId: String, voucherId: String): List<VoucherLineEntity>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertVoucherLines(lines: List<VoucherLineEntity>)

    // --- Party Governance ---
    @Update
    suspend fun updateParty(party: PartyEntity)

    @Query("SELECT * FROM invoices WHERE companyId = :companyId AND partyId = :partyId AND status != 'draft' ORDER BY issueDate ASC, createdAt ASC")
    suspend fun getPostedInvoicesForParty(companyId: String, partyId: String): List<InvoiceEntity>

    @Query("SELECT * FROM vouchers WHERE companyId = :companyId AND partyId = :partyId ORDER BY voucherDate ASC, createdAt ASC")
    suspend fun getVouchersForParty(companyId: String, partyId: String): List<VoucherEntity>

    @Query("SELECT * FROM credit_debit_notes WHERE companyId = :companyId AND partyId = :partyId AND status = 'posted' ORDER BY issueDate ASC, createdAt ASC")
    suspend fun getPostedNotesForParty(companyId: String, partyId: String): List<CreditDebitNoteEntity>

    // --- Multi-Barcode ---
    @Query("SELECT * FROM item_barcodes WHERE companyId = :companyId ORDER BY isPrimary DESC, barcode ASC")
    fun observeItemBarcodes(companyId: String): Flow<List<ItemBarcodeEntity>>

    @Query("SELECT * FROM item_barcodes WHERE companyId = :companyId AND itemId = :itemId ORDER BY isPrimary DESC, barcode ASC")
    suspend fun getBarcodesForItem(companyId: String, itemId: String): List<ItemBarcodeEntity>

    @Query("SELECT * FROM item_barcodes WHERE companyId = :companyId AND barcode = :barcode LIMIT 1")
    suspend fun findByBarcode(companyId: String, barcode: String): ItemBarcodeEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertItemBarcode(barcode: ItemBarcodeEntity)

    @Query("DELETE FROM item_barcodes WHERE companyId = :companyId AND id = :barcodeId")
    suspend fun deleteItemBarcode(companyId: String, barcodeId: String)

    // --- Item Price Tiers ---
    @Query("SELECT * FROM item_price_tiers WHERE companyId = :companyId ORDER BY itemId ASC, minQtyScaled ASC")
    fun observeItemPriceTiers(companyId: String): Flow<List<ItemPriceTierEntity>>

    @Query(
        "SELECT * FROM item_price_tiers WHERE companyId = :companyId AND itemId = :itemId " +
            "AND isActive = 1 ORDER BY minQtyScaled DESC"
    )
    suspend fun getActivePriceTiersForItem(companyId: String, itemId: String): List<ItemPriceTierEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertItemPriceTier(tier: ItemPriceTierEntity)

    @Query("DELETE FROM item_price_tiers WHERE companyId = :companyId AND id = :tierId")
    suspend fun deleteItemPriceTier(companyId: String, tierId: String)

    // --- Physical Stock Count Sessions ---
    @Query("SELECT * FROM stock_count_sessions WHERE companyId = :companyId ORDER BY countDate DESC, createdAt DESC")
    fun observeStockCountSessions(companyId: String): Flow<List<StockCountSessionEntity>>

    @Query("SELECT * FROM stock_count_sessions WHERE companyId = :companyId AND id = :sessionId LIMIT 1")
    suspend fun getStockCountSessionById(companyId: String, sessionId: String): StockCountSessionEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertStockCountSession(session: StockCountSessionEntity)

    @Update
    suspend fun updateStockCountSession(session: StockCountSessionEntity)

    @Query("SELECT * FROM stock_count_lines WHERE companyId = :companyId ORDER BY sessionId ASC, sku ASC")
    fun observeStockCountLines(companyId: String): Flow<List<StockCountLineEntity>>

    @Query("SELECT * FROM stock_count_lines WHERE companyId = :companyId AND sessionId = :sessionId ORDER BY sku ASC")
    suspend fun getStockCountLines(companyId: String, sessionId: String): List<StockCountLineEntity>

    @Query("SELECT * FROM stock_count_lines WHERE companyId = :companyId AND id = :lineId LIMIT 1")
    suspend fun getStockCountLineById(companyId: String, lineId: String): StockCountLineEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertStockCountLines(lines: List<StockCountLineEntity>)

    @Update
    suspend fun updateStockCountLine(line: StockCountLineEntity)

    // --- Ledger Account Hierarchy Helpers ---
    @Query("SELECT COUNT(*) FROM ledger_accounts WHERE companyId = :companyId AND parentAccountId = :accountId AND isArchived = 0")
    suspend fun countActiveChildAccounts(companyId: String, accountId: String): Int

    @Query("SELECT COUNT(*) FROM postings WHERE companyId = :companyId AND accountId = :accountId")
    suspend fun countPostingsForAccount(companyId: String, accountId: String): Int
}
