package com.example.ui.screens

import android.content.Intent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Assessment
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.DirectionsCar
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Payments
import androidx.compose.material.icons.filled.PictureAsPdf
import androidx.compose.material.icons.filled.Print
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.local.dao.AssetProfitabilitySqlRow
import com.example.data.local.entity.LedgerAccountEntity
import com.example.data.local.entity.CompanyEntity
import com.example.data.local.entity.CurrencyEntity
import com.example.data.local.entity.FiscalPeriodEntity
import com.example.data.local.entity.PartyEntity
import com.example.data.local.entity.RentalAssetEntity
import com.example.data.local.entity.RentalContractEntity
import com.example.data.local.entity.RentalInstallmentEntity
import com.example.data.local.entity.RentalMaintenanceLogEntity
import com.example.data.repository.CreateRentalAssetCommand
import com.example.data.repository.CreateRentalContractCommand
import com.example.data.repository.RentalAccountingMath
import com.example.domain.export.DocumentExporter
import com.example.domain.money.MoneyEngine
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanHelpTooltipIcon
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.viewmodel.RentalModuleUiState
import java.time.LocalDate

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RentalsScreen(
    company: CompanyEntity?,
    currencies: List<CurrencyEntity>,
    parties: List<PartyEntity>,
    accounts: List<LedgerAccountEntity>,
    fiscalPeriods: List<FiscalPeriodEntity>,
    activeBranchId: String?,
    actorUserId: String,
    isArabic: Boolean,
    isPaidPlan: Boolean,
    uiState: RentalModuleUiState,
    onCreateAssetAttempt: (CreateRentalAssetCommand) -> Unit,
    onCreateContractAttempt: (CreateRentalContractCommand) -> Unit,
    onCollectInstallmentAttempt: (installmentId: String, periodId: String, treasuryId: String, extraFeeMinor: Long) -> Unit,
    onSettleContract: (contractId: String, periodId: String, treasuryId: String, refundMinor: Long, forfeitMinor: Long, earlyTerm: Boolean, toMaintenance: Boolean) -> Unit,
    onRecordMaintenanceAttempt: (assetId: String, periodId: String, treasuryId: String, category: String, desc: String, costMinor: Long, currency: String) -> Unit,
    onExportPdfAttempt: (onAllowed: () -> Unit) -> Unit,
    onOpenPlansScreen: () -> Unit,
    onClearMessages: () -> Unit
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    var selectedTab by remember { mutableIntStateOf(0) }
    var showAddAssetDialog by remember { mutableStateOf(false) }
    var showAddContractDialog by remember { mutableStateOf(false) }
    var showAddMaintenanceDialog by remember { mutableStateOf(false) }
    var installmentToCollect by remember { mutableStateOf<Pair<RentalContractEntity, RentalInstallmentEntity>?>(null) }
    var contractToSettle by remember { mutableStateOf<RentalContractEntity?>(null) }

    val baseCurrency = currencies.firstOrNull { it.isBase } ?: currencies.firstOrNull()
    val currencyMap = remember(currencies) { currencies.associateBy { it.code } }
    val partyMap = remember(parties) { parties.associateBy { it.id } }
    val assetMap = remember(uiState.assets) { uiState.assets.associateBy { it.id } }
    val openPeriod = remember(fiscalPeriods) { fiscalPeriods.firstOrNull { it.status == "open" } ?: fiscalPeriods.firstOrNull() }
    val treasuryAccounts = remember(accounts) {
        accounts.filter { it.code.startsWith("101") || it.code.startsWith("102") || it.code == "1010" || it.code == "1020" }
            .ifEmpty { accounts.filter { it.accountType == "asset" } }
    }
    val fundingAccounts = remember(accounts) {
        accounts.filter { it.code.startsWith("101") || it.code.startsWith("102") || it.code.startsWith("301") || it.code.startsWith("201") }
            .ifEmpty { treasuryAccounts }
    }

    val tabs = if (isArabic) {
        listOf("الأصول (${uiState.assets.size})", "العقود (${uiState.contracts.size})", "الربحية", "الصيانة")
    } else {
        listOf("Assets (${uiState.assets.size})", "Contracts (${uiState.contracts.size})", "Profitability", "Maintenance")
    }

    Scaffold(
        floatingActionButton = {
            if (selectedTab != 2) {
                FloatingActionButton(
                    onClick = {
                        when (selectedTab) {
                            0 -> showAddAssetDialog = true
                            1 -> showAddContractDialog = true
                            3 -> showAddMaintenanceDialog = true
                        }
                    },
                    modifier = Modifier.testTag("rentals_fab_add")
                ) {
                    Icon(Icons.Default.Add, contentDescription = if (isArabic) "إضافة جديد" else "Add New")
                }
            }
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
        ) {
            // Header Summary Strip
            Surface(
                color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Default.DirectionsCar, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = if (isArabic) "الإيجارات والتأجير التمليكي" else "Rentals & Lease-to-Own",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold
                            )
                        }
                        MizanHelpTooltipIcon(
                            termTitle = if (isArabic) "التأجير التشغيلي والتمليكي" else "Operating & Lease-to-Own",
                            simpleExplanation = if (isArabic) {
                                "في الإيجار التشغيلي يُحفظ التأمين كأمانة مستردة (حساب 2150) وليس إيراداً. وفي الإيجار المنتهي بالتمليك تُنقل ملكية الأصل تلقائياً عند سداد آخر قسط مع قيد متوازن."
                            } else {
                                "Security deposits are booked as refundable liabilities (2150), never revenue. Lease-to-Own contracts transfer ownership automatically upon the final installment."
                            }
                        )
                    }
                    Spacer(Modifier.height(6.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (uiState.overdueInstallmentsCount > 0) {
                            AssistChip(
                                onClick = { selectedTab = 1 },
                                label = {
                                    Text(
                                        if (isArabic) "${uiState.overdueInstallmentsCount} أقساط متأخرة"
                                        else "${uiState.overdueInstallmentsCount} Overdue"
                                    )
                                },
                                leadingIcon = { Icon(Icons.Default.Warning, contentDescription = null, tint = semantic.negative, modifier = Modifier.size(16.dp)) }
                            )
                        }
                        if (uiState.expiringSoonContractsCount > 0) {
                            AssistChip(
                                onClick = { selectedTab = 1 },
                                label = {
                                    Text(
                                        if (isArabic) "${uiState.expiringSoonContractsCount} عقود تنتهي قريباً"
                                        else "${uiState.expiringSoonContractsCount} Expiring Soon"
                                    )
                                },
                                leadingIcon = { Icon(Icons.Default.Description, contentDescription = null, modifier = Modifier.size(16.dp)) }
                            )
                        }
                    }
                }
            }

            // Feedback Banner
            val bannerMsg = uiState.errorMessage ?: uiState.feedbackMessage
            if (bannerMsg != null) {
                val isErr = uiState.errorMessage != null
                Surface(
                    color = if (isErr) MaterialTheme.colorScheme.errorContainer else semantic.positive.copy(alpha = 0.14f),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(
                            text = bannerMsg,
                            style = MaterialTheme.typography.bodySmall,
                            color = if (isErr) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.weight(1f)
                        )
                        TextButton(onClick = onClearMessages) {
                            Text(if (isArabic) "إغلاق" else "Dismiss")
                        }
                    }
                }
            }

            TabRow(selectedTabIndex = selectedTab) {
                tabs.forEachIndexed { idx, label ->
                    Tab(
                        selected = selectedTab == idx,
                        onClick = { selectedTab = idx },
                        text = { Text(label, maxLines = 1) },
                        modifier = Modifier.testTag("rentals_tab_$idx")
                    )
                }
            }

            when (selectedTab) {
                0 -> AssetsTab(
                    assets = uiState.assets,
                    currencyMap = currencyMap,
                    isArabic = isArabic,
                    onAddClick = { showAddAssetDialog = true }
                )
                1 -> ContractsAndInstallmentsTab(
                    company = company,
                    contracts = uiState.contracts,
                    installments = uiState.installments,
                    assetMap = assetMap,
                    partyMap = partyMap,
                    currencyMap = currencyMap,
                    isArabic = isArabic,
                    isPaidPlan = isPaidPlan,
                    onCollectClick = { contract, inst -> installmentToCollect = contract to inst },
                    onSettleClick = { contract -> contractToSettle = contract },
                    onExportContractPdf = { contract ->
                        if (company != null) {
                            onExportPdfAttempt {
                                val ccy = currencyMap[contract.currencyCode]
                                val insts = uiState.installments.filter { it.contractId == contract.id }
                                val intent = DocumentExporter.exportRentalContractA4Pdf(
                                    context = context,
                                    company = company,
                                    asset = assetMap[contract.assetId],
                                    tenant = partyMap[contract.tenantPartyId],
                                    contract = contract,
                                    installments = insts,
                                    scale = ccy?.minorUnitScale ?: 2,
                                    displayScale = ccy?.displayScale ?: 2,
                                    isArabic = isArabic,
                                    includeFreeWatermark = !isPaidPlan
                                )
                                context.startActivity(Intent.createChooser(intent, if (isArabic) "مشاركة عقد الإيجار PDF" else "Share Rental Contract PDF"))
                            }
                        }
                    },
                    onExportReceipt80mm = { contract, inst ->
                        if (company != null) {
                            onExportPdfAttempt {
                                val ccy = currencyMap[contract.currencyCode]
                                val intent = DocumentExporter.exportRentalReceipt80mmPdf(
                                    context = context,
                                    company = company,
                                    asset = assetMap[contract.assetId],
                                    tenant = partyMap[contract.tenantPartyId],
                                    contract = contract,
                                    installment = inst,
                                    scale = ccy?.minorUnitScale ?: 2,
                                    displayScale = ccy?.displayScale ?: 2,
                                    isArabic = isArabic,
                                    includeFreeWatermark = !isPaidPlan
                                )
                                context.startActivity(Intent.createChooser(intent, if (isArabic) "طباعة إيصال الإيجار 80mm" else "Print 80mm Rental Receipt"))
                            }
                        }
                    },
                    onWhatsAppReminder = { contract, inst ->
                        val ccy = currencyMap[contract.currencyCode]
                        val tenantName = partyMap[contract.tenantPartyId]?.let { if (isArabic) it.nameAr else it.nameEn } ?: "-"
                        val assetName = assetMap[contract.assetId]?.nameAr ?: "-"
                        val intent = DocumentExporter.buildRentalWhatsAppReminderIntent(
                            companyName = company?.legalNameAr ?: "ميزان ERP",
                            tenantName = tenantName,
                            assetName = assetName,
                            contract = contract,
                            installment = inst,
                            scale = ccy?.minorUnitScale ?: 2,
                            displayScale = ccy?.displayScale ?: 2,
                            isArabic = isArabic
                        )
                        context.startActivity(intent)
                    }
                )
                2 -> ProfitabilityTab(
                    rows = uiState.assetProfitability,
                    currencyMap = currencyMap,
                    baseCurrency = baseCurrency,
                    isArabic = isArabic,
                    isPaidPlan = isPaidPlan,
                    onUpgradeClick = onOpenPlansScreen
                )
                3 -> MaintenanceTab(
                    logs = uiState.maintenanceLogs,
                    assetMap = assetMap,
                    currencyMap = currencyMap,
                    isArabic = isArabic,
                    onAddClick = { showAddMaintenanceDialog = true }
                )
            }
        }
    }

    // Dialog 1: Add Rentable Asset (with optional 1250 capitalization)
    if (showAddAssetDialog && company != null && baseCurrency != null) {
        AddRentalAssetDialog(
            companyId = company.id,
            branchId = activeBranchId,
            fiscalPeriodId = openPeriod?.id,
            currencies = currencies,
            fundingAccounts = fundingAccounts,
            actorUserId = actorUserId,
            isArabic = isArabic,
            onDismiss = { showAddAssetDialog = false },
            onSubmit = { cmd ->
                onCreateAssetAttempt(cmd)
                showAddAssetDialog = false
            }
        )
    }

    // Dialog 2: Create Operating or Lease-to-Own Contract
    if (showAddContractDialog && company != null && openPeriod != null && baseCurrency != null) {
        AddRentalContractDialog(
            companyId = company.id,
            branchId = activeBranchId,
            fiscalPeriodId = openPeriod.id,
            assets = uiState.assets.filter { it.status == "available" },
            parties = parties,
            currencies = currencies,
            treasuryAccounts = treasuryAccounts,
            actorUserId = actorUserId,
            isArabic = isArabic,
            isPaidPlan = isPaidPlan,
            onDismiss = { showAddContractDialog = false },
            onUpgradeRequested = {
                showAddContractDialog = false
                onOpenPlansScreen()
            },
            onSubmit = { cmd ->
                onCreateContractAttempt(cmd)
                showAddContractDialog = false
            }
        )
    }

    // Dialog 3: Collect Installment (+ optional Extra Fees)
    installmentToCollect?.let { (contract, inst) ->
        if (openPeriod != null) {
            val ccy = currencyMap[contract.currencyCode]
            CollectRentalInstallmentDialog(
                contract = contract,
                installment = inst,
                treasuryAccounts = treasuryAccounts,
                scale = ccy?.minorUnitScale ?: 2,
                displayScale = ccy?.displayScale ?: 2,
                isArabic = isArabic,
                onDismiss = { installmentToCollect = null },
                onConfirm = { treasuryId, extraFeeMinor ->
                    onCollectInstallmentAttempt(inst.id, openPeriod.id, treasuryId, extraFeeMinor)
                    installmentToCollect = null
                }
            )
        }
    }

    // Dialog 4: Settle Security Deposit & Close / Early Terminate Contract
    contractToSettle?.let { contract ->
        if (openPeriod != null) {
            val ccy = currencyMap[contract.currencyCode]
            SettleRentalContractDialog(
                contract = contract,
                treasuryAccounts = treasuryAccounts,
                scale = ccy?.minorUnitScale ?: 2,
                displayScale = ccy?.displayScale ?: 2,
                isArabic = isArabic,
                onDismiss = { contractToSettle = null },
                onConfirm = { treasuryId, refundMinor, forfeitMinor, earlyTerm, toMaint ->
                    onSettleContract(contract.id, openPeriod.id, treasuryId, refundMinor, forfeitMinor, earlyTerm, toMaint)
                    contractToSettle = null
                }
            )
        }
    }

    // Dialog 5: Record Per-Asset Maintenance Expense (5250)
    if (showAddMaintenanceDialog && openPeriod != null && baseCurrency != null) {
        AddRentalMaintenanceDialog(
            assets = uiState.assets,
            currencies = currencies,
            treasuryAccounts = treasuryAccounts,
            isArabic = isArabic,
            onDismiss = { showAddMaintenanceDialog = false },
            onConfirm = { assetId, treasuryId, category, desc, costMinor, ccy ->
                onRecordMaintenanceAttempt(assetId, openPeriod.id, treasuryId, category, desc, costMinor, ccy)
                showAddMaintenanceDialog = false
            }
        )
    }
}

@Composable
private fun AssetsTab(
    assets: List<RentalAssetEntity>,
    currencyMap: Map<String, CurrencyEntity>,
    isArabic: Boolean,
    onAddClick: () -> Unit
) {
    if (assets.isEmpty()) {
        Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Icon(Icons.Default.DirectionsCar, contentDescription = null, modifier = Modifier.size(48.dp), tint = MaterialTheme.colorScheme.primary)
                Text(
                    text = if (isArabic) "لا توجد أصول مؤجّرة بعد" else "No Rentable Assets Yet",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )
                Text(
                    text = if (isArabic) "أضف سيارات، دراجات، شقق، أو معدات للبدء بإصدار عقود الإيجار التشغيلي أو المنتهي بالتمليك."
                    else "Add vehicles, motorcycles, apartments, or equipment to start issuing rental & lease-to-own contracts.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Button(onClick = onAddClick) {
                    Text(if (isArabic) "إضافة أول أصل" else "Add First Asset")
                }
            }
        }
        return
    }

    LazyColumn(
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        items(assets, key = { it.id }) { asset ->
            val ccy = currencyMap[asset.currencyCode]
            val statusLabel = when (asset.status) {
                "available" -> if (isArabic) "متاح" else "Available"
                "rented" -> if (isArabic) "مؤجّر" else "Rented"
                "maintenance" -> if (isArabic) "صيانة" else "Maintenance"
                "owned_transferred" -> if (isArabic) "تم نقل الملكية" else "Ownership Transferred"
                else -> asset.status
            }
            val typeLabel = when (asset.assetType) {
                "vehicle" -> if (isArabic) "سيارة / مركبة" else "Vehicle"
                "real_estate" -> if (isArabic) "عقار / شقة / محل" else "Real Estate"
                "motorcycle" -> if (isArabic) "دراجة نارية" else "Motorcycle"
                "equipment" -> if (isArabic) "معدة / مولّد" else "Equipment"
                else -> if (isArabic) "أصل مخصص" else "Custom"
            }
            Card(
                shape = RoundedCornerShape(14.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f))
            ) {
                Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(asset.nameAr, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                            Text(
                                "$typeLabel • ${asset.uniqueIdentifier}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        Surface(
                            color = MaterialTheme.colorScheme.primaryContainer,
                            shape = RoundedCornerShape(20.dp)
                        ) {
                            Text(
                                text = statusLabel,
                                style = MaterialTheme.typography.labelSmall,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                            )
                        }
                    }
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(if (isArabic) "تكلفة الشراء / القيمة الدفترية:" else "Purchase / Book Value:", style = MaterialTheme.typography.bodySmall)
                        MizanAmountText(
                            amountMinor = asset.purchaseCostMinor,
                            currencyCode = asset.currencyCode,
                            minorUnitScale = ccy?.minorUnitScale ?: 2,
                            displayScale = ccy?.displayScale ?: 2,
                            fontSize = 13.sp
                        )
                    }
                    if (asset.isCapitalizedInLedger) {
                        Text(
                            text = if (isArabic) "✓ مثبت محاسبياً في حساب 1250 (أصول معدة للتأجير)" else "✓ Capitalized in GL 1250",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.primary
                        )
                    }
                }
            }
        }
        item { Spacer(Modifier.height(72.dp)) }
    }
}

@Composable
private fun ContractsAndInstallmentsTab(
    company: CompanyEntity?,
    contracts: List<RentalContractEntity>,
    installments: List<RentalInstallmentEntity>,
    assetMap: Map<String, RentalAssetEntity>,
    partyMap: Map<String, PartyEntity>,
    currencyMap: Map<String, CurrencyEntity>,
    isArabic: Boolean,
    isPaidPlan: Boolean,
    onCollectClick: (RentalContractEntity, RentalInstallmentEntity) -> Unit,
    onSettleClick: (RentalContractEntity) -> Unit,
    onExportContractPdf: (RentalContractEntity) -> Unit,
    onExportReceipt80mm: (RentalContractEntity, RentalInstallmentEntity) -> Unit,
    onWhatsAppReminder: (RentalContractEntity, RentalInstallmentEntity) -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    val today = remember { LocalDate.now().toString() }

    if (contracts.isEmpty()) {
        Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Text(
                text = if (isArabic) "لا توجد عقود إيجار بعد. اضغط (+) لإصدار عقد إيجار تشغيلي أو منتهي بالتمليك."
                else "No rental contracts yet. Tap (+) to issue an operating or lease-to-own contract.",
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        return
    }

    LazyColumn(
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        items(contracts, key = { it.id }) { contract ->
            val asset = assetMap[contract.assetId]
            val tenant = partyMap[contract.tenantPartyId]
            val ccy = currencyMap[contract.currencyCode]
            val scale = ccy?.minorUnitScale ?: 2
            val dScale = ccy?.displayScale ?: 2
            val contractInsts = installments.filter { it.contractId == contract.id }
            val nextPending = contractInsts.firstOrNull { it.status != "paid" && it.status != "waived" }
            val lastPaid = contractInsts.lastOrNull { it.status == "paid" }
            val isLto = contract.contractType == "lease_to_own"
            val progressBps = RentalAccountingMath.ownershipProgressBps(contract.paidAmountMinor, contract.rateOrTotalMinor)

            Card(
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
            ) {
                Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "${contract.contractNumber} • ${asset?.nameAr ?: contract.assetId}",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                text = "${tenant?.nameAr ?: contract.tenantPartyId} | ${if (isLto) (if (isArabic) "إيجار منتهي بالتمليك" else "Lease-to-Own") else (if (isArabic) "إيجار تشغيلي" else "Operating")}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        Surface(
                            color = if (contract.status == "owned_transferred") semantic.positive.copy(alpha = 0.15f)
                            else MaterialTheme.colorScheme.secondaryContainer,
                            shape = RoundedCornerShape(16.dp)
                        ) {
                            Text(
                                text = when (contract.status) {
                                    "active" -> if (isArabic) "نشط" else "Active"
                                    "owned_transferred" -> if (isArabic) "تملّك ✓" else "Owned ✓"
                                    "completed" -> if (isArabic) "مكتمل" else "Completed"
                                    "terminated" -> if (isArabic) "مفسوخ" else "Terminated"
                                    else -> contract.status
                                },
                                style = MaterialTheme.typography.labelSmall,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                            )
                        }
                    }

                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Column {
                            Text(if (isArabic) "المحصّل" else "Collected", style = MaterialTheme.typography.labelSmall)
                            MizanAmountText(contract.paidAmountMinor, contract.currencyCode, scale, dScale, fontSize = 13.sp, color = semantic.positive)
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            Text(if (isArabic) "قيمة العقد" else "Contract Total", style = MaterialTheme.typography.labelSmall)
                            MizanAmountText(contract.rateOrTotalMinor, contract.currencyCode, scale, dScale, fontSize = 13.sp)
                        }
                    }

                    if (isLto) {
                        val pctWhole = progressBps / 100
                        val pctFrac = progressBps % 100
                        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(
                                text = if (isArabic) "تقدم التمليك: $pctWhole.${pctFrac.toString().padStart(2, '0')}%"
                                else "Ownership Progress: $pctWhole.${pctFrac.toString().padStart(2, '0')}%",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.primary
                            )
                            LinearProgressIndicator(
                                progress = { progressBps / 10_000f },
                                modifier = Modifier.fillMaxWidth().height(6.dp)
                            )
                        }
                    }

                    if (contract.securityDepositMinor > 0L) {
                        val remDep = (contract.securityDepositMinor - contract.depositRefundedMinor - contract.depositForfeitedMinor).coerceAtLeast(0L)
                        Text(
                            text = if (isArabic) "التأمين المسترد المحتجز (2150): ${MoneyEngine.formatMinor(remDep, scale, dScale)} ${contract.currencyCode}"
                            else "Held Security Deposit (2150): ${MoneyEngine.formatMinor(remDep, scale, dScale)} ${contract.currencyCode}",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }

                    if (contract.guarantorName.isNotBlank()) {
                        Text(
                            text = if (isArabic) "الضامن: ${contract.guarantorName} (${contract.guarantorPhone})"
                            else "Guarantor: ${contract.guarantorName} (${contract.guarantorPhone})",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }

                    HorizontalDivider()

                    // Next Installment & Action Buttons
                    if (nextPending != null && contract.status == "active") {
                        val isOverdue = nextPending.dueDate < today
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column {
                                Text(
                                    text = if (isArabic) "القسط القادم #${nextPending.sequenceNo} (${nextPending.dueDate})"
                                    else "Next #${nextPending.sequenceNo} (${nextPending.dueDate})",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = if (isOverdue) semantic.negative else MaterialTheme.colorScheme.onSurface
                                )
                                MizanAmountText(nextPending.amountMinor, contract.currencyCode, scale, dScale, fontSize = 13.sp)
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                IconButton(onClick = { onWhatsAppReminder(contract, nextPending) }) {
                                    Icon(Icons.Default.Share, contentDescription = if (isArabic) "تذكير واتساب" else "WhatsApp Reminder")
                                }
                                Button(
                                    onClick = { onCollectClick(contract, nextPending) },
                                    modifier = Modifier.testTag("collect_rental_inst_${nextPending.id}")
                                ) {
                                    Icon(Icons.Default.Payments, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text(if (isArabic) "تحصيل" else "Collect")
                                }
                            }
                        }
                    }

                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        item {
                            OutlinedButton(onClick = { onExportContractPdf(contract) }) {
                                Icon(Icons.Default.PictureAsPdf, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(if (isArabic) "عقد PDF" else "Contract PDF")
                            }
                        }
                        if (lastPaid != null) {
                            item {
                                OutlinedButton(onClick = { onExportReceipt80mm(contract, lastPaid) }) {
                                    Icon(Icons.Default.Print, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text(if (isArabic) "سند 80mm" else "80mm Receipt")
                                }
                            }
                        }
                        if (contract.status == "active") {
                            item {
                                OutlinedButton(onClick = { onSettleClick(contract) }) {
                                    Text(if (isArabic) "إنهاء / تسوية التأمين" else "Settle / Close")
                                }
                            }
                        }
                    }
                }
            }
        }
        item { Spacer(Modifier.height(72.dp)) }
    }
}

@Composable
private fun ProfitabilityTab(
    rows: List<AssetProfitabilitySqlRow>,
    currencyMap: Map<String, CurrencyEntity>,
    baseCurrency: CurrencyEntity?,
    isArabic: Boolean,
    isPaidPlan: Boolean,
    onUpgradeClick: () -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    if (!isPaidPlan) {
        Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Card(
                shape = RoundedCornerShape(18.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.55f))
            ) {
                Column(
                    modifier = Modifier.padding(20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Icon(Icons.Default.Lock, contentDescription = null, modifier = Modifier.size(40.dp), tint = MaterialTheme.colorScheme.primary)
                    Text(
                        text = if (isArabic) "تقارير ربحية الأسطول واسترداد رأس المال (ميزة مدفوعة)"
                        else "Fleet Profitability & Capital Recovery (Pro Feature)",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = if (isArabic) "احسب تلقائياً صافي ربح كل سيارة أو شقة أو دراجة بعد خصم الصيانة، ونسبة استرداد رأس مالها بدقة SQL الفورية."
                        else "Automatically compute per-asset net profit after maintenance and exact capital recovery ratio via SQL.",
                        style = MaterialTheme.typography.bodyMedium
                    )
                    Button(onClick = onUpgradeClick) {
                        Text(if (isArabic) "عرض خطط الاشتراك" else "View Subscription Plans")
                    }
                }
            }
        }
        return
    }

    if (rows.isEmpty()) {
        Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Text(if (isArabic) "لا توجد بيانات ربحية بعد" else "No profitability records yet")
        }
        return
    }

    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        items(rows, key = { it.assetId }) { row ->
            val ccy = currencyMap[row.currencyCode] ?: baseCurrency
            val scale = ccy?.minorUnitScale ?: 2
            val dScale = ccy?.displayScale ?: 2
            val bps = row.capitalRecoveryBps
            val pctWhole = bps / 100
            val pctFrac = kotlin.math.abs(bps % 100)

            Card(shape = RoundedCornerShape(14.dp)) {
                Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text("${row.assetNameAr} (${row.uniqueIdentifier})", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                        Text(
                            text = if (isArabic) "استرداد: $pctWhole.${pctFrac.toString().padStart(2, '0')}%" else "ROI: $pctWhole.$pctFrac%",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.Bold
                        )
                    }
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(if (isArabic) "الإيجارات المحصّلة:" else "Collected Rent:", style = MaterialTheme.typography.bodySmall)
                        MizanAmountText(row.collectedRentMinor, row.currencyCode, scale, dScale, fontSize = 12.sp, color = semantic.positive)
                    }
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(if (isArabic) "الصيانة والمصاريف (5250):" else "Maintenance (5250):", style = MaterialTheme.typography.bodySmall)
                        MizanAmountText(row.maintenanceCostMinor, row.currencyCode, scale, dScale, fontSize = 12.sp, color = semantic.negative)
                    }
                    HorizontalDivider()
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(if (isArabic) "صافي ربح الأصل:" else "Asset Net Profit:", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
                        MizanAmountText(row.netProfitMinor, row.currencyCode, scale, dScale, fontSize = 13.sp, colorBySign = true)
                    }
                }
            }
        }
    }
}

@Composable
private fun MaintenanceTab(
    logs: List<RentalMaintenanceLogEntity>,
    assetMap: Map<String, RentalAssetEntity>,
    currencyMap: Map<String, CurrencyEntity>,
    isArabic: Boolean,
    onAddClick: () -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    if (logs.isEmpty()) {
        Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Default.Build, contentDescription = null, modifier = Modifier.size(40.dp), tint = MaterialTheme.colorScheme.primary)
                Text(if (isArabic) "لم تُسجّل مصاريف صيانة بعد" else "No maintenance logs recorded yet")
                OutlinedButton(onClick = onAddClick) {
                    Text(if (isArabic) "تسجيل مصروف صيانة لأصل" else "Record Asset Maintenance")
                }
            }
        }
        return
    }

    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        items(logs, key = { it.id }) { log ->
            val asset = assetMap[log.assetId]
            val ccy = currencyMap[log.currencyCode]
            Card(shape = RoundedCornerShape(14.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(asset?.nameAr ?: log.assetId, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                        Text(log.description, style = MaterialTheme.typography.bodySmall)
                        Text("${log.expenseDate} • ${log.category}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    MizanAmountText(
                        amountMinor = log.costMinor,
                        currencyCode = log.currencyCode,
                        minorUnitScale = ccy?.minorUnitScale ?: 2,
                        displayScale = ccy?.displayScale ?: 2,
                        color = semantic.negative,
                        fontSize = 13.sp
                    )
                }
            }
        }
        item { Spacer(Modifier.height(72.dp)) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddRentalAssetDialog(
    companyId: String,
    branchId: String?,
    fiscalPeriodId: String?,
    currencies: List<CurrencyEntity>,
    fundingAccounts: List<LedgerAccountEntity>,
    actorUserId: String,
    isArabic: Boolean,
    onDismiss: () -> Unit,
    onSubmit: (CreateRentalAssetCommand) -> Unit
) {
    var assetType by remember { mutableStateOf("vehicle") }
    var nameAr by remember { mutableStateOf("") }
    var uniqueId by remember { mutableStateOf("") }
    var costText by remember { mutableStateOf("") }
    var selectedCcy by remember { mutableStateOf(currencies.firstOrNull { it.isBase } ?: currencies.first()) }
    var capitalizeInLedger by remember { mutableStateOf(true) }
    var selectedFunding by remember { mutableStateOf(fundingAccounts.firstOrNull()) }
    var fundingExpanded by remember { mutableStateOf(false) }
    var errorText by remember { mutableStateOf<String?>(null) }

    val types = listOf(
        "vehicle" to (if (isArabic) "سيارة" else "Vehicle"),
        "real_estate" to (if (isArabic) "عقار" else "Real Estate"),
        "motorcycle" to (if (isArabic) "دراجة" else "Motorcycle"),
        "equipment" to (if (isArabic) "معدة" else "Equipment"),
        "custom" to (if (isArabic) "أخرى" else "Custom")
    )

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (isArabic) "إضافة أصل قابل للتأجير" else "Add Rentable Asset") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    items(types) { (key, label) ->
                        FilterChip(
                            selected = assetType == key,
                            onClick = { assetType = key },
                            label = { Text(label) }
                        )
                    }
                }
                OutlinedTextField(
                    value = nameAr,
                    onValueChange = { nameAr = it },
                    label = { Text(if (isArabic) "اسم الأصل (مثال: تويوتا كورولا 2024)" else "Asset Name") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = uniqueId,
                    onValueChange = { uniqueId = it },
                    label = { Text(if (isArabic) "رقم اللوحة / الشاصي / الشقة / السيريال" else "Plate / Chassis / Apt / Serial") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = costText,
                    onValueChange = { costText = it },
                    label = { Text(if (isArabic) "تكلفة الشراء / القيمة الدفترية (${selectedCcy.code})" else "Purchase / Book Cost (${selectedCcy.code})") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            if (isArabic) "إثبات قيد شراء/افتتاحي في حساب 1250" else "Post Capitalization Entry to 1250",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold
                        )
                        Text(
                            if (isArabic) "موصى به لعقود التمليك حتى يُقفل 1250 بدقة عند نقل الملكية" else "Recommended for Lease-to-Own derecognition",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Switch(checked = capitalizeInLedger, onCheckedChange = { capitalizeInLedger = it })
                }
                if (capitalizeInLedger && fundingAccounts.isNotEmpty()) {
                    ExposedDropdownMenuBox(expanded = fundingExpanded, onExpandedChange = { fundingExpanded = it }) {
                        OutlinedTextField(
                            value = selectedFunding?.let { "${it.code} - ${if (isArabic) it.nameAr else it.nameEn}" } ?: "",
                            onValueChange = {},
                            readOnly = true,
                            label = { Text(if (isArabic) "حساب التمويل / الدفع (صندوق / رأس مال)" else "Funding Account") },
                            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = fundingExpanded) },
                            modifier = Modifier.fillMaxWidth().menuAnchor(MenuAnchorType.PrimaryNotEditable)
                        )
                        ExposedDropdownMenu(expanded = fundingExpanded, onDismissRequest = { fundingExpanded = false }) {
                            fundingAccounts.forEach { acc ->
                                DropdownMenuItem(
                                    text = { Text("${acc.code} - ${if (isArabic) acc.nameAr else acc.nameEn}") },
                                    onClick = { selectedFunding = acc; fundingExpanded = false }
                                )
                            }
                        }
                    }
                }
                if (errorText != null) {
                    Text(errorText!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            Button(onClick = {
                val costMinor = runCatching { MoneyEngine.parseMajorToMinor(costText.trim().ifBlank { "0" }, selectedCcy.minorUnitScale) }.getOrElse { -1L }
                if (nameAr.isBlank() || uniqueId.isBlank() || costMinor < 0L) {
                    errorText = if (isArabic) "أدخل اسم الأصل والمعرّف الفريد وتكلفة صالحة" else "Enter valid name, identifier, and cost"
                    return@Button
                }
                onSubmit(
                    CreateRentalAssetCommand(
                        companyId = companyId,
                        branchId = branchId,
                        fiscalPeriodId = fiscalPeriodId,
                        assetType = assetType,
                        nameAr = nameAr.trim(),
                        nameEn = nameAr.trim(),
                        uniqueIdentifier = uniqueId.trim(),
                        currencyCode = selectedCcy.code,
                        purchaseCostMinor = costMinor,
                        capitalizeInLedger = capitalizeInLedger && costMinor > 0L,
                        fundingLedgerAccountId = selectedFunding?.id,
                        actorUserId = actorUserId
                    )
                )
            }) {
                Text(if (isArabic) "حفظ الأصل" else "Save Asset")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(if (isArabic) "إلغاء" else "Cancel") } }
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddRentalContractDialog(
    companyId: String,
    branchId: String?,
    fiscalPeriodId: String,
    assets: List<RentalAssetEntity>,
    parties: List<PartyEntity>,
    currencies: List<CurrencyEntity>,
    treasuryAccounts: List<LedgerAccountEntity>,
    actorUserId: String,
    isArabic: Boolean,
    isPaidPlan: Boolean,
    onDismiss: () -> Unit,
    onUpgradeRequested: () -> Unit,
    onSubmit: (CreateRentalContractCommand) -> Unit
) {
    var contractType by remember { mutableStateOf("operating") }
    var billingCycle by remember { mutableStateOf("monthly") }
    var selectedAsset by remember { mutableStateOf(assets.firstOrNull()) }
    var selectedTenant by remember { mutableStateOf(parties.firstOrNull { it.partyType != "supplier" } ?: parties.firstOrNull()) }
    var selectedCcy by remember { mutableStateOf(currencies.firstOrNull { it.isBase } ?: currencies.first()) }
    var selectedTreasury by remember { mutableStateOf(treasuryAccounts.firstOrNull()) }
    var rateOrTotalText by remember { mutableStateOf("") }
    var downPaymentText by remember { mutableStateOf("0") }
    var balloonText by remember { mutableStateOf("0") }
    var depositText by remember { mutableStateOf("0") }
    var installmentsText by remember { mutableStateOf("12") }
    var guarantorName by remember { mutableStateOf("") }
    var guarantorId by remember { mutableStateOf("") }
    var guarantorPhone by remember { mutableStateOf("") }
    var assetExp by remember { mutableStateOf(false) }
    var tenantExp by remember { mutableStateOf(false) }
    var errorText by remember { mutableStateOf<String?>(null) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (isArabic) "إصدار عقد إيجار جديد" else "Create Rental Contract") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = contractType == "operating",
                        onClick = { contractType = "operating" },
                        label = { Text(if (isArabic) "إيجار تشغيلي" else "Operating") }
                    )
                    FilterChip(
                        selected = contractType == "lease_to_own",
                        onClick = {
                            if (isPaidPlan) contractType = "lease_to_own" else onUpgradeRequested()
                        },
                        label = {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                if (!isPaidPlan) Icon(Icons.Default.Lock, contentDescription = null, modifier = Modifier.size(14.dp))
                                Text(if (isArabic) "منتهي بالتمليك" else "Lease-to-Own")
                            }
                        }
                    )
                }

                if (assets.isEmpty() || parties.isEmpty() || selectedTreasury == null) {
                    Text(
                        text = if (isArabic) "تأكد من وجود أصل متاح ومستأجر (عميل) واحد على الأقل قبل إنشاء العقد."
                        else "Make sure at least one available asset and tenant (customer) exist first.",
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodySmall
                    )
                } else {
                    ExposedDropdownMenuBox(expanded = assetExp, onExpandedChange = { assetExp = it }) {
                        OutlinedTextField(
                            value = selectedAsset?.let { "${it.nameAr} (${it.uniqueIdentifier})" } ?: "",
                            onValueChange = {},
                            readOnly = true,
                            label = { Text(if (isArabic) "الأصل المتاح" else "Available Asset") },
                            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = assetExp) },
                            modifier = Modifier.fillMaxWidth().menuAnchor(MenuAnchorType.PrimaryNotEditable)
                        )
                        ExposedDropdownMenu(expanded = assetExp, onDismissRequest = { assetExp = false }) {
                            assets.forEach { a ->
                                DropdownMenuItem(
                                    text = { Text("${a.nameAr} (${a.uniqueIdentifier})") },
                                    onClick = { selectedAsset = a; assetExp = false }
                                )
                            }
                        }
                    }

                    ExposedDropdownMenuBox(expanded = tenantExp, onExpandedChange = { tenantExp = it }) {
                        OutlinedTextField(
                            value = selectedTenant?.let { if (isArabic) it.nameAr else it.nameEn } ?: "",
                            onValueChange = {},
                            readOnly = true,
                            label = { Text(if (isArabic) "المستأجر" else "Tenant") },
                            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = tenantExp) },
                            modifier = Modifier.fillMaxWidth().menuAnchor(MenuAnchorType.PrimaryNotEditable)
                        )
                        ExposedDropdownMenu(expanded = tenantExp, onDismissRequest = { tenantExp = false }) {
                            parties.forEach { p ->
                                DropdownMenuItem(
                                    text = { Text(if (isArabic) p.nameAr else p.nameEn) },
                                    onClick = { selectedTenant = p; tenantExp = false }
                                )
                            }
                        }
                    }

                    OutlinedTextField(
                        value = rateOrTotalText,
                        onValueChange = { rateOrTotalText = it },
                        label = {
                            Text(
                                if (contractType == "lease_to_own") {
                                    if (isArabic) "إجمالي قيمة عقد التمليك (${selectedCcy.code})" else "Total Lease-to-Own Value (${selectedCcy.code})"
                                } else {
                                    if (isArabic) "قيمة الإيجار الدوري (${selectedCcy.code})" else "Periodic Rent (${selectedCcy.code})"
                                }
                            )
                        },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )

                    OutlinedTextField(
                        value = installmentsText,
                        onValueChange = { installmentsText = it },
                        label = { Text(if (isArabic) "عدد الدفعات / الأقساط" else "Number of Installments") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )

                    if (contractType == "lease_to_own") {
                        OutlinedTextField(
                            value = downPaymentText,
                            onValueChange = { downPaymentText = it },
                            label = { Text(if (isArabic) "الدفعة المقدمة (اختياري)" else "Down Payment") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        OutlinedTextField(
                            value = balloonText,
                            onValueChange = { balloonText = it },
                            label = { Text(if (isArabic) "دفعة التمليك الأخيرة (اختياري)" else "Final Balloon Payment") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                    } else {
                        OutlinedTextField(
                            value = depositText,
                            onValueChange = { depositText = it },
                            label = { Text(if (isArabic) "التأمين المسترد - أمانة 2150 (اختياري)" else "Refundable Security Deposit (2150)") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                    }

                    OutlinedTextField(
                        value = guarantorName,
                        onValueChange = { guarantorName = it },
                        label = { Text(if (isArabic) "اسم الضامن / الكفيل (اختياري)" else "Guarantor Name (Optional)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    if (guarantorName.isNotBlank()) {
                        OutlinedTextField(
                            value = guarantorId,
                            onValueChange = { guarantorId = it },
                            label = { Text(if (isArabic) "رقم هوية الضامن" else "Guarantor National ID") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        OutlinedTextField(
                            value = guarantorPhone,
                            onValueChange = { guarantorPhone = it },
                            label = { Text(if (isArabic) "هاتف الضامن" else "Guarantor Phone") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                }
                if (errorText != null) {
                    Text(errorText!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            Button(
                enabled = selectedAsset != null && selectedTenant != null && selectedTreasury != null,
                onClick = {
                    val scale = selectedCcy.minorUnitScale
                    val totalMinor = runCatching { MoneyEngine.parseMajorToMinor(rateOrTotalText.trim(), scale) }.getOrElse { -1L }
                    val downMinor = runCatching { MoneyEngine.parseMajorToMinor(downPaymentText.trim().ifBlank { "0" }, scale) }.getOrElse { 0L }
                    val balloonMinor = runCatching { MoneyEngine.parseMajorToMinor(balloonText.trim().ifBlank { "0" }, scale) }.getOrElse { 0L }
                    val depositMinor = runCatching { MoneyEngine.parseMajorToMinor(depositText.trim().ifBlank { "0" }, scale) }.getOrElse { 0L }
                    val count = installmentsText.trim().toIntOrNull()?.coerceIn(1, 120) ?: 1
                    if (totalMinor <= 0L) {
                        errorText = if (isArabic) "أدخل قيمة صحيحة أكبر من الصفر" else "Enter a valid positive amount"
                        return@Button
                    }
                    onSubmit(
                        CreateRentalContractCommand(
                            companyId = companyId,
                            branchId = branchId,
                            fiscalPeriodId = fiscalPeriodId,
                            assetId = selectedAsset!!.id,
                            tenantPartyId = selectedTenant!!.id,
                            contractType = contractType,
                            billingCycle = billingCycle,
                            autoRenew = false,
                            currencyCode = selectedCcy.code,
                            rateOrTotalMinor = totalMinor,
                            downPaymentMinor = if (contractType == "lease_to_own") downMinor else 0L,
                            balloonPaymentMinor = if (contractType == "lease_to_own") balloonMinor else 0L,
                            securityDepositMinor = if (contractType == "operating") depositMinor else 0L,
                            installmentCount = count,
                            startDateIso = LocalDate.now().toString(),
                            treasuryLedgerAccountId = selectedTreasury!!.id,
                            guarantorName = guarantorName.trim(),
                            guarantorNationalId = guarantorId.trim(),
                            guarantorPhone = guarantorPhone.trim(),
                            notes = "",
                            actorUserId = actorUserId
                        )
                    )
                }
            ) {
                Text(if (isArabic) "إصدار العقد" else "Issue Contract")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(if (isArabic) "إلغاء" else "Cancel") } }
    )
}

@Composable
private fun CollectRentalInstallmentDialog(
    contract: RentalContractEntity,
    installment: RentalInstallmentEntity,
    treasuryAccounts: List<LedgerAccountEntity>,
    scale: Int,
    displayScale: Int,
    isArabic: Boolean,
    onDismiss: () -> Unit,
    onConfirm: (treasuryId: String, extraFeeMinor: Long) -> Unit
) {
    var extraFeeText by remember { mutableStateOf("0") }
    val treasury = treasuryAccounts.firstOrNull()
    val amtStr = "${MoneyEngine.formatMinor(installment.amountMinor, scale, displayScale)} ${contract.currencyCode}"

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (isArabic) "تحصيل القسط #${installment.sequenceNo}" else "Collect Installment #${installment.sequenceNo}") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(if (isArabic) "العقد: ${contract.contractNumber} | المبلغ الأساسي: $amtStr" else "Contract ${contract.contractNumber} | Due: $amtStr")
                OutlinedTextField(
                    value = extraFeeText,
                    onValueChange = { extraFeeText = it },
                    label = { Text(if (isArabic) "رسوم إضافية (تأخير / كيلومتر زائد / ماء وكهرباء)" else "Extra Fees (Late / Km / Utilities)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        },
        confirmButton = {
            Button(
                enabled = treasury != null,
                onClick = {
                    val extraMinor = runCatching { MoneyEngine.parseMajorToMinor(extraFeeText.trim().ifBlank { "0" }, scale) }.getOrElse { 0L }.coerceAtLeast(0L)
                    onConfirm(treasury!!.id, extraMinor)
                }
            ) {
                Text(if (isArabic) "تأكيد التحصيل والترحيل" else "Confirm & Post")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(if (isArabic) "إلغاء" else "Cancel") } }
    )
}

@Composable
private fun SettleRentalContractDialog(
    contract: RentalContractEntity,
    treasuryAccounts: List<LedgerAccountEntity>,
    scale: Int,
    displayScale: Int,
    isArabic: Boolean,
    onDismiss: () -> Unit,
    onConfirm: (treasuryId: String, refundMinor: Long, forfeitMinor: Long, earlyTerm: Boolean, toMaint: Boolean) -> Unit
) {
    val remDeposit = (contract.securityDepositMinor - contract.depositRefundedMinor - contract.depositForfeitedMinor).coerceAtLeast(0L)
    var refundText by remember { mutableStateOf(MoneyEngine.formatMinor(remDeposit, scale, scale).replace(",", "")) }
    var forfeitText by remember { mutableStateOf("0") }
    var earlyTerm by remember { mutableStateOf(false) }
    var toMaint by remember { mutableStateOf(false) }
    var errorText by remember { mutableStateOf<String?>(null) }
    val treasury = treasuryAccounts.firstOrNull()

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (isArabic) "إنهاء العقد وتسوية التأمين" else "Close Contract & Settle Deposit") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = if (isArabic) "رصيد التأمين المسترد (2150): ${MoneyEngine.formatMinor(remDeposit, scale, displayScale)} ${contract.currencyCode}"
                    else "Held Security Deposit (2150): ${MoneyEngine.formatMinor(remDeposit, scale, displayScale)} ${contract.currencyCode}",
                    fontWeight = FontWeight.SemiBold
                )
                if (remDeposit > 0L) {
                    OutlinedTextField(
                        value = refundText,
                        onValueChange = { refundText = it },
                        label = { Text(if (isArabic) "المبلغ المُعاد للمستأجر" else "Refund to Tenant") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = forfeitText,
                        onValueChange = { forfeitText = it },
                        label = { Text(if (isArabic) "مقاصة أضرار / متأخرات (إيراد 4150)" else "Forfeited for Damages (4150)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = earlyTerm, onCheckedChange = { earlyTerm = it })
                    Text(if (isArabic) "فسخ مبكر وإلغاء الأقساط المتبقية" else "Early termination (waive future installments)")
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = toMaint, onCheckedChange = { toMaint = it })
                    Text(if (isArabic) "تحويل الأصل لحالة الصيانة بدلاً من متاح" else "Send asset to Maintenance instead of Available")
                }
                if (errorText != null) {
                    Text(errorText!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            Button(
                enabled = treasury != null,
                onClick = {
                    val refMinor = if (remDeposit == 0L) 0L else runCatching { MoneyEngine.parseMajorToMinor(refundText.trim().ifBlank { "0" }, scale) }.getOrElse { -1L }
                    val forfMinor = if (remDeposit == 0L) 0L else runCatching { MoneyEngine.parseMajorToMinor(forfeitText.trim().ifBlank { "0" }, scale) }.getOrElse { -1L }
                    if (refMinor < 0L || forfMinor < 0L || refMinor + forfMinor != remDeposit) {
                        errorText = if (isArabic) "يجب أن يساوي مجموع المُعاد والمقاصة رصيد التأمين بالضبط" else "Refund + Forfeit must equal remaining deposit"
                        return@Button
                    }
                    onConfirm(treasury!!.id, refMinor, forfMinor, earlyTerm, toMaint)
                }
            ) {
                Text(if (isArabic) "تأكيد التسوية" else "Confirm Settlement")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(if (isArabic) "إلغاء" else "Cancel") } }
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddRentalMaintenanceDialog(
    assets: List<RentalAssetEntity>,
    currencies: List<CurrencyEntity>,
    treasuryAccounts: List<LedgerAccountEntity>,
    isArabic: Boolean,
    onDismiss: () -> Unit,
    onConfirm: (assetId: String, treasuryId: String, category: String, desc: String, costMinor: Long, ccy: String) -> Unit
) {
    var selectedAsset by remember { mutableStateOf(assets.firstOrNull()) }
    var selectedCcy by remember { mutableStateOf(currencies.firstOrNull { it.isBase } ?: currencies.first()) }
    val treasury = treasuryAccounts.firstOrNull()
    var category by remember { mutableStateOf("maintenance") }
    var description by remember { mutableStateOf("") }
    var costText by remember { mutableStateOf("") }
    var assetExp by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (isArabic) "تسجيل مصروف صيانة وتشغيل أصل (5250)" else "Record Asset Maintenance (5250)") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (assets.isEmpty() || treasury == null) {
                    Text(if (isArabic) "أضف أصلاً مؤجراً أولاً" else "Add a rental asset first")
                } else {
                    ExposedDropdownMenuBox(expanded = assetExp, onExpandedChange = { assetExp = it }) {
                        OutlinedTextField(
                            value = selectedAsset?.nameAr ?: "",
                            onValueChange = {},
                            readOnly = true,
                            label = { Text(if (isArabic) "الأصل" else "Asset") },
                            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = assetExp) },
                            modifier = Modifier.fillMaxWidth().menuAnchor(MenuAnchorType.PrimaryNotEditable)
                        )
                        ExposedDropdownMenu(expanded = assetExp, onDismissRequest = { assetExp = false }) {
                            assets.forEach { a ->
                                DropdownMenuItem(text = { Text(a.nameAr) }, onClick = { selectedAsset = a; assetExp = false })
                            }
                        }
                    }
                    OutlinedTextField(
                        value = description,
                        onValueChange = { description = it },
                        label = { Text(if (isArabic) "البيان (تغيير زيت / قطع غيار / تجديد تأمين)" else "Description") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = costText,
                        onValueChange = { costText = it },
                        label = { Text(if (isArabic) "التكلفة (${selectedCcy.code})" else "Cost (${selectedCcy.code})") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            }
        },
        confirmButton = {
            Button(
                enabled = selectedAsset != null && treasury != null && description.isNotBlank(),
                onClick = {
                    val costMinor = runCatching { MoneyEngine.parseMajorToMinor(costText.trim(), selectedCcy.minorUnitScale) }.getOrElse { 0L }
                    if (costMinor > 0L) {
                        onConfirm(selectedAsset!!.id, treasury!!.id, category, description.trim(), costMinor, selectedCcy.code)
                    }
                }
            ) {
                Text(if (isArabic) "ترحيل المصروف" else "Post Expense")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(if (isArabic) "إلغاء" else "Cancel") } }
    )
}
