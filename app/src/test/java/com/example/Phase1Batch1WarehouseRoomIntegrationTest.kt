package com.example

import android.content.Context
import android.database.sqlite.SQLiteException
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.FifoLayerEntity
import com.example.data.local.entity.InventoryItemEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.StockMovementEntity
import com.example.data.local.entity.WarehouseStockEntity
import com.example.data.repository.AdvancedAccountingRepository
import com.example.data.repository.BranchAndRecurringRepository
import com.example.data.repository.BusinessSizeProfile
import com.example.data.repository.CommercialRepository
import com.example.data.repository.CompanyProvisioningRepository
import com.example.data.repository.CreateBlankCompanyCommand
import com.example.data.repository.ImportStagingRepository
import com.example.data.repository.InventoryAndGovernanceRepository
import com.example.data.repository.LedgerRepository
import com.example.data.repository.PosAndTradeRepository
import com.example.data.repository.ProvisionedCompanyResult
import com.example.data.repository.StagedItemCandidate
import com.example.data.repository.StagedRowStatus
import com.example.domain.inventory.WarehouseDraft
import com.example.domain.model.CreateTradeOrderCommand
import com.example.domain.model.InvoiceLineCommand
import com.example.domain.model.InvoiceType
import com.example.domain.model.PartyType
import com.example.domain.model.PaymentMethod
import com.example.domain.model.PostInvoiceCommand
import com.example.domain.model.SaveInvoiceDraftCommand
import com.example.domain.model.TradeOrderLineCommand
import com.example.domain.model.TradeOrderType
import com.example.domain.model.ValuationMethod
import com.example.domain.money.LedgerConstraintException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant
import java.time.LocalDate
import java.util.UUID

/**
 * Phase 1 — Batch 1 (Warehouses CRUD) Real Room/SQLite + Triggers + Security + Concurrency + Atomicity Tests.
 * Runs against a real in-memory SQLite MizanDatabase with all 13 integrity triggers installed.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class Phase1Batch1WarehouseRoomIntegrationTest {

    private lateinit var db: MizanDatabase
    private lateinit var provisioningRepo: CompanyProvisioningRepository
    private lateinit var ledgerRepo: LedgerRepository
    private lateinit var advancedRepo: AdvancedAccountingRepository
    private lateinit var commercialRepo: CommercialRepository
    private lateinit var inventoryGovRepo: InventoryAndGovernanceRepository
    private lateinit var posAndTradeRepo: PosAndTradeRepository
    private lateinit var branchAndRecurringRepo: BranchAndRecurringRepository
    private lateinit var importStagingRepo: ImportStagingRepository

    private lateinit var companyA: ProvisionedCompanyResult
    private lateinit var companyB: ProvisionedCompanyResult
    private lateinit var periodAId: String
    private lateinit var activeDate: String

    @Before
    fun setUp() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        db = Room.inMemoryDatabaseBuilder(context, MizanDatabase::class.java)
            .allowMainThreadQueries()
            .addCallback(object : RoomDatabase.Callback() {
                override fun onCreate(db: SupportSQLiteDatabase) {
                    super.onCreate(db)
                    MizanDatabase.installIntegrityTriggers(db)
                }

                override fun onOpen(db: SupportSQLiteDatabase) {
                    super.onOpen(db)
                    MizanDatabase.installIntegrityTriggers(db)
                }
            })
            .build()

        provisioningRepo = CompanyProvisioningRepository(db)
        ledgerRepo = LedgerRepository(db)
        advancedRepo = AdvancedAccountingRepository(db, ledgerRepo)
        commercialRepo = CommercialRepository(db, ledgerRepo)
        inventoryGovRepo = InventoryAndGovernanceRepository(db, ledgerRepo)
        posAndTradeRepo = PosAndTradeRepository(db, ledgerRepo, advancedRepo, commercialRepo)
        branchAndRecurringRepo = BranchAndRecurringRepository(db, commercialRepo)
        importStagingRepo = ImportStagingRepository(db)

        companyA = provisioningRepo.createBlankCompany(
            CreateBlankCompanyCommand(
                ownerFullName = "Owner Alpha",
                ownerPin = "1234",
                legalNameAr = "شركة ألفا التجارية",
                legalNameEn = "Alpha Trading Co",
                countryCode = "SA",
                baseCurrencyCode = "SAR",
                baseCurrencyNameAr = "ريال سعودي",
                baseCurrencyNameEn = "Saudi Riyal",
                baseCurrencySymbol = "ر.س",
                minorUnitScale = 2,
                businessSize = BusinessSizeProfile.ENTERPRISE
            )
        )
        companyB = provisioningRepo.createBlankCompany(
            CreateBlankCompanyCommand(
                ownerFullName = "Owner Beta",
                ownerPin = "5678",
                legalNameAr = "شركة بيتا التجارية",
                legalNameEn = "Beta Trading Co",
                countryCode = "SA",
                baseCurrencyCode = "SAR",
                baseCurrencyNameAr = "ريال سعودي",
                baseCurrencyNameEn = "Saudi Riyal",
                baseCurrencySymbol = "ر.س",
                minorUnitScale = 2,
                businessSize = BusinessSizeProfile.ENTERPRISE
            )
        )
        val periodA = db.ledgerDao().observeFiscalPeriods(companyA.company.id).first().first { it.status == "open" }
        periodAId = periodA.id
        activeDate = LocalDate.now().toString().let { today ->
            if (today in periodA.startDate..periodA.endDate) today else periodA.endDate
        }
    }

    @After
    fun tearDown() {
        db.close()
    }

    private suspend fun assertConstraintAsync(expectedCode: String, block: suspend () -> Unit) {
        try {
            block()
            fail("Expected LedgerConstraintException($expectedCode) but succeeded.")
        } catch (ex: LedgerConstraintException) {
            assertEquals("Unexpected error code (${ex.message})", expectedCode, ex.code)
        }
    }

    private suspend fun createSampleItem(companyId: String, sku: String = "SKU-01"): InventoryItemEntity {
        val accounts = db.ledgerDao().getAccounts(companyId).filter { it.isPostable && !it.isArchived }
        val invAccId = db.enterpriseDao().getActivePostingMap(companyId, com.example.domain.model.PostingMapKeys.INVENTORY_ASSET)?.accountId
            ?: accounts.first { it.accountType == "asset" }.id
        val cogsAccId = db.enterpriseDao().getActivePostingMap(companyId, com.example.domain.model.PostingMapKeys.COGS_EXPENSE)?.accountId
            ?: accounts.first { it.accountType == "expense" }.id
        val revAccId = db.enterpriseDao().getActivePostingMap(companyId, com.example.domain.model.PostingMapKeys.SALES_REVENUE)?.accountId
            ?: accounts.first { it.accountType == "revenue" }.id
        val actorId = if (companyId == companyB.company.id) companyB.ownerUser.id else companyA.ownerUser.id
        return commercialRepo.createInventoryItem(
            companyId = companyId,
            sku = sku,
            barcode = "BC-$sku",
            nameAr = "صنف اختبار $sku",
            nameEn = "Test Item $sku",
            categoryAr = "عام",
            unitAr = "قطعة",
            valuationMethod = ValuationMethod.FIFO,
            currencyCode = "SAR",
            salePriceMinor = 15_000L,
            initialCostMinor = 10_000L,
            reorderLevelScaled = 100L,
            inventoryAccountId = invAccId,
            cogsAccountId = cogsAccId,
            revenueAccountId = revAccId,
            actorUserId = actorId
        )
    }

    private suspend fun createSampleParty(companyId: String, type: PartyType = PartyType.CUSTOMER) =
        commercialRepo.createParty(
            companyId = companyId,
            partyType = type,
            code = if (type == PartyType.CUSTOMER) "CUS-01" else "SUP-01",
            nameAr = if (type == PartyType.CUSTOMER) "عميل اختبار" else "مورد اختبار",
            nameEn = if (type == PartyType.CUSTOMER) "Test Customer" else "Test Supplier",
            taxNumber = "300000000000003",
            phone = "0500000000",
            email = "",
            address = "Riyadh",
            currencyCode = "SAR",
            creditLimitMinor = 1_000_000L,
            ledgerAccountId = db.ledgerDao().getAccounts(companyId).filter { it.isPostable && !it.isArchived }.first {
                if (type == PartyType.CUSTOMER) it.accountType == "asset"
                else it.accountType == "liability"
            }.id,
            actorUserId = if (companyId == companyB.company.id) companyB.ownerUser.id else companyA.ownerUser.id
        )

    // =========================================================================
    // A. Multi-Tenant Isolation & Live DB Membership Security Tests
    // =========================================================================

    @Test
    fun multiTenantIsolation_blocksCrossCompanyActorBranchAndWarehouseTampering() = runBlocking {
        val whA = db.commercialDao().getWarehouses(companyA.company.id).first()
        val auditBeforeA = db.ledgerDao().observeAuditLogs(companyA.company.id).first().size

        // Owner of Company B tries to create, update, archive, and delete inside Company A
        assertConstraintAsync("403_CROSS_TENANT") {
            inventoryGovRepo.createWarehouse(
                companyId = companyA.company.id,
                draft = WarehouseDraft("WH-HACK", "اختراق", "Hack"),
                actor = companyB.ownerUser
            )
        }
        assertConstraintAsync("403_CROSS_TENANT") {
            inventoryGovRepo.updateWarehouse(
                companyId = companyA.company.id,
                warehouseId = whA.id,
                draft = WarehouseDraft(whA.code, "تعديل غير مصرح", "Tampered"),
                actor = companyB.ownerUser
            )
        }
        assertConstraintAsync("403_CROSS_TENANT") {
            inventoryGovRepo.setWarehouseActive(companyA.company.id, whA.id, false, companyB.ownerUser)
        }
        assertConstraintAsync("403_CROSS_TENANT") {
            inventoryGovRepo.deleteUnusedWarehouse(companyA.company.id, whA.id, companyB.ownerUser)
        }

        // Cross-company branch assignment blocked
        assertConstraintAsync("23503") {
            inventoryGovRepo.createWarehouse(
                companyId = companyA.company.id,
                draft = WarehouseDraft("WH-XBR", "فرع آخر", "Other Branch", branchId = companyB.mainBranch.id),
                actor = companyA.ownerUser
            )
        }

        // Unknown company rejected
        assertConstraintAsync("23503") {
            inventoryGovRepo.createWarehouse(
                companyId = "co-nonexistent",
                draft = WarehouseDraft("WH-99", "وهمي", "Ghost"),
                actor = companyA.ownerUser.copy(companyId = "co-nonexistent")
            )
        }

        // Same warehouse code allowed independently in both companies (tenant-scoped uniqueness)
        val createdA = inventoryGovRepo.createWarehouse(
            companyA.company.id,
            WarehouseDraft("WH-SHARED", "مستودع ألفا", "Alpha Shared"),
            companyA.ownerUser
        )
        val createdB = inventoryGovRepo.createWarehouse(
            companyB.company.id,
            WarehouseDraft("WH-SHARED", "مستودع بيتا", "Beta Shared"),
            companyB.ownerUser
        )
        assertEquals("WH-SHARED", createdA.code)
        assertEquals("WH-SHARED", createdB.code)
        assertEquals(companyA.company.id, createdA.companyId)
        assertEquals(companyB.company.id, createdB.companyId)

        // Only the legitimate create wrote an audit entry in Company A
        val auditAfterA = db.ledgerDao().observeAuditLogs(companyA.company.id).first().size
        assertEquals(auditBeforeA + 1, auditAfterA)
    }

    @Test
    fun liveDbMembership_rejectsForgedRoleDemotedOrDeactivatedActor() = runBlocking {
        // Insert a real operator in Company A
        val operatorDb = LocalUserEntity(
            id = "usr-op-live",
            companyId = companyA.company.id,
            username = "cashier1",
            displayNameAr = "كاشير",
            displayNameEn = "Cashier",
            role = "operator",
            pinSaltHex = "",
            pinHashHex = "",
            isActive = true,
            createdAt = Instant.now().toString()
        )
        db.enterpriseDao().insertLocalUser(operatorDb)

        // Caller tries to forge role="owner" in memory for operatorDb
        val forgedOwner = operatorDb.copy(role = "owner")
        assertConstraintAsync("403_RBAC") {
            inventoryGovRepo.createWarehouse(
                companyId = companyA.company.id,
                draft = WarehouseDraft("WH-FORGE", "مزور", "Forged"),
                actor = forgedOwner
            )
        }

        // Insert a deactivated owner in DB while caller passes stale isActive=true copy
        val deactivatedOwner = LocalUserEntity(
            id = "usr-deact-owner",
            companyId = companyA.company.id,
            username = "old_owner",
            displayNameAr = "مالك موقوف",
            displayNameEn = "Deactivated Owner",
            role = "owner",
            pinSaltHex = "",
            pinHashHex = "",
            isActive = false,
            createdAt = Instant.now().toString()
        )
        db.enterpriseDao().insertLocalUser(deactivatedOwner)

        assertConstraintAsync("403_RBAC") {
            inventoryGovRepo.createWarehouse(
                companyId = companyA.company.id,
                draft = WarehouseDraft("WH-STALE", "قديم", "Stale"),
                actor = deactivatedOwner.copy(isActive = true)
            )
        }

        // Completely fabricated user ID not present in local_users table
        val phantomUser = companyA.ownerUser.copy(id = "usr-phantom")
        assertConstraintAsync("403_RBAC") {
            inventoryGovRepo.createWarehouse(
                companyId = companyA.company.id,
                draft = WarehouseDraft("WH-PHANTOM", "شبح", "Phantom"),
                actor = phantomUser
            )
        }
    }

    // =========================================================================
    // B. All 7 Referencing Tables Deletion Protection Tests
    // =========================================================================

    @Test
    fun deleteUnusedWarehouse_succeedsWhenEmptyAndBlockedAcrossAllSevenReferencingTables() = runBlocking {
        val item = createSampleItem(companyA.company.id, "SKU-DEL")
        val customer = createSampleParty(companyA.company.id, PartyType.CUSTOMER)

        // 1. Completely unused warehouse (even with a zero-qty warehouse_stock row) -> delete succeeds
        val whUnused = inventoryGovRepo.createWarehouse(
            companyA.company.id,
            WarehouseDraft("WH-ZERO", "فارغ", "Empty"),
            companyA.ownerUser
        )
        db.commercialDao().upsertWarehouseStock(WarehouseStockEntity(companyA.company.id, item.id, whUnused.id, 0L))
        inventoryGovRepo.deleteUnusedWarehouse(companyA.company.id, whUnused.id, companyA.ownerUser)
        assertNull(db.commercialDao().getWarehouseById(companyA.company.id, whUnused.id))

        // 2. Non-zero warehouse_stock -> WAREHOUSE_HAS_STOCK
        val whStock = inventoryGovRepo.createWarehouse(
            companyA.company.id, WarehouseDraft("WH-T1", "رصيد", "Stock"), companyA.ownerUser
        )
        db.commercialDao().upsertWarehouseStock(WarehouseStockEntity(companyA.company.id, item.id, whStock.id, 100L))
        assertConstraintAsync("WAREHOUSE_HAS_STOCK") {
            inventoryGovRepo.deleteUnusedWarehouse(companyA.company.id, whStock.id, companyA.ownerUser)
        }

        // 3. stock_movements (as targetWarehouseId too!) -> WAREHOUSE_IN_USE
        val whMov = inventoryGovRepo.createWarehouse(
            companyA.company.id, WarehouseDraft("WH-T2", "حركات", "Movements"), companyA.ownerUser
        )
        val mainWh = db.commercialDao().getWarehouses(companyA.company.id).first()
        db.commercialDao().insertStockMovement(
            StockMovementEntity(
                id = "stm-test-1",
                companyId = companyA.company.id,
                itemId = item.id,
                warehouseId = mainWh.id,
                targetWarehouseId = whMov.id,
                movementType = "transfer_in",
                movementDate = activeDate,
                qtyDeltaScaled = 100L,
                unitCostMinor = 10_000L,
                totalCostMinor = 10_000L,
                referenceNo = "TRF-1",
                journalEntryId = null,
                idempotencyKey = "stm-key-${UUID.randomUUID()}",
                createdAt = Instant.now().toString()
            )
        )
        assertConstraintAsync("WAREHOUSE_IN_USE") {
            inventoryGovRepo.deleteUnusedWarehouse(companyA.company.id, whMov.id, companyA.ownerUser)
        }

        // 4. fifo_layers -> WAREHOUSE_IN_USE
        val whFifo = inventoryGovRepo.createWarehouse(
            companyA.company.id, WarehouseDraft("WH-T3", "طبقات", "FIFO"), companyA.ownerUser
        )
        db.commercialDao().insertFifoLayer(
            FifoLayerEntity(
                id = "fl-test-1",
                companyId = companyA.company.id,
                itemId = item.id,
                warehouseId = whFifo.id,
                qtyRemainingScaled = 0L,
                unitCostMinor = 10_000L,
                layerDate = activeDate,
                createdSeq = 1L
            )
        )
        assertConstraintAsync("WAREHOUSE_IN_USE") {
            inventoryGovRepo.deleteUnusedWarehouse(companyA.company.id, whFifo.id, companyA.ownerUser)
        }

        // 5. invoice_lines -> WAREHOUSE_IN_USE
        val whInv = inventoryGovRepo.createWarehouse(
            companyA.company.id, WarehouseDraft("WH-T4", "فواتير", "Invoices"), companyA.ownerUser
        )
        commercialRepo.saveInvoiceDraft(
            SaveInvoiceDraftCommand(
                companyId = companyA.company.id,
                invoiceType = InvoiceType.SALES,
                partyId = customer.id,
                fiscalPeriodId = periodAId,
                issueDate = activeDate,
                dueDate = activeDate,
                currencyCode = "SAR",
                exchangeRate = "1.000000",
                paymentMethod = PaymentMethod.CREDIT,
                actorUserId = companyA.ownerUser.id,
                lines = listOf(
                    InvoiceLineCommand(
                        itemId = item.id,
                        warehouseId = whInv.id,
                        description = "Draft line",
                        qtyScaled = 100L,
                        unitPriceMinor = 15_000L
                    )
                )
            )
        )
        assertConstraintAsync("WAREHOUSE_IN_USE") {
            inventoryGovRepo.deleteUnusedWarehouse(companyA.company.id, whInv.id, companyA.ownerUser)
        }
        // Draft invoice also blocks archival!
        assertConstraintAsync("WAREHOUSE_HAS_PENDING_OPERATIONS") {
            inventoryGovRepo.setWarehouseActive(companyA.company.id, whInv.id, false, companyA.ownerUser)
        }

        // 6. stock_count_sessions -> WAREHOUSE_IN_USE & blocks archival while open
        val whSc = inventoryGovRepo.createWarehouse(
            companyA.company.id, WarehouseDraft("WH-T5", "جرد", "Counts"), companyA.ownerUser
        )
        inventoryGovRepo.createStockCountSession(
            companyId = companyA.company.id,
            warehouseId = whSc.id,
            fiscalPeriodId = periodAId,
            countDate = activeDate,
            actorUserId = companyA.ownerUser.id
        )
        assertConstraintAsync("WAREHOUSE_IN_USE") {
            inventoryGovRepo.deleteUnusedWarehouse(companyA.company.id, whSc.id, companyA.ownerUser)
        }
        assertConstraintAsync("WAREHOUSE_HAS_PENDING_OPERATIONS") {
            inventoryGovRepo.setWarehouseActive(companyA.company.id, whSc.id, false, companyA.ownerUser)
        }

        // 7. trade_order_lines -> WAREHOUSE_IN_USE & blocks archival while open
        val whOrd = inventoryGovRepo.createWarehouse(
            companyA.company.id, WarehouseDraft("WH-T6", "طلبات", "Orders"), companyA.ownerUser
        )
        posAndTradeRepo.createTradeOrder(
            CreateTradeOrderCommand(
                companyId = companyA.company.id,
                orderType = TradeOrderType.SALES_ORDER,
                partyId = customer.id,
                orderDate = activeDate,
                validUntilDate = activeDate,
                currencyCode = "SAR",
                actorUserId = companyA.ownerUser.id,
                lines = listOf(
                    TradeOrderLineCommand(
                        itemId = item.id,
                        warehouseId = whOrd.id,
                        description = "Order line",
                        qtyScaled = 100L,
                        unitPriceMinor = 15_000L
                    )
                )
            )
        )
        assertConstraintAsync("WAREHOUSE_IN_USE") {
            inventoryGovRepo.deleteUnusedWarehouse(companyA.company.id, whOrd.id, companyA.ownerUser)
        }
        assertConstraintAsync("WAREHOUSE_HAS_PENDING_OPERATIONS") {
            inventoryGovRepo.setWarehouseActive(companyA.company.id, whOrd.id, false, companyA.ownerUser)
        }

        // 8. recurring_invoice_templates -> WAREHOUSE_IN_USE & blocks archival while active
        val whRec = inventoryGovRepo.createWarehouse(
            companyA.company.id, WarehouseDraft("WH-T7", "دورية", "Recurring"), companyA.ownerUser
        )
        branchAndRecurringRepo.createRecurringTemplate(
            companyId = companyA.company.id,
            branchId = companyA.mainBranch.id,
            titleAr = "اشتراك شهري",
            partyId = customer.id,
            invoiceType = "sales",
            frequency = "monthly",
            currencyCode = "SAR",
            itemId = item.id,
            warehouseId = whRec.id,
            lineDescription = "Monthly sub",
            qtyScaled = 100L,
            unitPriceMinor = 5_000L,
            taxRateBps = 0,
            firstRunDate = activeDate,
            actorUserId = companyA.ownerUser.id
        )
        assertConstraintAsync("WAREHOUSE_IN_USE") {
            inventoryGovRepo.deleteUnusedWarehouse(companyA.company.id, whRec.id, companyA.ownerUser)
        }
        assertConstraintAsync("WAREHOUSE_HAS_PENDING_OPERATIONS") {
            inventoryGovRepo.setWarehouseActive(companyA.company.id, whRec.id, false, companyA.ownerUser)
        }
    }

    // =========================================================================
    // C. Update Policy, Negative Stock Guard & Cross-Module Archived Guards
    // =========================================================================

    @Test
    fun updatePolicy_enforcesArchivedReadOnlyAndNegativeStockGuard() = runBlocking {
        val item = createSampleItem(companyA.company.id, "SKU-NEG")
        val wh = inventoryGovRepo.createWarehouse(
            companyA.company.id,
            WarehouseDraft("WH-POL", "سياسة", "Policy", allowNegativeStock = true),
            companyA.ownerUser
        )
        // Drive negative stock on this warehouse
        db.commercialDao().upsertWarehouseStock(WarehouseStockEntity(companyA.company.id, item.id, wh.id, -200L))

        // Disabling allowNegativeStock must be blocked while negative rows exist
        assertConstraintAsync("WAREHOUSE_HAS_NEGATIVE_STOCK") {
            inventoryGovRepo.updateWarehouse(
                companyId = companyA.company.id,
                warehouseId = wh.id,
                draft = WarehouseDraft("WH-POL", "سياسة محدثة", "Updated", allowNegativeStock = false),
                actor = companyA.ownerUser
            )
        }

        // Bring stock back to zero -> now disabling allowNegativeStock succeeds
        db.commercialDao().upsertWarehouseStock(WarehouseStockEntity(companyA.company.id, item.id, wh.id, 0L))
        val updated = inventoryGovRepo.updateWarehouse(
            companyId = companyA.company.id,
            warehouseId = wh.id,
            draft = WarehouseDraft("WH-POL", "سياسة محدثة", "Updated", allowNegativeStock = false),
            actor = companyA.ownerUser
        )
        assertFalse(updated.allowNegativeStock)

        // Archive warehouse -> subsequent edit must be rejected with WAREHOUSE_ARCHIVED_EDIT_FORBIDDEN
        val archived = inventoryGovRepo.setWarehouseActive(companyA.company.id, wh.id, false, companyA.ownerUser)
        assertFalse(archived.isActive)
        assertConstraintAsync("WAREHOUSE_ARCHIVED_EDIT_FORBIDDEN") {
            inventoryGovRepo.updateWarehouse(
                companyId = companyA.company.id,
                warehouseId = wh.id,
                draft = WarehouseDraft("WH-POL", "تعديل على مؤرشف", "Edit Archived"),
                actor = companyA.ownerUser
            )
        }

        // Reactivate -> edit succeeds again
        val reactivated = inventoryGovRepo.setWarehouseActive(companyA.company.id, wh.id, true, companyA.ownerUser)
        assertTrue(reactivated.isActive)
        val afterReactivate = inventoryGovRepo.updateWarehouse(
            companyId = companyA.company.id,
            warehouseId = wh.id,
            draft = WarehouseDraft("WH-POL2", "بعد التفعيل", "After Reactivate"),
            actor = companyA.ownerUser
        )
        assertEquals("WH-POL2", afterReactivate.code)
    }

    @Test
    fun archivedWarehouse_blockedAcrossAllPostingModulesAndStockCountPostingIsAtomic() = runBlocking {
        val item = createSampleItem(companyA.company.id, "SKU-ARCH")
        val customer = createSampleParty(companyA.company.id, PartyType.CUSTOMER)
        val mainWh = db.commercialDao().getWarehouses(companyA.company.id).first()
        val offsetAcc = db.ledgerDao().getAccounts(companyA.company.id).first { it.accountType == "equity" }

        val wh2 = inventoryGovRepo.createWarehouse(
            companyA.company.id,
            WarehouseDraft("WH-ARCH-GUARD", "مستودع للأرشفة", "To Archive"),
            companyA.ownerUser
        )

        // Create a stock count session with variance BEFORE archiving
        val session = inventoryGovRepo.createStockCountSession(
            companyId = companyA.company.id,
            warehouseId = wh2.id,
            fiscalPeriodId = periodAId,
            countDate = activeDate,
            actorUserId = companyA.ownerUser.id
        )
        val scLine = db.commercialV6Dao().getStockCountLines(companyA.company.id, session.id).first()
        inventoryGovRepo.updateStockCountLine(
            companyId = companyA.company.id,
            sessionId = session.id,
            lineId = scLine.id,
            countedQtyScaled = 500L,
            note = "Found 5 units",
            actorUserId = companyA.ownerUser.id
        )

        // Force warehouse inactive directly in DB to simulate a stale open session / bypass
        db.commercialDao().updateWarehouse(wh2.copy(isActive = false))

        val jeBefore = db.ledgerDao().observeJournalEntries(companyA.company.id).first().size
        val movBefore = db.commercialDao().observeStockMovements(companyA.company.id).first().size

        // Attempting to submit OR post the stock count against archived warehouse MUST fail atomically
        assertConstraintAsync("WAREHOUSE_INACTIVE") {
            inventoryGovRepo.submitStockCountForApproval(companyA.company.id, session.id, companyA.ownerUser.id, requireApproval = false)
        }
        assertConstraintAsync("WAREHOUSE_INACTIVE") {
            inventoryGovRepo.postApprovedStockCountInternal(companyA.company.id, session.id, companyA.ownerUser.id)
        }
        assertEquals(jeBefore, db.ledgerDao().observeJournalEntries(companyA.company.id).first().size)
        assertEquals(movBefore, db.commercialDao().observeStockMovements(companyA.company.id).first().size)
        assertNull(db.commercialDao().getWarehouseStock(companyA.company.id, item.id, wh2.id))
        assertEquals("counting", db.commercialV6Dao().getStockCountSessionById(companyA.company.id, session.id)?.status)

        // All cross-module entry points MUST block archived wh2
        assertConstraintAsync("WAREHOUSE_INACTIVE") {
            commercialRepo.saveInvoiceDraft(
                SaveInvoiceDraftCommand(
                    companyId = companyA.company.id,
                    invoiceType = InvoiceType.SALES,
                    partyId = customer.id,
                    fiscalPeriodId = periodAId,
                    issueDate = activeDate,
                    dueDate = activeDate,
                    currencyCode = "SAR",
                    exchangeRate = "1.000000",
                    paymentMethod = PaymentMethod.CREDIT,
                    actorUserId = companyA.ownerUser.id,
                    lines = listOf(InvoiceLineCommand(item.id, wh2.id, "Line", 100L, 15_000L))
                )
            )
        }
        assertConstraintAsync("WAREHOUSE_INACTIVE") {
            commercialRepo.postInvoice(
                PostInvoiceCommand(
                    companyId = companyA.company.id,
                    invoiceType = InvoiceType.SALES,
                    partyId = customer.id,
                    fiscalPeriodId = periodAId,
                    issueDate = activeDate,
                    dueDate = activeDate,
                    currencyCode = "SAR",
                    exchangeRate = "1.000000",
                    paymentMethod = PaymentMethod.CREDIT,
                    settlementAccountId = null,
                    idempotencyKey = "inv-arch-nonstock",
                    actorUserId = companyA.ownerUser.id,
                    lines = listOf(InvoiceLineCommand(null, wh2.id, "Service line with archived wh", 100L, 10_000L))
                )
            )
        }
        assertConstraintAsync("WAREHOUSE_INACTIVE") {
            commercialRepo.postStockAdjustment(
                companyId = companyA.company.id,
                itemId = item.id,
                warehouseId = wh2.id,
                fiscalPeriodId = periodAId,
                adjustmentDate = activeDate,
                qtyDeltaScaled = 100L,
                unitCostMinor = 10_000L,
                offsetAccountId = offsetAcc.id,
                reason = "Test",
                actorUserId = companyA.ownerUser.id
            )
        }
        assertConstraintAsync("WAREHOUSE_INACTIVE") {
            commercialRepo.transferInventory(
                companyId = companyA.company.id,
                itemId = item.id,
                fromWarehouseId = mainWh.id,
                toWarehouseId = wh2.id,
                transferDate = activeDate,
                qtyScaled = 100L,
                actorUserId = companyA.ownerUser.id
            )
        }
        assertConstraintAsync("WAREHOUSE_INACTIVE") {
            posAndTradeRepo.createTradeOrder(
                CreateTradeOrderCommand(
                    companyId = companyA.company.id,
                    orderType = TradeOrderType.QUOTATION,
                    partyId = customer.id,
                    orderDate = activeDate,
                    validUntilDate = activeDate,
                    currencyCode = "SAR",
                    actorUserId = companyA.ownerUser.id,
                    lines = listOf(TradeOrderLineCommand(item.id, wh2.id, "Quote", qtyScaled = 100L, unitPriceMinor = 10_000L))
                )
            )
        }
        assertConstraintAsync("WAREHOUSE_INACTIVE") {
            branchAndRecurringRepo.createRecurringTemplate(
                companyId = companyA.company.id,
                branchId = companyA.mainBranch.id,
                titleAr = "قالب على مؤرشف",
                partyId = customer.id,
                invoiceType = "sales",
                frequency = "monthly",
                currencyCode = "SAR",
                itemId = item.id,
                warehouseId = wh2.id,
                lineDescription = "Sub",
                qtyScaled = 100L,
                unitPriceMinor = 10_000L,
                taxRateBps = 0,
                firstRunDate = activeDate,
                actorUserId = companyA.ownerUser.id
            )
        }
        // ImportStagingRepository targeting archived warehouse -> must rollback entire import!
        val itemsCountBefore = db.commercialDao().getInventoryItems(companyA.company.id).size
        assertConstraintAsync("WAREHOUSE_INACTIVE") {
            importStagingRepo.commitItemsImport(
                companyId = companyA.company.id,
                candidates = listOf(
                    StagedItemCandidate(
                        rowNumber = 1,
                        status = StagedRowStatus.VALID_NEW,
                        sku = "SKU-IMP-ROLLBACK",
                        barcode = "BC-IMP-1",
                        nameAr = "صنف مستورد",
                        nameEn = "Imported",
                        unitAr = "قطعة",
                        salePriceMinor = 5_000L,
                        costMinor = 3_000L,
                        openingQtyScaled = 500L
                    )
                ),
                updateDuplicates = false,
                currencyCode = "SAR",
                actorUserId = companyA.ownerUser.id,
                targetWarehouseId = wh2.id
            )
        }
        assertEquals(itemsCountBefore, db.commercialDao().getInventoryItems(companyA.company.id).size)
    }

    // =========================================================================
    // D. Concurrency & Race Conditions (Parallel Coroutines on Real SQLite)
    // =========================================================================

    @Test
    fun concurrentDuplicateWarehouseCreation_exactlyOneSucceedsAndOtherMapsTo409() = runBlocking {
        val results = (1..2).map { idx ->
            async(Dispatchers.IO) {
                runCatching {
                    inventoryGovRepo.createWarehouse(
                        companyId = companyA.company.id,
                        draft = WarehouseDraft("  wh-race-01 ", "سباق $idx", "Race $idx"),
                        actor = companyA.ownerUser
                    )
                }
            }
        }.awaitAll()

        val successes = results.filter { it.isSuccess }
        val failures = results.filter { it.isFailure }
        assertEquals("Exactly one concurrent creator must succeed", 1, successes.size)
        assertEquals("Exactly one concurrent creator must fail", 1, failures.size)
        val ex = failures.first().exceptionOrNull()
        assertTrue("Failure must map to LedgerConstraintException, got $ex", ex is LedgerConstraintException)
        assertEquals("409_DUPLICATE_CODE", (ex as LedgerConstraintException).code)

        val stored = db.commercialDao().getWarehouses(companyA.company.id).filter { it.code == "WH-RACE-01" }
        assertEquals(1, stored.size)
    }

    @Test
    fun concurrentDeleteVsStockAdjustment_neverLeavesOrphanedStockOrMovements() = runBlocking {
        val item = createSampleItem(companyA.company.id, "SKU-CONC")
        val offsetAcc = db.ledgerDao().getAccounts(companyA.company.id).first { it.accountType == "equity" }
        val whRace = inventoryGovRepo.createWarehouse(
            companyA.company.id,
            WarehouseDraft("WH-DEL-RACE", "سباق حذف", "Delete Race"),
            companyA.ownerUser
        )

        val deleteDeferred = async(Dispatchers.IO) {
            runCatching {
                inventoryGovRepo.deleteUnusedWarehouse(companyA.company.id, whRace.id, companyA.ownerUser)
            }
        }
        val adjustDeferred = async(Dispatchers.IO) {
            runCatching {
                commercialRepo.postStockAdjustment(
                    companyId = companyA.company.id,
                    itemId = item.id,
                    warehouseId = whRace.id,
                    fiscalPeriodId = periodAId,
                    adjustmentDate = activeDate,
                    qtyDeltaScaled = 300L,
                    unitCostMinor = 10_000L,
                    offsetAccountId = offsetAcc.id,
                    reason = "Concurrent adjustment",
                    actorUserId = companyA.ownerUser.id
                )
            }
        }

        val delRes = deleteDeferred.await()
        val adjRes = adjustDeferred.await()

        // Mutually exclusive: both cannot succeed together!
        assertFalse("Delete and stock adjustment cannot both succeed", delRes.isSuccess && adjRes.isSuccess)
        assertTrue("At least one operation must succeed cleanly", delRes.isSuccess || adjRes.isSuccess)

        val whStillExists = db.commercialDao().getWarehouseById(companyA.company.id, whRace.id) != null
        val movCount = db.commercialDao().countStockMovementsForWarehouse(companyA.company.id, whRace.id)
        if (!whStillExists) {
            assertEquals("Deleted warehouse must never have orphaned movements", 0, movCount)
        } else {
            assertEquals("Surviving warehouse must have the posted movement", 1, movCount)
        }
    }

    // =========================================================================
    // E. End-to-End Accounting + FIFO + Stock + GL + SQLite Triggers Verification
    // =========================================================================

    @Test
    fun endToEndWarehouseLifecycle_verifiesFifoStockBalancedGlAndAppendOnlyTriggers() = runBlocking {
        val item = createSampleItem(companyA.company.id, "SKU-E2E")
        val supplier = createSampleParty(companyA.company.id, PartyType.SUPPLIER)
        val mainWh = db.commercialDao().getWarehouses(companyA.company.id).first()

        // 1. Create second warehouse linked to main branch
        val wh2 = inventoryGovRepo.createWarehouse(
            companyA.company.id,
            WarehouseDraft("WH-EAST", "مستودع الشرق", "East Hub", "Dammam", companyA.mainBranch.id, false),
            companyA.ownerUser
        )
        assertNotNull(wh2.id)

        // 2. Receive 10 units into mainWh via real Purchase Invoice (FIFO layer + balanced GL)
        commercialRepo.postInvoice(
            PostInvoiceCommand(
                companyId = companyA.company.id,
                invoiceType = InvoiceType.PURCHASE,
                partyId = supplier.id,
                fiscalPeriodId = periodAId,
                issueDate = activeDate,
                dueDate = activeDate,
                currencyCode = "SAR",
                exchangeRate = "1.000000",
                paymentMethod = PaymentMethod.CREDIT,
                settlementAccountId = null,
                idempotencyKey = "pinv-e2e-1",
                actorUserId = companyA.ownerUser.id,
                lines = listOf(
                    InvoiceLineCommand(
                        itemId = item.id,
                        warehouseId = mainWh.id,
                        description = "Purchase 10 units",
                        qtyScaled = 1_000L,
                        unitPriceMinor = 10_000L
                    )
                )
            )
        )

        // 3. Transfer 4 units from mainWh -> wh2
        commercialRepo.transferInventory(
            companyId = companyA.company.id,
            itemId = item.id,
            fromWarehouseId = mainWh.id,
            toWarehouseId = wh2.id,
            transferDate = activeDate,
            qtyScaled = 400L,
            actorUserId = companyA.ownerUser.id
        )
        assertEquals(600L, db.commercialDao().getWarehouseStock(companyA.company.id, item.id, mainWh.id)?.qtyScaled)
        assertEquals(400L, db.commercialDao().getWarehouseStock(companyA.company.id, item.id, wh2.id)?.qtyScaled)

        // 4. Physical stock count on wh2 finds 5 units (+1 gain) -> post directly (no approval)
        val session = inventoryGovRepo.createStockCountSession(
            companyId = companyA.company.id,
            warehouseId = wh2.id,
            fiscalPeriodId = periodAId,
            countDate = activeDate,
            actorUserId = companyA.ownerUser.id
        )
        val line = db.commercialV6Dao().getStockCountLines(companyA.company.id, session.id).first()
        inventoryGovRepo.updateStockCountLine(
            companyId = companyA.company.id,
            sessionId = session.id,
            lineId = line.id,
            countedQtyScaled = 500L,
            note = "Extra unit",
            actorUserId = companyA.ownerUser.id
        )
        val postedSession = inventoryGovRepo.submitStockCountForApproval(
            companyId = companyA.company.id,
            sessionId = session.id,
            actorUserId = companyA.ownerUser.id,
            requireApproval = false
        )
        assertEquals("posted", postedSession.status)
        assertNotNull(postedSession.journalEntryId)
        assertEquals(500L, db.commercialDao().getWarehouseStock(companyA.company.id, item.id, wh2.id)?.qtyScaled)

        // 5. Verify General Ledger is strictly balanced (SUM(baseAmountMinor) == 0 across ALL postings)
        val postings = db.ledgerDao().observePostings(companyA.company.id).first()
        assertTrue(postings.isNotEmpty())
        assertEquals("Double-entry base postings must sum to exactly 0", 0L, postings.sumOf { it.baseAmountMinor })
        assertEquals("Double-entry currency postings must sum to exactly 0", 0L, postings.sumOf { it.amountMinor })

        // 6. Verify SQLite Append-Only Triggers actually fire on audit_logs & journal_entries!
        val writableDb = db.openHelper.writableDatabase
        var auditTriggerFired = false
        try {
            writableDb.execSQL("DELETE FROM audit_logs WHERE companyId = '${companyA.company.id}'")
        } catch (ex: SQLiteException) {
            auditTriggerFired = ex.message?.contains("APPEND_ONLY_VIOLATION", ignoreCase = true) == true
        }
        assertTrue("SQLite append-only trigger must block DELETE on audit_logs", auditTriggerFired)

        var jeTriggerFired = false
        try {
            writableDb.execSQL("DELETE FROM journal_entries WHERE companyId = '${companyA.company.id}'")
        } catch (ex: SQLiteException) {
            jeTriggerFired = ex.message?.contains("APPEND_ONLY_VIOLATION", ignoreCase = true) == true
        }
        assertTrue("SQLite append-only trigger must block DELETE on journal_entries", jeTriggerFired)
    }
}
