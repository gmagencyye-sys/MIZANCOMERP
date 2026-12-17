package com.example.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.FactCheck
import androidx.compose.material.icons.automirrored.filled.HelpOutline
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.automirrored.filled.ReceiptLong
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.Assessment
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Badge
import androidx.compose.material.icons.filled.Book
import androidx.compose.material.icons.filled.Calculate
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.CloudSync
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.CurrencyExchange
import androidx.compose.material.icons.filled.Dashboard
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.MoreHoriz
import androidx.compose.material.icons.filled.PointOfSale
import androidx.compose.material.icons.filled.Science
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Store
import androidx.compose.material.icons.filled.Storefront
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import android.content.Intent
import androidx.compose.material.icons.filled.DirectionsCar
import androidx.compose.material.icons.filled.SupportAgent
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.ui.platform.LocalContext
import com.example.MizanApplication
import com.example.MizanViewModels
import com.example.data.prefs.AppLaunchMode
import com.example.data.repository.SyncBadgeStatus
import com.example.domain.monetization.QuotaActionType
import com.example.domain.security.MizanRole
import com.example.domain.security.RbacEngine
import com.example.ui.components.CurrencyScaleInfo
import com.example.ui.components.FinancialCalculatorDialog
import com.example.ui.components.LocalMizanBaseCurrencyScale
import com.example.ui.components.LocalMizanCurrencyScales
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.screens.AiFinancialAdvisorSheet
import com.example.ui.screens.AiInvoiceScannerSheet
import com.example.ui.screens.ApprovalsScreen
import com.example.ui.screens.BranchesScreen
import com.example.ui.screens.CommercialScreen
import com.example.ui.screens.CompanySetupWizardScreen
import com.example.ui.screens.DailyMovementsReviewScreen
import com.example.ui.screens.DashboardScreen
import com.example.ui.screens.HrExpensesScreen
import com.example.ui.screens.InventoryScreen
import com.example.ui.screens.LearningGuideScreen
import com.example.ui.screens.LedgerScreen
import com.example.ui.screens.LocalPinLockScreen
import com.example.ui.screens.MizanWelcomeScreen
import com.example.ui.screens.PlansAndSubscriptionScreen
import com.example.ui.screens.PosScreen
import com.example.ui.screens.QuickCurrencyExchangeScreen
import com.example.ui.screens.QuotaExceededModalDialog
import com.example.ui.screens.RentalsScreen
import com.example.ui.screens.ReportsScreen
import com.example.ui.screens.SecurityBackupScreen
import com.example.ui.screens.SettingsScreen
import com.example.ui.screens.SupportFeedbackScreen
import com.example.ui.screens.SyncStatusSheetDialog
import com.example.ui.screens.TreasuryAssetsScreen
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanTheme
import com.example.ui.viewmodel.AccountBackupViewModel
import com.example.ui.viewmodel.AiFinancialAdvisorViewModel
import com.example.ui.viewmodel.AiInvoiceScannerViewModel
import com.example.ui.viewmodel.CloudAuthSyncViewModel
import com.example.ui.viewmodel.LearningGuideViewModel
import com.example.ui.viewmodel.LocalAccountLockViewModel
import com.example.ui.viewmodel.MizanErpViewModel
import com.example.ui.viewmodel.MonetizationViewModel
import com.example.ui.viewmodel.OnboardingWizardViewModel
import com.example.ui.viewmodel.RentalLeaseViewModel
import com.example.ui.viewmodel.ReportsViewModel
import com.example.ui.viewmodel.SupportFeedbackViewModel
import com.example.ui.viewmodel.TeamInvitesViewModel
import kotlinx.serialization.Serializable

@Serializable data object DashboardRoute
@Serializable data object PosRoute
@Serializable data object CommercialRoute
@Serializable data object LedgerRoute
@Serializable data object InventoryRoute
@Serializable data object RentalsRoute
@Serializable data object TreasuryRoute
@Serializable data object ReportsRoute
@Serializable data object HrExpensesRoute
@Serializable data object ApprovalsRoute
@Serializable data object SecurityBackupRoute
@Serializable data object SettingsRoute
@Serializable data object BranchesRoute
@Serializable data object LearningGuideRoute
@Serializable data object PlansRoute
@Serializable data object SupportRoute
@Serializable data object CurrencyExchangeRoute
@Serializable data object DailyReviewRoute

private data class NavItemSpec(
    val route: Any,
    val label: String,
    val icon: ImageVector,
    val tag: String,
    val moduleKey: String = "core",
    val groupIndex: Int = 0,
    val badgeCount: Int = 0
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MizanAppRoot(
    vms: MizanViewModels
) {
    val viewModel = vms.erp
    val onboardingViewModel = vms.onboarding
    val localLockViewModel = vms.localLock
    val cloudSyncViewModel = vms.cloudSync
    val teamInvitesViewModel = vms.teamInvites
    val learningGuideViewModel = vms.learningGuide
    val aiScannerViewModel = vms.aiScanner
    val aiAdvisorViewModel = vms.aiAdvisor
    val accountBackupViewModel = vms.accountBackup
    val rentalLeaseViewModel = vms.rentalLease
    val monetizationViewModel = vms.monetization
    val supportFeedbackViewModel = vms.supportFeedback
    val reportsViewModel = vms.reports
    val invoiceEditorViewModel = vms.invoiceEditor
    val voucherEditorViewModel = vms.voucherEditor
    val posCheckoutViewModel = vms.posCheckout
    val inventoryGovernanceViewModel = vms.inventoryGovernance
    val thermalPrinterViewModel = vms.thermalPrinter
    val dataImportViewModel = vms.dataImport
    val documentAttachmentsViewModel = vms.documentAttachments
    val syncOutboxViewModel = vms.syncOutbox
    val quickExchangeViewModel = vms.quickExchange
    val dailyReviewViewModel = vms.dailyReview
    val p2pInventoryCloudViewModel = vms.p2pInventoryCloud

    val context = LocalContext.current
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val wizardState by onboardingViewModel.wizardState.collectAsStateWithLifecycle()
    val lockState by localLockViewModel.lockState.collectAsStateWithLifecycle()
    val localAccount by localLockViewModel.localAccount.collectAsStateWithLifecycle()
    val cloudState by cloudSyncViewModel.status.collectAsStateWithLifecycle()
    val teamState by teamInvitesViewModel.uiState.collectAsStateWithLifecycle()
    val localInvites by teamInvitesViewModel.localInvites.collectAsStateWithLifecycle()
    val cloudMembers by teamInvitesViewModel.cloudMembers.collectAsStateWithLifecycle()
    val guideState by learningGuideViewModel.state.collectAsStateWithLifecycle()
    val backupState by accountBackupViewModel.uiState.collectAsStateWithLifecycle()
    val rentalState by rentalLeaseViewModel.uiState.collectAsStateWithLifecycle()
    val monetizationState by monetizationViewModel.uiState.collectAsStateWithLifecycle()
    val supportState by supportFeedbackViewModel.uiState.collectAsStateWithLifecycle()
    val syncBadge by syncOutboxViewModel.badgeSummary.collectAsStateWithLifecycle()
    val syncOutboxItems by syncOutboxViewModel.outboxItems.collectAsStateWithLifecycle()

    val strings = remember(state.isArabic) { MizanStrings(state.isArabic) }
    val snackbarHostState = remember { SnackbarHostState() }
    var lastFeedbackError by remember { mutableStateOf(false) }

    var showBlankCompanyWizard by remember { mutableStateOf(false) }
    var wizardTargetLaunchMode by remember { mutableStateOf(AppLaunchMode.LOCAL) }
    var wizardRequirePin by remember { mutableStateOf(true) }
    var showAiScannerSheet by remember { mutableStateOf(false) }
    var showAiAdvisorSheet by remember { mutableStateOf(false) }
    var showSyncStatusDialog by remember { mutableStateOf(false) }
    var showCalculatorDialog by remember { mutableStateOf(false) }
    var preselectedExchangeTreasuryId by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(state.activeCompany?.id, cloudState.userUid) {
        vms.o2cCloud.clearOnEntitySwitchOrSignOut()
        p2pInventoryCloudViewModel.clearOnEntitySwitchOrSignOut()
        vms.batch3Cloud.clearOnEntitySwitchOrSignOut()
    }

    LaunchedEffect(Unit) {
        viewModel.feedback.collect { fb ->
            lastFeedbackError = fb.isError
            snackbarHostState.showSnackbar(fb.message)
        }
    }

    LaunchedEffect(backupState.pendingShareIntent) {
        backupState.pendingShareIntent?.let { shareIntent ->
            runCatching {
                context.startActivity(
                    Intent.createChooser(
                        shareIntent,
                        if (state.isArabic) "حفظ النسخة الاحتياطية على Google Drive أو المشاركة" else "Save Backup to Google Drive or Share"
                    )
                )
            }
            accountBackupViewModel.clearMessages()
        }
    }

    LaunchedEffect(state.activeCompanyId, state.activeCompany?.cloudWorkspaceId) {
        if (state.activeCompanyId.isNotBlank()) {
            teamInvitesViewModel.bindCompany(state.activeCompanyId, state.activeCompany?.cloudWorkspaceId)
            invoiceEditorViewModel.bindCompany(state.activeCompanyId)
            voucherEditorViewModel.bindCompany(state.activeCompanyId)
            inventoryGovernanceViewModel.bindCompany(state.activeCompanyId)
            thermalPrinterViewModel.bindCompany(state.activeCompanyId)
            documentAttachmentsViewModel.bindCompany(state.activeCompanyId)
            monetizationViewModel.refreshQuotaAndLicense()
        }
    }

    LaunchedEffect(
        state.activeCompanyId,
        state.activeActorId,
        state.activeCompany?.isDemo,
        state.launchMode,
        cloudState.isSignedIn,
        state.activeCompany?.cloudWorkspaceId,
        state.core.journalEntries.size,
        state.commercial.invoices.size,
        state.commercial.vouchers.size
    ) {
        if (state.activeCompanyId.isNotBlank()) {
            syncOutboxViewModel.bindContext(
                companyId = state.activeCompanyId,
                isDemo = state.activeCompany?.isDemo == true || state.launchMode == AppLaunchMode.DEMO,
                isCloudSignedIn = cloudState.isSignedIn,
                hasCloudWorkspace = !state.activeCompany?.cloudWorkspaceId.isNullOrBlank(),
                actorUserId = state.activeActorId
            )
            syncOutboxViewModel.reconcile()
        }
    }

    val currencyScaleMap = remember(state.core.currencies) {
        state.core.currencies.associate { cur ->
            cur.code.uppercase() to CurrencyScaleInfo(
                minorUnitScale = cur.minorUnitScale,
                displayScale = cur.displayScale
            )
        }
    }
    val baseScaleInfo = remember(state.baseCurrency) {
        val base = state.baseCurrency
        CurrencyScaleInfo(
            minorUnitScale = base?.minorUnitScale ?: 2,
            displayScale = base?.displayScale ?: base?.minorUnitScale ?: 2
        )
    }

    CompositionLocalProvider(
        LocalMizanCurrencyScales provides currencyScaleMap,
        LocalMizanBaseCurrencyScale provides baseScaleInfo
    ) {
    MizanTheme(darkTheme = state.isDarkTheme, isArabic = state.isArabic) {
        when {
            !state.isReady -> {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator()
                }
            }

            showBlankCompanyWizard -> {
                CompanySetupWizardScreen(
                    isArabic = state.isArabic,
                    state = wizardState,
                    requirePin = wizardRequirePin,
                    targetLaunchMode = wizardTargetLaunchMode,
                    canNavigateBack = true,
                    onBack = { showBlankCompanyWizard = false },
                    onOwnerNameChange = onboardingViewModel::updateOwnerName,
                    onOwnerUsernameOrPhoneChange = onboardingViewModel::updateOwnerUsernameOrPhone,
                    onOwnerPinChange = onboardingViewModel::updateOwnerPin,
                    onConfirmPinChange = onboardingViewModel::updateConfirmPin,
                    onLegalNameArChange = onboardingViewModel::updateLegalNameAr,
                    onLegalNameEnChange = onboardingViewModel::updateLegalNameEn,
                    onSelectCurrencyPreset = onboardingViewModel::selectCurrencyPreset,
                    onSelectBusinessSize = onboardingViewModel::selectBusinessSize,
                    onToggleCustomModule = onboardingViewModel::toggleCustomModule,
                    onTaxNumberChange = onboardingViewModel::updateTaxNumber,
                    onCommercialRegChange = onboardingViewModel::updateCommercialReg,
                    onPhoneChange = onboardingViewModel::updatePhone,
                    onAddressChange = onboardingViewModel::updateAddress,
                    onDefaultTaxPercentChange = onboardingViewModel::updateDefaultTaxPercent,
                    onToggleAddSar = onboardingViewModel::toggleAddSar,
                    onToggleAddUsd = onboardingViewModel::toggleAddUsd,
                    onNextStep = { onboardingViewModel.goToStep2(wizardRequirePin) },
                    onPrevStep = onboardingViewModel::backToStep1,
                    onFinish = {
                        onboardingViewModel.submitBlankCompany(
                            targetLaunchMode = wizardTargetLaunchMode,
                            requirePin = wizardRequirePin
                        ) { provisioned ->
                            localLockViewModel.unlockDirectlyAfterSetup()
                            showBlankCompanyWizard = false
                            monetizationViewModel.refreshQuotaAndLicense()
                            if (wizardTargetLaunchMode == AppLaunchMode.CLOUD) {
                                cloudSyncViewModel.syncActiveCompanyToCloud(provisioned.company.id)
                            }
                        }
                    }
                )
            }

            state.launchMode == AppLaunchMode.UNCONFIGURED || state.companies.isEmpty() -> {
                MizanWelcomeScreen(
                    isArabic = state.isArabic,
                    isBusy = wizardState.isSubmitting || teamState.isBusy || cloudState.isSyncing || backupState.isBusy,
                    errorMessage = wizardState.errorMessage ?: teamState.errorMessage ?: cloudState.errorMessage ?: backupState.errorMessage,
                    onGoogleSignInSuccess = { user ->
                        cloudSyncViewModel.tryAutoRestoreCloudWorkspaceOnSignIn(
                            onRestored = {
                                localLockViewModel.unlockDirectlyAfterSetup()
                                monetizationViewModel.refreshQuotaAndLicense()
                            },
                            onNoWorkspaceFound = {
                                wizardTargetLaunchMode = AppLaunchMode.CLOUD
                                wizardRequirePin = false
                                onboardingViewModel.resetWizard(prefillOwnerName = user.displayName.orEmpty())
                                showBlankCompanyWizard = true
                            }
                        )
                    },
                    onJoinWithInviteCode = { code, _ ->
                        teamInvitesViewModel.joinWithInviteCode(code) {
                            localLockViewModel.unlockDirectlyAfterSetup()
                            monetizationViewModel.refreshQuotaAndLicense()
                        }
                    },
                    onStartLocalOffline = {
                        wizardTargetLaunchMode = AppLaunchMode.LOCAL
                        wizardRequirePin = true
                        onboardingViewModel.resetWizard()
                        showBlankCompanyWizard = true
                    },
                    onRestoreLocalBackupFromUri = { uri, username, pass ->
                        accountBackupViewModel.restoreAndLoginFromUri(
                            context = context,
                            sourceUri = uri,
                            usernameOrPhone = username,
                            passphrase = pass
                        ) {
                            (context.applicationContext as? MizanApplication)?.refreshDatabaseReference()
                            localLockViewModel.unlockDirectlyAfterSetup()
                            monetizationViewModel.refreshQuotaAndLicense()
                        }
                    },
                    onStartDemoSandbox = {
                        onboardingViewModel.startIsolatedDemoMode {
                            localLockViewModel.unlockDirectlyAfterSetup()
                        }
                    },
                    onToggleLanguage = viewModel::toggleLanguage
                )
            }

            state.launchMode == AppLaunchMode.LOCAL && lockState.isLocked && localAccount != null -> {
                LocalPinLockScreen(
                    isArabic = state.isArabic,
                    ownerName = localAccount?.fullName ?: state.activeUser?.displayNameAr ?: "",
                    lockState = lockState,
                    onPinChange = localLockViewModel::updatePinInput,
                    onUnlock = localLockViewModel::verifyAndUnlock
                )
            }

            else -> {
                val navController = rememberNavController()
                val backStackEntry by navController.currentBackStackEntryAsState()
                val currentDestination = backStackEntry?.destination
                var showMoreSheet by remember { mutableStateOf(false) }
                var moreSearchQuery by remember { mutableStateOf("") }

                fun navigateTopLevel(route: Any) {
                    navController.navigate(route) {
                        popUpTo(navController.graph.findStartDestination().id) {
                            saveState = true
                        }
                        launchSingleTop = true
                        restoreState = true
                    }
                }

                val enabledModules = state.enabledModulesSet
                val primaryDestinations = listOf(
                    NavItemSpec(DashboardRoute, strings.navDashboard, Icons.Default.Dashboard, "nav_dashboard", "core", 0),
                    NavItemSpec(PosRoute, strings.navPos, Icons.Default.PointOfSale, "nav_pos", "pos", 0),
                    NavItemSpec(CommercialRoute, strings.navCommercial, Icons.AutoMirrored.Filled.ReceiptLong, "nav_commercial", "commercial", 0),
                    NavItemSpec(
                        if (state.isMerchantSimpleMode) TreasuryRoute else LedgerRoute,
                        if (state.isMerchantSimpleMode) strings.navTreasury else strings.navLedger,
                        if (state.isMerchantSimpleMode) Icons.Default.AccountBalance else Icons.Default.Book,
                        if (state.isMerchantSimpleMode) "nav_treasury" else "nav_ledger",
                        if (state.isMerchantSimpleMode) "treasury" else "ledger",
                        0
                    )
                )

                val allMoreDestinations = listOf(
                    // Group 0: Daily Operations, Rentals & Branches
                    NavItemSpec(InventoryRoute, strings.navInventory, Icons.Default.Inventory2, "nav_inventory", "inventory", 0),
                    NavItemSpec(RentalsRoute, strings.pick("التأجير والتمليك", "Rentals & Leasing"), Icons.Default.DirectionsCar, "nav_rentals", "rentals", 0, rentalState.overdueInstallmentsCount),
                    NavItemSpec(BranchesRoute, strings.pick("الفروع والربحية", "Branches"), Icons.Default.Store, "nav_branches", "branches", 0),
                    // Group 1: Finance & Accounting
                    NavItemSpec(LedgerRoute, strings.navLedger, Icons.Default.Book, "nav_ledger_more", "ledger", 1),
                    NavItemSpec(TreasuryRoute, strings.navTreasury, Icons.Default.AccountBalance, "nav_treasury_more", "treasury", 1),
                    NavItemSpec(CurrencyExchangeRoute, strings.pick("صرف العملات السريع", "Quick FX Exchange"), Icons.Default.CurrencyExchange, "nav_currency_exchange", "core", 1),
                    NavItemSpec(DailyReviewRoute, strings.pick("مراجعة الحركات اليومية", "Daily Movements"), Icons.AutoMirrored.Filled.FactCheck, "nav_daily_review", "core", 1),
                    NavItemSpec(ReportsRoute, strings.navReports, Icons.Default.Assessment, "nav_reports", "reports", 1),
                    // Group 2: Team, HR & Governance
                    NavItemSpec(HrExpensesRoute, strings.navHrExpenses, Icons.Default.Badge, "nav_hr_expenses", "hr", 2),
                    NavItemSpec(ApprovalsRoute, strings.navApprovals, Icons.Default.VerifiedUser, "nav_approvals", "approvals", 2, state.pendingApprovalsCount),
                    NavItemSpec(SecurityBackupRoute, strings.navSecurity, Icons.Default.Security, "nav_security", "security", 2),
                    // Group 3: Plans, Support, Learning & Settings
                    NavItemSpec(PlansRoute, strings.pick("الباقات والاشتراك", "Plans & Billing"), Icons.Default.WorkspacePremium, "nav_plans", "core", 3),
                    NavItemSpec(SupportRoute, strings.pick("الدعم والملاحظات", "Support & Feedback"), Icons.Default.SupportAgent, "nav_support", "core", 3),
                    NavItemSpec(LearningGuideRoute, strings.pick("تعلّم استخدام ميزان", "Learning Guide"), Icons.AutoMirrored.Filled.MenuBook, "nav_learning_guide", "core", 3),
                    NavItemSpec(SettingsRoute, strings.navSettings, Icons.Default.Settings, "nav_settings", "core", 3)
                )

                val adaptiveSecondaryDestinations = allMoreDestinations.filter { item ->
                    item.moduleKey == "core" || item.moduleKey == "reports" || item.moduleKey == "security" || enabledModules.contains(item.moduleKey)
                }
                val allDestinations = (primaryDestinations + allMoreDestinations).distinctBy { it.route }
                val isSecondarySelected = adaptiveSecondaryDestinations.any { currentDestination?.hasRoute(it.route::class) == true }

                val currentTitle = allDestinations.firstOrNull {
                    currentDestination?.hasRoute(it.route::class) == true
                }?.label ?: strings.appTitle

                BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
                    val useRail = maxWidth >= 840.dp
                    val semantic = LocalMizanSemanticColors.current
                    val isDemoActive = state.activeCompany?.isDemo == true || state.launchMode == AppLaunchMode.DEMO

                    Scaffold(
                        contentWindowInsets = WindowInsets.safeDrawing,
                        topBar = {
                            Column {
                                TopAppBar(
                                    title = {
                                        Column {
                                            Text(
                                                text = currentTitle,
                                                style = MaterialTheme.typography.titleLarge,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                            state.activeCompany?.let { co ->
                                                val roleLabel = state.activeUser?.let {
                                                    val r = MizanRole.fromDb(it.role)
                                                    if (state.isArabic) r.labelAr else r.labelEn
                                                } ?: ""
                                                Text(
                                                    text = "${if (state.isArabic) co.legalNameAr else co.legalNameEn} • $roleLabel",
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis
                                                )
                                            }
                                        }
                                    },
                                    actions = {
                                        val (syncIcon, syncTint, syncDesc) = when (syncBadge.status) {
                                            SyncBadgeStatus.DEMO_ISOLATED -> Triple(
                                                Icons.Filled.Science,
                                                semantic.warning,
                                                strings.pick("وضع تجريبي معزول", "Demo Isolated")
                                            )
                                            SyncBadgeStatus.LOCAL_ONLY -> Triple(
                                                Icons.Filled.CloudOff,
                                                MaterialTheme.colorScheme.onSurfaceVariant,
                                                strings.pick("حفظ محلي فقط", "Local Only")
                                            )
                                            SyncBadgeStatus.SYNCING -> Triple(
                                                Icons.Filled.CloudSync,
                                                MaterialTheme.colorScheme.primary,
                                                strings.pick("جارٍ المزامنة", "Syncing")
                                            )
                                            SyncBadgeStatus.ERROR -> Triple(
                                                Icons.Filled.ErrorOutline,
                                                semantic.negative,
                                                strings.pick("خطأ في المزامنة", "Sync Error")
                                            )
                                            SyncBadgeStatus.PENDING -> Triple(
                                                Icons.Filled.CloudUpload,
                                                semantic.warning,
                                                strings.pick("بانتظار المزامنة", "Pending Sync")
                                            )
                                            SyncBadgeStatus.SYNCED -> Triple(
                                                Icons.Filled.CloudDone,
                                                semantic.positive,
                                                strings.pick("متزامن سحابياً", "Synced")
                                            )
                                        }
                                        IconButton(
                                            onClick = { showSyncStatusDialog = true },
                                            modifier = Modifier.testTag("topbar_sync_status_badge")
                                        ) {
                                            val badgeNum = syncBadge.failedCount + syncBadge.pendingCount
                                            BadgedBox(
                                                badge = {
                                                    if (badgeNum > 0 && syncBadge.status != SyncBadgeStatus.DEMO_ISOLATED && syncBadge.status != SyncBadgeStatus.LOCAL_ONLY) {
                                                        Badge { Text("$badgeNum") }
                                                    }
                                                }
                                            ) {
                                                Icon(
                                                    imageVector = syncIcon,
                                                    contentDescription = syncDesc,
                                                    tint = syncTint
                                                )
                                            }
                                        }
                                        IconButton(
                                            onClick = { showCalculatorDialog = true },
                                            modifier = Modifier.testTag("topbar_financial_calculator")
                                        ) {
                                            Icon(
                                                imageVector = Icons.Default.Calculate,
                                                contentDescription = strings.pick("الآلة الحاسبة المالية", "Financial Calculator"),
                                                tint = MaterialTheme.colorScheme.primary
                                            )
                                        }
                                        IconButton(
                                            onClick = { navigateTopLevel(LearningGuideRoute) },
                                            modifier = Modifier.testTag("topbar_learning_guide")
                                        ) {
                                            Icon(
                                                imageVector = Icons.AutoMirrored.Filled.HelpOutline,
                                                contentDescription = strings.pick("تعلّم استخدام ميزان", "Learning Guide"),
                                                tint = MaterialTheme.colorScheme.primary
                                            )
                                        }
                                        IconButton(
                                            onClick = { viewModel.setMerchantSimpleMode(!state.isMerchantSimpleMode) },
                                            modifier = Modifier.testTag("topbar_toggle_merchant_mode")
                                        ) {
                                            Icon(
                                                imageVector = if (state.isMerchantSimpleMode) Icons.Default.Storefront else Icons.Default.AccountBalance,
                                                contentDescription = strings.pick("تبديل وضع التاجر / المحاسب", "Toggle Merchant/Accountant Mode"),
                                                tint = MaterialTheme.colorScheme.secondary
                                            )
                                        }
                                        if (state.launchMode == AppLaunchMode.LOCAL && localAccount != null) {
                                            IconButton(
                                                onClick = localLockViewModel::lockNow,
                                                modifier = Modifier.testTag("topbar_quick_lock")
                                            ) {
                                                Icon(
                                                    imageVector = Icons.Default.Lock,
                                                    contentDescription = strings.pick("قفل التطبيق السريع", "Quick Lock")
                                                )
                                            }
                                        }
                                    },
                                    colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surface)
                                )

                                // Distinct Isolated Demo Mode Banner
                                if (isDemoActive) {
                                    Surface(
                                        color = semantic.warningContainer,
                                        modifier = Modifier.fillMaxWidth().testTag("demo_mode_top_banner")
                                    ) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Text(
                                                text = strings.pick("وضع تجريبي معزول", "Isolated Demo Mode"),
                                                style = MaterialTheme.typography.labelLarge,
                                                fontWeight = FontWeight.Bold,
                                                color = semantic.warning,
                                                modifier = Modifier.weight(1f)
                                            )
                                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                                TextButton(
                                                    onClick = {
                                                        onboardingViewModel.resetDemoSandbox {}
                                                    }
                                                ) {
                                                    Text(strings.pick("تصفير", "Reset"))
                                                }
                                                OutlinedButton(
                                                    onClick = {
                                                        wizardTargetLaunchMode = if (cloudState.isSignedIn) AppLaunchMode.CLOUD else AppLaunchMode.LOCAL
                                                        wizardRequirePin = !cloudState.isSignedIn && localAccount == null
                                                        onboardingViewModel.resetWizard(prefillOwnerName = cloudState.userDisplayName.orEmpty())
                                                        showBlankCompanyWizard = true
                                                    },
                                                    modifier = Modifier.testTag("demo_banner_create_real_btn")
                                                ) {
                                                    Text(strings.pick("إنشاء منشأتي", "Create Real"), maxLines = 1)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        },
                        bottomBar = {
                            if (!useRail) {
                                NavigationBar(windowInsets = WindowInsets.navigationBars) {
                                    primaryDestinations.forEach { item ->
                                        val selected = currentDestination?.hasRoute(item.route::class) == true
                                        NavigationBarItem(
                                            selected = selected,
                                            onClick = { navigateTopLevel(item.route) },
                                            icon = { Icon(item.icon, contentDescription = item.label) },
                                            label = { Text(item.label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                            modifier = Modifier.testTag(item.tag)
                                        )
                                    }
                                    NavigationBarItem(
                                        selected = isSecondarySelected,
                                        onClick = {
                                            moreSearchQuery = ""
                                            showMoreSheet = true
                                        },
                                        icon = {
                                            BadgedBox(
                                                badge = {
                                                    val totalMoreBadges = state.pendingApprovalsCount + rentalState.overdueInstallmentsCount
                                                    if (totalMoreBadges > 0) {
                                                        Badge(modifier = Modifier.offset(x = 6.dp, y = (-4).dp)) {
                                                            Text("$totalMoreBadges")
                                                        }
                                                    }
                                                }
                                            ) {
                                                Icon(Icons.Default.MoreHoriz, contentDescription = strings.navMore)
                                            }
                                        },
                                        label = { Text(strings.navMore, maxLines = 1) },
                                        modifier = Modifier.testTag("nav_more")
                                    )
                                }
                            }
                        },
                        snackbarHost = {
                            SnackbarHost(snackbarHostState) { data ->
                                Snackbar(
                                    snackbarData = data,
                                    containerColor = if (lastFeedbackError) semantic.negative else MaterialTheme.colorScheme.inverseSurface,
                                    contentColor = if (lastFeedbackError) MaterialTheme.colorScheme.onError else MaterialTheme.colorScheme.inverseOnSurface
                                )
                            }
                        }
                    ) { innerPadding ->
                        Row(modifier = Modifier.fillMaxSize().padding(innerPadding)) {
                            if (useRail) {
                                NavigationRail(modifier = Modifier.fillMaxHeight().verticalScroll(rememberScrollState())) {
                                    allDestinations.forEach { item ->
                                        val selected = currentDestination?.hasRoute(item.route::class) == true
                                        NavigationRailItem(
                                            selected = selected,
                                            onClick = { navigateTopLevel(item.route) },
                                            icon = {
                                                BadgedBox(
                                                    badge = {
                                                        if (item.badgeCount > 0) Badge { Text("${item.badgeCount}") }
                                                    }
                                                ) {
                                                    Icon(item.icon, contentDescription = item.label)
                                                }
                                            },
                                            label = { Text(item.label, maxLines = 1) },
                                            modifier = Modifier.testTag(item.tag)
                                        )
                                    }
                                }
                            }

                            Box(
                                modifier = Modifier.weight(1f).fillMaxHeight(),
                                contentAlignment = Alignment.TopCenter
                            ) {
                                NavHost(
                                    navController = navController,
                                    startDestination = DashboardRoute,
                                    modifier = Modifier.fillMaxSize().widthIn(max = 960.dp)
                                ) {
                                    composable<DashboardRoute> {
                                        DashboardScreen(
                                            state = state,
                                            strings = strings,
                                            onNavigatePos = { navigateTopLevel(PosRoute) },
                                            onNavigateApprovals = { navigateTopLevel(ApprovalsRoute) },
                                            onNavigateLedger = { navigateTopLevel(LedgerRoute) },
                                            onNavigateCommercial = { navigateTopLevel(CommercialRoute) },
                                            onNavigateTreasury = { navigateTopLevel(TreasuryRoute) },
                                            onNavigateReports = { navigateTopLevel(ReportsRoute) },
                                            onNavigateInventory = { navigateTopLevel(InventoryRoute) },
                                            onNavigateLearningGuide = { navigateTopLevel(LearningGuideRoute) },
                                            onNavigateSecurityCloud = { navigateTopLevel(SecurityBackupRoute) },
                                            onOpenAiScanner = {
                                                monetizationViewModel.guardAction(QuotaActionType.AI_INVOICE_SCAN) {
                                                    showAiScannerSheet = true
                                                }
                                            },
                                            onOpenAiAdvisor = {
                                                if (RbacEngine.canUseAiFinancialAdvisor(state.activeUser)) {
                                                    showAiAdvisorSheet = true
                                                }
                                            },
                                            onDismissGuideBanner = viewModel::dismissGuideBanner,
                                            onDismissLocalProtectionReminder = viewModel::dismissLocalProtectionReminder,
                                            rentalOverdueCount = rentalState.overdueInstallmentsCount,
                                            rentalExpiringCount = rentalState.expiringSoonContractsCount,
                                            isPaidPlan = monetizationState.snapshot.isPaidPlan,
                                            onNavigateRentals = { navigateTopLevel(RentalsRoute) },
                                            onNavigatePlans = { navigateTopLevel(PlansRoute) },
                                            onNavigateCurrencyExchange = { preselectedId ->
                                                preselectedExchangeTreasuryId = preselectedId
                                                navigateTopLevel(CurrencyExchangeRoute)
                                            },
                                            onNavigateDailyReview = { navigateTopLevel(DailyReviewRoute) }
                                        )
                                    }
                                    composable<PosRoute> {
                                        PosScreen(
                                            state = state,
                                            strings = strings,
                                            onOpenCashSession = viewModel::openCashSession,
                                            onCheckoutPosSale = { cmd, onDone ->
                                                monetizationViewModel.guardAction(QuotaActionType.OPERATION) {
                                                    viewModel.checkoutPosSale(cmd, onDone)
                                                }
                                            },
                                            onCloseCashSession = viewModel::closeCashSession,
                                            posCheckoutViewModel = posCheckoutViewModel,
                                            thermalPrinterViewModel = thermalPrinterViewModel
                                        )
                                    }
                                    composable<LedgerRoute> {
                                        LedgerScreen(
                                            state = state,
                                            strings = strings,
                                            onPostJournalEntry = { cmd, onDone ->
                                                monetizationViewModel.guardAction(QuotaActionType.OPERATION) {
                                                    viewModel.postJournalEntry(cmd, onDone)
                                                }
                                            },
                                            onReverseJournalEntry = viewModel::reverseJournalEntry,
                                            onSaveJournalDraft = viewModel::saveJournalDraft,
                                            onDeleteJournalDraft = viewModel::deleteJournalDraft,
                                            onPostJournalDraft = viewModel::postJournalDraft,
                                            onClosePeriodWithChecklist = viewModel::closePeriodWithChecklist,
                                            onRequestPeriodReopen = viewModel::requestPeriodReopen,
                                            onRunAnnualClose = viewModel::runAnnualClose,
                                            onRunFxRevaluation = viewModel::runFxRevaluation,
                                            governanceViewModel = inventoryGovernanceViewModel
                                        )
                                    }
                                    composable<CommercialRoute> {
                                        CommercialScreen(
                                            state = state,
                                            strings = strings,
                                            onPostInvoice = { cmd, onDone ->
                                                monetizationViewModel.guardAction(QuotaActionType.OPERATION) {
                                                    viewModel.postInvoice(cmd, onDone)
                                                }
                                            },
                                            onCreateParty = { t, c, nA, nE, ph, tx, cur, cr, acc, onDone ->
                                                monetizationViewModel.guardAction(QuotaActionType.ADD_PARTY, consumeOnAllow = false) {
                                                    viewModel.createParty(t, c, nA, nE, ph, tx, cur, cr, acc, onDone)
                                                }
                                            },
                                            onCreateTradeOrder = viewModel::createTradeOrder,
                                            onConvertQuotationToOrder = viewModel::convertQuotationToSalesOrder,
                                            onConvertOrderToInvoice = viewModel::convertTradeOrderToInvoice,
                                            onSubmitCreditDebitNote = viewModel::submitCreditDebitNote,
                                            onOpenAiScanner = {
                                                monetizationViewModel.guardAction(QuotaActionType.AI_INVOICE_SCAN) {
                                                    showAiScannerSheet = true
                                                }
                                            },
                                            onCreateRecurringTemplate = { pId, title, type, cur, freq, nextD, sub, tax, day, notes, onDone ->
                                                monetizationViewModel.guardAction(QuotaActionType.PRO_RECURRING_INVOICE, consumeOnAllow = false) {
                                                    viewModel.createRecurringTemplate(pId, title, type, cur, freq, nextD, sub, tax, day, notes, onDone)
                                                }
                                            },
                                            onRunRecurringNow = viewModel::runRecurringTemplateNow,
                                            onToggleRecurring = viewModel::toggleRecurringTemplate,
                                            onCreateInstallmentPlan = { invId, pId, cur, tot, cnt, start, onDone ->
                                                monetizationViewModel.guardAction(QuotaActionType.PRO_INSTALLMENT_PLAN, consumeOnAllow = false) {
                                                    viewModel.createInstallmentPlan(invId, pId, cur, tot, cnt, start, onDone)
                                                }
                                            },
                                            onCollectInstallment = viewModel::collectInstallment,
                                            invoiceEditorViewModel = invoiceEditorViewModel,
                                            governanceViewModel = inventoryGovernanceViewModel,
                                            thermalPrinterViewModel = thermalPrinterViewModel,
                                            documentAttachmentsViewModel = documentAttachmentsViewModel,
                                            dataImportViewModel = dataImportViewModel
                                        )
                                    }
                                    composable<InventoryRoute> {
                                        InventoryScreen(
                                            state = state,
                                            strings = strings,
                                            onCreateItem = { sku, bc, nA, nE, cat, vm, uom, cost, price, reord, invAcc, cogsAcc, revAcc, onDone ->
                                                monetizationViewModel.guardAction(QuotaActionType.ADD_ITEM, consumeOnAllow = false) {
                                                    viewModel.createInventoryItem(sku, bc, nA, nE, cat, vm, uom, cost, price, reord, invAcc, cogsAcc, revAcc, onDone)
                                                }
                                            },
                                            onAdjustStock = viewModel::adjustStock,
                                            onTransferStock = viewModel::transferStock,
                                            onSaveUom = viewModel::saveUnitOfMeasure,
                                            governanceViewModel = inventoryGovernanceViewModel,
                                            dataImportViewModel = dataImportViewModel,
                                            p2pCloudViewModel = p2pInventoryCloudViewModel,
                                            userUid = cloudState.userUid.orEmpty()
                                        )
                                    }
                                    composable<RentalsRoute> {
                                        RentalsScreen(
                                            company = state.activeCompany,
                                            currencies = state.core.currencies,
                                            parties = state.commercial.parties,
                                            accounts = state.core.accounts,
                                            fiscalPeriods = state.core.fiscalPeriods,
                                            activeBranchId = state.activeBranchId,
                                            actorUserId = state.activeActorId,
                                            isArabic = state.isArabic,
                                            isPaidPlan = monetizationState.snapshot.isPaidPlan,
                                            uiState = rentalState,
                                            onCreateAssetAttempt = { cmd ->
                                                monetizationViewModel.guardAction(QuotaActionType.ADD_RENTAL_ASSET, consumeOnAllow = false) {
                                                    rentalLeaseViewModel.createAsset(cmd)
                                                }
                                            },
                                            onCreateContractAttempt = { cmd ->
                                                val actionType = if (cmd.contractType == "lease_to_own") {
                                                    QuotaActionType.PRO_LEASE_TO_OWN
                                                } else {
                                                    QuotaActionType.ADD_OPERATING_RENTAL_CONTRACT
                                                }
                                                monetizationViewModel.guardAction(actionType, consumeOnAllow = false) {
                                                    rentalLeaseViewModel.createContract(cmd)
                                                }
                                            },
                                            onCollectInstallmentAttempt = { instId, periodId, treasuryId, extraFeeMinor ->
                                                monetizationViewModel.guardAction(QuotaActionType.OPERATION) {
                                                    rentalLeaseViewModel.collectInstallment(
                                                        installmentId = instId,
                                                        fiscalPeriodId = periodId,
                                                        treasuryLedgerAccountId = treasuryId,
                                                        extraFeeMinor = extraFeeMinor,
                                                        actorUserId = state.activeActorId
                                                    )
                                                }
                                            },
                                            onSettleContract = { contractId, periodId, treasuryId, refundMinor, forfeitMinor, earlyTerm, toMaint ->
                                                rentalLeaseViewModel.settleDepositAndCloseContract(
                                                    contractId = contractId,
                                                    fiscalPeriodId = periodId,
                                                    treasuryLedgerAccountId = treasuryId,
                                                    refundMinor = refundMinor,
                                                    forfeitMinor = forfeitMinor,
                                                    earlyTermination = earlyTerm,
                                                    sendToMaintenance = toMaint,
                                                    actorUserId = state.activeActorId
                                                )
                                            },
                                            onRecordMaintenanceAttempt = { assetId, periodId, treasuryId, category, desc, costMinor, currency ->
                                                monetizationViewModel.guardAction(QuotaActionType.OPERATION) {
                                                    rentalLeaseViewModel.recordMaintenanceExpense(
                                                        companyId = state.activeCompanyId,
                                                        branchId = state.activeBranchId,
                                                        assetId = assetId,
                                                        fiscalPeriodId = periodId,
                                                        treasuryLedgerAccountId = treasuryId,
                                                        category = category,
                                                        description = desc,
                                                        costMinor = costMinor,
                                                        currencyCode = currency,
                                                        actorUserId = state.activeActorId
                                                    )
                                                }
                                            },
                                            onExportPdfAttempt = { onAllowed ->
                                                monetizationViewModel.guardAction(QuotaActionType.PDF_EXPORT) {
                                                    onAllowed()
                                                }
                                            },
                                            onOpenPlansScreen = { navigateTopLevel(PlansRoute) },
                                            onClearMessages = rentalLeaseViewModel::clearMessages
                                        )
                                    }
                                    composable<BranchesRoute> {
                                        val baseCur = state.baseCurrency
                                        BranchesScreen(
                                            isArabic = state.isArabic,
                                            branches = state.growth.branches,
                                            branchProfitability = state.growth.branchProfitability,
                                            activeBranchId = state.activeBranchId,
                                            baseCurrencyCode = baseCur?.code.orEmpty(),
                                            baseScale = baseCur?.minorUnitScale ?: 2,
                                            onSelectActiveBranch = viewModel::selectActiveBranch,
                                            onCreateBranch = { code, nameAr, city, phone, manager ->
                                                monetizationViewModel.guardAction(QuotaActionType.PRO_MULTI_BRANCH, consumeOnAllow = false) {
                                                    viewModel.createBranch(code, nameAr, city, phone, manager)
                                                }
                                            }
                                        )
                                    }
                                    composable<LearningGuideRoute> {
                                        LearningGuideScreen(
                                            state = guideState,
                                            isArabic = state.isArabic,
                                            onSearchChange = learningGuideViewModel::updateSearch,
                                            onSelectCategory = learningGuideViewModel::selectCategory,
                                            onToggleLesson = learningGuideViewModel::toggleLessonExpanded,
                                            onToggleAccountantDetails = learningGuideViewModel::toggleAccountantDetails,
                                            onNavigateToTarget = { target ->
                                                when (target) {
                                                    "pos" -> navigateTopLevel(PosRoute)
                                                    "commercial" -> navigateTopLevel(CommercialRoute)
                                                    "inventory" -> navigateTopLevel(InventoryRoute)
                                                    "rentals" -> navigateTopLevel(RentalsRoute)
                                                    "treasury" -> navigateTopLevel(TreasuryRoute)
                                                    "ledger" -> navigateTopLevel(LedgerRoute)
                                                    "reports" -> navigateTopLevel(ReportsRoute)
                                                    "branches" -> navigateTopLevel(BranchesRoute)
                                                    "security" -> navigateTopLevel(SecurityBackupRoute)
                                                    "plans" -> navigateTopLevel(PlansRoute)
                                                    "support" -> navigateTopLevel(SupportRoute)
                                                    else -> navigateTopLevel(DashboardRoute)
                                                }
                                            }
                                        )
                                    }
                                    composable<ReportsRoute> {
                                        ReportsScreen(
                                            state = state,
                                            strings = strings,
                                            reportsViewModel = reportsViewModel,
                                            onOpenAiAdvisor = {
                                                if (RbacEngine.canUseAiFinancialAdvisor(state.activeUser)) {
                                                    showAiAdvisorSheet = true
                                                }
                                            },
                                            batch3CloudViewModel = vms.batch3Cloud,
                                            userUid = cloudState.userUid.orEmpty()
                                        )
                                    }
                                    composable<TreasuryRoute> {
                                        TreasuryAssetsScreen(
                                            state = state,
                                            strings = strings,
                                            onPostVoucher = viewModel::postVoucher,
                                            onReconcileBank = viewModel::reconcileBank,
                                            onRegisterAsset = viewModel::registerFixedAsset,
                                            onRunDepreciation = viewModel::runMonthlyDepreciation,
                                            onDisposeAsset = viewModel::disposeFixedAsset,
                                            voucherEditorViewModel = voucherEditorViewModel,
                                            thermalPrinterViewModel = thermalPrinterViewModel,
                                            documentAttachmentsViewModel = documentAttachmentsViewModel,
                                            batch3CloudViewModel = vms.batch3Cloud,
                                            userUid = cloudState.userUid.orEmpty()
                                        )
                                    }
                                    composable<CurrencyExchangeRoute> {
                                        QuickCurrencyExchangeScreen(
                                            state = state,
                                            strings = strings,
                                            exchangeViewModel = quickExchangeViewModel,
                                            preselectedSourceTreasuryId = preselectedExchangeTreasuryId
                                        )
                                    }
                                    composable<DailyReviewRoute> {
                                        DailyMovementsReviewScreen(
                                            state = state,
                                            strings = strings,
                                            reviewViewModel = dailyReviewViewModel,
                                            onOpenInvoices = { navigateTopLevel(CommercialRoute) },
                                            onOpenVouchers = { navigateTopLevel(TreasuryRoute) },
                                            onOpenLedger = { navigateTopLevel(LedgerRoute) },
                                            onOpenInventory = { navigateTopLevel(InventoryRoute) }
                                        )
                                    }
                                    composable<HrExpensesRoute> {
                                        HrExpensesScreen(
                                            state = state,
                                            strings = strings,
                                            onCreateEmployee = viewModel::createEmployee,
                                            onGeneratePayrollRun = viewModel::generatePayrollRun,
                                            onDisbursePayrollRun = viewModel::disbursePayrollRun,
                                            onSubmitExpenseClaim = viewModel::submitExpenseClaim,
                                            onReimburseExpenseClaim = viewModel::reimburseExpenseClaim,
                                            batch3CloudViewModel = vms.batch3Cloud,
                                            userUid = cloudState.userUid.orEmpty()
                                        )
                                    }
                                    composable<ApprovalsRoute> {
                                        ApprovalsScreen(
                                            state = state,
                                            strings = strings,
                                            onDecideApproval = viewModel::decideApprovalRequest
                                        )
                                    }
                                    composable<SecurityBackupRoute> {
                                        SecurityBackupScreen(
                                            state = state,
                                            strings = strings,
                                            cloudState = cloudState,
                                            teamState = teamState,
                                            backupState = backupState,
                                            lastBackupAtIso = localAccount?.lastBackupAt.orEmpty(),
                                            lastBackupTarget = localAccount?.lastBackupTarget.orEmpty(),
                                            localInvites = localInvites,
                                            cloudMembers = cloudMembers,
                                            onSyncActiveCompanyToCloud = {
                                                cloudSyncViewModel.syncActiveCompanyToCloud(state.activeCompanyId)
                                            },
                                            onGenerateEmployeeInvite = { name, role, branchId ->
                                                monetizationViewModel.guardAction(QuotaActionType.PRO_MULTI_PHONE_TEAM, consumeOnAllow = false) {
                                                    teamInvitesViewModel.generateInvite(state.activeCompanyId, name, role, branchId)
                                                }
                                            },
                                            onRevokeInvite = teamInvitesViewModel::revokeInvite,
                                            onUpdateCloudMember = { wsId, uid, role, active ->
                                                teamInvitesViewModel.updateMemberRoleAndActive(wsId, uid, role, active)
                                            },
                                            onSwitchUserWithPin = viewModel::switchUserWithPin,
                                            onCreateLocalUser = viewModel::createLocalUser,
                                            onToggleUserActive = viewModel::toggleUserActive,
                                            onSetMakerChecker = viewModel::setMakerCheckerEnabled,
                                            onUpdatePostingMap = viewModel::updatePostingMap,
                                            onExportBackup = viewModel::exportEncryptedBackup,
                                            onVerifyBackupDrill = viewModel::verifyBackupDrill,
                                             onExportPortableBackupToSaf = { ctx, uri, pass, target ->
                                                accountBackupViewModel.exportBackupToSafUri(
                                                    context = ctx,
                                                    targetUri = uri,
                                                    passphrase = pass,
                                                    targetLabel = target,
                                                    actorUserId = state.activeActorId
                                                )
                                            },
                                            onExportPortableBackupToDriveShare = { ctx, pass ->
                                                accountBackupViewModel.exportBackupForDriveShare(
                                                    context = ctx,
                                                    passphrase = pass,
                                                    actorUserId = state.activeActorId
                                                )
                                            },
                                            onRestorePortableBackupFromSaf = { ctx, uri, pass ->
                                                accountBackupViewModel.restoreAndLoginFromUri(
                                                    context = ctx,
                                                    sourceUri = uri,
                                                    usernameOrPhone = null,
                                                    passphrase = pass
                                                ) {
                                                    (ctx.applicationContext as? MizanApplication)?.refreshDatabaseReference()
                                                    localLockViewModel.unlockDirectlyAfterSetup()
                                                    monetizationViewModel.refreshQuotaAndLicense()
                                                }
                                            },
                                            onClearBackupStatus = accountBackupViewModel::clearMessages
                                        )
                                    }
                                    composable<PlansRoute> {
                                        PlansAndSubscriptionScreen(
                                            uiState = monetizationState,
                                            isArabic = state.isArabic,
                                            onActivateCode = { code ->
                                                monetizationViewModel.activateOfflineCode(code, isArabic = state.isArabic)
                                            },
                                            onClearMessages = monetizationViewModel::clearMessages
                                        )
                                    }
                                    composable<SupportRoute> {
                                        SupportFeedbackScreen(
                                            uiState = supportState,
                                            supportViewModel = supportFeedbackViewModel,
                                            deviceAccountId = monetizationState.deviceAccountId,
                                            uiMode = if (state.isMerchantSimpleMode) "merchant_simple" else "accountant_pro",
                                            accountMode = state.launchMode.value,
                                            planTier = monetizationState.snapshot.planTier,
                                            isArabic = state.isArabic
                                        )
                                    }
                                    composable<SettingsRoute> {
                                        SettingsScreen(
                                            state = state,
                                            strings = strings,
                                            onSwitchCompany = viewModel::switchCompany,
                                            onOpenNewBlankCompanyWizard = {
                                                wizardTargetLaunchMode = if (cloudState.isSignedIn) AppLaunchMode.CLOUD else AppLaunchMode.LOCAL
                                                wizardRequirePin = !cloudState.isSignedIn && localAccount == null
                                                onboardingViewModel.resetWizard(
                                                    prefillOwnerName = localAccount?.fullName ?: cloudState.userDisplayName.orEmpty()
                                                )
                                                showBlankCompanyWizard = true
                                            },
                                            onUpdateBusinessProfile = viewModel::updateCompanyBusinessProfile,
                                            onArchiveDemoCompanyWithPin = viewModel::archiveDemoCompanyWithPin,
                                            onToggleLanguage = viewModel::toggleLanguage,
                                            onToggleDarkTheme = viewModel::toggleDarkTheme,
                                            onCreateAccount = viewModel::createAccount,
                                            onToggleAccountActive = viewModel::toggleAccountActive,
                                            onCreateCurrency = viewModel::createCurrency,
                                            onUpdateDisplayScale = viewModel::updateCurrencyDisplayScale,
                                            onAddExchangeRate = viewModel::addExchangeRate,
                                            onUpdatePeriodStatus = viewModel::updateFiscalPeriodStatus,
                                            onOpenPlansScreen = { navigateTopLevel(PlansRoute) },
                                            onOpenSupportScreen = { navigateTopLevel(SupportRoute) },
                                            thermalPrinterViewModel = thermalPrinterViewModel,
                                            dataImportViewModel = dataImportViewModel
                                        )
                                    }
                                }
                            }
                        }
                    }

                    // 4-Group Searchable "More" Modules Sheet
                    if (showMoreSheet) {
                        val groupTitles = listOf(
                            strings.pick("العمليات اليومية والفروع", "Daily Operations & Branches"),
                            strings.pick("المالية والمحاسبة", "Finance & Accounting"),
                            strings.pick("الفريق والموارد والرقابة", "Team, HR & Governance"),
                            strings.pick("التعلّم والإعدادات", "Learning & Settings")
                        )
                        val q = moreSearchQuery.trim().lowercase()
                        val filteredItems = adaptiveSecondaryDestinations.filter {
                            q.isEmpty() || it.label.lowercase().contains(q)
                        }

                        ModalBottomSheet(onDismissRequest = { showMoreSheet = false }) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .verticalScroll(rememberScrollState())
                                    .padding(horizontal = 14.dp, vertical = 6.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                Text(
                                    text = strings.pick("وحدات ميزان المتكاملة", "Mizan Modules"),
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 8.dp)
                                )
                                OutlinedTextField(
                                    value = moreSearchQuery,
                                    onValueChange = { moreSearchQuery = it },
                                    placeholder = { Text(strings.pick("ابحث عن أي وحدة أو شاشة...", "Search modules...")) },
                                    leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                                    singleLine = true,
                                    shape = RoundedCornerShape(14.dp),
                                    modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp)
                                )

                                // AI Invoice Scanner quick shortcut inside More sheet
                                if (q.isEmpty() || "ذكاء".contains(q) || "ai".contains(q) || "مسح".contains(q)) {
                                    Surface(
                                        onClick = {
                                            showMoreSheet = false
                                            monetizationViewModel.guardAction(QuotaActionType.AI_INVOICE_SCAN) {
                                                showAiScannerSheet = true
                                            }
                                        },
                                        shape = RoundedCornerShape(14.dp),
                                        color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.6f),
                                        modifier = Modifier.fillMaxWidth().testTag("sheet_ai_invoice_scanner")
                                    ) {
                                        ListItem(
                                            headlineContent = { Text(strings.pick("مسح فاتورة بالذكاء الاصطناعي", "AI Invoice Scanner")) },
                                            leadingContent = { Icon(Icons.Default.AutoAwesome, contentDescription = null, tint = MaterialTheme.colorScheme.primary) }
                                        )
                                    }
                                }

                                (0..3).forEach { grpIdx ->
                                    val groupItems = filteredItems.filter { it.groupIndex == grpIdx }
                                    if (groupItems.isNotEmpty()) {
                                        HorizontalDivider(modifier = Modifier.padding(vertical = 4.dp))
                                        Text(
                                            text = groupTitles[grpIdx],
                                            style = MaterialTheme.typography.labelLarge,
                                            color = MaterialTheme.colorScheme.primary,
                                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 2.dp)
                                        )
                                        groupItems.forEach { item ->
                                            Surface(
                                                onClick = {
                                                    showMoreSheet = false
                                                    navigateTopLevel(item.route)
                                                },
                                                shape = RoundedCornerShape(14.dp),
                                                color = MaterialTheme.colorScheme.surface,
                                                modifier = Modifier.fillMaxWidth().testTag("sheet_${item.tag}")
                                            ) {
                                                ListItem(
                                                    headlineContent = { Text(item.label) },
                                                    leadingContent = {
                                                        Icon(item.icon, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                                                    },
                                                    trailingContent = if (item.badgeCount > 0) {
                                                        { MizanStatusBadge("${item.badgeCount}", semantic.warningContainer, semantic.warning) }
                                                    } else null
                                                )
                                            }
                                        }
                                    }
                                }
                                Spacer(modifier = Modifier.height(24.dp))
                            }
                        }
                    }

                    // Global AI Invoice Scanner Sheet
                    if (showAiScannerSheet) {
                        AiInvoiceScannerSheet(
                            state = state,
                            strings = strings,
                            scannerViewModel = aiScannerViewModel,
                            onDismiss = { showAiScannerSheet = false },
                            onPostInvoice = { cmd, onDone ->
                                monetizationViewModel.guardAction(QuotaActionType.OPERATION) {
                                    viewModel.postInvoice(cmd, onDone)
                                }
                            }
                        )
                    }

                    // Global AI Financial Advisor Sheet (RBAC + monthly quota guarded)
                    if (showAiAdvisorSheet && RbacEngine.canUseAiFinancialAdvisor(state.activeUser)) {
                        AiFinancialAdvisorSheet(
                            state = state,
                            strings = strings,
                            advisorViewModel = aiAdvisorViewModel,
                            rentalOverdueCount = rentalState.overdueInstallmentsCount,
                            rentalExpiringCount = rentalState.expiringSoonContractsCount,
                            isPaidPlan = monetizationState.snapshot.isPaidPlan,
                            aiAdvisorUsed = monetizationState.snapshot.aiAdvisorUsed,
                            aiAdvisorLimit = monetizationState.snapshot.aiAdvisorLimit,
                            onAskWithQuota = { _, onAllowed ->
                                monetizationViewModel.guardAction(QuotaActionType.AI_FINANCIAL_ADVISOR) {
                                    onAllowed()
                                }
                            },
                            onDismiss = { showAiAdvisorSheet = false }
                        )
                    }

                    // Live Sync Outbox Status Dialog
                    if (showSyncStatusDialog) {
                        SyncStatusSheetDialog(
                            isArabic = state.isArabic,
                            badgeSummary = syncBadge,
                            outboxItems = syncOutboxItems,
                            onSyncNow = syncOutboxViewModel::syncNow,
                            onClearSynced = syncOutboxViewModel::clearSyncedHistory,
                            onOpenCloudSettings = { navigateTopLevel(SecurityBackupRoute) },
                            onDismiss = { showSyncStatusDialog = false }
                        )
                    }

                    // Global Exact Financial Calculator Dialog (OD-2026-12-13-04)
                    if (showCalculatorDialog) {
                        FinancialCalculatorDialog(
                            strings = strings,
                            targetScale = state.baseCurrency?.minorUnitScale ?: 2,
                            onDismiss = { showCalculatorDialog = false }
                        )
                    }

                    // Global Respectful Freemium Quota Gate Modal (Never blocks reading/backups)
                    monetizationState.activeGatePrompt?.let { blocked ->
                        QuotaExceededModalDialog(
                            blocked = blocked,
                            isLoadingAd = monetizationState.isLoadingAd,
                            errorMessage = monetizationState.errorMessage,
                            isArabic = state.isArabic,
                            onWatchRewardedAd = { act, bonusType ->
                                monetizationViewModel.watchRewardedAdToUnlock(act, bonusType)
                            },
                            onUpgradeClick = {
                                monetizationViewModel.dismissQuotaGate()
                                navigateTopLevel(PlansRoute)
                            },
                            onDismiss = monetizationViewModel::dismissQuotaGate
                        )
                    }
                }
            }
        }
    }
    }
}
