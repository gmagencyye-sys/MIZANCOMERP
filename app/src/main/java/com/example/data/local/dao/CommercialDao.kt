package com.example.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Update
import com.example.data.local.entity.BankReconciliationEntity
import com.example.data.local.entity.DepreciationRunEntity
import com.example.data.local.entity.FifoLayerEntity
import com.example.data.local.entity.FixedAssetEntity
import com.example.data.local.entity.InventoryItemEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.InvoiceLineEntity
import com.example.data.local.entity.PartyEntity
import com.example.data.local.entity.StockMovementEntity
import com.example.data.local.entity.TaxRateEntity
import com.example.data.local.entity.TreasuryAccountEntity
import com.example.data.local.entity.VoucherEntity
import com.example.data.local.entity.WarehouseEntity
import com.example.data.local.entity.WarehouseStockEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface CommercialDao {

    // --- Tax Rates ---
    @Query("SELECT * FROM tax_rates WHERE companyId = :companyId ORDER BY rateBps ASC")
    fun observeTaxRates(companyId: String): Flow<List<TaxRateEntity>>

    @Query("SELECT * FROM tax_rates WHERE companyId = :companyId")
    suspend fun getTaxRates(companyId: String): List<TaxRateEntity>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertTaxRate(rate: TaxRateEntity)

    // --- Parties (Customers & Suppliers) ---
    @Query("SELECT * FROM parties WHERE companyId = :companyId ORDER BY code ASC")
    fun observeParties(companyId: String): Flow<List<PartyEntity>>

    @Query("SELECT * FROM parties WHERE companyId = :companyId ORDER BY code ASC")
    suspend fun getParties(companyId: String): List<PartyEntity>

    @Query("SELECT * FROM parties WHERE companyId = :companyId AND id = :partyId LIMIT 1")
    suspend fun getPartyById(companyId: String, partyId: String): PartyEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertParty(party: PartyEntity)

    // --- Warehouses ---
    @Query("SELECT * FROM warehouses WHERE companyId = :companyId ORDER BY isActive DESC, code ASC")
    fun observeWarehouses(companyId: String): Flow<List<WarehouseEntity>>

    @Query("SELECT * FROM warehouses WHERE companyId = :companyId ORDER BY isActive DESC, code ASC")
    suspend fun getWarehouses(companyId: String): List<WarehouseEntity>

    @Query("SELECT * FROM warehouses WHERE companyId = :companyId AND id = :warehouseId LIMIT 1")
    suspend fun getWarehouseById(companyId: String, warehouseId: String): WarehouseEntity?

    @Query("SELECT * FROM warehouses WHERE companyId = :companyId AND UPPER(code) = UPPER(:code) LIMIT 1")
    suspend fun getWarehouseByCode(companyId: String, code: String): WarehouseEntity?

    @Query("SELECT COUNT(*) FROM warehouses WHERE companyId = :companyId AND isActive = 1")
    suspend fun countActiveWarehouses(companyId: String): Int

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertWarehouse(warehouse: WarehouseEntity)

    @Update
    suspend fun updateWarehouse(warehouse: WarehouseEntity)

    @Query("DELETE FROM warehouses WHERE companyId = :companyId AND id = :warehouseId")
    suspend fun deleteWarehouseById(companyId: String, warehouseId: String)

    @Query("SELECT COUNT(*) FROM warehouse_stock WHERE companyId = :companyId AND warehouseId = :warehouseId AND qtyScaled != 0")
    suspend fun countNonZeroStockRowsForWarehouse(companyId: String, warehouseId: String): Int

    @Query("SELECT COUNT(*) FROM warehouse_stock WHERE companyId = :companyId AND warehouseId = :warehouseId AND qtyScaled < 0")
    suspend fun countNegativeStockRowsForWarehouse(companyId: String, warehouseId: String): Int

    @Query("DELETE FROM warehouse_stock WHERE companyId = :companyId AND warehouseId = :warehouseId AND qtyScaled = 0")
    suspend fun deleteZeroStockRowsForWarehouse(companyId: String, warehouseId: String)

    @Query("SELECT COUNT(*) FROM stock_movements WHERE companyId = :companyId AND (warehouseId = :warehouseId OR targetWarehouseId = :warehouseId)")
    suspend fun countStockMovementsForWarehouse(companyId: String, warehouseId: String): Int

    @Query("SELECT COUNT(*) FROM fifo_layers WHERE companyId = :companyId AND warehouseId = :warehouseId")
    suspend fun countFifoLayersForWarehouse(companyId: String, warehouseId: String): Int

    @Query("SELECT COUNT(*) FROM invoice_lines WHERE companyId = :companyId AND warehouseId = :warehouseId")
    suspend fun countInvoiceLinesForWarehouse(companyId: String, warehouseId: String): Int

    @Query("SELECT COUNT(*) FROM stock_count_sessions WHERE companyId = :companyId AND warehouseId = :warehouseId")
    suspend fun countStockCountSessionsForWarehouse(companyId: String, warehouseId: String): Int

    @Query("SELECT COUNT(*) FROM trade_order_lines WHERE companyId = :companyId AND warehouseId = :warehouseId")
    suspend fun countTradeOrderLinesForWarehouse(companyId: String, warehouseId: String): Int

    @Query("SELECT COUNT(*) FROM recurring_invoice_templates WHERE companyId = :companyId AND warehouseId = :warehouseId")
    suspend fun countRecurringTemplatesForWarehouse(companyId: String, warehouseId: String): Int

    @Query(
        "SELECT COUNT(*) FROM stock_count_sessions " +
            "WHERE companyId = :companyId AND warehouseId = :warehouseId AND status IN ('draft', 'counting', 'pending_approval')"
    )
    suspend fun countOpenStockCountSessionsForWarehouse(companyId: String, warehouseId: String): Int

    @Query(
        "SELECT COUNT(DISTINCT i.id) FROM invoices i " +
            "INNER JOIN invoice_lines il ON i.companyId = il.companyId AND i.id = il.invoiceId " +
            "WHERE il.companyId = :companyId AND il.warehouseId = :warehouseId AND i.status = 'draft'"
    )
    suspend fun countDraftInvoicesForWarehouse(companyId: String, warehouseId: String): Int

    @Query(
        "SELECT COUNT(DISTINCT o.id) FROM trade_orders o " +
            "INNER JOIN trade_order_lines ol ON o.companyId = ol.companyId AND o.id = ol.orderId " +
            "WHERE ol.companyId = :companyId AND ol.warehouseId = :warehouseId AND o.status IN ('draft', 'confirmed')"
    )
    suspend fun countOpenTradeOrdersForWarehouse(companyId: String, warehouseId: String): Int

    @Query(
        "SELECT COUNT(*) FROM recurring_invoice_templates " +
            "WHERE companyId = :companyId AND warehouseId = :warehouseId AND isActive = 1"
    )
    suspend fun countActiveRecurringTemplatesForWarehouse(companyId: String, warehouseId: String): Int

    // --- Inventory Items & Stock ---
    @Query("SELECT * FROM inventory_items WHERE companyId = :companyId ORDER BY sku ASC")
    fun observeInventoryItems(companyId: String): Flow<List<InventoryItemEntity>>

    @Query("SELECT * FROM inventory_items WHERE companyId = :companyId ORDER BY sku ASC")
    suspend fun getInventoryItems(companyId: String): List<InventoryItemEntity>

    @Query("SELECT * FROM inventory_items WHERE companyId = :companyId AND id = :itemId LIMIT 1")
    suspend fun getInventoryItemById(companyId: String, itemId: String): InventoryItemEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertInventoryItem(item: InventoryItemEntity)

    @Update
    suspend fun updateInventoryItem(item: InventoryItemEntity)

    @Query("SELECT * FROM warehouse_stock WHERE companyId = :companyId")
    fun observeWarehouseStocks(companyId: String): Flow<List<WarehouseStockEntity>>

    @Query(
        "SELECT * FROM warehouse_stock WHERE companyId = :companyId AND itemId = :itemId AND warehouseId = :warehouseId LIMIT 1"
    )
    suspend fun getWarehouseStock(companyId: String, itemId: String, warehouseId: String): WarehouseStockEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertWarehouseStock(stock: WarehouseStockEntity)

    // --- FIFO Layers ---
    @Query(
        "SELECT * FROM fifo_layers WHERE companyId = :companyId AND itemId = :itemId AND warehouseId = :warehouseId " +
            "AND qtyRemainingScaled > 0 ORDER BY layerDate ASC, createdSeq ASC"
    )
    suspend fun getOpenFifoLayers(companyId: String, itemId: String, warehouseId: String): List<FifoLayerEntity>

    @Query("SELECT COALESCE(MAX(createdSeq), 0) FROM fifo_layers WHERE companyId = :companyId")
    suspend fun getMaxFifoSeq(companyId: String): Long

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertFifoLayer(layer: FifoLayerEntity)

    @Update
    suspend fun updateFifoLayer(layer: FifoLayerEntity)

    // --- Stock Movements ---
    @Query("SELECT * FROM stock_movements WHERE companyId = :companyId ORDER BY movementDate DESC, createdAt DESC")
    fun observeStockMovements(companyId: String): Flow<List<StockMovementEntity>>

    @Query("SELECT * FROM stock_movements WHERE companyId = :companyId AND idempotencyKey = :key LIMIT 1")
    suspend fun getStockMovementByKey(companyId: String, key: String): StockMovementEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertStockMovement(movement: StockMovementEntity)

    // --- Invoices ---
    @Query("SELECT * FROM invoices WHERE companyId = :companyId ORDER BY issueDate DESC, createdAt DESC")
    fun observeInvoices(companyId: String): Flow<List<InvoiceEntity>>

    @Query("SELECT * FROM invoices WHERE companyId = :companyId")
    suspend fun getInvoices(companyId: String): List<InvoiceEntity>

    @Query("SELECT * FROM invoices WHERE companyId = :companyId AND idempotencyKey = :key LIMIT 1")
    suspend fun getInvoiceByKey(companyId: String, key: String): InvoiceEntity?

    @Query("SELECT COUNT(*) FROM invoices WHERE companyId = :companyId AND invoiceType = :type")
    suspend fun countInvoicesByType(companyId: String, type: String): Int

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertInvoice(invoice: InvoiceEntity)

    @Update
    suspend fun updateInvoice(invoice: InvoiceEntity)

    @Query("SELECT * FROM invoice_lines WHERE companyId = :companyId")
    fun observeInvoiceLines(companyId: String): Flow<List<InvoiceLineEntity>>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertInvoiceLines(lines: List<InvoiceLineEntity>)

    // --- Treasury Accounts ---
    @Query("SELECT * FROM treasury_accounts WHERE companyId = :companyId ORDER BY accountKind ASC, nameAr ASC")
    fun observeTreasuryAccounts(companyId: String): Flow<List<TreasuryAccountEntity>>

    @Query("SELECT * FROM treasury_accounts WHERE companyId = :companyId AND id = :id LIMIT 1")
    suspend fun getTreasuryAccountById(companyId: String, id: String): TreasuryAccountEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertTreasuryAccount(account: TreasuryAccountEntity)

    // --- Vouchers ---
    @Query("SELECT * FROM vouchers WHERE companyId = :companyId ORDER BY voucherDate DESC, createdAt DESC")
    fun observeVouchers(companyId: String): Flow<List<VoucherEntity>>

    @Query("SELECT * FROM vouchers WHERE companyId = :companyId ORDER BY voucherDate DESC, createdAt DESC")
    suspend fun getVouchers(companyId: String): List<VoucherEntity>

    @Query("SELECT * FROM vouchers WHERE companyId = :companyId AND idempotencyKey = :key LIMIT 1")
    suspend fun getVoucherByKey(companyId: String, key: String): VoucherEntity?

    @Query("SELECT COUNT(*) FROM vouchers WHERE companyId = :companyId AND voucherType = :type")
    suspend fun countVouchersByType(companyId: String, type: String): Int

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertVoucher(voucher: VoucherEntity)

    // --- Bank Reconciliations ---
    @Query("SELECT * FROM bank_reconciliations WHERE companyId = :companyId ORDER BY statementDate DESC, createdAt DESC")
    fun observeBankReconciliations(companyId: String): Flow<List<BankReconciliationEntity>>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertBankReconciliation(rec: BankReconciliationEntity)

    // --- Fixed Assets & Depreciation ---
    @Query("SELECT * FROM fixed_assets WHERE companyId = :companyId ORDER BY assetCode ASC")
    fun observeFixedAssets(companyId: String): Flow<List<FixedAssetEntity>>

    @Query("SELECT * FROM fixed_assets WHERE companyId = :companyId AND id = :assetId LIMIT 1")
    suspend fun getFixedAssetById(companyId: String, assetId: String): FixedAssetEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertFixedAsset(asset: FixedAssetEntity)

    @Update
    suspend fun updateFixedAsset(asset: FixedAssetEntity)

    @Query("SELECT * FROM depreciation_runs WHERE companyId = :companyId ORDER BY periodMonth DESC, createdAt DESC")
    fun observeDepreciationRuns(companyId: String): Flow<List<DepreciationRunEntity>>

    @Query("SELECT * FROM depreciation_runs WHERE companyId = :companyId AND assetId = :assetId AND periodMonth = :month LIMIT 1")
    suspend fun getDepreciationRun(companyId: String, assetId: String, month: String): DepreciationRunEntity?

    @Query("SELECT * FROM depreciation_runs WHERE companyId = :companyId AND idempotencyKey = :key LIMIT 1")
    suspend fun getDepreciationRunByKey(companyId: String, key: String): DepreciationRunEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertDepreciationRun(run: DepreciationRunEntity)
}
