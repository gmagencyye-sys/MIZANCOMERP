package com.example.ui.viewmodel

import android.content.Context
import android.content.Intent
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.local.MizanDatabase
import com.example.data.local.entity.ApprovalRequestEntity
import com.example.data.local.entity.AuditLogEntity
import com.example.data.local.entity.BackupRecordEntity
import com.example.data.local.entity.BankReconciliationEntity
import com.example.data.local.entity.CashSessionEntity
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.CreditDebitNoteEntity
import com.example.data.local.entity.CurrencyEntity
import com.example.data.local.entity.DepreciationRunEntity
import com.example.data.local.entity.EmployeeEntity
import com.example.data.local.entity.ExchangeRateEntity
import com.example.data.local.entity.ExpenseClaimEntity
import com.example.data.local.entity.FiscalPeriodEntity
import com.example.data.local.entity.FixedAssetEntity
import com.example.data.local.entity.FxRevaluationRunEntity
import com.example.data.local.entity.InventoryItemEntity
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.InvoiceLineEntity
import com.example.data.local.entity.JournalDraftEntity
import com.example.data.local.entity.JournalDraftLineEntity
import com.example.data.local.entity.JournalEntryEntity
import com.example.data.local.entity.LedgerAccountEntity
import com.example.data.local.entity.LocalUserEntity
import com.example.data.local.entity.PartyEntity
import com.example.data.local.entity.PayrollLineEntity
import com.example.data.local.entity.PayrollRunEntity
import com.example.data.local.entity.PeriodCloseLogEntity
import com.example.data.local.entity.PostingEntity
import com.example.data.local.entity.PostingMapEntity
import com.example.data.local.entity.StockMovementEntity
import com.example.data.local.entity.TaxRateEntity
import com.example.data.local.entity.TradeOrderEntity
import com.example.data.local.entity.TradeOrderLineEntity
import com.example.data.local.entity.TreasuryAccountEntity
import com.example.data.local.entity.UnitOfMeasureEntity
import com.example.data.local.entity.VoucherEntity
import com.example.data.local.entity.WarehouseEntity
import com.example.data.local.entity.WarehouseStockEntity
import com.example.data.local.dao.BranchProfitabilitySqlRow
import com.example.data.local.entity.BranchEntity
import com.example.data.local.entity.InstallmentItemEntity
import com.example.data.local.entity.InstallmentPlanEntity
import com.example.data.local.entity.RecurringInvoiceTemplateEntity
import com.example.data.prefs.AppLaunchMode
import com.example.data.prefs.AppPreferencesState
import com.example.data.prefs.MizanPreferences
import com.example.data.repository.AdvancedAccountingRepository
import com.example.data.repository.BranchAndRecurringRepository
import com.example.data.repository.BusinessSizeProfile
import com.example.data.repository.CommercialRepository
import com.example.data.repository.CompanyProvisioningRepository
import com.example.data.repository.HrAndGovernanceRepository
import com.example.data.repository.LedgerRepository
import com.example.data.repository.PosAndTradeRepository
import com.example.data.repository.PosCheckoutResult
import com.example.data.seed.MizanDemoSeeder
import com.example.domain.model.AccountType
import com.example.domain.model.BalanceSheetSummary
import com.example.domain.model.CashFlowSummary
import com.example.domain.model.CreateTradeOrderCommand
import com.example.domain.model.CreditDebitNoteType
import com.example.domain.model.CurrencyEquilibriumRow
import com.example.domain.model.DepreciationMethod
import com.example.domain.model.FiscalPeriodStatus
import com.example.domain.model.IncomeStatementSummary
import com.example.domain.model.NormalBalance
import com.example.domain.model.PartyType
import com.example.domain.model.PaymentMethod
import com.example.domain.model.PosCheckoutCommand
import com.example.domain.model.PostInvoiceCommand
import com.example.domain.model.PostJournalEntryCommand
import com.example.domain.model.PostVoucherCommand
import com.example.domain.model.PostingMapKeys
import com.example.domain.model.SaveJournalDraftCommand
import com.example.domain.model.SubledgerReconciliationItem
import com.example.domain.model.TrialBalanceRow
import com.example.domain.model.ValuationMethod
import com.example.domain.money.LedgerConstraintException
import com.example.domain.reports.ReportCalculator
import com.example.domain.security.EncryptedBackupVault
import com.example.domain.security.MizanPermission
import com.example.domain.security.MizanRole
import com.example.domain.security.RbacEngine
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class UiFeedback(
    val message: String,
    val isError: Boolean = false
)

data class CoreCompanyData(
    val currencies: List<CurrencyEntity> = emptyList(),
    val exchangeRates: List<ExchangeRateEntity> = emptyList(),
    val fiscalPeriods: List<FiscalPeriodEntity> = emptyList(),
    val accounts: List<LedgerAccountEntity> = emptyList(),
    val journalEntries: List<JournalEntryEntity> = emptyList(),
    val postings: List<PostingEntity> = emptyList(),
    val auditLogs: List<AuditLogEntity> = emptyList()
)

data class CommercialCompanyData(
    val taxRates: List<TaxRateEntity> = emptyList(),
    val parties: List<PartyEntity> = emptyList(),
    val warehouses: List<WarehouseEntity> = emptyList(),
    val inventoryItems: List<InventoryItemEntity> = emptyList(),
    val warehouseStocks: List<WarehouseStockEntity> = emptyList(),
    val stockMovements: List<StockMovementEntity> = emptyList(),
    val invoices: List<InvoiceEntity> = emptyList(),
    val invoiceLines: List<InvoiceLineEntity> = emptyList(),
    val treasuryAccounts: List<TreasuryAccountEntity> = emptyList(),
    val vouchers: List<VoucherEntity> = emptyList(),
    val bankReconciliations: List<BankReconciliationEntity> = emptyList(),
    val fixedAssets: List<FixedAssetEntity> = emptyList(),
    val depreciationRuns: List<DepreciationRunEntity> = emptyList()
)

data class EnterpriseCompanyData(
    val journalDrafts: List<JournalDraftEntity> = emptyList(),
    val journalDraftLines: List<JournalDraftLineEntity> = emptyList(),
    val postingMaps: List<PostingMapEntity> = emptyList(),
    val periodCloseLogs: List<PeriodCloseLogEntity> = emptyList(),
    val fxRevaluationRuns: List<FxRevaluationRunEntity> = emptyList(),
    val cashSessions: List<CashSessionEntity> = emptyList(),
    val tradeOrders: List<TradeOrderEntity> = emptyList(),
    val tradeOrderLines: List<TradeOrderLineEntity> = emptyList(),
    val creditDebitNotes: List<CreditDebitNoteEntity> = emptyList(),
    val unitsOfMeasure: List<UnitOfMeasureEntity> = emptyList(),
    val employees: List<EmployeeEntity> = emptyList(),
    val payrollRuns: List<PayrollRunEntity> = emptyList(),
    val payrollLines: List<PayrollLineEntity> = emptyList(),
    val expenseClaims: List<ExpenseClaimEntity> = emptyList(),
    val localUsers: List<LocalUserEntity> = emptyList(),
    val approvalRequests: List<ApprovalRequestEntity> = emptyList(),
    val backupRecords: List<BackupRecordEntity> = emptyList()
)

data class GrowthCompanyData(
    val branches: List<BranchEntity> = emptyList(),
    val branchProfitability: List<BranchProfitabilitySqlRow> = emptyList(),
    val recurringTemplates: List<RecurringInvoiceTemplateEntity> = emptyList(),
    val installmentPlans: List<InstallmentPlanEntity> = emptyList(),
    val installmentItems: List<InstallmentItemEntity> = emptyList()
)

private data class SqlReportBundle(
    val trialBalance: List<TrialBalanceRow> = emptyList(),
    val currencyEquilibrium: List<CurrencyEquilibriumRow> = emptyList(),
    val cashFlow: CashFlowSummary = CashFlowSummary("", 2, 2, 0L, 0L, 0L, 0L, 0L, true),
    val growth: GrowthCompanyData = GrowthCompanyData()
)

data class MizanUiState(
    val isReady: Boolean = false,
    val isArabic: Boolean = true,
    val isDarkTheme: Boolean = false,
    val launchMode: AppLaunchMode = AppLaunchMode.UNCONFIGURED,
    val isMerchantSimpleMode: Boolean = true,
    val activeBranchId: String? = null,
    val shouldShowLocalProtectionReminder: Boolean = false,
    val hasDismissedGuideBanner: Boolean = false,
    val makerCheckerEnabled: Boolean = true,
    val companies: List<CompanyEntity> = emptyList(),
    val activeCompany: CompanyEntity? = null,
    val activeUser: LocalUserEntity? = null,
    val core: CoreCompanyData = CoreCompanyData(),
    val commercial: CommercialCompanyData = CommercialCompanyData(),
    val enterprise: EnterpriseCompanyData = EnterpriseCompanyData(),
    val growth: GrowthCompanyData = GrowthCompanyData(),
    val trialBalance: List<TrialBalanceRow> = emptyList(),
    val currencyEquilibrium: List<CurrencyEquilibriumRow> = emptyList(),
    val incomeStatement: IncomeStatementSummary = IncomeStatementSummary("", 2, 2, emptyList(), emptyList(), 0L, 0L, 0L),
    val balanceSheet: BalanceSheetSummary = BalanceSheetSummary("", 2, 2, emptyList(), emptyList(), emptyList(), 0L, 0L, 0L, 0L, true),
    val cashFlow: CashFlowSummary = CashFlowSummary("", 2, 2, 0L, 0L, 0L, 0L, 0L, true),
    val subledgerReconciliation: List<SubledgerReconciliationItem> = emptyList()
) {
    val activeCompanyId: String get() = activeCompany?.id ?: ""
    val activeActorId: String get() = activeUser?.id.orEmpty()
    val baseCurrency: CurrencyEntity? get() = core.currencies.firstOrNull { it.isBase }
    val allCurrenciesBalanced: Boolean get() = currencyEquilibrium.all { it.isBalanced }
    val pendingApprovalsCount: Int get() = enterprise.approvalRequests.count { it.status == "pending" }
    val openCashSession: CashSessionEntity? get() = enterprise.cashSessions.firstOrNull { it.status == "open" }
    val canViewCosts: Boolean get() = RbacEngine.canViewCostAndMargin(activeUser)
    val enabledModulesSet: Set<String>
        get() = activeCompany?.enabledModulesCsv
            ?.split(",")
            ?.map { it.trim() }
            ?.filter { it.isNotBlank() }
            ?.toSet()
            ?: setOf("ledger", "commercial", "pos", "inventory", "treasury", "hr", "branches", "recurring", "reports", "approvals", "security")
}

@OptIn(ExperimentalCoroutinesApi::class)
class MizanErpViewModel(
    private val database: MizanDatabase,
    private val preferences: MizanPreferences,
    private val ledgerRepository: LedgerRepository,
    private val advancedAccountingRepository: AdvancedAccountingRepository,
    private val commercialRepository: CommercialRepository,
    private val posAndTradeRepository: PosAndTradeRepository,
    private val hrAndGovernanceRepository: HrAndGovernanceRepository,
    private val provisioningRepository: CompanyProvisioningRepository,
    private val branchAndRecurringRepository: BranchAndRecurringRepository,
    private val demoSeeder: MizanDemoSeeder
) : ViewModel() {

    private val _feedback = MutableSharedFlow<UiFeedback>(extraBufferCapacity = 12)
    val feedback: SharedFlow<UiFeedback> = _feedback.asSharedFlow()

    private val _subledgerRecon = MutableStateFlow<List<SubledgerReconciliationItem>>(emptyList())

    // Clean commercial start: NEVER auto-seed demo data on init!
    private fun refreshSubledgerReconciliation(companyId: String) {
        if (companyId.isBlank()) {
            _subledgerRecon.value = emptyList()
            return
        }
        viewModelScope.launch {
            runCatching {
                _subledgerRecon.value = advancedAccountingRepository.getSubledgerReconciliation(companyId)
            }
        }
    }

    private val coreDataFlow = preferences.preferencesFlow.flatMapLatest { prefs ->
        val cid = prefs.activeCompanyId
        val part1 = combine(
            ledgerRepository.observeCurrencies(cid),
            ledgerRepository.observeExchangeRates(cid),
            ledgerRepository.observeFiscalPeriods(cid),
            ledgerRepository.observeAccounts(cid)
        ) { currencies, rates, periods, accounts ->
            CoreCompanyData(currencies = currencies, exchangeRates = rates, fiscalPeriods = periods, accounts = accounts)
        }
        combine(
            part1,
            ledgerRepository.observeJournalEntries(cid),
            ledgerRepository.observePostings(cid),
            ledgerRepository.observeAuditLogs(cid)
        ) { base, entries, postings, audits ->
            refreshSubledgerReconciliation(cid)
            base.copy(journalEntries = entries, postings = postings, auditLogs = audits)
        }
    }

    private val commercialDataFlow = preferences.preferencesFlow.flatMapLatest { prefs ->
        val cid = prefs.activeCompanyId
        val p1 = combine(
            commercialRepository.observeTaxRates(cid),
            commercialRepository.observeParties(cid),
            commercialRepository.observeWarehouses(cid),
            commercialRepository.observeInventoryItems(cid),
            commercialRepository.observeWarehouseStocks(cid)
        ) { taxes, parties, warehouses, items, stocks ->
            CommercialCompanyData(
                taxRates = taxes,
                parties = parties,
                warehouses = warehouses,
                inventoryItems = items,
                warehouseStocks = stocks
            )
        }
        val p2 = combine(
            commercialRepository.observeStockMovements(cid),
            commercialRepository.observeInvoices(cid),
            commercialRepository.observeInvoiceLines(cid),
            commercialRepository.observeTreasuryAccounts(cid)
        ) { movements, invoices, lines, treasury ->
            CommercialCompanyData(
                stockMovements = movements,
                invoices = invoices,
                invoiceLines = lines,
                treasuryAccounts = treasury
            )
        }
        val p3 = combine(
            commercialRepository.observeVouchers(cid),
            commercialRepository.observeBankReconciliations(cid),
            commercialRepository.observeFixedAssets(cid),
            commercialRepository.observeDepreciationRuns(cid)
        ) { vouchers, recons, assets, runs ->
            CommercialCompanyData(
                vouchers = vouchers,
                bankReconciliations = recons,
                fixedAssets = assets,
                depreciationRuns = runs
            )
        }
        combine(p1, p2, p3) { a, b, c ->
            a.copy(
                stockMovements = b.stockMovements,
                invoices = b.invoices,
                invoiceLines = b.invoiceLines,
                treasuryAccounts = b.treasuryAccounts,
                vouchers = c.vouchers,
                bankReconciliations = c.bankReconciliations,
                fixedAssets = c.fixedAssets,
                depreciationRuns = c.depreciationRuns
            )
        }
    }

    private val enterpriseDataFlow = preferences.preferencesFlow.flatMapLatest { prefs ->
        val cid = prefs.activeCompanyId
        val g1 = combine(
            advancedAccountingRepository.observeJournalDrafts(cid),
            advancedAccountingRepository.observeJournalDraftLines(cid),
            advancedAccountingRepository.observePostingMaps(cid),
            advancedAccountingRepository.observePeriodCloseLogs(cid),
            advancedAccountingRepository.observeFxRevaluationRuns(cid)
        ) { drafts, draftLines, maps, closeLogs, fxRuns ->
            EnterpriseCompanyData(
                journalDrafts = drafts,
                journalDraftLines = draftLines,
                postingMaps = maps,
                periodCloseLogs = closeLogs,
                fxRevaluationRuns = fxRuns
            )
        }
        val g2 = combine(
            posAndTradeRepository.observeCashSessions(cid),
            posAndTradeRepository.observeTradeOrders(cid),
            posAndTradeRepository.observeTradeOrderLines(cid),
            posAndTradeRepository.observeCreditDebitNotes(cid),
            posAndTradeRepository.observeUnitsOfMeasure(cid)
        ) { sessions, orders, orderLines, notes, uoms ->
            EnterpriseCompanyData(
                cashSessions = sessions,
                tradeOrders = orders,
                tradeOrderLines = orderLines,
                creditDebitNotes = notes,
                unitsOfMeasure = uoms
            )
        }
        val g3 = combine(
            hrAndGovernanceRepository.observeEmployees(cid),
            hrAndGovernanceRepository.observePayrollRuns(cid),
            hrAndGovernanceRepository.observePayrollLines(cid),
            hrAndGovernanceRepository.observeExpenseClaims(cid)
        ) { emps, runs, pLines, claims ->
            EnterpriseCompanyData(
                employees = emps,
                payrollRuns = runs,
                payrollLines = pLines,
                expenseClaims = claims
            )
        }
        val g4 = combine(
            hrAndGovernanceRepository.observeLocalUsers(cid),
            hrAndGovernanceRepository.observeApprovalRequests(cid),
            hrAndGovernanceRepository.observeBackupRecords(cid)
        ) { users, approvals, backups ->
            EnterpriseCompanyData(
                localUsers = users,
                approvalRequests = approvals,
                backupRecords = backups
            )
        }
        combine(g1, g2, g3, g4) { a, b, c, d ->
            a.copy(
                cashSessions = b.cashSessions,
                tradeOrders = b.tradeOrders,
                tradeOrderLines = b.tradeOrderLines,
                creditDebitNotes = b.creditDebitNotes,
                unitsOfMeasure = b.unitsOfMeasure,
                employees = c.employees,
                payrollRuns = c.payrollRuns,
                payrollLines = c.payrollLines,
                expenseClaims = c.expenseClaims,
                localUsers = d.localUsers,
                approvalRequests = d.approvalRequests,
                backupRecords = d.backupRecords
            )
        }
    }

    private val growthDataFlow = preferences.preferencesFlow.flatMapLatest { prefs ->
        val cid = prefs.activeCompanyId
        combine(
            database.growthDao().observeBranches(cid),
            database.growthDao().observeBranchProfitability(cid),
            database.growthDao().observeRecurringTemplates(cid),
            database.growthDao().observeInstallmentPlans(cid),
            database.growthDao().observeInstallmentItems(cid)
        ) { branches, branchProf, recurring, plans, items ->
            GrowthCompanyData(
                branches = branches,
                branchProfitability = branchProf,
                recurringTemplates = recurring,
                installmentPlans = plans,
                installmentItems = items
            )
        }
    }

    private val sqlReportsFlow = preferences.preferencesFlow.flatMapLatest { prefs ->
        val cid = prefs.activeCompanyId
        combine(
            advancedAccountingRepository.observeSqlTrialBalance(cid),
            advancedAccountingRepository.observeSqlCurrencyEquilibrium(cid),
            ledgerRepository.observeCurrencies(cid).flatMapLatest { curs ->
                val baseCur = curs.firstOrNull { it.isBase }
                advancedAccountingRepository.observeSqlCashFlow(cid, baseCur)
            },
            growthDataFlow
        ) { tb, eq, cf, growth ->
            SqlReportBundle(trialBalance = tb, currencyEquilibrium = eq, cashFlow = cf, growth = growth)
        }
    }

    val uiState: StateFlow<MizanUiState> = combine(
        combine(preferences.preferencesFlow, ledgerRepository.observeCompanies()) { p, c -> p to c },
        coreDataFlow,
        commercialDataFlow,
        enterpriseDataFlow,
        combine(sqlReportsFlow, _subledgerRecon) { r, rec -> r to rec }
    ) { (prefs, companies), core, commercial, enterprise, (sqlReports, subledgerRecon) ->
        val activeCompany = companies.firstOrNull { it.id == prefs.activeCompanyId } ?: companies.firstOrNull()
        val activeUser = if (prefs.activeUserId.isNotBlank()) {
            enterprise.localUsers.firstOrNull { it.id == prefs.activeUserId && it.isActive }
        } else {
            null
        }

        val trialBalance = sqlReports.trialBalance
        val equilibrium = sqlReports.currencyEquilibrium
        val baseCur = core.currencies.firstOrNull { it.isBase }
        val incomeStmt = ReportCalculator.computeIncomeStatement(baseCur, trialBalance)
        val balanceSheet = ReportCalculator.computeBalanceSheet(baseCur, trialBalance, incomeStmt)

        MizanUiState(
            isReady = true,
            isArabic = prefs.isArabic,
            isDarkTheme = prefs.isDarkTheme,
            launchMode = prefs.launchMode,
            isMerchantSimpleMode = prefs.isMerchantSimpleMode,
            activeBranchId = prefs.activeBranchId,
            shouldShowLocalProtectionReminder = prefs.shouldShowLocalProtectionReminder,
            hasDismissedGuideBanner = prefs.hasDismissedGuideBanner,
            makerCheckerEnabled = prefs.makerCheckerEnabled,
            companies = companies,
            activeCompany = activeCompany,
            activeUser = activeUser,
            core = core,
            commercial = commercial,
            enterprise = enterprise,
            growth = sqlReports.growth,
            trialBalance = trialBalance,
            currencyEquilibrium = equilibrium,
            incomeStatement = incomeStmt,
            balanceSheet = balanceSheet,
            cashFlow = sqlReports.cashFlow,
            subledgerReconciliation = subledgerRecon
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5000),
        initialValue = MizanUiState()
    )

    // --- Preferences & RBAC Session Actions ---
    fun toggleLanguage() = viewModelScope.launch { preferences.setArabic(!uiState.value.isArabic) }
    fun toggleDarkTheme() = viewModelScope.launch { preferences.setDarkTheme(!uiState.value.isDarkTheme) }
    fun setMerchantSimpleMode(enabled: Boolean) = viewModelScope.launch { preferences.setMerchantSimpleMode(enabled) }
    fun dismissGuideBanner() = viewModelScope.launch { preferences.dismissGuideBanner() }
    fun dismissLocalProtectionReminder() = viewModelScope.launch { preferences.dismissLocalProtectionReminder() }
    fun selectActiveBranch(branchId: String?) = viewModelScope.launch { preferences.setActiveBranch(branchId) }

    fun switchCompany(companyId: String) = viewModelScope.launch {
        val currentActor = uiState.value.activeUser
        val currentIsActiveOwner = currentActor != null &&
            currentActor.isActive &&
            currentActor.role.equals(MizanRole.OWNER.dbValue, ignoreCase = true)
        preferences.setActiveCompany(companyId)
        val targetUsers = database.enterpriseDao().getLocalUsers(companyId).filter { it.isActive }
        val targetActor = when {
            currentActor != null && targetUsers.any { it.id == currentActor.id } -> currentActor.id
            currentIsActiveOwner -> targetUsers.firstOrNull { it.role.equals(MizanRole.OWNER.dbValue, ignoreCase = true) }?.id.orEmpty()
            else -> ""
        }
        preferences.setActiveUser(targetActor)
        val company = database.ledgerDao().getCompanyById(companyId)
        if (company != null) {
            if (company.isDemo) {
                preferences.setLaunchMode(AppLaunchMode.DEMO)
            } else if (!company.cloudWorkspaceId.isNullOrBlank()) {
                preferences.setLaunchMode(AppLaunchMode.CLOUD)
            } else {
                preferences.setLaunchMode(AppLaunchMode.LOCAL)
            }
        }
        refreshSubledgerReconciliation(companyId)
    }

    fun updateCompanyBusinessProfile(sizeProfile: BusinessSizeProfile, enabledModulesCsv: String) {
        runAction(
            "تم تحديث حجم النشاط والوحدات المفعّلة بنجاح",
            "Business size and enabled modules updated",
            requiredPermission = MizanPermission.SETTINGS_MANAGE
        ) {
            val current = uiState.value.activeCompany ?: return@runAction
            provisioningRepository.updateCompanyModules(
                companyId = current.id,
                businessSize = sizeProfile,
                enabledModulesCsv = enabledModulesCsv,
                actorUserId = uiState.value.activeActorId
            )
            preferences.setMerchantSimpleMode(sizeProfile.defaultSimpleMode)
        }
    }

    fun archiveDemoCompanyWithPin(companyId: String, pin: String, onSuccess: () -> Unit = {}) {
        runAction("تمت أرشفة وإخفاء المنشأة التجريبية بأمان", "Demo company archived safely", onSuccess, MizanPermission.SETTINGS_MANAGE) {
            val wasActiveOwner = uiState.value.activeUser?.let {
                it.isActive && it.role.equals(MizanRole.OWNER.dbValue, ignoreCase = true)
            } == true
            provisioningRepository.archiveDemoCompanyWithPin(
                companyId = companyId,
                pin = pin,
                actorUserId = uiState.value.activeActorId
            ).getOrThrow()
            val remaining = database.ledgerDao().getActiveCompanies()
            val next = remaining.firstOrNull()
            if (next != null) {
                preferences.setActiveCompany(next.id)
                val nextUsers = database.enterpriseDao().getLocalUsers(next.id).filter { it.isActive }
                val nextActor = if (wasActiveOwner) {
                    nextUsers.firstOrNull { it.role.equals(MizanRole.OWNER.dbValue, ignoreCase = true) }?.id.orEmpty()
                } else {
                    ""
                }
                preferences.setActiveUser(nextActor)
                preferences.setLaunchMode(
                    when {
                        next.isDemo -> AppLaunchMode.DEMO
                        !next.cloudWorkspaceId.isNullOrBlank() -> AppLaunchMode.CLOUD
                        else -> AppLaunchMode.LOCAL
                    }
                )
            } else {
                preferences.setActiveCompany("")
                preferences.setActiveUser("")
                preferences.setLaunchMode(AppLaunchMode.UNCONFIGURED)
            }
        }
    }

    // --- Multi-Branch, Recurring & Installment Actions ---
    fun createBranch(code: String, nameAr: String, city: String, phone: String, manager: String) {
        runAction("تمت إضافة الفرع الجديد بنجاح", "Branch created successfully", requiredPermission = MizanPermission.SETTINGS_MANAGE) {
            branchAndRecurringRepository.createBranch(
                companyId = uiState.value.activeCompanyId,
                code = code,
                nameAr = nameAr,
                nameEn = nameAr,
                city = city,
                phone = phone,
                managerName = manager,
                actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun createRecurringTemplate(
        titleAr: String,
        partyId: String,
        invoiceType: String,
        frequency: String,
        currencyCode: String,
        lineDescription: String,
        qtyScaled: Long,
        unitPriceMinor: Long,
        taxRateBps: Int,
        firstRunDate: String,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تم حفظ جدول الفاتورة الدورية", "Recurring invoice schedule saved", onSuccess, MizanPermission.COMMERCIAL_INVOICE) {
            branchAndRecurringRepository.createRecurringTemplate(
                companyId = uiState.value.activeCompanyId,
                branchId = uiState.value.activeBranchId,
                titleAr = titleAr,
                partyId = partyId,
                invoiceType = invoiceType,
                frequency = frequency,
                currencyCode = currencyCode,
                itemId = null,
                warehouseId = uiState.value.commercial.warehouses.firstOrNull { it.isActive }?.id,
                lineDescription = lineDescription,
                qtyScaled = qtyScaled,
                unitPriceMinor = unitPriceMinor,
                taxRateBps = taxRateBps,
                firstRunDate = firstRunDate,
                actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun runRecurringTemplateNow(template: RecurringInvoiceTemplateEntity) {
        runAction("تم إصدار وترحيل الفاتورة الدورية في الأستاذ", "Recurring invoice issued & posted", requiredPermission = MizanPermission.COMMERCIAL_INVOICE) {
            val openPeriod = uiState.value.core.fiscalPeriods.firstOrNull { it.status == "open" }
                ?: throw LedgerConstraintException("NO_OPEN_PERIOD", "لا توجد فترة مالية مفتوحة حالياً")
            branchAndRecurringRepository.executeRecurringTemplateNow(
                template = template,
                fiscalPeriodId = openPeriod.id,
                actorUserId = uiState.value.activeActorId
            )
            if (uiState.value.launchMode == AppLaunchMode.LOCAL) preferences.incrementLocalOpCount()
        }
    }

    fun toggleRecurringTemplate(template: RecurringInvoiceTemplateEntity) {
        runAction("تم تحديث حالة الجدولة الدورية", "Recurring schedule updated", requiredPermission = MizanPermission.COMMERCIAL_INVOICE) {
            branchAndRecurringRepository.toggleRecurringActive(template, uiState.value.activeActorId)
        }
    }

    fun createInstallmentPlan(
        partyId: String,
        @Suppress("UNUSED_PARAMETER") titleAr: String,
        currencyCode: String,
        totalAmountMinor: Long,
        installmentsCount: Int,
        firstDueDate: String,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تم إنشاء خطة الأقساط المتوازنة بنجاح", "Installment plan created", onSuccess, MizanPermission.COMMERCIAL_INVOICE) {
            branchAndRecurringRepository.createInstallmentPlan(
                companyId = uiState.value.activeCompanyId,
                branchId = uiState.value.activeBranchId,
                invoiceId = null,
                partyId = partyId,
                currencyCode = currencyCode,
                totalAmountMinor = totalAmountMinor,
                installmentCount = installmentsCount,
                startDateIso = firstDueDate,
                actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun collectInstallment(item: InstallmentItemEntity, treasuryAccountId: String, fiscalPeriodId: String) {
        runAction("تم تحصيل القسط وترحيل سند القبض المحاسبي", "Installment collected & voucher posted", requiredPermission = MizanPermission.TREASURY_VOUCHER) {
            val plan = uiState.value.growth.installmentPlans.firstOrNull { it.id == item.planId }
                ?: error("تعذّر العثور على خطة الأقساط المرتبطة")
            val party = uiState.value.commercial.parties.firstOrNull { it.id == plan.partyId }
            val arAccountId = party?.ledgerAccountId?.takeIf { it.isNotBlank() }
                ?: advancedAccountingRepository.resolveMappedAccountId(
                    companyId = uiState.value.activeCompanyId,
                    mapKey = PostingMapKeys.AR_CONTROL,
                    expectedCurrencyCode = plan.currencyCode
                )
            branchAndRecurringRepository.collectInstallment(
                plan = plan,
                item = item,
                fiscalPeriodId = fiscalPeriodId,
                treasuryAccountId = treasuryAccountId,
                arAccountId = arAccountId,
                actorUserId = uiState.value.activeActorId
            )
            if (uiState.value.launchMode == AppLaunchMode.LOCAL) preferences.incrementLocalOpCount()
        }
    }

    fun setMakerCheckerEnabled(enabled: Boolean) {
        runAction(
            successAr = if (enabled) "تم تفعيل قاعدة الصانع والمدقق (Maker-Checker)" else "تم تعطيل قاعدة الصانع والمدقق",
            successEn = if (enabled) "Maker-Checker enabled" else "Maker-Checker disabled",
            requiredPermission = MizanPermission.SECURITY_MANAGE_USERS
        ) {
            preferences.setMakerCheckerEnabled(enabled)
        }
    }

    fun switchUserWithPin(userId: String, pin: String, onSuccess: () -> Unit = {}) {
        runAction("تم تبديل جلسة المستخدم بنجاح", "Switched active user session", onSuccess) {
            val verified = hrAndGovernanceRepository.verifyUserPin(uiState.value.activeCompanyId, userId, pin)
            preferences.setActiveUser(verified.id)
        }
    }

    fun createLocalUser(
        username: String,
        displayNameAr: String,
        displayNameEn: String,
        role: MizanRole,
        pin: String,
        onSuccess: () -> Unit = {}
    ) {
        runAction(
            "تم إنشاء مستخدم الصلاحيات بنجاح",
            "RBAC user created",
            onSuccess,
            MizanPermission.SECURITY_MANAGE_USERS
        ) {
            hrAndGovernanceRepository.createLocalUser(
                uiState.value.activeCompanyId, username, displayNameAr, displayNameEn, role, pin, uiState.value.activeActorId
            )
        }
    }

    fun toggleUserActive(targetUserId: String) {
        runAction(
            "تم تحديث حالة المستخدم",
            "User status updated",
            requiredPermission = MizanPermission.SECURITY_MANAGE_USERS
        ) {
            hrAndGovernanceRepository.toggleUserActive(uiState.value.activeCompanyId, targetUserId, uiState.value.activeActorId)
        }
    }

    fun exportEncryptedBackup(context: Context, passphrase: String, onShareReady: (Intent) -> Unit) {
        runAction(
            "تم إنشاء النسخة الاحتياطية المشفرة AES-256-GCM",
            "AES-256-GCM encrypted backup created",
            requiredPermission = MizanPermission.BACKUP_EXPORT
        ) {
            val res = EncryptedBackupVault.exportEncryptedBackup(
                context = context,
                db = database,
                companyId = uiState.value.activeCompanyId,
                passphrase = passphrase,
                actorUserId = uiState.value.activeActorId
            )
            preferences.markBackupCompletedNow()
            onShareReady(res.shareIntent)
        }
    }

    fun verifyBackupDrill(context: Context, fileName: String, passphrase: String) {
        runAction(
            "نجح اختبار فك التشفير والتحقق من توازن النسخة الاحتياطية 100%",
            "Backup decrypt & balance verification drill passed 100%",
            requiredPermission = MizanPermission.BACKUP_EXPORT
        ) {
            val result = EncryptedBackupVault.verifyLatestBackupDrill(
                context = context,
                db = database,
                companyId = uiState.value.activeCompanyId,
                fileName = fileName,
                passphrase = passphrase,
                actorUserId = uiState.value.activeActorId
            )
            if (!result.checksumValid) {
                throw LedgerConstraintException("BACKUP_INVALID", "Backup snapshot integrity verification failed.")
            }
        }
    }

    // --- Core & Advanced Ledger Actions ---
    fun postJournalEntry(command: PostJournalEntryCommand, onSuccess: () -> Unit = {}) {
        runAction(
            "تم ترحيل القيد اليومي بنجاح في دفتر الأستاذ",
            "Journal entry posted to append-only ledger",
            onSuccess,
            MizanPermission.LEDGER_POST
        ) {
            ledgerRepository.postJournalEntry(command.copy(actorUserId = uiState.value.activeActorId))
            if (uiState.value.launchMode == AppLaunchMode.LOCAL) preferences.incrementLocalOpCount()
        }
    }

    fun reverseJournalEntry(originalEntryId: String, fiscalPeriodId: String, reversalDate: String, reason: String) {
        runAction(
            "تم إصدار القيد العكسي بنجاح",
            "Reversal entry committed successfully",
            requiredPermission = MizanPermission.LEDGER_REVERSE
        ) {
            ledgerRepository.reverseJournalEntry(
                companyId = uiState.value.activeCompanyId,
                originalEntryId = originalEntryId,
                fiscalPeriodId = fiscalPeriodId,
                reversalDate = reversalDate,
                reason = reason,
                actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun saveJournalDraft(command: SaveJournalDraftCommand, onSuccess: () -> Unit = {}) {
        runAction(
            "تم حفظ مسودة القيد اليومي",
            "Journal draft saved",
            onSuccess,
            MizanPermission.LEDGER_DRAFT
        ) {
            advancedAccountingRepository.saveJournalDraft(command.copy(actorUserId = uiState.value.activeActorId))
        }
    }

    fun deleteJournalDraft(draftId: String) {
        runAction(
            "تم حذف مسودة القيد",
            "Journal draft deleted",
            requiredPermission = MizanPermission.LEDGER_DRAFT
        ) {
            advancedAccountingRepository.deleteJournalDraft(uiState.value.activeCompanyId, draftId, uiState.value.activeActorId)
        }
    }

    fun postJournalDraft(draftId: String) {
        runAction(
            "تم ترحيل المسودة كقيد نهائي في الأستاذ",
            "Draft posted to General Ledger",
            requiredPermission = MizanPermission.LEDGER_POST
        ) {
            advancedAccountingRepository.postJournalDraft(uiState.value.activeCompanyId, draftId, uiState.value.activeActorId)
        }
    }

    fun updatePostingMap(mapKey: String, accountId: String, descAr: String, descEn: String) {
        runAction(
            "تم تحديث خريطة الترحيل بإصدار جديد",
            "Posting map updated with new version",
            requiredPermission = MizanPermission.SETTINGS_MANAGE
        ) {
            advancedAccountingRepository.updatePostingMap(
                uiState.value.activeCompanyId, mapKey, accountId, descAr, descEn, uiState.value.activeActorId
            )
        }
    }

    fun closePeriodWithChecklist(periodId: String, reason: String) {
        runAction(
            "تم إقفال الفترة المالية بعد التحقق من قائمة الإقفال",
            "Fiscal period closed after checklist verification",
            requiredPermission = MizanPermission.LEDGER_CLOSE_PERIOD
        ) {
            advancedAccountingRepository.closeFiscalPeriodWithChecklist(
                uiState.value.activeCompanyId, periodId, reason, uiState.value.activeActorId
            )
        }
    }

    fun requestPeriodReopen(periodId: String, reason: String) {
        runAction(
            "تم إرسال طلب إعادة فتح الفترة لصندوق الاعتمادات",
            "Period reopen request submitted for approval",
            requiredPermission = MizanPermission.LEDGER_CLOSE_PERIOD
        ) {
            hrAndGovernanceRepository.submitPeriodReopenRequest(
                uiState.value.activeCompanyId, periodId, reason, uiState.value.activeActorId
            )
        }
    }

    fun runAnnualClose(fiscalPeriodId: String, closeDate: String) {
        runAction(
            "تم ترحيل قيد الإقفال السنوي إلى الأرباح المبقاة",
            "Annual close posted to Retained Earnings",
            requiredPermission = MizanPermission.LEDGER_CLOSE_PERIOD
        ) {
            advancedAccountingRepository.runAnnualClose(
                uiState.value.activeCompanyId, fiscalPeriodId, closeDate, uiState.value.activeActorId
            )
        }
    }

    fun runFxRevaluation(fiscalPeriodId: String, asOfDate: String, foreignCurrencyCode: String, closingRate: String) {
        runAction(
            "تم تنفيذ إعادة تقييم فروق العملة غير المحققة",
            "Unrealized FX revaluation posted",
            requiredPermission = MizanPermission.LEDGER_FX_REVALUE
        ) {
            advancedAccountingRepository.runUnrealizedFxRevaluation(
                uiState.value.activeCompanyId, fiscalPeriodId, asOfDate, foreignCurrencyCode, closingRate, uiState.value.activeActorId
            )
        }
    }

    fun createAccount(
        code: String,
        nameAr: String,
        nameEn: String,
        type: AccountType,
        normalBalance: NormalBalance,
        currencyCode: String,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تمت إضافة الحساب المحاسبي", "Account added to chart of accounts", onSuccess, MizanPermission.SETTINGS_MANAGE) {
            ledgerRepository.createAccount(
                companyId = uiState.value.activeCompanyId,
                code = code,
                nameAr = nameAr,
                nameEn = nameEn,
                accountType = type,
                normalBalance = normalBalance,
                currencyCode = currencyCode,
                actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun toggleAccountActive(accountId: String) {
        runAction("تم تحديث حالة الحساب", "Account status updated", requiredPermission = MizanPermission.SETTINGS_MANAGE) {
            ledgerRepository.toggleAccountActive(uiState.value.activeCompanyId, accountId, uiState.value.activeActorId)
        }
    }

    fun createCurrency(
        code: String,
        nameAr: String,
        nameEn: String,
        symbol: String,
        minorScale: Int,
        displayScale: Int,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تمت إضافة العملة بنجاح", "Currency created", onSuccess, MizanPermission.SETTINGS_MANAGE) {
            ledgerRepository.createCurrency(
                uiState.value.activeCompanyId, code, nameAr, nameEn, symbol, minorScale, displayScale, actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun updateCurrencyDisplayScale(code: String, newScale: Int) {
        runAction("تم تحديث دقة العرض للعملة", "Currency display scale updated", requiredPermission = MizanPermission.SETTINGS_MANAGE) {
            ledgerRepository.updateCurrencyDisplayScale(uiState.value.activeCompanyId, code, newScale, uiState.value.activeActorId)
        }
    }

    fun addExchangeRate(fromCurrency: String, toCurrency: String, effectiveDate: String, rate: String, onSuccess: () -> Unit = {}) {
        runAction("تم تثبيت مراجعة سعر الصرف الجديدة", "Exchange rate revision recorded", onSuccess, MizanPermission.SETTINGS_MANAGE) {
            ledgerRepository.addExchangeRateRevision(
                companyId = uiState.value.activeCompanyId,
                fromCurrency = fromCurrency,
                toCurrency = toCurrency,
                effectiveDate = effectiveDate,
                rawRate = rate,
                actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun updateFiscalPeriodStatus(periodId: String, status: FiscalPeriodStatus) {
        runAction("تم تحديث حالة الفترة المالية", "Fiscal period status updated", requiredPermission = MizanPermission.LEDGER_CLOSE_PERIOD) {
            ledgerRepository.updateFiscalPeriodStatus(uiState.value.activeCompanyId, periodId, status, uiState.value.activeActorId)
        }
    }

    // --- POS & Cash Sessions Actions ---
    fun openCashSession(treasuryAccountId: String, openingFloatMinor: Long, onSuccess: () -> Unit = {}) {
        runAction("تم فتح وردية نقطة البيع بنجاح", "POS cash shift opened", onSuccess, MizanPermission.POS_OPERATE) {
            posAndTradeRepository.openCashSession(
                uiState.value.activeCompanyId, treasuryAccountId, openingFloatMinor, uiState.value.activeActorId
            )
        }
    }

    fun checkoutPosSale(command: PosCheckoutCommand, onCompleted: (PosCheckoutResult) -> Unit) {
        runAction("تم إتمام عملية البيع وترحيل الفاتورة والمخزون", "POS sale completed & posted", requiredPermission = MizanPermission.POS_OPERATE) {
            val res = posAndTradeRepository.checkoutPosSale(command.copy(actorUserId = uiState.value.activeActorId))
            if (uiState.value.launchMode == AppLaunchMode.LOCAL) preferences.incrementLocalOpCount()
            onCompleted(res)
        }
    }

    fun closeCashSession(
        sessionId: String,
        countedCashMinor: Long,
        fiscalPeriodId: String,
        closeDate: String,
        notes: String,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تم إغلاق الوردية وتسوية جرد الصندوق", "Cash shift closed & reconciled", onSuccess, MizanPermission.POS_CLOSE_SESSION) {
            posAndTradeRepository.closeCashSession(
                uiState.value.activeCompanyId, sessionId, countedCashMinor, fiscalPeriodId, closeDate, notes, uiState.value.activeActorId
            )
        }
    }

    // --- Commercial, Trade Lifecycle, Inventory & Treasury Actions ---
    fun postInvoice(command: PostInvoiceCommand, onSuccess: () -> Unit = {}) {
        runAction("تم ترحيل الفاتورة والقيد المحاسبي المرتبط بها", "Invoice & ledger entry posted", onSuccess, MizanPermission.COMMERCIAL_INVOICE) {
            commercialRepository.postInvoice(command.copy(actorUserId = uiState.value.activeActorId))
            if (uiState.value.launchMode == AppLaunchMode.LOCAL) preferences.incrementLocalOpCount()
        }
    }

    fun createTradeOrder(command: CreateTradeOrderCommand, onSuccess: () -> Unit = {}) {
        runAction("تم حفظ المستند التجاري بنجاح", "Trade order saved", onSuccess, MizanPermission.COMMERCIAL_ORDER) {
            posAndTradeRepository.createTradeOrder(command.copy(actorUserId = uiState.value.activeActorId))
        }
    }

    fun convertQuotationToSalesOrder(quotationId: String, orderDate: String) {
        runAction("تم تحويل عرض السعر إلى أمر بيع مؤكد", "Quotation converted to Sales Order", requiredPermission = MizanPermission.COMMERCIAL_ORDER) {
            posAndTradeRepository.convertQuotationToSalesOrder(
                uiState.value.activeCompanyId, quotationId, orderDate, uiState.value.activeActorId
            )
        }
    }

    fun convertTradeOrderToInvoice(
        orderId: String,
        fiscalPeriodId: String,
        issueDate: String,
        dueDate: String,
        paymentMethod: PaymentMethod,
        settlementAccountId: String?
    ) {
        runAction("تم تحويل الأمر إلى فاتورة مرحّلة في الأستاذ", "Order converted to posted Invoice", requiredPermission = MizanPermission.COMMERCIAL_INVOICE) {
            posAndTradeRepository.convertTradeOrderToInvoice(
                uiState.value.activeCompanyId, orderId, fiscalPeriodId, issueDate, dueDate, paymentMethod, settlementAccountId, uiState.value.activeActorId
            )
        }
    }

    fun submitCreditDebitNote(
        noteType: CreditDebitNoteType,
        originalInvoiceId: String,
        fiscalPeriodId: String,
        issueDate: String,
        subtotalMinor: Long,
        taxRateBps: Int,
        reason: String,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تم إرسال الإشعار لصندوق الاعتمادات", "Credit/Debit note submitted for approval", onSuccess, MizanPermission.COMMERCIAL_CREDIT_NOTE) {
            posAndTradeRepository.submitCreditDebitNote(
                companyId = uiState.value.activeCompanyId,
                noteType = noteType,
                originalInvoiceId = originalInvoiceId,
                fiscalPeriodId = fiscalPeriodId,
                issueDate = issueDate,
                subtotalMinor = subtotalMinor,
                taxRateBps = taxRateBps,
                reason = reason,
                actorUserId = uiState.value.activeActorId,
                requireApproval = true
            )
        }
    }

    fun saveUnitOfMeasure(code: String, nameAr: String, nameEn: String, baseCode: String, num: Long, den: Long, onSuccess: () -> Unit = {}) {
        runAction("تم حفظ وحدة القياس بنجاح", "Unit of Measure saved", onSuccess, MizanPermission.INVENTORY_MANAGE) {
            posAndTradeRepository.saveUnitOfMeasure(
                uiState.value.activeCompanyId, code, nameAr, nameEn, baseCode, num, den, uiState.value.activeActorId
            )
        }
    }

    fun createParty(
        partyType: PartyType,
        code: String,
        nameAr: String,
        nameEn: String,
        taxNumber: String,
        phone: String,
        currencyCode: String,
        creditLimitMinor: Long,
        ledgerAccountId: String,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تم تسجيل الطرف التجاري بنجاح", "Party created successfully", onSuccess, MizanPermission.COMMERCIAL_ORDER) {
            commercialRepository.createParty(
                companyId = uiState.value.activeCompanyId,
                partyType = partyType,
                code = code,
                nameAr = nameAr,
                nameEn = nameEn,
                taxNumber = taxNumber,
                phone = phone,
                email = "",
                address = "",
                currencyCode = currencyCode,
                creditLimitMinor = creditLimitMinor,
                ledgerAccountId = ledgerAccountId,
                actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun createInventoryItem(
        sku: String,
        nameAr: String,
        nameEn: String,
        categoryAr: String,
        unitAr: String,
        valuationMethod: ValuationMethod,
        currencyCode: String,
        salePriceMinor: Long,
        initialCostMinor: Long,
        reorderLevelScaled: Long,
        inventoryAccountId: String,
        cogsAccountId: String,
        revenueAccountId: String,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تمت إضافة الصنف للمخزون", "Inventory item created", onSuccess, MizanPermission.INVENTORY_MANAGE) {
            commercialRepository.createInventoryItem(
                companyId = uiState.value.activeCompanyId,
                sku = sku,
                barcode = "",
                nameAr = nameAr,
                nameEn = nameEn,
                categoryAr = categoryAr,
                unitAr = unitAr,
                valuationMethod = valuationMethod,
                currencyCode = currencyCode,
                salePriceMinor = salePriceMinor,
                initialCostMinor = initialCostMinor,
                reorderLevelScaled = reorderLevelScaled,
                inventoryAccountId = inventoryAccountId,
                cogsAccountId = cogsAccountId,
                revenueAccountId = revenueAccountId,
                actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun adjustStock(
        itemId: String,
        warehouseId: String,
        fiscalPeriodId: String,
        date: String,
        qtyDeltaScaled: Long,
        unitCostMinor: Long,
        offsetAccountId: String,
        reason: String,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تم تنفيذ تسوية المخزون وترحيل القيد", "Stock adjustment posted", onSuccess, MizanPermission.INVENTORY_MANAGE) {
            commercialRepository.postStockAdjustment(
                companyId = uiState.value.activeCompanyId,
                itemId = itemId,
                warehouseId = warehouseId,
                fiscalPeriodId = fiscalPeriodId,
                adjustmentDate = date,
                qtyDeltaScaled = qtyDeltaScaled,
                unitCostMinor = unitCostMinor,
                offsetAccountId = offsetAccountId,
                reason = reason,
                actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun transferStock(
        itemId: String,
        fromWarehouseId: String,
        toWarehouseId: String,
        date: String,
        qtyScaled: Long,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تم تحويل المخزون بين المستودعين", "Stock transfer completed", onSuccess, MizanPermission.INVENTORY_MANAGE) {
            commercialRepository.transferInventory(
                companyId = uiState.value.activeCompanyId,
                itemId = itemId,
                fromWarehouseId = fromWarehouseId,
                toWarehouseId = toWarehouseId,
                transferDate = date,
                qtyScaled = qtyScaled,
                actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun postVoucher(command: PostVoucherCommand, onSuccess: () -> Unit = {}) {
        runAction("تم ترحيل السند المالي والقيد المرتبط", "Voucher posted successfully", onSuccess, MizanPermission.TREASURY_VOUCHER) {
            commercialRepository.postVoucher(command.copy(actorUserId = uiState.value.activeActorId))
            if (uiState.value.launchMode == AppLaunchMode.LOCAL) preferences.incrementLocalOpCount()
        }
    }

    fun reconcileBank(treasuryAccountId: String, statementDate: String, statementBalanceMinor: Long, onSuccess: () -> Unit = {}) {
        runAction("تم حفظ التسوية البنكية بنجاح", "Bank reconciliation recorded", onSuccess, MizanPermission.TREASURY_VOUCHER) {
            commercialRepository.recordBankReconciliation(
                companyId = uiState.value.activeCompanyId,
                treasuryAccountId = treasuryAccountId,
                statementDate = statementDate,
                statementBalanceMinor = statementBalanceMinor,
                actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun registerFixedAsset(
        assetCode: String,
        nameAr: String,
        nameEn: String,
        categoryAr: String,
        acquisitionDate: String,
        currencyCode: String,
        costMinor: Long,
        salvageMinor: Long,
        usefulLifeMonths: Int,
        method: DepreciationMethod,
        assetAccountId: String,
        accumDeprAccountId: String,
        deprExpenseAccountId: String,
        paymentAccountId: String,
        fiscalPeriodId: String,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تم تسجيل الأصل الثابت وترحيل قيد الاقتناء", "Fixed asset registered", onSuccess, MizanPermission.ASSETS_MANAGE) {
            commercialRepository.registerFixedAsset(
                companyId = uiState.value.activeCompanyId,
                assetCode = assetCode,
                nameAr = nameAr,
                nameEn = nameEn,
                categoryAr = categoryAr,
                acquisitionDate = acquisitionDate,
                currencyCode = currencyCode,
                acquisitionCostMinor = costMinor,
                salvageValueMinor = salvageMinor,
                usefulLifeMonths = usefulLifeMonths,
                depreciationMethod = method,
                assetAccountId = assetAccountId,
                accumDeprAccountId = accumDeprAccountId,
                deprExpenseAccountId = deprExpenseAccountId,
                paymentAccountId = paymentAccountId,
                fiscalPeriodId = fiscalPeriodId,
                actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun runMonthlyDepreciation(assetId: String, periodMonth: String, entryDate: String, fiscalPeriodId: String) {
        runAction("تم احتساب وترحيل قسط الإهلاك الشهري", "Monthly depreciation posted", requiredPermission = MizanPermission.ASSETS_MANAGE) {
            commercialRepository.runMonthlyDepreciation(
                companyId = uiState.value.activeCompanyId,
                assetId = assetId,
                periodMonth = periodMonth,
                entryDate = entryDate,
                fiscalPeriodId = fiscalPeriodId,
                actorUserId = uiState.value.activeActorId
            )
        }
    }

    fun disposeFixedAsset(
        assetId: String,
        fiscalPeriodId: String,
        disposalDate: String,
        proceedsMinor: Long,
        cashOrBankAccountId: String,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تم استبعاد الأصل الثابت وترحيل ربح/خسارة الاستبعاد", "Fixed asset disposed & gain/loss posted", onSuccess, MizanPermission.ASSETS_DISPOSE) {
            posAndTradeRepository.disposeFixedAsset(
                uiState.value.activeCompanyId, assetId, fiscalPeriodId, disposalDate, proceedsMinor, cashOrBankAccountId, uiState.value.activeActorId
            )
        }
    }

    // --- HR, Payroll, Expense Claims & Approvals ---
    fun createEmployee(
        employeeCode: String,
        nameAr: String,
        nameEn: String,
        departmentAr: String,
        jobTitleAr: String,
        phone: String,
        currencyCode: String,
        basicSalaryMinor: Long,
        allowancesMinor: Long,
        deductionsMinor: Long,
        hireDate: String,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تم تسجيل الموظف بنجاح", "Employee added", onSuccess, MizanPermission.HR_MANAGE) {
            hrAndGovernanceRepository.createEmployee(
                uiState.value.activeCompanyId, employeeCode, nameAr, nameEn, departmentAr, jobTitleAr, phone,
                currencyCode, basicSalaryMinor, allowancesMinor, deductionsMinor, hireDate, uiState.value.activeActorId
            )
        }
    }

    fun generatePayrollRun(periodMonth: String, fiscalPeriodId: String, runDate: String, onSuccess: () -> Unit = {}) {
        runAction("تم إعداد مسير الرواتب وإرساله لصندوق الاعتمادات", "Payroll run generated & sent for approval", onSuccess, MizanPermission.PAYROLL_RUN) {
            hrAndGovernanceRepository.generatePayrollRun(
                uiState.value.activeCompanyId, periodMonth, fiscalPeriodId, runDate, uiState.value.activeActorId, requireApproval = true
            )
        }
    }

    fun disbursePayrollRun(runId: String, treasuryAccountId: String, paymentDate: String) {
        runAction("تم صرف الرواتب وترحيل قيد الدفع", "Payroll disbursed & posted", requiredPermission = MizanPermission.TREASURY_VOUCHER) {
            hrAndGovernanceRepository.disbursePayrollRun(
                uiState.value.activeCompanyId, runId, treasuryAccountId, paymentDate, uiState.value.activeActorId
            )
        }
    }

    fun submitExpenseClaim(
        employeeId: String,
        fiscalPeriodId: String,
        claimDate: String,
        categoryAr: String,
        expenseAccountId: String,
        currencyCode: String,
        exchangeRate: String,
        amountMinor: Long,
        description: String,
        onSuccess: () -> Unit = {}
    ) {
        runAction("تم رفع مطالبة المصروف للاعتماد", "Expense claim submitted for approval", onSuccess, MizanPermission.EXPENSE_SUBMIT) {
            hrAndGovernanceRepository.submitExpenseClaim(
                uiState.value.activeCompanyId, employeeId, fiscalPeriodId, claimDate, categoryAr,
                expenseAccountId, currencyCode, exchangeRate, amountMinor, description, uiState.value.activeActorId
            )
        }
    }

    fun reimburseExpenseClaim(claimId: String, treasuryAccountId: String, reimburseDate: String) {
        runAction("تم سداد وتعويض مطالبة المصروف", "Expense claim reimbursed", requiredPermission = MizanPermission.TREASURY_VOUCHER) {
            hrAndGovernanceRepository.reimburseExpenseClaim(
                uiState.value.activeCompanyId, claimId, treasuryAccountId, reimburseDate, uiState.value.activeActorId
            )
        }
    }

    fun decideApprovalRequest(requestId: String, approve: Boolean, note: String) {
        runAction(
            successAr = if (approve) "تم الاعتماد والترحيل المحاسبي بنجاح" else "تم رفض الطلب وتسجيل القرار",
            successEn = if (approve) "Request approved & posted" else "Request rejected",
            requiredPermission = MizanPermission.APPROVAL_DECIDE
        ) {
            hrAndGovernanceRepository.decideApprovalRequest(
                companyId = uiState.value.activeCompanyId,
                requestId = requestId,
                approve = approve,
                decisionNote = note,
                checkerUser = uiState.value.activeUser,
                makerCheckerEnabled = uiState.value.makerCheckerEnabled
            )
        }
    }

    private fun runAction(
        successAr: String,
        successEn: String,
        onSuccess: () -> Unit = {},
        requiredPermission: MizanPermission? = null,
        block: suspend () -> Unit
    ) {
        viewModelScope.launch {
            runCatching {
                if (requiredPermission != null) {
                    RbacEngine.requirePermission(uiState.value.activeUser, requiredPermission)
                }
                block()
            }
                .onSuccess {
                    onSuccess()
                    val msg = if (uiState.value.isArabic) successAr else successEn
                    _feedback.tryEmit(UiFeedback(msg, isError = false))
                }
                .onFailure { emitError(it) }
        }
    }

    private fun emitError(throwable: Throwable) {
        val msg = when (throwable) {
            is LedgerConstraintException -> "[${throwable.code}] ${throwable.message}"
            else -> throwable.message ?: "Unexpected error"
        }
        _feedback.tryEmit(UiFeedback(msg, isError = true))
    }

    class Factory(
        private val database: MizanDatabase,
        private val preferences: MizanPreferences,
        private val ledgerRepository: LedgerRepository,
        private val advancedAccountingRepository: AdvancedAccountingRepository,
        private val commercialRepository: CommercialRepository,
        private val posAndTradeRepository: PosAndTradeRepository,
        private val hrAndGovernanceRepository: HrAndGovernanceRepository,
        private val provisioningRepository: CompanyProvisioningRepository,
        private val branchAndRecurringRepository: BranchAndRecurringRepository,
        private val demoSeeder: MizanDemoSeeder
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            return MizanErpViewModel(
                database,
                preferences,
                ledgerRepository,
                advancedAccountingRepository,
                commercialRepository,
                posAndTradeRepository,
                hrAndGovernanceRepository,
                provisioningRepository,
                branchAndRecurringRepository,
                demoSeeder
            ) as T
        }
    }
}
