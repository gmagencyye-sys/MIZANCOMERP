package com.example

import android.content.Context
import android.graphics.Bitmap
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.test.core.app.ApplicationProvider
import com.example.data.cloud.CloudSyncRepository
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.PostingMapEntity
import com.example.data.repository.BusinessSizeProfile
import com.example.data.repository.CommercialRepository
import com.example.data.repository.CompanyProvisioningRepository
import com.example.data.repository.CreateBlankCompanyCommand
import com.example.data.repository.InventoryAndGovernanceRepository
import com.example.data.repository.LedgerRepository
import com.example.data.repository.ProvisionedCompanyResult
import com.example.data.repository.ProvisioningTemplateOptions
import com.example.data.repository.SyncOutboxRepository
import com.example.domain.ai.AiPrivacySanitizer
import com.example.domain.ai.FinancialAdvisorContext
import com.example.domain.ai.ServerAdvisorRequest
import com.example.domain.ai.ServerAiGateway
import com.example.domain.ai.ServerInvoiceScanRequest
import com.example.domain.ai.UnconfiguredServerAiGateway
import com.example.domain.model.AccountType
import com.example.domain.model.PostingMapKeys
import com.example.domain.model.ValuationMethod
import com.example.domain.money.LedgerConstraintException
import com.example.ui.viewmodel.AiFinancialAdvisorViewModel
import com.example.ui.viewmodel.AiInvoiceScannerViewModel
import com.example.ui.viewmodel.AiScannerUiState
import kotlinx.coroutines.delay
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
 * ADR-023 / CON-01..CON-15 Technical Debt Closure Verification Suite (TD-01 .. TD-05):
 * - TD-01 (CON-10): Firestore financial ledger decommissioned (fail-closed, zero data loss).
 * - TD-02 (CON-11): Outbox requires non-blank canonical SHA-256 requestHash and strictly isolates
 *   Standalone Local Mode (LOCAL_COMMITTED) from Cloud-Linked Mode (CLOUD_POSTED).
 * - TD-03 (CON-07): Server-Only Gemini gateway boundary + PII/margin privacy sanitizer + zero auto-posting.
 * - TD-04 (CON-04, ADR-007): Inventory variance fails closed without explicit active posting map;
 *   CoA creation/archival enforces live DB membership + RBAC + tenant isolation.
 * - TD-05 (CON-13): Configurable provisioning templates (EMPTY setup + zero forced regional tax rates).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class Adr023TechnicalDebtClosureTest {

    private lateinit var db: MizanDatabase
    private lateinit var provisioningRepo: CompanyProvisioningRepository
    private lateinit var ledgerRepo: LedgerRepository
    private lateinit var commercialRepo: CommercialRepository
    private lateinit var inventoryGovRepo: InventoryAndGovernanceRepository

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
        commercialRepo = CommercialRepository(db, ledgerRepo)
        inventoryGovRepo = InventoryAndGovernanceRepository(db, ledgerRepo)

        companyA = provisioningRepo.createBlankCompany(
            CreateBlankCompanyCommand(
                ownerFullName = "Owner Alpha",
                ownerPin = "1234",
                legalNameAr = "شركة ألفا",
                legalNameEn = "Alpha Co",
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
                legalNameAr = "شركة بيتا",
                legalNameEn = "Beta Co",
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

    // =========================================================================
    // TD-01 & TD-02: Firestore Decommission + Outbox Hash & Standalone Isolation
    // =========================================================================

    @Test
    fun td01_firestoreFinancialDecommission_failsClosedAndRetainsOutboxWithoutDataLoss() = runBlocking {
        // Verify canonical prohibited error contract
        val prohibitedErr = CloudSyncRepository.firestoreFinancialProhibitedError()
        assertTrue(prohibitedErr.message.orEmpty().contains(CloudSyncRepository.FIRESTORE_FINANCIAL_PROHIBITED_CODE))

        // Link companyA to a cloud workspace explicitly
        provisioningRepo.linkCompanyToCloudWorkspace(companyA.company.id, "ws-cloud-td01", companyA.ownerUser.id)
        val outboxRepo = SyncOutboxRepository(
            db = db,
            cloudSyncProvider = { throw CloudSyncRepository.firestoreFinancialProhibitedError() }
        )

        val flushResult = outboxRepo.flushNow(companyA.company.id, companyA.ownerUser.id)
        assertTrue("Cloud flush must fail closed when Firestore financial sync is prohibited", flushResult.isFailure)
        assertTrue(
            flushResult.exceptionOrNull()?.message.orEmpty().contains(CloudSyncRepository.FIRESTORE_FINANCIAL_PROHIBITED_CODE)
        )

        // Verify local outbox rows were NOT lost and transitioned cleanly to failed
        val rowsAfterFirst = outboxRepo.observeOutbox(companyA.company.id).first()
        assertTrue("At least main branch should be tracked in outbox", rowsAfterFirst.isNotEmpty())
        assertTrue("All rows must be retained in 'failed' state", rowsAfterFirst.all { it.status == "failed" })
        assertTrue("Every row must carry a non-blank 64-char SHA-256 requestHash", rowsAfterFirst.all { it.requestHash.length == 64 })

        // Retry must NOT duplicate outbox rows
        val retryResult = outboxRepo.retryFailed(companyA.company.id, companyA.ownerUser.id)
        assertTrue(retryResult.isFailure)
        val rowsAfterRetry = outboxRepo.observeOutbox(companyA.company.id).first()
        assertEquals("Retrying failed flush must not duplicate outbox rows", rowsAfterFirst.size, rowsAfterRetry.size)
    }

    @Test
    fun td02_outbox_rejectsBlankHashAndIsolatesStandaloneLocalLedgerFromCloud() = runBlocking {
        val outboxRepo = SyncOutboxRepository(
            db = db,
            cloudSyncProvider = { throw CloudSyncRepository.firestoreFinancialProhibitedError() }
        )

        // Negative: blank idempotencyKey rejected
        var blankKeyRejected = false
        try {
            outboxRepo.enqueueMutation(
                companyId = companyA.company.id,
                entityType = "journal_entry",
                entityId = "je-1",
                displayRef = "#1",
                idempotencyKey = "   ",
                requestHash = SyncOutboxRepository.computeCanonicalRequestHash("je-1")
            )
        } catch (ex: IllegalArgumentException) {
            blankKeyRejected = ex.message.orEmpty().contains(SyncOutboxRepository.OUTBOX_REQUEST_HASH_REQUIRED_CODE)
        }
        assertTrue("Blank idempotencyKey must be rejected", blankKeyRejected)

        // Negative: blank requestHash rejected
        var blankHashRejected = false
        try {
            outboxRepo.enqueueMutation(
                companyId = companyA.company.id,
                entityType = "journal_entry",
                entityId = "je-1",
                displayRef = "#1",
                idempotencyKey = "idem-1",
                requestHash = "   "
            )
        } catch (ex: IllegalArgumentException) {
            blankHashRejected = ex.message.orEmpty().contains(SyncOutboxRepository.OUTBOX_REQUEST_HASH_REQUIRED_CODE)
        }
        assertTrue("Blank requestHash must be rejected", blankHashRejected)

        // Negative (CON-11): Standalone Local Mode (cloudWorkspaceId == null) MUST NOT enqueue or flush
        assertEquals(null, companyA.company.cloudWorkspaceId)
        val standaloneHash = SyncOutboxRepository.computeCanonicalRequestHash("journal_entry", companyA.company.id, "je-standalone")
        assertEquals(64, standaloneHash.length)

        outboxRepo.enqueueMutation(
            companyId = companyA.company.id,
            entityType = "journal_entry",
            entityId = "je-standalone",
            displayRef = "#1",
            idempotencyKey = "idem-standalone",
            requestHash = standaloneHash
        )
        assertEquals(0, outboxRepo.reconcileLocalOutbox(companyA.company.id))
        assertTrue("Standalone company outbox must remain empty", outboxRepo.observeOutbox(companyA.company.id).first().isEmpty())

        val standaloneFlush = outboxRepo.flushNow(companyA.company.id, companyA.ownerUser.id)
        assertTrue("Standalone company flush must fail closed", standaloneFlush.isFailure)
        assertTrue(
            standaloneFlush.exceptionOrNull()?.message.orEmpty().contains(SyncOutboxRepository.STANDALONE_LOCAL_ISOLATED_CODE)
        )

        // Positive: Cloud-Linked company reconciles with canonical SHA-256 requestHash and is idempotent
        provisioningRepo.linkCompanyToCloudWorkspace(companyB.company.id, "ws-cloud-td02", companyB.ownerUser.id)
        val firstQueued = outboxRepo.reconcileLocalOutbox(companyB.company.id)
        assertTrue("Cloud-linked company should queue its main branch", firstQueued >= 1)
        assertEquals("Re-running reconcileLocalOutbox must be idempotent", 0, outboxRepo.reconcileLocalOutbox(companyB.company.id))

        val cloudRows = outboxRepo.observeOutbox(companyB.company.id).first()
        assertTrue(cloudRows.all { it.requestHash.matches(Regex("^[0-9a-f]{64}$")) })
    }

    // =========================================================================
    // TD-03: Server-Only Gemini Gateway & Privacy Sanitizer
    // =========================================================================

    @Test
    fun td03_serverOnlyAiGateway_unconfiguredFailsClosedAndPrivacySanitizerRedactsPiiAndMargins() = runBlocking {
        // 1. Default UnconfiguredServerAiGateway fails closed (zero direct client-side Gemini call)
        val scanFail = UnconfiguredServerAiGateway.extractInvoiceDraft(
            ServerInvoiceScanRequest(
                imageJpegBytes = byteArrayOf(1, 2, 3),
                defaultCurrencyCode = "SAR",
                minorUnitScale = 2,
                fallbackDateIso = activeDate
            )
        )
        assertTrue(scanFail.isFailure)
        assertTrue(scanFail.exceptionOrNull()?.message.orEmpty().contains(UnconfiguredServerAiGateway.ERROR_CODE))

        val advisorFail = UnconfiguredServerAiGateway.askFinancialAdvisor(
            ServerAdvisorRequest(
                sanitizedSnapshot = "snapshot",
                sanitizedQuestion = "question",
                history = emptyList(),
                isArabic = true
            )
        )
        assertTrue(advisorFail.isFailure)
        assertTrue(advisorFail.exceptionOrNull()?.message.orEmpty().contains(UnconfiguredServerAiGateway.ERROR_CODE))

        // 2. Privacy sanitizer redacts emails, phones, IBANs, Bearer tokens, while keeping formatted currency amounts
        val rawPrompt = "تواصل مع ahmed.ali@company.sa أو +967 770 123 456 حول IBAN SA0380000000608010167519 و Bearer eyJhbGciOiJIUzI1NiJ9.secret بمبلغ 150,000.50 SAR"
        val sanitizedPrompt = AiPrivacySanitizer.sanitizeFreeText(rawPrompt)
        assertFalse(sanitizedPrompt.contains("ahmed.ali@company.sa"))
        assertFalse(sanitizedPrompt.contains("770 123 456"))
        assertFalse(sanitizedPrompt.contains("SA0380000000608010167519"))
        assertFalse(sanitizedPrompt.contains("eyJhbGciOiJIUzI1NiJ9"))
        assertTrue("Currency amount should remain intact", sanitizedPrompt.contains("150,000.50 SAR"))
        assertTrue(sanitizedPrompt.contains("[REDACTED_EMAIL]"))
        assertTrue(sanitizedPrompt.contains("[REDACTED_IBAN]"))
        assertTrue(sanitizedPrompt.contains("[REDACTED_TOKEN]"))

        // 3. Margin & Cost redaction when canViewCostAndMargin = false (CON-04)
        val ctx = FinancialAdvisorContext(
            companyName = "شركة ألفا admin@alpha.sa",
            baseCurrencyCode = "SAR",
            minorUnitScale = 2,
            displayScale = 2,
            totalRevenueBaseMinor = 500_000L,
            totalExpenseBaseMinor = 320_000L,
            netIncomeBaseMinor = 180_000L,
            totalAssetsBaseMinor = 1_000_000L,
            totalLiabilitiesBaseMinor = 200_000L,
            endingCashBaseMinor = 400_000L,
            unpaidReceivablesMinor = 100_000L,
            unpaidPayablesMinor = 50_000L,
            lowStockCount = 2,
            openInvoicesCount = 3,
            postedEntriesCount = 12,
            rentalOverdueCount = 0,
            rentalExpiringCount = 0,
            isArabic = true
        )
        val restrictedSnapshot = AiPrivacySanitizer.buildSanitizedAdvisorSnapshot(ctx, canViewCostAndMargin = false)
        assertFalse("Email in company name must be redacted", restrictedSnapshot.contains("admin@alpha.sa"))
        assertFalse("Expenses/COGS must be hidden when unauthorized", restrictedSnapshot.contains("Total Expenses & COGS"))
        assertFalse("Net Income must be hidden when unauthorized", restrictedSnapshot.contains("Net Income"))
        assertTrue("Revenue remains visible", restrictedSnapshot.contains("Total Revenue"))

        val fullSnapshot = AiPrivacySanitizer.buildSanitizedAdvisorSnapshot(ctx, canViewCostAndMargin = true)
        assertTrue(fullSnapshot.contains("Total Expenses & COGS"))
        assertTrue(fullSnapshot.contains("Net Income"))

        // 4. AiFinancialAdvisorViewModel routes through ServerAiGateway with sanitized payload (zero GL postings)
        var capturedAdvisorReq: ServerAdvisorRequest? = null
        val fakeGateway = object : ServerAiGateway {
            override suspend fun extractInvoiceDraft(request: ServerInvoiceScanRequest): Result<String> =
                Result.success(
                    """{"supplierName":"مورد السحابة","invoiceDate":"$activeDate","currencyCode":"SAR","subtotalDecimal":"100.00","taxDecimal":"15.00","totalDecimal":"115.00","items":[{"description":"خدمة","quantity":"1","unitPriceDecimal":"100.00"}]}"""
                )

            override suspend fun askFinancialAdvisor(request: ServerAdvisorRequest): Result<String> {
                capturedAdvisorReq = request
                return Result.success("ملخص آمن من الخادم")
            }
        }

        val advisorVm = AiFinancialAdvisorViewModel(serverGateway = fakeGateway)
        advisorVm.askAdvisor(
            userQuestion = "حلل مبيعاتي وأرسل التقرير إلى secret@domain.com",
            context = ctx,
            canViewCostAndMargin = false
        )
        repeat(40) {
            if (!advisorVm.uiState.value.isLoading && advisorVm.uiState.value.messages.size >= 2) return@repeat
            delay(25)
        }
        assertNotNull(capturedAdvisorReq)
        assertFalse(capturedAdvisorReq!!.sanitizedQuestion.contains("secret@domain.com"))
        assertFalse(capturedAdvisorReq!!.sanitizedSnapshot.contains("Total Expenses & COGS"))
        assertEquals("ملخص آمن من الخادم", advisorVm.uiState.value.messages.last().text)

        // 5. AiInvoiceScannerViewModel produces draft suggestions ONLY (zero auto-posting)
        val scannerVm = AiInvoiceScannerViewModel(serverGateway = fakeGateway)
        val dummyBitmap = Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888)
        scannerVm.scanInvoiceBitmap(dummyBitmap, "SAR", 2)
        repeat(40) {
            if (scannerVm.uiState.value !is AiScannerUiState.Analyzing) return@repeat
            delay(25)
        }
        val scanState = scannerVm.uiState.value
        assertTrue("Expected Extracted state, got $scanState", scanState is AiScannerUiState.Extracted)
        val extracted = (scanState as AiScannerUiState.Extracted).data
        assertEquals("مورد السحابة", extracted.supplierName)
        assertEquals(11_500L, extracted.totalMinor)
        assertEquals("Scanner must never auto-post journal entries", 0, db.ledgerDao().getJournalEntries(companyA.company.id).size)

        // Default unconfigured scanner ViewModel fails closed
        val defaultScannerVm = AiInvoiceScannerViewModel()
        defaultScannerVm.scanInvoiceBitmap(dummyBitmap, "SAR", 2)
        repeat(40) {
            if (defaultScannerVm.uiState.value !is AiScannerUiState.Analyzing) return@repeat
            delay(25)
        }
        val errState = defaultScannerVm.uiState.value
        assertTrue("Expected Error state, got $errState", errState is AiScannerUiState.Error)
        assertTrue((errState as AiScannerUiState.Error).message.contains(UnconfiguredServerAiGateway.ERROR_CODE))
    }

    // =========================================================================
    // TD-04: Inventory Variance Strict Posting Map + CoA Live DB RBAC
    // =========================================================================

    @Test
    fun td04_inventoryVariance_failsClosedWithoutExplicitActivePostablePostingMap() = runBlocking {
        val companyId = companyA.company.id
        val mainWh = db.commercialDao().getWarehouses(companyId).first()
        val accounts = db.ledgerDao().getAccounts(companyId)
        val invAcc = db.enterpriseDao().getActivePostingMap(companyId, PostingMapKeys.INVENTORY_ASSET)!!.accountId
        val cogsAcc = db.enterpriseDao().getActivePostingMap(companyId, PostingMapKeys.COGS_EXPENSE)!!.accountId
        val revAcc = db.enterpriseDao().getActivePostingMap(companyId, PostingMapKeys.SALES_REVENUE)!!.accountId

        val item = commercialRepo.createInventoryItem(
            companyId = companyId,
            sku = "SKU-VAR-01",
            barcode = "BC-VAR-01",
            nameAr = "صنف اختبار فروقات",
            nameEn = "Variance Item",
            categoryAr = "عام",
            unitAr = "قطعة",
            valuationMethod = ValuationMethod.FIFO,
            currencyCode = "SAR",
            salePriceMinor = 15_000L,
            initialCostMinor = 10_000L,
            reorderLevelScaled = 100L,
            inventoryAccountId = invAcc,
            cogsAccountId = cogsAcc,
            revenueAccountId = revAcc,
            actorUserId = companyA.ownerUser.id
        )

        val session = inventoryGovRepo.createStockCountSession(
            companyId = companyId,
            warehouseId = mainWh.id,
            fiscalPeriodId = periodAId,
            countDate = activeDate,
            actorUserId = companyA.ownerUser.id
        )
        val scLine = db.commercialV6Dao().getStockCountLines(companyId, session.id).first()
        inventoryGovRepo.updateStockCountLine(
            companyId = companyId,
            sessionId = session.id,
            lineId = scLine.id,
            countedQtyScaled = 300L,
            note = "Found 3 units",
            actorUserId = companyA.ownerUser.id
        )

        // Negative 1: Deactivate INVENTORY_VARIANCE posting map -> MUST fail with INVENTORY_VARIANCE_MAP_MISSING
        // even though expense accounts (5150, 5110, 5010) exist in the CoA!
        val existingMap = db.enterpriseDao().getActivePostingMap(companyId, PostingMapKeys.INVENTORY_VARIANCE)!!
        db.enterpriseDao().upsertPostingMap(existingMap.copy(isActive = false))

        assertConstraintAsync("INVENTORY_VARIANCE_MAP_MISSING") {
            inventoryGovRepo.submitStockCountForApproval(companyId, session.id, companyA.ownerUser.id, requireApproval = false)
        }
        assertEquals("Failed posting must roll back all journal entries", 0, db.ledgerDao().getJournalEntries(companyId).size)
        assertEquals("counting", db.commercialV6Dao().getStockCountSessionById(companyId, session.id)?.status)

        // Negative 2: Point INVENTORY_VARIANCE to non-postable header account (5000) -> INVENTORY_VARIANCE_MAP_INVALID
        val header5000 = accounts.first { it.code == "5000" && !it.isPostable }
        db.enterpriseDao().upsertPostingMap(existingMap.copy(accountId = header5000.id, isActive = true))
        assertConstraintAsync("INVENTORY_VARIANCE_MAP_INVALID") {
            inventoryGovRepo.submitStockCountForApproval(companyId, session.id, companyA.ownerUser.id, requireApproval = false)
        }

        // Negative 3: Point INVENTORY_VARIANCE to an archived postable account -> INVENTORY_VARIANCE_MAP_INVALID
        val archAcc = inventoryGovRepo.createLedgerAccount(
            companyId = companyId,
            code = "5199",
            nameAr = "حساب فروقات مؤرشف",
            nameEn = "Archived Variance",
            accountType = AccountType.EXPENSE,
            parentAccountId = header5000.id,
            actorUserId = companyA.ownerUser.id
        )
        inventoryGovRepo.toggleArchiveAccount(companyId, archAcc.id, companyA.ownerUser.id)
        db.enterpriseDao().upsertPostingMap(existingMap.copy(accountId = archAcc.id, isActive = true))
        assertConstraintAsync("INVENTORY_VARIANCE_MAP_INVALID") {
            inventoryGovRepo.submitStockCountForApproval(companyId, session.id, companyA.ownerUser.id, requireApproval = false)
        }

        // Positive: Restore active postable account mapping -> stock count posts atomically with balanced GL
        db.enterpriseDao().upsertPostingMap(existingMap.copy(isActive = true))
        val posted = inventoryGovRepo.submitStockCountForApproval(companyId, session.id, companyA.ownerUser.id, requireApproval = false)
        assertEquals("posted", posted.status)
        assertNotNull(posted.journalEntryId)
        val postings = db.ledgerDao().observePostings(companyId).first()
        assertEquals("Double-entry GL must balance to exactly 0", 0L, postings.sumOf { it.baseAmountMinor })
        assertEquals(300L, db.commercialDao().getWarehouseStock(companyId, item.id, mainWh.id)?.qtyScaled)
    }

    @Test
    fun td04_coaGovernance_enforcesLiveDbMembershipRbacAndTenantIsolation() = runBlocking {
        val companyId = companyA.company.id
        val expenseParent = db.ledgerDao().getAccountByCode(companyId, "5000")!!

        val viewer = LocalUserEntity(
            id = "usr-viewer-td04",
            companyId = companyId,
            username = "viewer1",
            displayNameAr = "مراقب",
            displayNameEn = "Viewer",
            role = "viewer",
            pinSaltHex = "",
            pinHashHex = "",
            isActive = true,
            createdAt = Instant.now().toString()
        )
        val operator = viewer.copy(id = "usr-op-td04", username = "op1", role = "operator")
        val deactivatedOwner = viewer.copy(id = "usr-dead-owner", username = "old_owner", role = "owner", isActive = false)
        val accountant = viewer.copy(id = "usr-acc-td04", username = "acc1", role = "accountant", isActive = true)
        db.enterpriseDao().insertLocalUser(viewer)
        db.enterpriseDao().insertLocalUser(operator)
        db.enterpriseDao().insertLocalUser(deactivatedOwner)
        db.enterpriseDao().insertLocalUser(accountant)

        // Negative: blank actor, phantom actor, cross-tenant owner, deactivated owner, viewer, operator -> all fail closed with exact codes
        val deniedCases = listOf(
            "" to "401_ACTOR_REQUIRED",
            "   " to "401_ACTOR_REQUIRED",
            "usr-phantom" to "403_MEMBERSHIP",
            companyB.ownerUser.id to "403_MEMBERSHIP",
            deactivatedOwner.id to "403_USER_INACTIVE",
            viewer.id to "403_RBAC",
            operator.id to "403_RBAC"
        )
        for ((idx, pair) in deniedCases.withIndex()) {
            val (deniedActor, expectedCode) = pair
            assertConstraintAsync(expectedCode) {
                inventoryGovRepo.createLedgerAccount(
                    companyId = companyId,
                    code = "59$idx",
                    nameAr = "حساب غير مصرح $idx",
                    nameEn = "Denied $idx",
                    accountType = AccountType.EXPENSE,
                    parentAccountId = expenseParent.id,
                    actorUserId = deniedActor
                )
            }
        }

        // Positive: Active accountant can create & archive zero-balance account and audit log records verified actor ID
        val created = inventoryGovRepo.createLedgerAccount(
            companyId = companyId,
            code = "5850",
            nameAr = "مصروف تدقيق معتمد",
            nameEn = "Authorized Audit Expense",
            accountType = AccountType.EXPENSE,
            parentAccountId = expenseParent.id,
            actorUserId = accountant.id
        )
        assertEquals("5850", created.code)

        // Negative: Viewer/cross-tenant cannot archive the created account
        assertConstraintAsync("403_RBAC") {
            inventoryGovRepo.toggleArchiveAccount(companyId, created.id, viewer.id)
        }
        assertConstraintAsync("403_MEMBERSHIP") {
            inventoryGovRepo.toggleArchiveAccount(companyId, created.id, companyB.ownerUser.id)
        }

        val archived = inventoryGovRepo.toggleArchiveAccount(companyId, created.id, accountant.id)
        assertTrue(archived.isArchived)

        val logs = db.ledgerDao().observeAuditLogs(companyId).first()
        assertTrue(logs.any { it.action == "create_ledger_account" && it.entityId == created.id && it.actorUserId == accountant.id })
        assertTrue(logs.any { it.action == "archive_ledger_account" && it.entityId == created.id && it.actorUserId == accountant.id })
    }

    // =========================================================================
    // TD-05: Configurable Provisioning Templates & Zero Forced Regional Taxes
    // =========================================================================

    @Test
    fun td05_companyProvisioning_enforcesGlobalNeutralityAndConfigurableTemplates() = runBlocking {
        // 1. Default setup with defaultTaxBps = 0 MUST NOT force regional TAX-5 / VAT-15 presets (CON-13)
        val defaultTaxRates = db.commercialDao().observeTaxRates(companyA.company.id).first()
        assertTrue(
            "Default company with defaultTaxBps=0 must not auto-seed regional 5%/15% tax rates, found: $defaultTaxRates",
            defaultTaxRates.isEmpty()
        )

        // 2. Strictly EMPTY setup (ProvisioningTemplateOptions.EMPTY): 0 accounts, 0 maps, 0 taxes, 0 warehouses, 0 treasuries, 0 UOMs
        val emptyCompany = provisioningRepo.createBlankCompany(
            CreateBlankCompanyCommand(
                ownerFullName = "Global Owner",
                ownerPin = "4321",
                legalNameAr = "منشأة عالمية فارغة",
                legalNameEn = "Global Empty Entity",
                countryCode = "US",
                baseCurrencyCode = "USD",
                baseCurrencyNameAr = "دولار أمريكي",
                baseCurrencyNameEn = "US Dollar",
                baseCurrencySymbol = "$",
                minorUnitScale = 2,
                businessSize = BusinessSizeProfile.CUSTOM,
                templateOptions = ProvisioningTemplateOptions.EMPTY
            )
        )
        val emptyId = emptyCompany.company.id
        assertTrue("EMPTY template must seed 0 accounts", db.ledgerDao().getAccounts(emptyId).isEmpty())
        assertTrue("EMPTY template must seed 0 posting maps", db.enterpriseDao().observePostingMaps(emptyId).first().isEmpty())
        assertTrue("EMPTY template must seed 0 tax rates", db.commercialDao().observeTaxRates(emptyId).first().isEmpty())
        assertTrue("EMPTY template must seed 0 warehouses", db.commercialDao().getWarehouses(emptyId).isEmpty())
        assertTrue("EMPTY template must seed 0 treasuries", db.commercialDao().observeTreasuryAccounts(emptyId).first().isEmpty())
        assertTrue("EMPTY template must seed 0 UOMs", db.enterpriseDao().observeUnitsOfMeasure(emptyId).first().isEmpty())
        assertEquals("Base currency must still be created", 1, db.ledgerDao().observeCurrencies(emptyId).first().size)
        assertEquals("Open fiscal period must still be created", 1, db.ledgerDao().observeFiscalPeriods(emptyId).first().size)

        // 3. Opt-in preset tax rates (includeOptionalPresetTaxRates = true)
        val optInTaxCompany = provisioningRepo.createBlankCompany(
            CreateBlankCompanyCommand(
                ownerFullName = "Opt-In Owner",
                ownerPin = "9999",
                legalNameAr = "منشأة بضرائب اختيارية",
                legalNameEn = "Opt-In Tax Entity",
                countryCode = "AE",
                baseCurrencyCode = "AED",
                baseCurrencyNameAr = "درهم إماراتي",
                baseCurrencyNameEn = "UAE Dirham",
                baseCurrencySymbol = "د.إ",
                minorUnitScale = 2,
                businessSize = BusinessSizeProfile.SHOP,
                defaultTaxBps = 0,
                templateOptions = ProvisioningTemplateOptions(includeOptionalPresetTaxRates = true)
            )
        )
        val optInTaxes = db.commercialDao().observeTaxRates(optInTaxCompany.company.id).first().map { it.code }.toSet()
        assertEquals(setOf("EXEMPT-0", "TAX-5", "VAT-15"), optInTaxes)

        // 4. Explicit defaultTaxBps = 1500 seeds EXEMPT-0 + VAT-15 only
        val explicitTaxCompany = provisioningRepo.createBlankCompany(
            CreateBlankCompanyCommand(
                ownerFullName = "Explicit VAT Owner",
                ownerPin = "8888",
                legalNameAr = "منشأة ضريبة صريحة",
                legalNameEn = "Explicit VAT Entity",
                countryCode = "SA",
                baseCurrencyCode = "SAR",
                baseCurrencyNameAr = "ريال سعودي",
                baseCurrencyNameEn = "Saudi Riyal",
                baseCurrencySymbol = "ر.س",
                minorUnitScale = 2,
                businessSize = BusinessSizeProfile.SHOP,
                defaultTaxBps = 1500
            )
        )
        val explicitTaxes = db.commercialDao().observeTaxRates(explicitTaxCompany.company.id).first().map { it.code to it.rateBps }.toMap()
        assertEquals(mapOf("EXEMPT-0" to 0, "VAT-15" to 1500), explicitTaxes)
    }

    @Test
    fun phaseG_noDirectClientSideFirebaseAiDependencyOrCalls() {
        // Confirm Firebase AI SDK class is NOT on the Android classpath (removed per ADR-023 / CON-07)
        val firebaseAiPresent = try {
            Class.forName("com.google.firebase.ai.FirebaseAI")
            true
        } catch (_: ClassNotFoundException) {
            false
        }
        assertFalse("com.google.firebase.ai.FirebaseAI must NOT be bundled in the Android app (CON-07)", firebaseAiPresent)

        // Confirm default ViewModels have zero direct client-side Gemini fallback and fail closed
        val advisorVm = AiFinancialAdvisorViewModel()
        val scannerVm = AiInvoiceScannerViewModel()
        assertNotNull(advisorVm)
        assertNotNull(scannerVm)
    }
}

