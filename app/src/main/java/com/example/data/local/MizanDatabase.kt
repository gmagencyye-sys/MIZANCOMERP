package com.example.data.local

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import com.example.data.local.dao.CommercialDao
import com.example.data.local.dao.CommercialV6Dao
import com.example.data.local.dao.EnterpriseDao
import com.example.data.local.dao.GrowthDao
import com.example.data.local.dao.LedgerDao
import com.example.data.local.dao.PrintingAndAttachmentsV7Dao
import com.example.data.local.dao.RentalAndMonetizationDao
import com.example.data.local.dao.ReportSqlDao
import com.example.data.local.dao.SyncOutboxV8Dao
import com.example.data.local.entity.ApprovalRequestEntity
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.BackupRecordEntity
import com.example.data.local.entity.BankReconciliationEntity
import com.example.data.local.entity.BranchEntity
import com.example.data.local.entity.CashSessionEntity
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.CreditDebitNoteEntity
import com.example.data.local.entity.CurrencyEntity
import com.example.data.local.entity.DepreciationRunEntity
import com.example.data.local.entity.EmployeeEntity
import com.example.data.local.entity.EntryCounterEntity
import com.example.data.local.entity.ExchangeRateEntity
import com.example.data.local.entity.ExpenseClaimEntity
import com.example.data.local.entity.FifoLayerEntity
import com.example.data.local.entity.FiscalPeriodEntity
import com.example.data.local.entity.FixedAssetEntity
import com.example.data.local.entity.FxRevaluationRunEntity
import com.example.data.local.entity.InstallmentItemEntity
import com.example.data.local.entity.InstallmentPlanEntity
import com.example.data.local.entity.InventoryItemEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.InvoiceLineEntity
import com.example.data.local.entity.JournalDraftEntity
import com.example.data.local.entity.JournalDraftLineEntity
import com.example.data.local.entity.JournalEntryEntity
import com.example.data.local.entity.LedgerAccountEntity
import com.example.data.local.entity.LocalAccountEntity
import com.example.data.local.entity.LocalLicenseStateEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.PartyEntity
import com.example.data.local.entity.PayrollLineEntity
import com.example.data.local.entity.PayrollRunEntity
import com.example.data.local.entity.PendingFeedbackEntity
import com.example.data.local.entity.PeriodCloseLogEntity
import com.example.data.local.entity.PostingEntity
import com.example.data.local.entity.PostingMapEntity
import com.example.data.local.entity.QuotaUsageCounterEntity
import com.example.data.local.entity.RecurringInvoiceTemplateEntity
import com.example.data.local.entity.RentalAssetEntity
import com.example.data.local.entity.RentalContractEntity
import com.example.data.local.entity.RentalInstallmentEntity
import com.example.data.local.entity.RentalMaintenanceLogEntity
import com.example.data.local.entity.StockMovementEntity
import com.example.data.local.entity.TaxRateEntity
import com.example.data.local.entity.TradeOrderEntity
import com.example.data.local.entity.TradeOrderLineEntity
import com.example.data.local.entity.TreasuryAccountEntity
import com.example.data.local.entity.UnitOfMeasureEntity
import com.example.data.local.entity.VoucherEntity
import com.example.data.local.entity.DocumentAttachmentEntity
import com.example.data.local.entity.DocumentCounterEntity
import com.example.data.local.entity.ItemBarcodeEntity
import com.example.data.local.entity.ItemPriceTierEntity
import com.example.data.local.entity.PaymentAllocationEntity
import com.example.data.local.entity.PrinterProfileEntity
import com.example.data.local.entity.StockCountLineEntity
import com.example.data.local.entity.StockCountSessionEntity
import com.example.data.local.entity.SyncOutboxEntity
import com.example.data.local.entity.VoucherLineEntity
import com.example.data.local.entity.WarehouseEntity
import com.example.data.local.entity.WarehouseStockEntity
import com.example.data.local.entity.WorkspaceInviteEntity

@Database(
    entities = [
        // Core Ledger (14 tables)
        CompanyEntity::class,
        CurrencyEntity::class,
        ExchangeRateEntity::class,
        FiscalPeriodEntity::class,
        LedgerAccountEntity::class,
        EntryCounterEntity::class,
        JournalEntryEntity::class,
        PostingEntity::class,
        AuditLogEntity::class,
        JournalDraftEntity::class,
        JournalDraftLineEntity::class,
        PostingMapEntity::class,
        PeriodCloseLogEntity::class,
        FxRevaluationRunEntity::class,
        // Commercial, Inventory, Treasury & Assets (14 tables)
        TaxRateEntity::class,
        PartyEntity::class,
        WarehouseEntity::class,
        InventoryItemEntity::class,
        WarehouseStockEntity::class,
        FifoLayerEntity::class,
        StockMovementEntity::class,
        InvoiceEntity::class,
        InvoiceLineEntity::class,
        TreasuryAccountEntity::class,
        VoucherEntity::class,
        BankReconciliationEntity::class,
        FixedAssetEntity::class,
        DepreciationRunEntity::class,
        // Enterprise Expansion: POS, Trade Cycle, HR/Payroll, Expenses, RBAC, Approvals, Backups (12 tables)
        CashSessionEntity::class,
        TradeOrderEntity::class,
        TradeOrderLineEntity::class,
        CreditDebitNoteEntity::class,
        UnitOfMeasureEntity::class,
        EmployeeEntity::class,
        PayrollRunEntity::class,
        PayrollLineEntity::class,
        ExpenseClaimEntity::class,
        LocalUserEntity::class,
        ApprovalRequestEntity::class,
        BackupRecordEntity::class,
        // Commercial Growth v3: Local Account, Multi-Branch, Recurring, Installments, Cloud Invites (6 tables)
        LocalAccountEntity::class,
        BranchEntity::class,
        RecurringInvoiceTemplateEntity::class,
        InstallmentPlanEntity::class,
        InstallmentItemEntity::class,
        WorkspaceInviteEntity::class,
        // Commercial v4: Rental/Lease-to-Own ERP, QuotaManager, ECDSA License State, Support Feedback (7 tables)
        RentalAssetEntity::class,
        RentalContractEntity::class,
        RentalInstallmentEntity::class,
        RentalMaintenanceLogEntity::class,
        QuotaUsageCounterEntity::class,
        LocalLicenseStateEntity::class,
        PendingFeedbackEntity::class,
        // Commercial & Inventory v6: Atomic Counters, Mixed Payments, Multi-Line Vouchers, Multi-Barcode, Price Tiers, Stock Count (7 tables)
        DocumentCounterEntity::class,
        PaymentAllocationEntity::class,
        VoucherLineEntity::class,
        ItemBarcodeEntity::class,
        ItemPriceTierEntity::class,
        StockCountSessionEntity::class,
        StockCountLineEntity::class,
        // Mega-Sprint 2 v7: Thermal Printer Profiles & Local Document Attachments ($0) (2 tables)
        PrinterProfileEntity::class,
        DocumentAttachmentEntity::class,
        // Mega-Sprint 3 v8: Offline-First Cloud Sync Outbox Queue (1 table)
        SyncOutboxEntity::class
    ],
    version = 8,
    exportSchema = true
)
abstract class MizanDatabase : RoomDatabase() {
    abstract fun ledgerDao(): LedgerDao
    abstract fun commercialDao(): CommercialDao
    abstract fun commercialV6Dao(): CommercialV6Dao
    abstract fun enterpriseDao(): EnterpriseDao
    abstract fun reportSqlDao(): ReportSqlDao
    abstract fun growthDao(): GrowthDao
    abstract fun rentalAndMonetizationDao(): RentalAndMonetizationDao
    abstract fun printingAndAttachmentsV7Dao(): PrintingAndAttachmentsV7Dao
    abstract fun syncOutboxV8Dao(): SyncOutboxV8Dao

    companion object {
        const val DB_NAME = "mizan_erp_v3.db"

        @Volatile
        private var INSTANCE: MizanDatabase? = null

        val MIGRATION_3_4 = object : Migration(3, 4) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE local_accounts ADD COLUMN usernameOrPhone TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE local_accounts ADD COLUMN backupRecoveryId TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE local_accounts ADD COLUMN lastBackupAt TEXT")
                db.execSQL("ALTER TABLE local_accounts ADD COLUMN lastBackupTarget TEXT")

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS rental_assets (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        branchId TEXT,
                        assetType TEXT NOT NULL,
                        nameAr TEXT NOT NULL,
                        nameEn TEXT NOT NULL,
                        uniqueIdentifier TEXT NOT NULL,
                        currencyCode TEXT NOT NULL,
                        purchaseCostMinor INTEGER NOT NULL,
                        bookValueMinor INTEGER NOT NULL,
                        isCapitalizedInLedger INTEGER NOT NULL DEFAULT 0,
                        linkedFixedAssetId TEXT,
                        status TEXT NOT NULL,
                        insuranceExpiry TEXT NOT NULL DEFAULT '',
                        licenseExpiry TEXT NOT NULL DEFAULT '',
                        notes TEXT NOT NULL DEFAULT '',
                        isActive INTEGER NOT NULL DEFAULT 1,
                        createdAt TEXT NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE INDEX IF NOT EXISTS index_rental_assets_companyId_status ON rental_assets(companyId, status)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_rental_assets_companyId_uniqueIdentifier ON rental_assets(companyId, uniqueIdentifier)")

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS rental_contracts (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        branchId TEXT,
                        assetId TEXT NOT NULL,
                        tenantPartyId TEXT NOT NULL,
                        contractNumber TEXT NOT NULL,
                        contractType TEXT NOT NULL,
                        billingCycle TEXT NOT NULL,
                        autoRenew INTEGER NOT NULL DEFAULT 0,
                        currencyCode TEXT NOT NULL,
                        rateOrTotalMinor INTEGER NOT NULL,
                        downPaymentMinor INTEGER NOT NULL DEFAULT 0,
                        balloonPaymentMinor INTEGER NOT NULL DEFAULT 0,
                        securityDepositMinor INTEGER NOT NULL DEFAULT 0,
                        depositRefundedMinor INTEGER NOT NULL DEFAULT 0,
                        depositForfeitedMinor INTEGER NOT NULL DEFAULT 0,
                        extraFeesMinor INTEGER NOT NULL DEFAULT 0,
                        installmentCount INTEGER NOT NULL DEFAULT 1,
                        paidAmountMinor INTEGER NOT NULL DEFAULT 0,
                        startDate TEXT NOT NULL,
                        endDate TEXT NOT NULL,
                        guarantorName TEXT NOT NULL DEFAULT '',
                        guarantorNationalId TEXT NOT NULL DEFAULT '',
                        guarantorPhone TEXT NOT NULL DEFAULT '',
                        status TEXT NOT NULL,
                        notes TEXT NOT NULL DEFAULT '',
                        createdAt TEXT NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE INDEX IF NOT EXISTS index_rental_contracts_companyId_status ON rental_contracts(companyId, status)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_rental_contracts_companyId_assetId ON rental_contracts(companyId, assetId)")
                db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS index_rental_contracts_companyId_contractNumber ON rental_contracts(companyId, contractNumber)")

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS rental_installments (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        contractId TEXT NOT NULL,
                        sequenceNo INTEGER NOT NULL,
                        dueDate TEXT NOT NULL,
                        amountMinor INTEGER NOT NULL,
                        extraFeeMinor INTEGER NOT NULL DEFAULT 0,
                        paidMinor INTEGER NOT NULL DEFAULT 0,
                        status TEXT NOT NULL,
                        voucherId TEXT,
                        journalEntryId TEXT,
                        paidAt TEXT
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE INDEX IF NOT EXISTS index_rental_installments_companyId_contractId ON rental_installments(companyId, contractId)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_rental_installments_companyId_status_dueDate ON rental_installments(companyId, status, dueDate)")

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS rental_maintenance_logs (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        branchId TEXT,
                        assetId TEXT NOT NULL,
                        category TEXT NOT NULL,
                        description TEXT NOT NULL,
                        costMinor INTEGER NOT NULL,
                        currencyCode TEXT NOT NULL,
                        expenseDate TEXT NOT NULL,
                        journalEntryId TEXT,
                        createdAt TEXT NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE INDEX IF NOT EXISTS index_rental_maintenance_logs_companyId_assetId ON rental_maintenance_logs(companyId, assetId)")

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS quota_usage_counters (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        periodKey TEXT NOT NULL,
                        opsUsed INTEGER NOT NULL DEFAULT 0,
                        pdfUsed INTEGER NOT NULL DEFAULT 0,
                        aiScansUsed INTEGER NOT NULL DEFAULT 0,
                        bonusOpsFromAds INTEGER NOT NULL DEFAULT 0,
                        bonusPdfFromAds INTEGER NOT NULL DEFAULT 0,
                        bonusCatalogFromAds INTEGER NOT NULL DEFAULT 0,
                        bonusRentalContractsFromAds INTEGER NOT NULL DEFAULT 0,
                        firstMonthStartedAt TEXT NOT NULL,
                        updatedAt TEXT NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS index_quota_usage_counters_companyId_periodKey ON quota_usage_counters(companyId, periodKey)")

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS local_license_state (
                        id TEXT NOT NULL PRIMARY KEY,
                        deviceAccountId TEXT NOT NULL,
                        planTier TEXT NOT NULL DEFAULT 'free',
                        expiryDateIso TEXT NOT NULL DEFAULT '',
                        signedActivationCode TEXT NOT NULL DEFAULT '',
                        verifiedAt TEXT NOT NULL DEFAULT '',
                        source TEXT NOT NULL DEFAULT 'free'
                    )
                    """.trimIndent()
                )

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS pending_feedback_queue (
                        id TEXT NOT NULL PRIMARY KEY,
                        category TEXT NOT NULL,
                        message TEXT NOT NULL,
                        appVersion TEXT NOT NULL,
                        uiMode TEXT NOT NULL,
                        screenName TEXT NOT NULL,
                        deliveryChannel TEXT NOT NULL,
                        createdAt TEXT NOT NULL,
                        synced INTEGER NOT NULL DEFAULT 0
                    )
                    """.trimIndent()
                )
            }
        }

        val MIGRATION_4_5 = object : Migration(4, 5) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE invoices ADD COLUMN requestHash TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE vouchers ADD COLUMN requestHash TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE quota_usage_counters ADD COLUMN aiAdvisorUsed INTEGER NOT NULL DEFAULT 0")
            }
        }

        val MIGRATION_5_6 = object : Migration(5, 6) {
            override fun migrate(db: SupportSQLiteDatabase) {
                // 1. Additive columns on existing tables (zero destructive changes)
                db.execSQL("ALTER TABLE ledger_accounts ADD COLUMN isArchived INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE ledger_accounts ADD COLUMN archivedAt TEXT")

                db.execSQL("ALTER TABLE parties ADD COLUMN priceTierCode TEXT NOT NULL DEFAULT 'retail'")
                db.execSQL("ALTER TABLE parties ADD COLUMN isArchived INTEGER NOT NULL DEFAULT 0")

                db.execSQL("ALTER TABLE invoices ADD COLUMN originalInvoiceId TEXT")
                db.execSQL("ALTER TABLE invoices ADD COLUMN additionalChargesMinor INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE invoices ADD COLUMN chargesAccountId TEXT")
                db.execSQL("ALTER TABLE invoices ADD COLUMN overpaymentPolicy TEXT NOT NULL DEFAULT 'reject'")
                db.execSQL("ALTER TABLE invoices ADD COLUMN changeGivenMinor INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE invoices ADD COLUMN advanceCreditMinor INTEGER NOT NULL DEFAULT 0")
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS idx_invoices_near_dup ON invoices " +
                        "(companyId, invoiceType, partyId, currencyCode, totalMinor, issueDate)"
                )

                db.execSQL("ALTER TABLE invoice_lines ADD COLUMN freeQtyScaled INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE invoice_lines ADD COLUMN taxRateId TEXT")
                db.execSQL("ALTER TABLE invoice_lines ADD COLUMN taxAccountId TEXT")
                db.execSQL("ALTER TABLE invoice_lines ADD COLUMN revenueAccountId TEXT")
                db.execSQL("ALTER TABLE invoice_lines ADD COLUMN inventoryAccountId TEXT")
                db.execSQL("ALTER TABLE invoice_lines ADD COLUMN lineChargeMinor INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE invoice_lines ADD COLUMN originalInvoiceLineId TEXT")

                db.execSQL("ALTER TABLE vouchers ADD COLUMN targetCurrencyCode TEXT")
                db.execSQL("ALTER TABLE vouchers ADD COLUMN targetAmountMinor INTEGER")
                db.execSQL("ALTER TABLE vouchers ADD COLUMN targetExchangeRate TEXT")
                db.execSQL("ALTER TABLE vouchers ADD COLUMN feeMinor INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE vouchers ADD COLUMN feeAccountId TEXT")
                db.execSQL("ALTER TABLE vouchers ADD COLUMN allocationMode TEXT NOT NULL DEFAULT 'fifo'")
                db.execSQL("ALTER TABLE vouchers ADD COLUMN advanceMinor INTEGER NOT NULL DEFAULT 0")
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS idx_vouchers_near_dup ON vouchers " +
                        "(companyId, voucherType, partyId, currencyCode, amountMinor, voucherDate)"
                )

                db.execSQL("ALTER TABLE credit_debit_notes ADD COLUMN requestHash TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE credit_debit_notes ADD COLUMN idempotencyKey TEXT NOT NULL DEFAULT ''")

                // 2. New v6 tables
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS document_counters (
                        companyId TEXT NOT NULL,
                        branchScope TEXT NOT NULL,
                        docType TEXT NOT NULL,
                        fiscalYear TEXT NOT NULL,
                        deviceTag TEXT NOT NULL DEFAULT '',
                        lastSeq INTEGER NOT NULL DEFAULT 0,
                        updatedAt TEXT NOT NULL,
                        PRIMARY KEY(companyId, branchScope, docType, fiscalYear)
                    )
                    """.trimIndent()
                )

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS payment_allocations (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        branchId TEXT,
                        sourceType TEXT NOT NULL,
                        sourceId TEXT NOT NULL,
                        invoiceId TEXT,
                        voucherId TEXT,
                        cashSessionId TEXT,
                        partyId TEXT,
                        paymentMethod TEXT NOT NULL,
                        treasuryAccountId TEXT,
                        ledgerAccountId TEXT NOT NULL,
                        currencyCode TEXT NOT NULL,
                        exchangeRate TEXT NOT NULL,
                        amountMinor INTEGER NOT NULL,
                        tenderedMinor INTEGER NOT NULL DEFAULT 0,
                        changeMinor INTEGER NOT NULL DEFAULT 0,
                        isAdvance INTEGER NOT NULL DEFAULT 0,
                        createdAt TEXT NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_pay_alloc_invoice ON payment_allocations (companyId, invoiceId)")
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_pay_alloc_voucher ON payment_allocations (companyId, voucherId)")
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_pay_alloc_party ON payment_allocations (companyId, partyId)")
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_pay_alloc_session ON payment_allocations (companyId, cashSessionId)")

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS voucher_lines (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        voucherId TEXT NOT NULL,
                        lineNo INTEGER NOT NULL,
                        accountId TEXT NOT NULL,
                        partyId TEXT,
                        description TEXT NOT NULL,
                        amountMinor INTEGER NOT NULL,
                        costCenterCode TEXT NOT NULL DEFAULT ''
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_voucher_lines_voucher ON voucher_lines (companyId, voucherId)")

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS item_barcodes (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        itemId TEXT NOT NULL,
                        barcode TEXT NOT NULL,
                        uomCode TEXT NOT NULL DEFAULT 'EA',
                        packFactorScaled INTEGER NOT NULL DEFAULT 100,
                        labelAr TEXT NOT NULL DEFAULT '',
                        isPrimary INTEGER NOT NULL DEFAULT 0,
                        createdAt TEXT NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS idx_item_barcodes_unique ON item_barcodes (companyId, barcode)")
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_item_barcodes_item ON item_barcodes (companyId, itemId)")

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS item_price_tiers (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        itemId TEXT NOT NULL,
                        tierCode TEXT NOT NULL,
                        tierNameAr TEXT NOT NULL,
                        tierNameEn TEXT NOT NULL,
                        currencyCode TEXT NOT NULL,
                        unitPriceMinor INTEGER NOT NULL,
                        minQtyScaled INTEGER NOT NULL DEFAULT 100,
                        isActive INTEGER NOT NULL DEFAULT 1,
                        updatedAt TEXT NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS idx_item_price_tiers_unique ON item_price_tiers (companyId, itemId, tierCode, currencyCode)")
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_item_price_tiers_item ON item_price_tiers (companyId, itemId)")

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS stock_count_sessions (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        branchId TEXT,
                        warehouseId TEXT NOT NULL,
                        fiscalPeriodId TEXT NOT NULL,
                        sessionNumber TEXT NOT NULL,
                        countDate TEXT NOT NULL,
                        status TEXT NOT NULL,
                        totalItemsCount INTEGER NOT NULL DEFAULT 0,
                        varianceItemsCount INTEGER NOT NULL DEFAULT 0,
                        netVarianceValueMinor INTEGER NOT NULL DEFAULT 0,
                        journalEntryId TEXT,
                        approvalRequestId TEXT,
                        notes TEXT NOT NULL DEFAULT '',
                        createdBy TEXT NOT NULL,
                        approvedBy TEXT,
                        createdAt TEXT NOT NULL,
                        postedAt TEXT
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_count_number ON stock_count_sessions (companyId, sessionNumber)")
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_stock_count_status ON stock_count_sessions (companyId, status)")

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS stock_count_lines (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        sessionId TEXT NOT NULL,
                        itemId TEXT NOT NULL,
                        sku TEXT NOT NULL,
                        itemNameAr TEXT NOT NULL,
                        systemQtyScaled INTEGER NOT NULL,
                        countedQtyScaled INTEGER NOT NULL,
                        varianceQtyScaled INTEGER NOT NULL,
                        unitCostMinor INTEGER NOT NULL,
                        varianceValueMinor INTEGER NOT NULL,
                        reason TEXT NOT NULL DEFAULT ''
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_stock_count_lines_session ON stock_count_lines (companyId, sessionId)")

                // 3. Seed document_counters from MAX actual trailing sequence (never COUNT(*) alone) so numbering gaps never collide
                db.execSQL(
                    """
                    INSERT OR IGNORE INTO document_counters (companyId, branchScope, docType, fiscalYear, deviceTag, lastSeq, updatedAt)
                    SELECT companyId,
                           COALESCE(NULLIF(branchId, ''), 'MAIN'),
                           CASE invoiceType
                               WHEN 'sales' THEN 'INV'
                               WHEN 'sales_return' THEN 'SRT'
                               WHEN 'purchase' THEN 'PINV'
                               WHEN 'purchase_return' THEN 'PRT'
                               ELSE 'QT'
                           END,
                           substr(issueDate, 1, 4),
                           '',
                           CASE
                               WHEN MAX(
                                   CASE
                                       WHEN length(invoiceNumber) >= 6 AND substr(invoiceNumber, -6, 1) BETWEEN '0' AND '9' THEN CAST(substr(invoiceNumber, -6) AS INTEGER)
                                       WHEN length(invoiceNumber) >= 5 AND substr(invoiceNumber, -5, 1) BETWEEN '0' AND '9' THEN CAST(substr(invoiceNumber, -5) AS INTEGER)
                                       ELSE CAST(substr(invoiceNumber, -4) AS INTEGER)
                                   END
                               ) > COUNT(*) THEN MAX(
                                   CASE
                                       WHEN length(invoiceNumber) >= 6 AND substr(invoiceNumber, -6, 1) BETWEEN '0' AND '9' THEN CAST(substr(invoiceNumber, -6) AS INTEGER)
                                       WHEN length(invoiceNumber) >= 5 AND substr(invoiceNumber, -5, 1) BETWEEN '0' AND '9' THEN CAST(substr(invoiceNumber, -5) AS INTEGER)
                                       ELSE CAST(substr(invoiceNumber, -4) AS INTEGER)
                                   END
                               )
                               ELSE COUNT(*)
                           END,
                           COALESCE(MAX(createdAt), '2026-01-01T00:00:00Z')
                    FROM invoices
                    WHERE status != 'draft'
                    GROUP BY companyId, COALESCE(NULLIF(branchId, ''), 'MAIN'), invoiceType, substr(issueDate, 1, 4)
                    """.trimIndent()
                )
                db.execSQL(
                    """
                    INSERT OR IGNORE INTO document_counters (companyId, branchScope, docType, fiscalYear, deviceTag, lastSeq, updatedAt)
                    SELECT companyId,
                           COALESCE(NULLIF(branchId, ''), 'MAIN'),
                           CASE voucherType
                               WHEN 'receipt' THEN 'RV'
                               WHEN 'payment' THEN 'PV'
                               WHEN 'transfer' THEN 'TV'
                               ELSE 'EV'
                           END,
                           substr(voucherDate, 1, 4),
                           '',
                           CASE
                               WHEN MAX(
                                   CASE
                                       WHEN length(voucherNumber) >= 6 AND substr(voucherNumber, -6, 1) BETWEEN '0' AND '9' THEN CAST(substr(voucherNumber, -6) AS INTEGER)
                                       WHEN length(voucherNumber) >= 5 AND substr(voucherNumber, -5, 1) BETWEEN '0' AND '9' THEN CAST(substr(voucherNumber, -5) AS INTEGER)
                                       ELSE CAST(substr(voucherNumber, -4) AS INTEGER)
                                   END
                               ) > COUNT(*) THEN MAX(
                                   CASE
                                       WHEN length(voucherNumber) >= 6 AND substr(voucherNumber, -6, 1) BETWEEN '0' AND '9' THEN CAST(substr(voucherNumber, -6) AS INTEGER)
                                       WHEN length(voucherNumber) >= 5 AND substr(voucherNumber, -5, 1) BETWEEN '0' AND '9' THEN CAST(substr(voucherNumber, -5) AS INTEGER)
                                       ELSE CAST(substr(voucherNumber, -4) AS INTEGER)
                                   END
                               )
                               ELSE COUNT(*)
                           END,
                           COALESCE(MAX(createdAt), '2026-01-01T00:00:00Z')
                    FROM vouchers
                    GROUP BY companyId, COALESCE(NULLIF(branchId, ''), 'MAIN'), voucherType, substr(voucherDate, 1, 4)
                    """.trimIndent()
                )
                db.execSQL(
                    """
                    INSERT OR IGNORE INTO document_counters (companyId, branchScope, docType, fiscalYear, deviceTag, lastSeq, updatedAt)
                    SELECT companyId,
                           'MAIN',
                           CASE noteType WHEN 'credit_note' THEN 'CN' ELSE 'DN' END,
                           substr(issueDate, 1, 4),
                           '',
                           CASE
                               WHEN MAX(
                                   CASE
                                       WHEN length(noteNumber) >= 6 AND substr(noteNumber, -6, 1) BETWEEN '0' AND '9' THEN CAST(substr(noteNumber, -6) AS INTEGER)
                                       WHEN length(noteNumber) >= 5 AND substr(noteNumber, -5, 1) BETWEEN '0' AND '9' THEN CAST(substr(noteNumber, -5) AS INTEGER)
                                       ELSE CAST(substr(noteNumber, -4) AS INTEGER)
                                   END
                               ) > COUNT(*) THEN MAX(
                                   CASE
                                       WHEN length(noteNumber) >= 6 AND substr(noteNumber, -6, 1) BETWEEN '0' AND '9' THEN CAST(substr(noteNumber, -6) AS INTEGER)
                                       WHEN length(noteNumber) >= 5 AND substr(noteNumber, -5, 1) BETWEEN '0' AND '9' THEN CAST(substr(noteNumber, -5) AS INTEGER)
                                       ELSE CAST(substr(noteNumber, -4) AS INTEGER)
                                   END
                               )
                               ELSE COUNT(*)
                           END,
                           COALESCE(MAX(createdAt), '2026-01-01T00:00:00Z')
                    FROM credit_debit_notes
                    GROUP BY companyId, noteType, substr(issueDate, 1, 4)
                    """.trimIndent()
                )
            }
        }

        val MIGRATION_6_7 = object : Migration(6, 7) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS printer_profiles (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        name TEXT NOT NULL,
                        transportType TEXT NOT NULL,
                        paperWidthMm INTEGER NOT NULL DEFAULT 80,
                        bluetoothAddress TEXT NOT NULL DEFAULT '',
                        tcpHost TEXT NOT NULL DEFAULT '',
                        tcpPort INTEGER NOT NULL DEFAULT 9100,
                        usbVendorId INTEGER NOT NULL DEFAULT 0,
                        usbProductId INTEGER NOT NULL DEFAULT 0,
                        useArabicRaster INTEGER NOT NULL DEFAULT 1,
                        autoCut INTEGER NOT NULL DEFAULT 1,
                        openCashDrawer INTEGER NOT NULL DEFAULT 0,
                        copies INTEGER NOT NULL DEFAULT 1,
                        headerText TEXT NOT NULL DEFAULT '',
                        footerText TEXT NOT NULL DEFAULT '',
                        isDefault INTEGER NOT NULL DEFAULT 0,
                        createdAt TEXT NOT NULL,
                        updatedAt TEXT NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_printer_profiles_company ON printer_profiles (companyId)")

                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS document_attachments (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        entityType TEXT NOT NULL,
                        entityId TEXT NOT NULL,
                        fileName TEXT NOT NULL,
                        mimeType TEXT NOT NULL,
                        relativePath TEXT NOT NULL,
                        sizeBytes INTEGER NOT NULL,
                        sha256Hex TEXT NOT NULL,
                        caption TEXT NOT NULL DEFAULT '',
                        createdBy TEXT NOT NULL DEFAULT 'owner',
                        createdAt TEXT NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_doc_attachments_entity ON document_attachments (companyId, entityType, entityId)")
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_doc_attachments_company ON document_attachments (companyId)")
            }
        }

        val MIGRATION_7_8 = object : Migration(7, 8) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS sync_outbox (
                        id TEXT NOT NULL PRIMARY KEY,
                        companyId TEXT NOT NULL,
                        entityType TEXT NOT NULL,
                        entityId TEXT NOT NULL,
                        displayRef TEXT NOT NULL,
                        idempotencyKey TEXT NOT NULL,
                        requestHash TEXT NOT NULL DEFAULT '',
                        status TEXT NOT NULL DEFAULT 'pending',
                        retryCount INTEGER NOT NULL DEFAULT 0,
                        lastError TEXT NOT NULL DEFAULT '',
                        createdAt TEXT NOT NULL,
                        updatedAt TEXT NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_sync_outbox_company_status ON sync_outbox (companyId, status)")
                db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_outbox_entity ON sync_outbox (companyId, entityType, entityId)")
            }
        }

        fun getInstance(context: Context): MizanDatabase {
            return INSTANCE ?: synchronized(this) {
                INSTANCE ?: Room.databaseBuilder(
                    context.applicationContext,
                    MizanDatabase::class.java,
                    DB_NAME
                )
                    .addMigrations(MIGRATION_3_4, MIGRATION_4_5, MIGRATION_5_6, MIGRATION_6_7, MIGRATION_7_8)
                    .addCallback(object : Callback() {
                        override fun onCreate(db: SupportSQLiteDatabase) {
                            super.onCreate(db)
                            installIntegrityTriggers(db)
                        }

                        override fun onOpen(db: SupportSQLiteDatabase) {
                            super.onOpen(db)
                            db.execSQL("PRAGMA foreign_keys = ON;")
                            installIntegrityTriggers(db)
                        }
                    })
                    .build()
                    .also { INSTANCE = it }
            }
        }

        /**
         * Safely closes and clears the cached singleton so an atomic database restore can swap the SQLite file cleanly.
         */
        fun closeAndResetForRestore() {
            synchronized(this) {
                INSTANCE?.close()
                INSTANCE = null
            }
        }

        /**
         * Enforces Mizan Master Specification append-only ledger, zero-amount prohibition,
         * and post-posting currency scale immutability directly at the SQLite engine level.
         */
        fun installIntegrityTriggers(db: SupportSQLiteDatabase) {
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_journal_entries_no_update
                BEFORE UPDATE ON journal_entries
                BEGIN
                    SELECT RAISE(ABORT, 'APPEND_ONLY_VIOLATION: journal_entries cannot be updated');
                END;
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_journal_entries_no_delete
                BEFORE DELETE ON journal_entries
                BEGIN
                    SELECT RAISE(ABORT, 'APPEND_ONLY_VIOLATION: journal_entries cannot be deleted');
                END;
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_postings_no_update
                BEFORE UPDATE ON postings
                BEGIN
                    SELECT RAISE(ABORT, 'APPEND_ONLY_VIOLATION: postings cannot be updated');
                END;
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_postings_no_delete
                BEFORE DELETE ON postings
                BEGIN
                    SELECT RAISE(ABORT, 'APPEND_ONLY_VIOLATION: postings cannot be deleted');
                END;
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_postings_non_zero
                BEFORE INSERT ON postings
                WHEN NEW.amountMinor = 0 OR NEW.baseAmountMinor = 0
                BEGIN
                    SELECT RAISE(ABORT, 'DOUBLE_ENTRY_VIOLATION: posting amount cannot be zero');
                END;
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
                BEFORE UPDATE ON audit_logs
                BEGIN
                    SELECT RAISE(ABORT, 'APPEND_ONLY_VIOLATION: audit_logs cannot be updated');
                END;
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
                BEFORE DELETE ON audit_logs
                BEGIN
                    SELECT RAISE(ABORT, 'APPEND_ONLY_VIOLATION: audit_logs cannot be deleted');
                END;
                """.trimIndent()
            )
            // Owner Decision 1 (AUD-04, 2026-12-13): exchange_rates is strictly append-only;
            // corrections must insert a new revision (supersedesId) while preserving historical rows.
            // Installed at runtime in onCreate/onOpen without modifying Room v8 schema or migrations.
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_exchange_rates_no_update
                BEFORE UPDATE ON exchange_rates
                BEGIN
                    SELECT RAISE(ABORT, 'APPEND_ONLY_VIOLATION: exchange_rates cannot be updated; add a new revision instead');
                END;
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_exchange_rates_no_delete
                BEFORE DELETE ON exchange_rates
                BEGIN
                    SELECT RAISE(ABORT, 'APPEND_ONLY_VIOLATION: exchange_rates cannot be deleted');
                END;
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_currencies_lock_scale_after_posting
                BEFORE UPDATE ON currencies
                WHEN (OLD.minorUnitScale != NEW.minorUnitScale OR OLD.isBase != NEW.isBase)
                  AND EXISTS (SELECT 1 FROM postings WHERE companyId = OLD.companyId AND currencyCode = OLD.code)
                BEGIN
                    SELECT RAISE(ABORT, 'CURRENCY_LOCKED: minorUnitScale and isBase cannot change after posting');
                END;
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_currencies_lock_is_base_after_any_posting
                BEFORE UPDATE ON currencies
                WHEN OLD.isBase != NEW.isBase
                  AND EXISTS (SELECT 1 FROM journal_entries WHERE companyId = OLD.companyId)
                BEGIN
                    SELECT RAISE(ABORT, 'CURRENCY_LOCKED: isBase cannot change after first posted journal entry');
                END;
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_companies_lock_base_currency_after_posting
                BEFORE UPDATE ON companies
                WHEN OLD.baseCurrencyCode != NEW.baseCurrencyCode
                  AND EXISTS (SELECT 1 FROM journal_entries WHERE companyId = OLD.id)
                BEGIN
                    SELECT RAISE(ABORT, 'CURRENCY_LOCKED: baseCurrencyCode cannot change after first posted journal entry');
                END;
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_ledger_accounts_lock_after_posting
                BEFORE UPDATE ON ledger_accounts
                WHEN (OLD.currencyCode != NEW.currencyCode
                   OR OLD.accountType != NEW.accountType
                   OR OLD.isFxPosition != NEW.isFxPosition)
                  AND EXISTS (SELECT 1 FROM postings WHERE companyId = OLD.companyId AND accountId = OLD.id)
                BEGIN
                    SELECT RAISE(ABORT, 'ACCOUNT_LOCKED: currencyCode, accountType, and isFxPosition cannot change after posting');
                END;
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_fiscal_periods_no_shrink_with_entries
                BEFORE UPDATE ON fiscal_periods
                WHEN (NEW.startDate != OLD.startDate OR NEW.endDate != OLD.endDate)
                  AND EXISTS (
                      SELECT 1 FROM journal_entries
                      WHERE companyId = OLD.companyId
                        AND fiscalPeriodId = OLD.id
                        AND (entryDate < NEW.startDate OR entryDate > NEW.endDate)
                  )
                BEGIN
                    SELECT RAISE(ABORT, 'FISCAL_PERIOD_LOCKED: cannot shrink period range to exclude posted entries');
                END;
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_fiscal_periods_no_unlock_locked
                BEFORE UPDATE ON fiscal_periods
                WHEN OLD.status = 'locked' AND NEW.status != 'locked'
                BEGIN
                    SELECT RAISE(ABORT, 'FISCAL_PERIOD_LOCKED: permanently locked fiscal period cannot be reopened');
                END;
                """.trimIndent()
            )
        }
    }
}
