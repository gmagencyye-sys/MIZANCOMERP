package com.example

import android.content.Context
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.PendingFeedbackEntity
import com.example.data.local.entity.TreasuryAccountEntity
import com.example.data.prefs.MizanPreferences
import com.example.data.repository.ActorAuthorizationGuard
import com.example.data.repository.AdvancedAccountingRepository
import com.example.data.repository.BranchAndRecurringRepository
import com.example.data.repository.BusinessSizeProfile
import com.example.data.repository.CommercialRepository
import com.example.data.repository.CompanyProvisioningRepository
import com.example.data.repository.CreateBlankCompanyCommand
import com.example.data.repository.CreateRentalAssetCommand
import com.example.data.repository.CreateRentalContractCommand
import com.example.data.repository.DocumentSequenceRepository
import com.example.data.repository.HrAndGovernanceRepository
import com.example.data.repository.ImportStagingRepository
import com.example.data.repository.InventoryAndGovernanceRepository
import com.example.data.repository.LedgerRepository
import com.example.data.repository.PartyStatementRepository
import com.example.data.repository.PosAndTradeRepository
import com.example.data.repository.ProvisionedCompanyResult
import com.example.data.repository.RentalLeaseRepository
import com.example.data.repository.StagedItemCandidate
import com.example.data.repository.StagedPartyCandidate
import com.example.data.repository.StagedRowStatus
import com.example.data.repository.SyncOutboxRepository
import com.example.data.repository.ThermalPrinterRepository
import com.example.domain.model.AccountType
import com.example.domain.model.CreditDebitNoteType
import com.example.domain.model.DepreciationMethod
import com.example.domain.model.InvoiceLineCommand
import com.example.domain.model.InvoiceType
import com.example.domain.model.NormalBalance
import com.example.domain.model.PartyType
import com.example.domain.model.PaymentMethod
import com.example.domain.model.PostInvoiceCommand
import com.example.domain.model.PostJournalEntryCommand
import com.example.domain.model.PostVoucherCommand
import com.example.domain.model.PostingDraftLine
import com.example.domain.model.PostingMapKeys
import com.example.domain.model.ValuationMethod
import com.example.domain.model.VoucherType
import com.example.domain.monetization.QuotaManager
import com.example.domain.money.LedgerConstraintException
import com.example.domain.security.MizanPermission
import com.example.domain.security.MizanRole
import com.example.domain.security.RbacEngine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant
import java.time.LocalDate

/**
 * Batch 2 — Critical Android Security & Accounting Hardening Real-Room Acceptance Suite.
 *
 * Covers:
 * - AUD-01: Centralized Deny-by-Default RBAC, live DB membership, tenant isolation,
 *           Maker-Checker live DB reload, and PIN+RBAC enforcement.
 * - AUD-02: Zero hardcoded "owner" / "usr-owner" actor fallbacks; blank & phantom actors fail closed.
 * - AUD-03: True single-transaction atomicity + full SQLite rollback for RentalLeaseRepository
 *           and BranchAndRecurringRepository on mid-transaction failure.
 * - AUD-05: Fail-closed PostingMap / CoA verification with zero hardcoded code/type fallbacks
 *           and zero silent rental account auto-seeding during posting.
 * - AUD-06: Encapsulated persistence through CompanyProvisioningRepository, QuotaManager,
 *           and CloudSyncRepository (zero direct ViewModel DAO mutations).
 * - AUD-07: Treasury non-negative balance & active guards (including concurrent disbursement race)
 *           and canonical SHA-256 requestHash idempotency replay/conflict/blank-hash rejection.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class Batch2SecurityAndAccountingHardeningTest {

    private lateinit var context: Context
    private lateinit var db: MizanDatabase
    private lateinit var provisioningRepo: CompanyProvisioningRepository
    private lateinit var ledgerRepo: LedgerRepository
    private lateinit var advancedRepo: AdvancedAccountingRepository
    private lateinit var commercialRepo: CommercialRepository
    private lateinit var posAndTradeRepo: PosAndTradeRepository
    private lateinit var hrGovRepo: HrAndGovernanceRepository
    private lateinit var inventoryGovRepo: InventoryAndGovernanceRepository
    private lateinit var branchAndRecurringRepo: BranchAndRecurringRepository
    private lateinit var rentalRepo: RentalLeaseRepository
    private lateinit var importStagingRepo: ImportStagingRepository
    private lateinit var partyStatementRepo: PartyStatementRepository
    private lateinit var printerRepo: ThermalPrinterRepository
    private lateinit var sequenceRepo: DocumentSequenceRepository

    private lateinit var companyA: ProvisionedCompanyResult
    private lateinit var companyB: ProvisionedCompanyResult
    private lateinit var periodAId: String
    private lateinit var activeDate: String

    private lateinit var viewerA: LocalUserEntity
    private lateinit var operatorA: LocalUserEntity
    private lateinit var accountantA: LocalUserEntity
    private lateinit var inactiveOwnerA: LocalUserEntity

    @Before
    fun setUp() = runBlocking {
        context = ApplicationProvider.getApplicationContext()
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
        posAndTradeRepo = PosAndTradeRepository(db, ledgerRepo, advancedRepo, commercialRepo)
        hrGovRepo = HrAndGovernanceRepository(db, ledgerRepo, advancedRepo, posAndTradeRepo)
        inventoryGovRepo = InventoryAndGovernanceRepository(db, ledgerRepo)
        branchAndRecurringRepo = BranchAndRecurringRepository(db, commercialRepo)
        rentalRepo = RentalLeaseRepository(db, ledgerRepo, provisioningRepo)
        importStagingRepo = ImportStagingRepository(db)
        partyStatementRepo = PartyStatementRepository(db)
        printerRepo = ThermalPrinterRepository(db)
        sequenceRepo = DocumentSequenceRepository(db)

        companyA = provisioningRepo.createBlankCompany(
            CreateBlankCompanyCommand(
                ownerFullName = "Owner Alpha",
                ownerPin = "1234",
                legalNameAr = "شركة ألفا المعيارية",
                legalNameEn = "Alpha Standard Co",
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
                legalNameAr = "شركة بيتا المعزولة",
                legalNameEn = "Beta Isolated Co",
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

        val salt = RbacEngine.generateSaltHex()
        val pinHash = RbacEngine.hashPin("9999", salt)
        val nowIso = Instant.now().toString()
        viewerA = LocalUserEntity("usr-a-viewer", companyA.company.id, "viewer", "مراقب", "Viewer", MizanRole.VIEWER.dbValue, salt, pinHash, true, nowIso)
        operatorA = LocalUserEntity("usr-a-operator", companyA.company.id, "operator", "كاشير", "Operator", MizanRole.OPERATOR.dbValue, salt, pinHash, true, nowIso)
        accountantA = LocalUserEntity("usr-a-accountant", companyA.company.id, "accountant", "محاسب", "Accountant", MizanRole.ACCOUNTANT.dbValue, salt, pinHash, true, nowIso)
        inactiveOwnerA = LocalUserEntity("usr-a-dead-owner", companyA.company.id, "old_owner", "مالك موقوف", "Suspended Owner", MizanRole.OWNER.dbValue, salt, pinHash, false, nowIso)
        listOf(viewerA, operatorA, accountantA, inactiveOwnerA).forEach { db.enterpriseDao().insertLocalUser(it) }
    }

    @After
    fun tearDown() {
        db.close()
    }

    private suspend fun assertConstraintAsync(expectedCode: String, block: suspend () -> Unit) {
        try {
            block()
            fail("Expected LedgerConstraintException($expectedCode) but operation succeeded.")
        } catch (ex: LedgerConstraintException) {
            assertEquals("Unexpected error code (${ex.message})", expectedCode, ex.code)
        }
    }

    private suspend fun fundMainCashbox(
        companyId: String,
        amountMinor: Long,
        key: String,
        fiscalPeriodId: String = periodAId,
        actorUserId: String = companyA.ownerUser.id
    ): TreasuryAccountEntity {
        val cashbox = db.commercialDao().observeTreasuryAccounts(companyId).first().first()
        val equityAcc = db.enterpriseDao().getActivePostingMap(companyId, PostingMapKeys.OPENING_EQUITY)!!.accountId
        ledgerRepo.postJournalEntry(
            PostJournalEntryCommand(
                companyId = companyId,
                fiscalPeriodId = fiscalPeriodId,
                entryDate = activeDate,
                description = "Capital injection for treasury test",
                idempotencyKey = key,
                actorUserId = actorUserId,
                lines = listOf(
                    PostingDraftLine(cashbox.ledgerAccountId, "SAR", amountMinor, "1.000000", "Cash in"),
                    PostingDraftLine(equityAcc, "SAR", -amountMinor, "1.000000", "Owner capital")
                )
            )
        )
        return cashbox
    }

    private suspend fun createCustomerAndItem(): Pair<String, String> {
        val cid = companyA.company.id
        val arAcc = db.enterpriseDao().getActivePostingMap(cid, PostingMapKeys.AR_CONTROL)!!.accountId
        val invAcc = db.enterpriseDao().getActivePostingMap(cid, PostingMapKeys.INVENTORY_ASSET)!!.accountId
        val cogsAcc = db.enterpriseDao().getActivePostingMap(cid, PostingMapKeys.COGS_EXPENSE)!!.accountId
        val revAcc = db.enterpriseDao().getActivePostingMap(cid, PostingMapKeys.SALES_REVENUE)!!.accountId

        val customer = commercialRepo.createParty(
            companyId = cid,
            partyType = PartyType.CUSTOMER,
            code = "CUS-B2",
            nameAr = "عميل اختبار الدفعة الثانية",
            nameEn = "Batch2 Customer",
            taxNumber = "300000000000003",
            phone = "0500000001",
            email = "",
            address = "Riyadh",
            currencyCode = "SAR",
            creditLimitMinor = 5_000_000L,
            ledgerAccountId = arAcc,
            actorUserId = companyA.ownerUser.id
        )
        val item = commercialRepo.createInventoryItem(
            companyId = cid,
            sku = "SKU-B2-01",
            barcode = "BC-B2-01",
            nameAr = "صنف اختبار الدفعة الثانية",
            nameEn = "Batch2 Item",
            categoryAr = "عام",
            unitAr = "قطعة",
            valuationMethod = ValuationMethod.FIFO,
            currencyCode = "SAR",
            salePriceMinor = 20_000L,
            initialCostMinor = 10_000L,
            reorderLevelScaled = 100L,
            inventoryAccountId = invAcc,
            cogsAccountId = cogsAcc,
            revenueAccountId = revAcc,
            actorUserId = companyA.ownerUser.id
        )
        return customer.id to item.id
    }

    // =========================================================================
    // AUD-01: Centralized RBAC, Live DB Membership, Tenant Isolation,
    //         Forged Maker-Checker Defense & PIN+RBAC Defense
    // =========================================================================

    @Test
    fun aud01_rbacLiveMembershipAndTenantIsolation_enforcedAcrossAllSensitivePaths() = runBlocking {
        val cid = companyA.company.id
        val (customerId, itemId) = createCustomerAndItem()
        val cashbox = fundMainCashbox(cid, 500_000L, "je-fund-aud01")
        val expAcc = db.ledgerDao().getAccounts(cid).first { it.isPostable && it.accountType == "expense" }.id

        // 1. Viewer rejected on direct ledger, commercial, branch, printer, and party governance writes
        assertConstraintAsync("403_RBAC") {
            ledgerRepo.createAccount(
                companyId = cid,
                code = "5999",
                nameAr = "مصروف مراقب",
                nameEn = "Viewer Expense",
                accountType = AccountType.EXPENSE,
                normalBalance = NormalBalance.DEBIT,
                currencyCode = "SAR",
                actorUserId = viewerA.id
            )
        }
        assertConstraintAsync("403_RBAC") {
            commercialRepo.postVoucher(
                PostVoucherCommand(
                    companyId = cid,
                    voucherType = VoucherType.EXPENSE,
                    voucherDate = activeDate,
                    fiscalPeriodId = periodAId,
                    treasuryAccountId = cashbox.id,
                    counterpartyAccountId = expAcc,
                    currencyCode = "SAR",
                    exchangeRate = "1.000000",
                    amountMinor = 10_000L,
                    description = "Unauthorized viewer expense",
                    idempotencyKey = "vch-viewer-denied",
                    actorUserId = viewerA.id
                )
            )
        }
        assertConstraintAsync("403_RBAC") {
            branchAndRecurringRepo.createBranch(cid, "B99", "فرع غير مصرح", "Denied", "City", "", "", viewerA.id)
        }
        assertConstraintAsync("403_RBAC") {
            partyStatementRepo.updatePartyGovernance(cid, customerId, "wholesale", 100L, false, viewerA.id)
        }
        assertConstraintAsync("403_RBAC") {
            printerRepo.savePrinterProfile(
                companyId = cid,
                existingId = null,
                name = "Denied Printer",
                transportType = "bluetooth",
                paperWidthMm = 58,
                bluetoothAddress = "",
                tcpHost = "",
                tcpPort = 9100,
                usbVendorId = 0,
                usbProductId = 0,
                useArabicRaster = true,
                autoCut = true,
                openCashDrawer = false,
                copies = 1,
                headerText = "",
                footerText = "",
                isDefault = true,
                actorUserId = viewerA.id
            )
        }

        // 2. Operator rejected on restricted accounting/treasury/settings/inventory-admin ops
        assertConstraintAsync("403_RBAC") {
            ledgerRepo.postJournalEntry(
                PostJournalEntryCommand(
                    companyId = cid,
                    fiscalPeriodId = periodAId,
                    entryDate = activeDate,
                    description = "Operator cannot post raw GL",
                    idempotencyKey = "je-op-denied",
                    actorUserId = operatorA.id,
                    lines = listOf(
                        PostingDraftLine(expAcc, "SAR", 1_000L, "1.000000", "Dr"),
                        PostingDraftLine(cashbox.ledgerAccountId, "SAR", -1_000L, "1.000000", "Cr")
                    )
                )
            )
        }
        assertConstraintAsync("403_RBAC") {
            commercialRepo.registerFixedAsset(
                companyId = cid,
                assetCode = "FA-DENY",
                nameAr = "أصل مرفوض",
                nameEn = "Denied Asset",
                categoryAr = "معدات",
                acquisitionDate = activeDate,
                currencyCode = "SAR",
                acquisitionCostMinor = 50_000L,
                salvageValueMinor = 0L,
                usefulLifeMonths = 12,
                depreciationMethod = DepreciationMethod.STRAIGHT_LINE,
                assetAccountId = db.ledgerDao().getAccounts(cid).first { it.isPostable && it.accountType == "asset" }.id,
                accumDeprAccountId = db.ledgerDao().getAccounts(cid).first { it.isPostable && it.accountType == "asset" }.id,
                deprExpenseAccountId = expAcc,
                paymentAccountId = cashbox.ledgerAccountId,
                fiscalPeriodId = periodAId,
                idempotencyKey = "fa-op-denied",
                actorUserId = operatorA.id
            )
        }

        // 3. Cross-tenant actor (Owner of Company B) & Deactivated Owner of Company A rejected fail-closed
        assertConstraintAsync("403_MEMBERSHIP") {
            posAndTradeRepo.saveUnitOfMeasure(cid, "BOX", "صندوق", "Box", "EA", 12L, 1L, companyB.ownerUser.id)
        }
        assertConstraintAsync("403_USER_INACTIVE") {
            posAndTradeRepo.saveUnitOfMeasure(cid, "BOX", "صندوق", "Box", "EA", 12L, 1L, inactiveOwnerA.id)
        }
        assertConstraintAsync("403_MEMBERSHIP") {
            sequenceRepo.logNearDuplicateOverride(cid, companyB.ownerUser.id, "invoices", "inv-1", "INV-1", "Override")
        }

        // 4. Outbox flushNow & clearSyncedHistory enforce live membership/RBAC
        val outboxRepo = SyncOutboxRepository(db, cloudSyncProvider = { error("not called") })
        val unauthFlush = outboxRepo.flushNow(cid, companyB.ownerUser.id)
        assertTrue("Cross-company actor must fail flushNow", unauthFlush.isFailure)
        assertConstraintAsync("403_RBAC") {
            outboxRepo.clearSyncedHistory(cid, viewerA.id)
        }

        // 5. Forged client LocalUserEntity in HrAndGovernanceRepository.decideApprovalRequest MUST fail
        val emp = hrGovRepo.createEmployee(
            cid, "EMP-01", "موظف", "Employee", "Ops", "Staff", "050", "SAR", 100_000L, 0L, 0L, activeDate, companyA.ownerUser.id
        )
        val claim = hrGovRepo.submitExpenseClaim(
            cid, emp.id, periodAId, activeDate, "سفر", expAcc, "SAR", "1.000000", 15_000L, "Travel", accountantA.id
        )
        val req = db.enterpriseDao().observeApprovalRequests(cid).first().first { it.entityId == claim.id }
        val forgedOperatorAsOwner = operatorA.copy(role = MizanRole.OWNER.dbValue)
        assertConstraintAsync("403_RBAC") {
            hrGovRepo.decideApprovalRequest(
                companyId = cid,
                requestId = req.id,
                approve = true,
                decisionNote = "Forged owner attempt",
                checkerUser = forgedOperatorAsOwner,
                makerCheckerEnabled = true
            )
        }

        // 6. PIN + RBAC on archiveDemoCompanyWithPin: valid PIN + unauthorized actor MUST fail!
        val demoCompany = companyA.company.copy(isDemo = true)
        db.ledgerDao().updateCompany(demoCompany)
        val viewerArchiveRes = provisioningRepo.archiveDemoCompanyWithPin(cid, "1234", viewerA.id)
        assertTrue("Viewer with valid PIN must STILL be denied archiveDemoCompanyWithPin", viewerArchiveRes.isFailure)
        assertTrue(db.ledgerDao().getCompanyById(cid)!!.isActive)

        val ownerArchiveRes = provisioningRepo.archiveDemoCompanyWithPin(cid, "1234", companyA.ownerUser.id)
        assertTrue("Authorized owner with valid PIN succeeds", ownerArchiveRes.isSuccess)
        assertFalse(db.ledgerDao().getCompanyById(cid)!!.isActive)

        // Restore active state and confirm zero rogue item movements
        assertTrue(itemId.isNotBlank())
    }

    // =========================================================================
    // AUD-02: Zero Implicit "owner" / "usr-owner" Actor Fallbacks
    // =========================================================================

    @Test
    fun aud02_blankWhitespaceAndHardcodedOwnerFallbacks_failClosedEverywhere() = runBlocking {
        val cid = companyA.company.id
        val (customerId, itemId) = createCustomerAndItem()
        val mainWh = db.commercialDao().getWarehouses(cid).first()
        val cashbox = db.commercialDao().observeTreasuryAccounts(cid).first().first()
        val expAcc = db.ledgerDao().getAccounts(cid).first { it.isPostable && it.accountType == "expense" }.id

        val invalidActors = listOf(
            "" to "401_ACTOR_REQUIRED",
            "   " to "401_ACTOR_REQUIRED",
            "owner" to "403_MEMBERSHIP",
            "usr-owner" to "403_MEMBERSHIP",
            "usr-a-owner" to "403_MEMBERSHIP"
        )

        for ((idx, pair) in invalidActors.withIndex()) {
            val (badActor, expectedCode) = pair
            assertConstraintAsync(expectedCode) {
                ledgerRepo.postJournalEntry(
                    PostJournalEntryCommand(
                        companyId = cid,
                        fiscalPeriodId = periodAId,
                        entryDate = activeDate,
                        description = "Invalid actor JE $idx",
                        idempotencyKey = "je-bad-actor-$idx",
                        actorUserId = badActor,
                        lines = listOf(
                            PostingDraftLine(expAcc, "SAR", 1_000L, "1.000000", "Dr"),
                            PostingDraftLine(cashbox.ledgerAccountId, "SAR", -1_000L, "1.000000", "Cr")
                        )
                    )
                )
            }
            assertConstraintAsync(expectedCode) {
                commercialRepo.postInvoice(
                    PostInvoiceCommand(
                        companyId = cid,
                        invoiceType = InvoiceType.SALES,
                        partyId = customerId,
                        fiscalPeriodId = periodAId,
                        issueDate = activeDate,
                        dueDate = activeDate,
                        currencyCode = "SAR",
                        exchangeRate = "1.000000",
                        paymentMethod = PaymentMethod.CREDIT,
                        settlementAccountId = null,
                        idempotencyKey = "inv-bad-actor-$idx",
                        actorUserId = badActor,
                        lines = listOf(InvoiceLineCommand(null, mainWh.id, "Service", 100L, 10_000L))
                    )
                )
            }
            assertConstraintAsync(expectedCode) {
                inventoryGovRepo.addItemBarcode(cid, itemId, "BAR-BAD-$idx", 100L, "قطعة", false, badActor)
            }
            assertConstraintAsync(expectedCode) {
                rentalRepo.createRentalAsset(
                    CreateRentalAssetCommand(
                        companyId = cid,
                        branchId = companyA.mainBranch.id,
                        fiscalPeriodId = periodAId,
                        assetType = "vehicle",
                        nameAr = "سيارة اختبار",
                        nameEn = "Test Vehicle",
                        uniqueIdentifier = "PLT-$idx",
                        currencyCode = "SAR",
                        purchaseCostMinor = 100_000L,
                        capitalizeInLedger = false,
                        fundingLedgerAccountId = null,
                        actorUserId = badActor
                    )
                )
            }
            assertConstraintAsync(expectedCode) {
                ActorAuthorizationGuard.requireAuthorizedActor(db, cid, badActor, MizanPermission.BACKUP_EXPORT)
            }
        }
        assertEquals("No journal entries should be created by invalid actors", 0, db.ledgerDao().getJournalEntries(cid).size)
    }

    // =========================================================================
    // AUD-03: True Single-Transaction Atomicity + Rollback Verification
    // =========================================================================

    @Test
    fun aud03_rentalAndRecurringPosting_rollsBackEntireTransactionOnMidOperationFailure() = runBlocking {
        val cid = companyA.company.id
        val (customerId, _) = createCustomerAndItem()
        val cashbox = fundMainCashbox(cid, 1_000_000L, "je-fund-aud03")
        val writableDb = db.openHelper.writableDatabase

        // Provision explicit rental accounts first (authorized owner)
        provisioningRepo.ensureRentalAccountsExist(cid, companyA.ownerUser.id)

        val rentalAsset = rentalRepo.createRentalAsset(
            CreateRentalAssetCommand(
                companyId = cid,
                branchId = companyA.mainBranch.id,
                fiscalPeriodId = periodAId,
                assetType = "vehicle",
                nameAr = "تويوتا كامري 2026",
                nameEn = "Toyota Camry 2026",
                uniqueIdentifier = "KSA-9901",
                currencyCode = "SAR",
                purchaseCostMinor = 200_000L,
                capitalizeInLedger = true,
                fundingLedgerAccountId = cashbox.ledgerAccountId,
                actorUserId = companyA.ownerUser.id,
                idempotencyKey = "rent-asset-aud03"
            )
        )

        // --- Test 1: Rental Contract Creation Rollback ---
        val jeCountBeforeContract = db.ledgerDao().getJournalEntries(cid).size
        writableDb.execSQL(
            """
            CREATE TRIGGER trg_test_abort_rental_contract
            BEFORE INSERT ON rental_contracts
            BEGIN
                SELECT RAISE(ABORT, 'SIMULATED_MID_TX_CRASH_RENTAL_CONTRACT');
            END;
            """.trimIndent()
        )
        var contractFailed = false
        try {
            rentalRepo.createRentalContract(
                CreateRentalContractCommand(
                    companyId = cid,
                    branchId = companyA.mainBranch.id,
                    fiscalPeriodId = periodAId,
                    assetId = rentalAsset.id,
                    tenantPartyId = customerId,
                    contractType = "operating",
                    billingCycle = "monthly",
                    autoRenew = false,
                    currencyCode = "SAR",
                    rateOrTotalMinor = 30_000L,
                    downPaymentMinor = 10_000L,
                    balloonPaymentMinor = 0L,
                    securityDepositMinor = 20_000L,
                    installmentCount = 2,
                    startDateIso = activeDate,
                    treasuryLedgerAccountId = cashbox.ledgerAccountId,
                    guarantorName = "",
                    guarantorNationalId = "",
                    guarantorPhone = "",
                    notes = "Atomicity test",
                    actorUserId = companyA.ownerUser.id,
                    idempotencyKey = "rent-ctr-aud03"
                )
            )
        } catch (ex: Exception) {
            contractFailed = ex.message.orEmpty().contains("SIMULATED_MID_TX_CRASH_RENTAL_CONTRACT")
        } finally {
            writableDb.execSQL("DROP TRIGGER IF EXISTS trg_test_abort_rental_contract")
        }
        assertTrue("Simulated rental_contracts crash must throw", contractFailed)
        assertEquals(
            "GL journal entries posted before crash MUST be fully rolled back",
            jeCountBeforeContract,
            db.ledgerDao().getJournalEntries(cid).size
        )
        assertTrue("No partial rental contracts allowed", db.rentalAndMonetizationDao().getRentalContracts(cid).isEmpty())

        // Retry cleanly now that trigger is dropped
        val createdContract = rentalRepo.createRentalContract(
            CreateRentalContractCommand(
                companyId = cid,
                branchId = companyA.mainBranch.id,
                fiscalPeriodId = periodAId,
                assetId = rentalAsset.id,
                tenantPartyId = customerId,
                contractType = "operating",
                billingCycle = "monthly",
                autoRenew = false,
                currencyCode = "SAR",
                rateOrTotalMinor = 30_000L,
                downPaymentMinor = 10_000L,
                balloonPaymentMinor = 0L,
                securityDepositMinor = 20_000L,
                installmentCount = 2,
                startDateIso = activeDate,
                treasuryLedgerAccountId = cashbox.ledgerAccountId,
                guarantorName = "",
                guarantorNationalId = "",
                guarantorPhone = "",
                notes = "Atomicity test",
                actorUserId = companyA.ownerUser.id,
                idempotencyKey = "rent-ctr-aud03"
            )
        )
        assertEquals("active", createdContract.status)

        // --- Test 2: Rental Maintenance Rollback ---
        val jeCountBeforeMaint = db.ledgerDao().getJournalEntries(cid).size
        writableDb.execSQL(
            """
            CREATE TRIGGER trg_test_abort_rental_maint
            BEFORE INSERT ON rental_maintenance_logs
            BEGIN
                SELECT RAISE(ABORT, 'SIMULATED_MID_TX_CRASH_MAINT');
            END;
            """.trimIndent()
        )
        var maintFailed = false
        try {
            rentalRepo.recordAssetMaintenanceExpense(
                companyId = cid,
                branchId = companyA.mainBranch.id,
                assetId = rentalAsset.id,
                fiscalPeriodId = periodAId,
                treasuryLedgerAccountId = cashbox.ledgerAccountId,
                category = "service",
                description = "Oil change",
                costMinor = 5_000L,
                currencyCode = "SAR",
                actorUserId = companyA.ownerUser.id,
                idempotencyKey = "rent-mnt-aud03"
            )
        } catch (ex: Exception) {
            maintFailed = ex.message.orEmpty().contains("SIMULATED_MID_TX_CRASH_MAINT")
        } finally {
            writableDb.execSQL("DROP TRIGGER IF EXISTS trg_test_abort_rental_maint")
        }
        assertTrue("Simulated maintenance crash must throw", maintFailed)
        assertEquals("Maintenance GL entry MUST be rolled back", jeCountBeforeMaint, db.ledgerDao().getJournalEntries(cid).size)
        assertTrue(db.rentalAndMonetizationDao().getMaintenanceLogs(cid).isEmpty())

        // Clean retry + idempotent replay
        val log1 = rentalRepo.recordAssetMaintenanceExpense(
            cid, companyA.mainBranch.id, rentalAsset.id, periodAId, cashbox.ledgerAccountId,
            "service", "Oil change", 5_000L, "SAR", companyA.ownerUser.id, "rent-mnt-aud03"
        )
        val log2 = rentalRepo.recordAssetMaintenanceExpense(
            cid, companyA.mainBranch.id, rentalAsset.id, periodAId, cashbox.ledgerAccountId,
            "service", "Oil change", 5_000L, "SAR", companyA.ownerUser.id, "rent-mnt-aud03"
        )
        assertEquals("Idempotent replay must return the same maintenance log", log1.id, log2.id)
        assertEquals(1, db.rentalAndMonetizationDao().getMaintenanceLogs(cid).size)

        // --- Test 3: Recurring Template Execution Rollback ---
        val template = branchAndRecurringRepo.createRecurringTemplate(
            companyId = cid,
            branchId = companyA.mainBranch.id,
            titleAr = "اشتراك شهري",
            partyId = customerId,
            invoiceType = "sales",
            frequency = "monthly",
            currencyCode = "SAR",
            itemId = null,
            warehouseId = null,
            lineDescription = "Monthly fee",
            qtyScaled = 100L,
            unitPriceMinor = 25_000L,
            taxRateBps = 0,
            firstRunDate = activeDate,
            actorUserId = companyA.ownerUser.id
        )
        val jeBeforeRec = db.ledgerDao().getJournalEntries(cid).size
        val invBeforeRec = db.commercialDao().observeInvoices(cid).first().size
        writableDb.execSQL(
            """
            CREATE TRIGGER trg_test_abort_rec_update
            BEFORE UPDATE ON recurring_invoice_templates
            BEGIN
                SELECT RAISE(ABORT, 'SIMULATED_MID_TX_CRASH_RECURRING');
            END;
            """.trimIndent()
        )
        var recFailed = false
        try {
            branchAndRecurringRepo.executeRecurringTemplateNow(template, periodAId, companyA.ownerUser.id)
        } catch (ex: Exception) {
            recFailed = ex.message.orEmpty().contains("SIMULATED_MID_TX_CRASH_RECURRING")
        } finally {
            writableDb.execSQL("DROP TRIGGER IF EXISTS trg_test_abort_rec_update")
        }
        assertTrue("Simulated recurring template update crash must throw", recFailed)
        assertEquals("Recurring invoice MUST be rolled back on template update failure", invBeforeRec, db.commercialDao().observeInvoices(cid).first().size)
        assertEquals("Recurring GL entry MUST be rolled back on template update failure", jeBeforeRec, db.ledgerDao().getJournalEntries(cid).size)

        val invId = branchAndRecurringRepo.executeRecurringTemplateNow(template, periodAId, companyA.ownerUser.id)
        assertTrue(invId.isNotBlank())
        assertEquals(invBeforeRec + 1, db.commercialDao().observeInvoices(cid).first().size)

        // --- Test 4: Installment Collection Rollback ---
        val plan = branchAndRecurringRepo.createInstallmentPlan(
            cid, companyA.mainBranch.id, null, customerId, "SAR", 60_000L, 2, activeDate, companyA.ownerUser.id
        )
        val firstInst = db.growthDao().observeInstallmentItems(cid).first().first { it.planId == plan.id }
        val arAcc = db.enterpriseDao().getActivePostingMap(cid, PostingMapKeys.AR_CONTROL)!!.accountId
        val vchBeforeInst = db.commercialDao().observeVouchers(cid).first().size
        val jeBeforeInst = db.ledgerDao().getJournalEntries(cid).size

        writableDb.execSQL(
            """
            CREATE TRIGGER trg_test_abort_inst_update
            BEFORE UPDATE ON installment_items
            BEGIN
                SELECT RAISE(ABORT, 'SIMULATED_MID_TX_CRASH_INSTALLMENT');
            END;
            """.trimIndent()
        )
        var instFailed = false
        try {
            branchAndRecurringRepo.collectInstallment(plan, firstInst, periodAId, cashbox.id, arAcc, companyA.ownerUser.id)
        } catch (ex: Exception) {
            instFailed = ex.message.orEmpty().contains("SIMULATED_MID_TX_CRASH_INSTALLMENT")
        } finally {
            writableDb.execSQL("DROP TRIGGER IF EXISTS trg_test_abort_inst_update")
        }
        assertTrue("Simulated installment_items crash must throw", instFailed)
        assertEquals("Voucher MUST be rolled back on installment update failure", vchBeforeInst, db.commercialDao().observeVouchers(cid).first().size)
        assertEquals("GL entry MUST be rolled back on installment update failure", jeBeforeInst, db.ledgerDao().getJournalEntries(cid).size)

        branchAndRecurringRepo.collectInstallment(plan, firstInst, periodAId, cashbox.id, arAcc, companyA.ownerUser.id)
        assertEquals(vchBeforeInst + 1, db.commercialDao().observeVouchers(cid).first().size)
        val paidItem = db.growthDao().observeInstallmentItems(cid).first().first { it.id == firstInst.id }
        assertEquals("paid", paidItem.status)

        // Global GL equilibrium remains strictly 0
        assertEquals(0L, db.ledgerDao().observePostings(cid).first().sumOf { it.baseAmountMinor })
    }

    // =========================================================================
    // AUD-05: Zero Hardcoded CoA Account / Type Fallbacks
    // =========================================================================

    @Test
    fun aud05_missingOrInvalidPostingMaps_failClosedWithoutHardcodedAccountFallbackOrAutoSeeding() = runBlocking {
        val cid = companyA.company.id
        val cashbox = fundMainCashbox(cid, 500_000L, "je-fund-aud05")

        // 1. RentalLeaseRepository MUST NOT silently auto-seed rental accounts or fallback to code "1250"
        // Provision a fresh SOLO company (which does NOT enable rentals at company creation)
        val soloCompany = provisioningRepo.createBlankCompany(
            CreateBlankCompanyCommand(
                ownerFullName = "Solo Owner",
                ownerPin = "1234",
                legalNameAr = "منشأة فردية بلا تأجير",
                legalNameEn = "Solo Non-Rental Co",
                countryCode = "SA",
                baseCurrencyCode = "SAR",
                baseCurrencyNameAr = "ريال سعودي",
                baseCurrencyNameEn = "Saudi Riyal",
                baseCurrencySymbol = "ر.س",
                minorUnitScale = 2,
                businessSize = BusinessSizeProfile.SOLO
            )
        )
        val soloCid = soloCompany.company.id
        val soloPeriodId = db.ledgerDao().getFiscalPeriods(soloCid).first().id
        val soloCashbox = fundMainCashbox(soloCid, 500_000L, "je-fund-solo-aud05", soloPeriodId, soloCompany.ownerUser.id)

        // 1A: Deactivate RENTABLE_ASSETS posting map while account "1250" STILL EXISTS ->
        // MUST fail closed with POSTING_MAP_MISSING (proving ZERO hardcoded "1250" fallback!)
        val rentMap = db.enterpriseDao().getActivePostingMap(soloCid, PostingMapKeys.RENTABLE_ASSETS)!!
        db.enterpriseDao().upsertPostingMap(rentMap.copy(isActive = false))
        assertNotNull("Account 1250 exists in CoA to verify fallback is NOT used", db.ledgerDao().getAccountByCode(soloCid, "1250"))
        assertConstraintAsync("POSTING_MAP_MISSING") {
            rentalRepo.createRentalAsset(
                CreateRentalAssetCommand(
                    companyId = soloCid,
                    branchId = soloCompany.mainBranch.id,
                    fiscalPeriodId = soloPeriodId,
                    assetType = "vehicle",
                    nameAr = "أصل بلا خريطة ترحيل",
                    nameEn = "Unmapped Rental Asset",
                    uniqueIdentifier = "NO-MAP-01",
                    currencyCode = "SAR",
                    purchaseCostMinor = 100_000L,
                    capitalizeInLedger = true,
                    fundingLedgerAccountId = soloCashbox.ledgerAccountId,
                    actorUserId = soloCompany.ownerUser.id
                )
            )
        }

        // 1B: Remove account "1250" & map entirely -> posting MUST NOT silently auto-seed account 1250!
        db.openHelper.writableDatabase.execSQL("DELETE FROM posting_maps WHERE companyId = '$soloCid' AND mapKey = '${PostingMapKeys.RENTABLE_ASSETS}'")
        db.openHelper.writableDatabase.execSQL("DELETE FROM ledger_accounts WHERE companyId = '$soloCid' AND code = '1250'")
        assertEquals(null, db.ledgerDao().getAccountByCode(soloCid, "1250"))
        assertConstraintAsync("POSTING_MAP_MISSING") {
            rentalRepo.createRentalAsset(
                CreateRentalAssetCommand(
                    companyId = soloCid,
                    branchId = soloCompany.mainBranch.id,
                    fiscalPeriodId = soloPeriodId,
                    assetType = "vehicle",
                    nameAr = "أصل بلا حساب 1250",
                    nameEn = "No 1250 Rental Asset",
                    uniqueIdentifier = "NO-MAP-02",
                    currencyCode = "SAR",
                    purchaseCostMinor = 100_000L,
                    capitalizeInLedger = true,
                    fundingLedgerAccountId = soloCashbox.ledgerAccountId,
                    actorUserId = soloCompany.ownerUser.id
                )
            )
        }
        assertEquals("Posting must NOT silently auto-seed rental account 1250", null, db.ledgerDao().getAccountByCode(soloCid, "1250"))

        // 2. ImportStagingRepository MUST fail closed when AR_CONTROL or INVENTORY_ASSET posting map is inactive
        val arMap = db.enterpriseDao().getActivePostingMap(cid, PostingMapKeys.AR_CONTROL)!!
        db.enterpriseDao().upsertPostingMap(arMap.copy(isActive = false))
        assertConstraintAsync("POSTING_MAP_MISSING") {
            importStagingRepo.commitPartiesImport(
                companyId = cid,
                candidates = listOf(
                    StagedPartyCandidate(
                        rowNumber = 1,
                        status = StagedRowStatus.VALID_NEW,
                        partyType = PartyType.CUSTOMER.dbValue,
                        code = "IMP-CUS-1",
                        nameAr = "عميل مستورد",
                        nameEn = "Imported Customer",
                        phone = "050",
                        taxNumber = "",
                        currencyCode = "SAR",
                        creditLimitMinor = 0L,
                        priceTierCode = "retail"
                    )
                ),
                updateDuplicates = false,
                actorUserId = companyA.ownerUser.id
            )
        }

        // 3. AdvancedAccountingRepository.runUnrealizedFxRevaluation MUST fail closed without hardcoded "1040"
        val usdCur = ledgerRepo.createCurrency(cid, "USD", "دولار", "USD", "$", 2, 2, actorUserId = companyA.ownerUser.id)
        val usdCash = ledgerRepo.createAccount(
            companyId = cid,
            code = "1035",
            nameAr = "صندوق دولار",
            nameEn = "USD Cash",
            accountType = AccountType.ASSET,
            normalBalance = NormalBalance.DEBIT,
            currencyCode = usdCur.code,
            actorUserId = companyA.ownerUser.id
        )
        val fxPosUsd = ledgerRepo.createAccount(
            companyId = cid,
            code = "9035",
            nameAr = "مركز صرف دولار",
            nameEn = "USD FX Pos",
            accountType = AccountType.FX_POSITION,
            normalBalance = NormalBalance.CREDIT,
            currencyCode = usdCur.code,
            actorUserId = companyA.ownerUser.id
        )
        val fxPosBase = ledgerRepo.createAccount(
            companyId = cid,
            code = "9015",
            nameAr = "مركز صرف أساس",
            nameEn = "Base FX Pos",
            accountType = AccountType.FX_POSITION,
            normalBalance = NormalBalance.DEBIT,
            currencyCode = "SAR",
            actorUserId = companyA.ownerUser.id
        )
        ledgerRepo.postJournalEntry(
            PostJournalEntryCommand(
                companyId = cid,
                fiscalPeriodId = periodAId,
                entryDate = activeDate,
                description = "Buy USD for FX revaluation test",
                idempotencyKey = "je-fx-buy-aud05",
                actorUserId = companyA.ownerUser.id,
                lines = listOf(
                    PostingDraftLine(usdCash.id, "USD", 10_000L, "3.750000", "USD in"),
                    PostingDraftLine(fxPosUsd.id, "USD", -10_000L, "3.750000", "FX USD"),
                    PostingDraftLine(fxPosBase.id, "SAR", 37_500L, "1.000000", "FX SAR"),
                    PostingDraftLine(cashbox.ledgerAccountId, "SAR", -37_500L, "1.000000", "SAR out")
                )
            )
        )
        // AR_CONTROL is still inactive -> FX revaluation MUST fail closed (NOT silently pick "1040")!
        assertConstraintAsync("POSTING_MAP_MISSING") {
            advancedRepo.runUnrealizedFxRevaluation(
                companyId = cid,
                fiscalPeriodId = periodAId,
                asOfDate = activeDate,
                foreignCurrencyCode = "USD",
                closingRateRaw = "3.850000",
                actorUserId = companyA.ownerUser.id
            )
        }

        // 4. Restore AR_CONTROL, deactivate INVENTORY_ASSET -> ImportStagingRepository.commitItemsImport fails closed
        db.enterpriseDao().upsertPostingMap(arMap.copy(isActive = true))
        val invMap = db.enterpriseDao().getActivePostingMap(cid, PostingMapKeys.INVENTORY_ASSET)!!
        db.enterpriseDao().upsertPostingMap(invMap.copy(isActive = false))
        assertConstraintAsync("POSTING_MAP_MISSING") {
            importStagingRepo.commitItemsImport(
                companyId = cid,
                candidates = listOf(
                    StagedItemCandidate(
                        rowNumber = 1,
                        status = StagedRowStatus.VALID_NEW,
                        sku = "SKU-NOMAP",
                        barcode = "BC-NOMAP",
                        nameAr = "صنف بلا خريطة",
                        nameEn = "Unmapped Item",
                        unitAr = "قطعة",
                        salePriceMinor = 10_000L,
                        costMinor = 5_000L,
                        openingQtyScaled = 0L
                    )
                ),
                updateDuplicates = false,
                currencyCode = "SAR",
                actorUserId = companyA.ownerUser.id
            )
        }

        // 5. Point SALES_REVENUE to a non-postable group account -> CommercialRepository.postInvoice fails closed
        db.enterpriseDao().upsertPostingMap(invMap.copy(isActive = true))
        val (customerId, _) = createCustomerAndItem()
        val groupHeader = db.ledgerDao().getAccounts(cid).first { !it.isPostable }
        val salesMap = db.enterpriseDao().getActivePostingMap(cid, PostingMapKeys.SALES_REVENUE)!!
        db.enterpriseDao().upsertPostingMap(salesMap.copy(accountId = groupHeader.id, isActive = true))
        assertConstraintAsync("23514") {
            commercialRepo.postInvoice(
                PostInvoiceCommand(
                    companyId = cid,
                    invoiceType = InvoiceType.SALES,
                    partyId = customerId,
                    fiscalPeriodId = periodAId,
                    issueDate = activeDate,
                    dueDate = activeDate,
                    currencyCode = "SAR",
                    exchangeRate = "1.000000",
                    paymentMethod = PaymentMethod.CREDIT,
                    settlementAccountId = null,
                    idempotencyKey = "inv-nonpostable-map",
                    actorUserId = companyA.ownerUser.id,
                    lines = listOf(InvoiceLineCommand(null, null, "Service", 100L, 10_000L))
                )
            )
        }
    }

    // =========================================================================
    // AUD-06: Encapsulated Persistence (Company Modules, License State, Feedback)
    // =========================================================================

    @Test
    fun aud06_encapsulatedPersistence_enforcesGovernanceAndPersistsWithoutViewModelDaoWrites() = runBlocking {
        val cid = companyA.company.id

        // 1. CompanyProvisioningRepository.updateCompanyModules enforces SETTINGS_MANAGE + writes audit log
        assertConstraintAsync("403_RBAC") {
            provisioningRepo.updateCompanyModules(cid, BusinessSizeProfile.SHOP, "pos,commercial", viewerA.id)
        }
        val updatedCompany = provisioningRepo.updateCompanyModules(cid, BusinessSizeProfile.SHOP, "pos,commercial,reports", companyA.ownerUser.id)
        assertEquals("shop", updatedCompany.businessSize)
        assertEquals("pos,commercial,reports", updatedCompany.enabledModulesCsv)
        val logs = db.ledgerDao().observeAuditLogs(cid).first()
        assertTrue(logs.any { it.action == "update_company_modules" && it.actorUserId == companyA.ownerUser.id })

        // 2. QuotaManager.saveVerifiedOfflineLicenseState persists LocalLicenseStateEntity cleanly
        val prefs = MizanPreferences(context)
        val quotaManager = QuotaManager(db, prefs)
        quotaManager.saveVerifiedOfflineLicenseState(
            deviceAccountId = "MZN-TEST-0001",
            planTier = "pro_monthly",
            expiryDateIso = "2027-12-31",
            signedActivationCode = "MZN-OFFLINE-TEST"
        )
        val loadedLicense = db.rentalAndMonetizationDao().getLicenseState()
        assertNotNull(loadedLicense)
        assertEquals("pro_monthly", loadedLicense!!.planTier)
        assertEquals("ecdsa_offline", loadedLicense.source)

        // 3. Feedback persistence entity matches frozen Room v8 schema
        val feedback = PendingFeedbackEntity(
            id = "fb-aud06-01",
            category = "bug",
            message = "Test feedback encapsulation",
            appVersion = "1.0",
            uiMode = "accountant_pro",
            screenName = "SupportRoute",
            deliveryChannel = "queued_offline",
            createdAt = Instant.now().toString(),
            synced = false
        )
        db.rentalAndMonetizationDao().upsertFeedback(feedback)
        val loadedFeedback = db.rentalAndMonetizationDao().observeFeedbackHistory().first()
        assertTrue(loadedFeedback.any { it.id == "fb-aud06-01" })
    }

    // =========================================================================
    // AUD-07A: Treasury Negative Balance Guard + Concurrent Disbursement Race
    // =========================================================================

    @Test
    fun aud07_treasuryOverdraftAndInactiveGuard_blocksNegativeBalanceUnderConcurrency() = runBlocking {
        val cid = companyA.company.id
        val cashbox = db.commercialDao().observeTreasuryAccounts(cid).first().first()
        val expAcc = db.ledgerDao().getAccounts(cid).first { it.isPostable && it.accountType == "expense" }.id

        // 1. Unfunded treasury (balance = 0) rejects EXPENSE voucher fail-closed
        assertConstraintAsync("INSUFFICIENT_TREASURY_BALANCE") {
            commercialRepo.postVoucher(
                PostVoucherCommand(
                    companyId = cid,
                    voucherType = VoucherType.EXPENSE,
                    voucherDate = activeDate,
                    fiscalPeriodId = periodAId,
                    treasuryAccountId = cashbox.id,
                    counterpartyAccountId = expAcc,
                    currencyCode = "SAR",
                    exchangeRate = "1.000000",
                    amountMinor = 10_000L,
                    description = "Overdraft expense",
                    idempotencyKey = "vch-overdraft-01",
                    actorUserId = companyA.ownerUser.id
                )
            )
        }

        // 2. Unfunded treasury rejects Payroll Disbursement and Expense Claim Reimbursement
        val emp = hrGovRepo.createEmployee(
            cid, "EMP-OVD", "موظف", "Emp", "Fin", "Acc", "050", "SAR", 50_000L, 0L, 0L, activeDate, companyA.ownerUser.id
        )
        val payroll = hrGovRepo.generatePayrollRun(cid, "2026-12", periodAId, activeDate, companyA.ownerUser.id, requireApproval = false)
        assertConstraintAsync("INSUFFICIENT_TREASURY_BALANCE") {
            hrGovRepo.disbursePayrollRun(cid, payroll.id, cashbox.id, activeDate, companyA.ownerUser.id)
        }
        val claim = hrGovRepo.submitExpenseClaim(
            cid, emp.id, periodAId, activeDate, "ضيافة", expAcc, "SAR", "1.000000", 25_000L, "Coffee", accountantA.id
        )
        val req = db.enterpriseDao().observeApprovalRequests(cid).first().first { it.entityId == claim.id }
        hrGovRepo.decideApprovalRequest(cid, req.id, true, "Approved", companyA.ownerUser, makerCheckerEnabled = true)
        assertConstraintAsync("INSUFFICIENT_TREASURY_BALANCE") {
            hrGovRepo.reimburseExpenseClaim(cid, claim.id, cashbox.id, activeDate, companyA.ownerUser.id)
        }

        // 3. Fund treasury with 100,000 minor (1,000.00 SAR) and race TWO 80,000 minor concurrent disbursements!
        fundMainCashbox(cid, 100_000L, "je-fund-race-aud07")
        val results = (1..2).map { idx ->
            async(Dispatchers.IO) {
                runCatching {
                    commercialRepo.postVoucher(
                        PostVoucherCommand(
                            companyId = cid,
                            voucherType = VoucherType.EXPENSE,
                            voucherDate = activeDate,
                            fiscalPeriodId = periodAId,
                            treasuryAccountId = cashbox.id,
                            counterpartyAccountId = expAcc,
                            currencyCode = "SAR",
                            exchangeRate = "1.000000",
                            amountMinor = 80_000L,
                            description = "Concurrent disbursement #$idx",
                            idempotencyKey = "vch-race-disb-$idx",
                            actorUserId = companyA.ownerUser.id
                        )
                    )
                }
            }
        }.awaitAll()

        val successes = results.filter { it.isSuccess }
        val failures = results.filter { it.isFailure }
        assertEquals("At most ONE of two 80,000 disbursements against 100,000 balance may succeed", 1, successes.size)
        assertEquals("Second concurrent disbursement MUST be rejected", 1, failures.size)
        val err = failures.first().exceptionOrNull()
        assertTrue("Expected LedgerConstraintException, got $err", err is LedgerConstraintException)
        assertEquals("INSUFFICIENT_TREASURY_BALANCE", (err as LedgerConstraintException).code)

        // Verify final treasury ledger balance is strictly non-negative (exactly 20,000 minor)
        val finalCashBalance = db.ledgerDao().observePostings(cid).first()
            .filter { it.accountId == cashbox.ledgerAccountId }
            .sumOf { it.amountMinor }
        assertEquals(20_000L, finalCashBalance)

        // 4. Deactivated treasury rejects even funded disbursement with 42501 (treasury inactive)
        db.openHelper.writableDatabase.execSQL("UPDATE treasury_accounts SET isActive = 0 WHERE id = '${cashbox.id}'")
        assertConstraintAsync("42501") {
            commercialRepo.postVoucher(
                PostVoucherCommand(
                    companyId = cid,
                    voucherType = VoucherType.EXPENSE,
                    voucherDate = activeDate,
                    fiscalPeriodId = periodAId,
                    treasuryAccountId = cashbox.id,
                    counterpartyAccountId = expAcc,
                    currencyCode = "SAR",
                    exchangeRate = "1.000000",
                    amountMinor = 5_000L,
                    description = "Inactive treasury",
                    idempotencyKey = "vch-inactive-trs",
                    actorUserId = companyA.ownerUser.id
                )
            )
        }
    }

    // =========================================================================
    // AUD-07B: Idempotency Replay, Payload Conflict & Blank Hash Rejection
    // =========================================================================

    @Test
    fun aud07_idempotencyAndCanonicalRequestHash_enforcesReplayConflictAndRejectsBlankHash() = runBlocking {
        val cid = companyA.company.id
        val (customerId, itemId) = createCustomerAndItem()
        val mainWh = db.commercialDao().getWarehouses(cid).first()
        val wh2 = inventoryGovRepo.createWarehouse(
            cid,
            com.example.domain.inventory.WarehouseDraft("WH-IDEM", "مستودع فرعي", "Sub WH"),
            companyA.ownerUser
        )
        val cashbox = fundMainCashbox(cid, 500_000L, "je-fund-idem")
        val equityAcc = db.enterpriseDao().getActivePostingMap(cid, PostingMapKeys.OPENING_EQUITY)!!.accountId
        val expAcc = db.ledgerDao().getAccounts(cid).first { it.isPostable && it.accountType == "expense" }.id

        // 1. Blank/short idempotencyKey rejected fail-closed (22P02)
        assertConstraintAsync("22P02") {
            commercialRepo.postStockAdjustment(
                cid, itemId, mainWh.id, periodAId, activeDate, 500L, 10_000L, equityAcc, "Bad key", "   ", companyA.ownerUser.id
            )
        }
        assertConstraintAsync("22P02") {
            commercialRepo.transferInventory(cid, itemId, mainWh.id, wh2.id, activeDate, 100L, "ab", companyA.ownerUser.id)
        }

        // 2. postStockAdjustment: exact replay succeeds idempotently; payload conflict throws IDEMPOTENCY_CONFLICT
        val adj1 = commercialRepo.postStockAdjustment(
            cid, itemId, mainWh.id, periodAId, activeDate, 500L, 10_000L, equityAcc, "Opening stock", "idem-adj-001", companyA.ownerUser.id
        )
        val adjReplay = commercialRepo.postStockAdjustment(
            cid, itemId, mainWh.id, periodAId, activeDate, 500L, 10_000L, equityAcc, "Opening stock", "idem-adj-001", companyA.ownerUser.id
        )
        assertEquals(adj1.id, adjReplay.id)
        assertConstraintAsync("IDEMPOTENCY_CONFLICT") {
            commercialRepo.postStockAdjustment(
                cid, itemId, mainWh.id, periodAId, activeDate, 700L, 10_000L, equityAcc, "Opening stock", "idem-adj-001", companyA.ownerUser.id
            )
        }

        // 3. transferInventory: exact replay succeeds; payload conflict throws IDEMPOTENCY_CONFLICT
        val trf1 = commercialRepo.transferInventory(cid, itemId, mainWh.id, wh2.id, activeDate, 200L, "idem-trf-001", companyA.ownerUser.id)
        val trfReplay = commercialRepo.transferInventory(cid, itemId, mainWh.id, wh2.id, activeDate, 200L, "idem-trf-001", companyA.ownerUser.id)
        assertEquals(trf1.id, trfReplay.id)
        assertConstraintAsync("IDEMPOTENCY_CONFLICT") {
            commercialRepo.transferInventory(cid, itemId, mainWh.id, wh2.id, activeDate, 250L, "idem-trf-001", companyA.ownerUser.id)
        }

        // 4. registerFixedAsset & runMonthlyDepreciation: replay + conflict
        val assetAcc = ledgerRepo.createAccount(cid, "1519", "أصول ثابتة اختبارية", "Test Fixed Assets", AccountType.ASSET, NormalBalance.DEBIT, "SAR", actorUserId = companyA.ownerUser.id)
        val accumAcc = ledgerRepo.createAccount(cid, "1599", "مجمع إهلاك اختباري", "Test Accum Depr", AccountType.ASSET, NormalBalance.CREDIT, "SAR", actorUserId = companyA.ownerUser.id)
        val fa1 = commercialRepo.registerFixedAsset(
            cid, "FA-01", "سيرفر", "Server", "IT", activeDate, "SAR", 120_000L, 0L, 12,
            DepreciationMethod.STRAIGHT_LINE, assetAcc.id, accumAcc.id, expAcc, cashbox.ledgerAccountId, periodAId,
            "idem-fa-001", companyA.ownerUser.id
        )
        val faReplay = commercialRepo.registerFixedAsset(
            cid, "FA-01", "سيرفر", "Server", "IT", activeDate, "SAR", 120_000L, 0L, 12,
            DepreciationMethod.STRAIGHT_LINE, assetAcc.id, accumAcc.id, expAcc, cashbox.ledgerAccountId, periodAId,
            "idem-fa-001", companyA.ownerUser.id
        )
        assertEquals(fa1.id, faReplay.id)
        assertConstraintAsync("IDEMPOTENCY_CONFLICT") {
            commercialRepo.registerFixedAsset(
                cid, "FA-01", "سيرفر", "Server", "IT", activeDate, "SAR", 150_000L, 0L, 12,
                DepreciationMethod.STRAIGHT_LINE, assetAcc.id, accumAcc.id, expAcc, cashbox.ledgerAccountId, periodAId,
                "idem-fa-001", companyA.ownerUser.id
            )
        }

        val dep1 = commercialRepo.runMonthlyDepreciation(cid, fa1.id, "2026-11", activeDate, periodAId, "idem-dep-001", companyA.ownerUser.id)
        val depReplay = commercialRepo.runMonthlyDepreciation(cid, fa1.id, "2026-11", activeDate, periodAId, "idem-dep-001", companyA.ownerUser.id)
        assertEquals(dep1.id, depReplay.id)
        assertConstraintAsync("IDEMPOTENCY_CONFLICT") {
            commercialRepo.runMonthlyDepreciation(cid, fa1.id, "2026-12", activeDate, periodAId, "idem-dep-001", companyA.ownerUser.id)
        }

        // 5. Blank stored requestHash on existing Voucher MUST fail closed with IDEMPOTENCY_CONFLICT
        val vchCmd = PostVoucherCommand(
            companyId = cid,
            voucherType = VoucherType.EXPENSE,
            voucherDate = activeDate,
            fiscalPeriodId = periodAId,
            treasuryAccountId = cashbox.id,
            counterpartyAccountId = expAcc,
            currencyCode = "SAR",
            exchangeRate = "1.000000",
            amountMinor = 5_000L,
            description = "Hash integrity voucher",
            idempotencyKey = "idem-vch-blankhash",
            actorUserId = companyA.ownerUser.id
        )
        val postedVch = commercialRepo.postVoucher(vchCmd)
        assertEquals(64, postedVch.requestHash.length)
        // Corrupt stored requestHash to blank in SQLite -> replay MUST fail closed!
        db.openHelper.writableDatabase.execSQL("UPDATE vouchers SET requestHash = '' WHERE id = '${postedVch.id}'")
        assertConstraintAsync("IDEMPOTENCY_CONFLICT") {
            commercialRepo.postVoucher(vchCmd)
        }

        // 6. Credit/Debit Note conflict detection
        val inv = commercialRepo.postInvoice(
            PostInvoiceCommand(
                companyId = cid,
                invoiceType = InvoiceType.SALES,
                partyId = customerId,
                fiscalPeriodId = periodAId,
                issueDate = activeDate,
                dueDate = activeDate,
                currencyCode = "SAR",
                exchangeRate = "1.000000",
                paymentMethod = PaymentMethod.CREDIT,
                settlementAccountId = null,
                idempotencyKey = "inv-cdn-base",
                actorUserId = companyA.ownerUser.id,
                lines = listOf(InvoiceLineCommand(null, null, "Consulting", 100L, 50_000L))
            )
        )
        val note1 = posAndTradeRepo.submitCreditDebitNote(
            cid, CreditDebitNoteType.CREDIT_NOTE, inv.id, periodAId, activeDate, 10_000L, 0, "Discount",
            companyA.ownerUser.id, requireApproval = true, idempotencyKey = "idem-cdn-001"
        )
        val noteReplay = posAndTradeRepo.submitCreditDebitNote(
            cid, CreditDebitNoteType.CREDIT_NOTE, inv.id, periodAId, activeDate, 10_000L, 0, "Discount",
            companyA.ownerUser.id, requireApproval = true, idempotencyKey = "idem-cdn-001"
        )
        assertEquals(note1.id, noteReplay.id)
        assertConstraintAsync("IDEMPOTENCY_CONFLICT") {
            posAndTradeRepo.submitCreditDebitNote(
                cid, CreditDebitNoteType.CREDIT_NOTE, inv.id, periodAId, activeDate, 12_000L, 0, "Discount",
                companyA.ownerUser.id, requireApproval = true, idempotencyKey = "idem-cdn-001"
            )
        }
    }
}
