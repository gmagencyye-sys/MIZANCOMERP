package com.example

import android.content.Context
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStoreOwner
import com.example.data.cloud.CloudSyncRepository
import com.example.data.cloud.FirebaseRuntimeBearerTokenProvider
import com.example.data.cloud.MizanBackendRestClient
import com.example.data.local.MizanDatabase
import com.example.data.prefs.MizanPreferences
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import com.example.data.repository.AdvancedAccountingRepository
import com.example.data.repository.BranchAndRecurringRepository
import com.example.data.repository.CommercialRepository
import com.example.data.repository.CompanyProvisioningRepository
import com.example.data.repository.DocumentAttachmentRepository
import com.example.data.repository.DocumentSequenceRepository
import com.example.data.repository.HrAndGovernanceRepository
import com.example.data.repository.ImportStagingRepository
import com.example.data.repository.InventoryAndGovernanceRepository
import com.example.data.repository.LedgerRepository
import com.example.data.repository.PartyStatementRepository
import com.example.data.repository.PosAndTradeRepository
import com.example.data.repository.RentalLeaseRepository
import com.example.data.repository.SyncOutboxRepository
import com.example.data.repository.ThermalPrinterRepository
import com.example.data.seed.MizanDemoSeeder
import com.example.domain.monetization.AdMobRewardedAdProvider
import com.example.domain.monetization.QuotaManager
import com.example.domain.monetization.RewardedAdProvider
import com.example.ui.viewmodel.AccountBackupViewModel
import com.example.ui.viewmodel.AiFinancialAdvisorViewModel
import com.example.ui.viewmodel.AiInvoiceScannerViewModel
import com.example.ui.viewmodel.Batch3CloudViewModel
import com.example.ui.viewmodel.CloudAuthSyncViewModel
import com.example.ui.viewmodel.DailyMovementsReviewViewModel
import com.example.ui.viewmodel.DataImportViewModel
import com.example.ui.viewmodel.DocumentAttachmentsViewModel
import com.example.ui.viewmodel.InventoryAndGovernanceViewModel
import com.example.ui.viewmodel.InvoiceEditorViewModel
import com.example.ui.viewmodel.LearningGuideViewModel
import com.example.ui.viewmodel.LocalAccountLockViewModel
import com.example.ui.viewmodel.MizanErpViewModel
import com.example.ui.viewmodel.MonetizationViewModel
import com.example.ui.viewmodel.O2cCloudViewModel
import com.example.ui.viewmodel.OnboardingWizardViewModel
import com.example.ui.viewmodel.P2pInventoryCloudViewModel
import com.example.ui.viewmodel.PosCheckoutViewModel
import com.example.ui.viewmodel.QuickCurrencyExchangeViewModel
import com.example.ui.viewmodel.RentalLeaseViewModel
import com.example.ui.viewmodel.ReportsViewModel
import com.example.ui.viewmodel.SupportFeedbackViewModel
import com.example.ui.viewmodel.SyncOutboxViewModel
import com.example.ui.viewmodel.TeamInvitesViewModel
import com.example.ui.viewmodel.ThermalPrinterViewModel
import com.example.ui.viewmodel.VoucherEditorViewModel

/**
 * Clean constructor-injection container keeping MainActivity thin and modular ViewModels isolated.
 */
class MizanAppContainer(private val appContext: Context) {
    var database: MizanDatabase = MizanDatabase.getInstance(appContext)
        private set
    val preferences: MizanPreferences = MizanPreferences(appContext)
    val ledgerRepository: LedgerRepository = LedgerRepository(database)
    val documentSequenceRepository: DocumentSequenceRepository =
        DocumentSequenceRepository(database) { preferences.ensureDeviceInstallationId() }
    val advancedAccountingRepository: AdvancedAccountingRepository =
        AdvancedAccountingRepository(database, ledgerRepository)
    val commercialRepository: CommercialRepository =
        CommercialRepository(database, ledgerRepository, documentSequenceRepository)
    val posAndTradeRepository: PosAndTradeRepository = PosAndTradeRepository(
        database,
        ledgerRepository,
        advancedAccountingRepository,
        commercialRepository,
        documentSequenceRepository
    )
    val inventoryAndGovernanceRepository: InventoryAndGovernanceRepository =
        InventoryAndGovernanceRepository(database, ledgerRepository, documentSequenceRepository)
    val partyStatementRepository: PartyStatementRepository =
        PartyStatementRepository(database)
    val hrAndGovernanceRepository: HrAndGovernanceRepository = HrAndGovernanceRepository(
        database,
        ledgerRepository,
        advancedAccountingRepository,
        posAndTradeRepository,
        inventoryAndGovernanceRepository
    )
    val companyProvisioningRepository: CompanyProvisioningRepository =
        CompanyProvisioningRepository(database)
    val branchAndRecurringRepository: BranchAndRecurringRepository =
        BranchAndRecurringRepository(database, commercialRepository)
    val rentalLeaseRepository: RentalLeaseRepository =
        RentalLeaseRepository(database, ledgerRepository, companyProvisioningRepository)
    val thermalPrinterRepository: ThermalPrinterRepository =
        ThermalPrinterRepository(database)
    val importStagingRepository: ImportStagingRepository =
        ImportStagingRepository(database)
    val documentAttachmentRepository: DocumentAttachmentRepository =
        DocumentAttachmentRepository(database)
    val quotaManager: QuotaManager = QuotaManager(database, preferences)
    val rewardedAdProvider: RewardedAdProvider = AdMobRewardedAdProvider(appContext)
    val demoSeeder: MizanDemoSeeder = MizanDemoSeeder(
        database,
        ledgerRepository,
        advancedAccountingRepository,
        commercialRepository,
        posAndTradeRepository,
        hrAndGovernanceRepository
    )

    // Lazy so FirebaseFirestore is never touched before MainActivity.onCreate() calls configureAppCheck()
    val cloudSyncRepository: CloudSyncRepository by lazy {
        CloudSyncRepository(appContext, database, companyProvisioningRepository)
    }

    // ADR-023 Unified Backend REST Client (fail-closed if backendBaseUrl blank; real FirebaseAuth ID token, never stored)
    val backendRestClient: MizanBackendRestClient by lazy {
        MizanBackendRestClient(
            baseUrlProvider = {
                runCatching { runBlocking { preferences.preferencesFlow.first().backendBaseUrl } }.getOrDefault("")
            },
            bearerTokenProvider = {
                FirebaseRuntimeBearerTokenProvider.getIdToken(forceRefresh = false)
            }
        )
    }

    val syncOutboxRepository: SyncOutboxRepository =
        SyncOutboxRepository(database) { cloudSyncRepository }

    fun refreshDatabaseReference(): MizanDatabase {
        database = MizanDatabase.getInstance(appContext)
        return database
    }

    fun createViewModels(owner: ViewModelStoreOwner): MizanViewModels {
        return MizanViewModels(
            erp = ViewModelProvider(
                owner,
                MizanErpViewModel.Factory(
                    database = database,
                    preferences = preferences,
                    ledgerRepository = ledgerRepository,
                    advancedAccountingRepository = advancedAccountingRepository,
                    commercialRepository = commercialRepository,
                    posAndTradeRepository = posAndTradeRepository,
                    hrAndGovernanceRepository = hrAndGovernanceRepository,
                    provisioningRepository = companyProvisioningRepository,
                    branchAndRecurringRepository = branchAndRecurringRepository,
                    demoSeeder = demoSeeder
                )
            )[MizanErpViewModel::class.java],
            onboarding = ViewModelProvider(
                owner,
                OnboardingWizardViewModel.Factory(
                    provisioningRepo = companyProvisioningRepository,
                    demoSeeder = demoSeeder,
                    preferences = preferences,
                    db = database
                )
            )[OnboardingWizardViewModel::class.java],
            localLock = ViewModelProvider(
                owner,
                LocalAccountLockViewModel.Factory(
                    db = database,
                    provisioningRepo = companyProvisioningRepository,
                    preferences = preferences
                )
            )[LocalAccountLockViewModel::class.java],
            cloudSync = ViewModelProvider(
                owner,
                CloudAuthSyncViewModel.Factory(
                    cloudSyncRepo = cloudSyncRepository,
                    localDb = database,
                    preferences = preferences
                )
            )[CloudAuthSyncViewModel::class.java],
            teamInvites = ViewModelProvider(
                owner,
                TeamInvitesViewModel.Factory(
                    cloudSyncRepo = cloudSyncRepository,
                    localDb = database,
                    preferences = preferences
                )
            )[TeamInvitesViewModel::class.java],
            accountBackup = ViewModelProvider(
                owner,
                AccountBackupViewModel.Factory(
                    dbProvider = { refreshDatabaseReference() },
                    provisioningRepoProvider = { companyProvisioningRepository },
                    preferences = preferences
                )
            )[AccountBackupViewModel::class.java],
            rentalLease = ViewModelProvider(
                owner,
                RentalLeaseViewModel.Factory(
                    db = database,
                    preferences = preferences,
                    rentalRepository = rentalLeaseRepository
                )
            )[RentalLeaseViewModel::class.java],
            monetization = ViewModelProvider(
                owner,
                MonetizationViewModel.Factory(
                    db = database,
                    preferences = preferences,
                    quotaManager = quotaManager,
                    rewardedAdProvider = rewardedAdProvider,
                    cloudSyncRepository = cloudSyncRepository
                )
            )[MonetizationViewModel::class.java],
            supportFeedback = ViewModelProvider(
                owner,
                SupportFeedbackViewModel.Factory(
                    db = database,
                    preferences = preferences,
                    cloudSyncRepository = cloudSyncRepository
                )
            )[SupportFeedbackViewModel::class.java],
            reports = ViewModelProvider(
                owner,
                ReportsViewModel.Factory(
                    db = database,
                    preferences = preferences,
                    advancedRepo = advancedAccountingRepository
                )
            )[ReportsViewModel::class.java],
            learningGuide = ViewModelProvider(owner)[LearningGuideViewModel::class.java],
            aiScanner = ViewModelProvider(owner)[AiInvoiceScannerViewModel::class.java],
            aiAdvisor = ViewModelProvider(owner)[AiFinancialAdvisorViewModel::class.java],
            invoiceEditor = ViewModelProvider(
                owner,
                InvoiceEditorViewModel.Factory(
                    db = database,
                    commercialRepository = commercialRepository,
                    sequenceRepository = documentSequenceRepository,
                    inventoryGovernanceRepository = inventoryAndGovernanceRepository
                )
            )[InvoiceEditorViewModel::class.java],
            voucherEditor = ViewModelProvider(
                owner,
                VoucherEditorViewModel.Factory(
                    db = database,
                    commercialRepository = commercialRepository,
                    sequenceRepository = documentSequenceRepository
                )
            )[VoucherEditorViewModel::class.java],
            posCheckout = ViewModelProvider(
                owner,
                PosCheckoutViewModel.Factory(
                    posAndTradeRepository = posAndTradeRepository,
                    inventoryGovernanceRepository = inventoryAndGovernanceRepository
                )
            )[PosCheckoutViewModel::class.java],
            inventoryGovernance = ViewModelProvider(
                owner,
                InventoryAndGovernanceViewModel.Factory(
                    inventoryRepo = inventoryAndGovernanceRepository,
                    partyStatementRepo = partyStatementRepository
                )
            )[InventoryAndGovernanceViewModel::class.java],
            thermalPrinter = ViewModelProvider(
                owner,
                ThermalPrinterViewModel.Factory(thermalPrinterRepository)
            )[ThermalPrinterViewModel::class.java],
            dataImport = ViewModelProvider(
                owner,
                DataImportViewModel.Factory(importStagingRepository)
            )[DataImportViewModel::class.java],
            documentAttachments = ViewModelProvider(
                owner,
                DocumentAttachmentsViewModel.Factory(documentAttachmentRepository)
            )[DocumentAttachmentsViewModel::class.java],
            syncOutbox = ViewModelProvider(
                owner,
                SyncOutboxViewModel.Factory(syncOutboxRepository)
            )[SyncOutboxViewModel::class.java],
            quickExchange = ViewModelProvider(
                owner,
                QuickCurrencyExchangeViewModel.Factory(
                    commercialRepository = commercialRepository,
                    syncOutboxRepository = syncOutboxRepository
                )
            )[QuickCurrencyExchangeViewModel::class.java],
            dailyReview = ViewModelProvider(owner)[DailyMovementsReviewViewModel::class.java],
            o2cCloud = ViewModelProvider(
                owner,
                O2cCloudViewModel.Factory(backendRestClient)
            )[O2cCloudViewModel::class.java],
            p2pInventoryCloud = ViewModelProvider(
                owner,
                P2pInventoryCloudViewModel.Factory(backendRestClient)
            )[P2pInventoryCloudViewModel::class.java],
            batch3Cloud = ViewModelProvider(
                owner,
                Batch3CloudViewModel.Factory(backendRestClient)
            )[Batch3CloudViewModel::class.java]
        )
    }
}

data class MizanViewModels(
    val erp: MizanErpViewModel,
    val onboarding: OnboardingWizardViewModel,
    val localLock: LocalAccountLockViewModel,
    val cloudSync: CloudAuthSyncViewModel,
    val teamInvites: TeamInvitesViewModel,
    val accountBackup: AccountBackupViewModel,
    val rentalLease: RentalLeaseViewModel,
    val monetization: MonetizationViewModel,
    val supportFeedback: SupportFeedbackViewModel,
    val reports: ReportsViewModel,
    val learningGuide: LearningGuideViewModel,
    val aiScanner: AiInvoiceScannerViewModel,
    val aiAdvisor: AiFinancialAdvisorViewModel,
    val invoiceEditor: InvoiceEditorViewModel,
    val voucherEditor: VoucherEditorViewModel,
    val posCheckout: PosCheckoutViewModel,
    val inventoryGovernance: InventoryAndGovernanceViewModel,
    val thermalPrinter: ThermalPrinterViewModel,
    val dataImport: DataImportViewModel,
    val documentAttachments: DocumentAttachmentsViewModel,
    val syncOutbox: SyncOutboxViewModel,
    val quickExchange: QuickCurrencyExchangeViewModel,
    val dailyReview: DailyMovementsReviewViewModel,
    val o2cCloud: O2cCloudViewModel,
    val p2pInventoryCloud: P2pInventoryCloudViewModel,
    val batch3Cloud: Batch3CloudViewModel
)
