package com.example

import android.content.Context
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.LocalUserEntity
import com.example.data.repository.BusinessSizeProfile
import com.example.data.repository.CompanyProvisioningRepository
import com.example.data.repository.CreateBlankCompanyCommand
import com.example.data.repository.InventoryAndGovernanceRepository
import com.example.data.repository.LedgerRepository
import com.example.data.repository.PartyStatementRepository
import com.example.data.repository.ProvisionedCompanyResult
import com.example.ui.i18n.MizanStrings
import com.example.ui.screens.InventoryScreen
import com.example.ui.theme.MizanTheme
import com.example.ui.viewmodel.CommercialCompanyData
import com.example.ui.viewmodel.CoreCompanyData
import com.example.ui.viewmodel.GrowthCompanyData
import com.example.ui.viewmodel.InventoryAndGovernanceViewModel
import com.example.ui.viewmodel.MizanUiState
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import java.time.Instant

/**
 * Phase 1 — Batch 1 (Warehouses CRUD) Real Jetpack Compose UI Tests via Robolectric.
 * Backed by a real in-memory Room MizanDatabase + InventoryAndGovernanceViewModel.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class Phase1Batch1WarehouseUiRobolectricTest {

    @get:Rule
    val composeRule = createComposeRule()

    private lateinit var db: MizanDatabase
    private lateinit var provisioningRepo: CompanyProvisioningRepository
    private lateinit var ledgerRepo: LedgerRepository
    private lateinit var inventoryGovRepo: InventoryAndGovernanceRepository
    private lateinit var partyStatementRepo: PartyStatementRepository
    private lateinit var govViewModel: InventoryAndGovernanceViewModel
    private lateinit var companyResult: ProvisionedCompanyResult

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
            })
            .build()

        provisioningRepo = CompanyProvisioningRepository(db)
        ledgerRepo = LedgerRepository(db)
        inventoryGovRepo = InventoryAndGovernanceRepository(db, ledgerRepo)
        partyStatementRepo = PartyStatementRepository(db)
        govViewModel = InventoryAndGovernanceViewModel(inventoryGovRepo, partyStatementRepo)

        companyResult = provisioningRepo.createBlankCompany(
            CreateBlankCompanyCommand(
                ownerFullName = "UI Test Owner",
                ownerPin = "1234",
                legalNameAr = "شركة اختبار الواجهة",
                legalNameEn = "UI Test Co",
                countryCode = "SA",
                baseCurrencyCode = "SAR",
                baseCurrencyNameAr = "ريال سعودي",
                baseCurrencyNameEn = "Saudi Riyal",
                baseCurrencySymbol = "ر.س",
                minorUnitScale = 2,
                businessSize = BusinessSizeProfile.ENTERPRISE
            )
        )
        govViewModel.bindCompany(companyResult.company.id)
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun viewerRole_hidesAllWarehouseMutationControls() {
        val viewer = LocalUserEntity(
            id = "usr-viewer",
            companyId = companyResult.company.id,
            username = "auditor",
            displayNameAr = "مراجع",
            displayNameEn = "Auditor",
            role = "viewer",
            pinSaltHex = "",
            pinHashHex = "",
            isActive = true,
            createdAt = Instant.now().toString()
        )
        val initialWh = runBlocking { db.commercialDao().getWarehouses(companyResult.company.id).first() }

        composeRule.setContent {
            val warehouses by db.commercialDao().observeWarehouses(companyResult.company.id)
                .collectAsState(initial = listOf(initialWh))
            MizanTheme(isArabic = true) {
                InventoryScreen(
                    state = MizanUiState(
                        isReady = true,
                        isArabic = true,
                        activeCompany = companyResult.company,
                        activeUser = viewer,
                        core = CoreCompanyData(),
                        commercial = CommercialCompanyData(warehouses = warehouses),
                        growth = GrowthCompanyData(branches = listOf(companyResult.mainBranch))
                    ),
                    strings = MizanStrings(isArabic = true),
                    onCreateItem = { _, _, _, _, _, _, _, _, _, _, _, _, _, _ -> },
                    onAdjustStock = { _, _, _, _, _, _, _, _, _ -> },
                    onTransferStock = { _, _, _, _, _, _ -> },
                    onSaveUom = { _, _, _, _, _, _, _ -> },
                    governanceViewModel = govViewModel
                )
            }
        }

        composeRule.onNodeWithTag("tab_warehouses").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("warehouse_card_${initialWh.code}").assertIsDisplayed()
        composeRule.onNodeWithTag("btn_add_warehouse").assertDoesNotExist()
        composeRule.onNodeWithTag("fab_new_warehouse").assertDoesNotExist()
        composeRule.onNodeWithTag("btn_edit_warehouse_${initialWh.code}").assertDoesNotExist()
        composeRule.onNodeWithTag("btn_toggle_warehouse_${initialWh.code}").assertDoesNotExist()
        composeRule.onNodeWithTag("btn_delete_warehouse_${initialWh.code}").assertDoesNotExist()
    }

    @Test
    fun createWarehouse_persistsInRoomAndDuplicateCodeShowsErrorInsideOpenDialog() {
        val initialWh = runBlocking { db.commercialDao().getWarehouses(companyResult.company.id).first() }

        composeRule.setContent {
            val warehouses by db.commercialDao().observeWarehouses(companyResult.company.id)
                .collectAsState(initial = listOf(initialWh))
            MizanTheme(isArabic = true) {
                InventoryScreen(
                    state = MizanUiState(
                        isReady = true,
                        isArabic = true,
                        activeCompany = companyResult.company,
                        activeUser = companyResult.ownerUser,
                        core = CoreCompanyData(),
                        commercial = CommercialCompanyData(warehouses = warehouses),
                        growth = GrowthCompanyData(branches = listOf(companyResult.mainBranch))
                    ),
                    strings = MizanStrings(isArabic = true),
                    onCreateItem = { _, _, _, _, _, _, _, _, _, _, _, _, _, _ -> },
                    onAdjustStock = { _, _, _, _, _, _, _, _, _ -> },
                    onTransferStock = { _, _, _, _, _, _ -> },
                    onSaveUom = { _, _, _, _, _, _, _ -> },
                    governanceViewModel = govViewModel
                )
            }
        }

        composeRule.onNodeWithTag("tab_warehouses").performClick()
        composeRule.waitForIdle()

        // 1. Open dialog and create a brand new warehouse WH-NORTH
        composeRule.onNodeWithTag("btn_add_warehouse").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("dialog_warehouse_editor").assertIsDisplayed()

        composeRule.onNodeWithTag("input_warehouse_code").performScrollTo().performTextClearance()
        composeRule.onNodeWithTag("input_warehouse_code").performTextInput("WH-NORTH")
        composeRule.onNodeWithTag("input_warehouse_name_ar").performScrollTo().performTextInput("مستودع الشمال")
        composeRule.onNodeWithTag("btn_save_warehouse").performScrollTo().performClick()
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            runBlocking { db.commercialDao().getWarehouseByCode(companyResult.company.id, "WH-NORTH") != null }
        }
        ShadowLooper.idleMainLooper()
        composeRule.waitForIdle()

        // Dialog closed and new warehouse saved in Room
        composeRule.onNodeWithTag("dialog_warehouse_editor").assertDoesNotExist()
        val persisted = runBlocking { db.commercialDao().getWarehouseByCode(companyResult.company.id, "WH-NORTH") }
        assertNotNull(persisted)
        assertEquals("مستودع الشمال", persisted?.nameAr)

        // 2. Try creating duplicate WH-NORTH -> dialog MUST stay open, show error INSIDE dialog, and keep input
        composeRule.onNodeWithTag("btn_add_warehouse").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("input_warehouse_code").performScrollTo().performTextClearance()
        composeRule.onNodeWithTag("input_warehouse_code").performTextInput("WH-NORTH")
        composeRule.onNodeWithTag("input_warehouse_name_ar").performScrollTo().performTextInput("مستودع مكرر")
        composeRule.onNodeWithTag("btn_save_warehouse").performScrollTo().performClick()

        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            govViewModel.uiState.value.errorMessage != null
        }
        ShadowLooper.idleMainLooper()
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("dialog_warehouse_editor").assertIsDisplayed()
        composeRule.onNodeWithTag("dialog_warehouse_error").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("input_warehouse_name_ar").performScrollTo().assertTextContains("مستودع مكرر")
    }

    @Test
    fun archiveLastActiveWarehouse_showsErrorInsideConfirmationDialog() {
        val initialWh = runBlocking { db.commercialDao().getWarehouses(companyResult.company.id).first() }

        composeRule.setContent {
            val warehouses by db.commercialDao().observeWarehouses(companyResult.company.id)
                .collectAsState(initial = listOf(initialWh))
            MizanTheme(isArabic = true) {
                InventoryScreen(
                    state = MizanUiState(
                        isReady = true,
                        isArabic = true,
                        activeCompany = companyResult.company,
                        activeUser = companyResult.ownerUser,
                        core = CoreCompanyData(),
                        commercial = CommercialCompanyData(warehouses = warehouses),
                        growth = GrowthCompanyData(branches = listOf(companyResult.mainBranch))
                    ),
                    strings = MizanStrings(isArabic = true),
                    onCreateItem = { _, _, _, _, _, _, _, _, _, _, _, _, _, _ -> },
                    onAdjustStock = { _, _, _, _, _, _, _, _, _ -> },
                    onTransferStock = { _, _, _, _, _, _ -> },
                    onSaveUom = { _, _, _, _, _, _, _ -> },
                    governanceViewModel = govViewModel
                )
            }
        }

        composeRule.onNodeWithTag("tab_warehouses").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("warehouses_tab_list")
            .performScrollToNode(hasTestTag("warehouse_card_${initialWh.code}"))
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("btn_toggle_warehouse_${initialWh.code}").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("btn_confirm_toggle_warehouse").performClick()
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            govViewModel.uiState.value.errorMessage != null
        }
        ShadowLooper.idleMainLooper()
        composeRule.waitForIdle()

        // Error MUST be visible inside the open confirmation dialog (not hidden behind it!)
        composeRule.onNodeWithTag("dialog_warehouse_error").assertIsDisplayed()
        composeRule.onNodeWithTag("btn_confirm_toggle_warehouse").assertIsDisplayed()
    }

    @Test
    fun activityRecreation_preservesSelectedTabOpenDialogAndTypedWarehouseDraft() {
        val initialWh = runBlocking { db.commercialDao().getWarehouses(companyResult.company.id).first() }
        val restorationTester = StateRestorationTester(composeRule)

        restorationTester.setContent {
            val warehouses by db.commercialDao().observeWarehouses(companyResult.company.id)
                .collectAsState(initial = listOf(initialWh))
            MizanTheme(isArabic = true) {
                InventoryScreen(
                    state = MizanUiState(
                        isReady = true,
                        isArabic = true,
                        activeCompany = companyResult.company,
                        activeUser = companyResult.ownerUser,
                        core = CoreCompanyData(),
                        commercial = CommercialCompanyData(warehouses = warehouses),
                        growth = GrowthCompanyData(branches = listOf(companyResult.mainBranch))
                    ),
                    strings = MizanStrings(isArabic = true),
                    onCreateItem = { _, _, _, _, _, _, _, _, _, _, _, _, _, _ -> },
                    onAdjustStock = { _, _, _, _, _, _, _, _, _ -> },
                    onTransferStock = { _, _, _, _, _, _ -> },
                    onSaveUom = { _, _, _, _, _, _, _ -> },
                    governanceViewModel = govViewModel
                )
            }
        }

        // Navigate to Warehouses tab, open editor dialog, type draft values
        composeRule.onNodeWithTag("tab_warehouses").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("btn_add_warehouse").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("input_warehouse_code").performTextClearance()
        composeRule.onNodeWithTag("input_warehouse_code").performTextInput("WH-ROTATE")
        composeRule.onNodeWithTag("input_warehouse_name_ar").performTextInput("مستودع التدوير")
        composeRule.waitForIdle()

        // Emulate Android screen rotation / Activity recreation
        restorationTester.emulateSavedInstanceStateRestore()
        composeRule.waitForIdle()

        // Open dialog and all typed text MUST survive recreation!
        composeRule.onNodeWithTag("dialog_warehouse_editor").assertIsDisplayed()
        composeRule.onNodeWithTag("input_warehouse_code").assertTextContains("WH-ROTATE")
        composeRule.onNodeWithTag("input_warehouse_name_ar").assertTextContains("مستودع التدوير")

        // Verify archived warehouse card has Edit button disabled
        composeRule.onNodeWithTag("btn_cancel_warehouse").performScrollTo().performClick()
        composeRule.waitForIdle()
        runBlocking {
            val second = inventoryGovRepo.createWarehouse(
                companyResult.company.id,
                com.example.domain.inventory.WarehouseDraft("WH-ARC-UI", "مؤرشف", "Archived"),
                companyResult.ownerUser
            )
            inventoryGovRepo.setWarehouseActive(companyResult.company.id, second.id, false, companyResult.ownerUser)
        }
        composeRule.waitUntil(timeoutMillis = 5_000) {
            composeRule.onAllNodesWithTag("filter_warehouses_archived").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("filter_warehouses_archived").performClick()
        composeRule.waitForIdle()
        composeRule.waitUntil(timeoutMillis = 5_000) {
            composeRule.onAllNodesWithTag("warehouse_card_WH-ARC-UI").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("warehouses_tab_list")
            .performScrollToNode(hasTestTag("warehouse_card_WH-ARC-UI"))
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("btn_edit_warehouse_WH-ARC-UI").assertIsNotEnabled()
    }
}
