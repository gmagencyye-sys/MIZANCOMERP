package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.AccountBalanceWallet
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.BusinessCenter
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import com.example.domain.model.DepreciationMethod
import com.example.domain.model.PostVoucherCommand
import com.example.domain.model.VoucherType
import com.example.domain.money.MoneyEngine
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanEmptyState
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.MizanUiState
import java.time.LocalDate
import java.time.YearMonth
import java.util.UUID

import android.content.Intent
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.PictureAsPdf
import androidx.compose.material.icons.filled.Print
import androidx.compose.ui.platform.LocalContext
import com.example.domain.export.DocumentExporter
import com.example.ui.viewmodel.Batch3CloudViewModel
import com.example.ui.viewmodel.DocumentAttachmentsViewModel
import com.example.ui.viewmodel.ThermalPrinterViewModel
import com.example.ui.viewmodel.VoucherEditorViewModel

@Composable
fun TreasuryAssetsScreen(
    state: MizanUiState,
    strings: MizanStrings,
    onPostVoucher: (PostVoucherCommand, () -> Unit) -> Unit,
    onReconcileBank: (String, String, Long, () -> Unit) -> Unit,
    onRegisterAsset: (String, String, String, String, String, String, Long, Long, Int, DepreciationMethod, String, String, String, String, String, () -> Unit) -> Unit,
    onRunDepreciation: (String, String, String, String) -> Unit,
    onDisposeAsset: (String, String, String, Long, String, () -> Unit) -> Unit,
    voucherEditorViewModel: VoucherEditorViewModel? = null,
    thermalPrinterViewModel: ThermalPrinterViewModel? = null,
    documentAttachmentsViewModel: DocumentAttachmentsViewModel? = null,
    batch3CloudViewModel: Batch3CloudViewModel? = null,
    userUid: String = ""
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    var selectedTab by remember { mutableIntStateOf(0) }
    var showNewVoucher by remember { mutableStateOf(false) }
    var showNewRecon by remember { mutableStateOf(false) }
    var showNewAsset by remember { mutableStateOf(false) }
    var showBatch3Cloud by rememberSaveable { mutableStateOf(false) }
    var voucherForAttachments by remember { mutableStateOf<com.example.data.local.entity.VoucherEntity?>(null) }
    var assetToDispose by remember { mutableStateOf<com.example.data.local.entity.FixedAssetEntity?>(null) }

    val openPeriod = state.core.fiscalPeriods.firstOrNull { it.status == "open" }
    val treasuryMap = remember(state.commercial.treasuryAccounts) { state.commercial.treasuryAccounts.associateBy { it.id } }
    val partyMap = remember(state.commercial.parties) { state.commercial.parties.associateBy { it.id } }
    val currencyMap = remember(state.core.currencies) { state.core.currencies.associateBy { it.code } }

    Scaffold(
        floatingActionButton = {
            if (selectedTab != 0) {
                FloatingActionButton(
                    onClick = {
                        when (selectedTab) {
                            1 -> showNewVoucher = true
                            2 -> showNewRecon = true
                            3 -> showNewAsset = true
                        }
                    },
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary,
                    modifier = Modifier.testTag("fab_treasury_action")
                ) {
                    Icon(Icons.Default.Add, contentDescription = strings.newVoucher)
                }
            }
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .testTag("treasury_assets_screen")
        ) {
            ScrollableTabRow(selectedTabIndex = selectedTab, edgePadding = 12.dp) {
                Tab(selected = selectedTab == 0, onClick = { selectedTab = 0 }, text = { Text(strings.treasuryTab) })
                Tab(selected = selectedTab == 1, onClick = { selectedTab = 1 }, text = { Text("${strings.vouchersTab} (${state.commercial.vouchers.size})") })
                Tab(selected = selectedTab == 2, onClick = { selectedTab = 2 }, text = { Text(strings.reconTab) })
                Tab(selected = selectedTab == 3, onClick = { selectedTab = 3 }, text = { Text("${strings.assetsTab} (${state.commercial.fixedAssets.size})") })
            }

            if (batch3CloudViewModel != null) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.End
                ) {
                    FilledTonalButton(
                        onClick = { showBatch3Cloud = true },
                        modifier = Modifier.testTag("btn_open_batch3_treasury_cloud")
                    ) {
                        Text(strings.pick("الخزينة والأصول السحابية (V1.0)", "Cloud Treasury & Assets (V1.0)"))
                    }
                }
            }

            if (showBatch3Cloud && batch3CloudViewModel != null) {
                Dialog(onDismissRequest = { showBatch3Cloud = false }) {
                    Surface(shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxSize()) {
                        Batch3CloudScreen(
                            company = state.activeCompany,
                            accountingEntityId = state.activeCompany?.cloudWorkspaceId.orEmpty(),
                            userUid = userUid,
                            isArabic = state.isArabic,
                            viewModel = batch3CloudViewModel,
                            initialTab = if (selectedTab == 3) 2 else 0,
                            onClose = { showBatch3Cloud = false }
                        )
                    }
                }
            }

            when (selectedTab) {
                // 0: Cashboxes & Banks
                0 -> {
                    LazyColumn(
                        contentPadding = PaddingValues(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        items(state.commercial.treasuryAccounts, key = { it.id }) { trs ->
                            val tbRow = state.trialBalance.firstOrNull { it.accountId == trs.ledgerAccountId }
                            Card(
                                shape = RoundedCornerShape(16.dp),
                                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(16.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                                        Icon(
                                            imageVector = if (trs.accountKind == "bank") Icons.Default.AccountBalance else Icons.Default.AccountBalanceWallet,
                                            contentDescription = null,
                                            tint = MaterialTheme.colorScheme.primary
                                        )
                                        Column {
                                            Text(
                                                text = if (state.isArabic) trs.nameAr else trs.nameEn,
                                                style = MaterialTheme.typography.titleSmall
                                            )
                                            Text(
                                                text = trs.ibanOrAccountNo,
                                                style = MizanMonoNumericStyle.copy(fontSize = 11.sp),
                                                color = MaterialTheme.colorScheme.onSurfaceVariant
                                            )
                                        }
                                    }
                                    MizanAmountText(
                                        amountMinor = tbRow?.netBalanceMinor ?: 0L,
                                        currencyCode = trs.currencyCode,
                                        minorUnitScale = tbRow?.minorUnitScale ?: 2,
                                        fontSize = 16.sp,
                                        colorBySign = true
                                    )
                                }
                            }
                        }
                    }
                }

                // 1: Vouchers
                1 -> {
                    LazyColumn(
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 88.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        items(state.commercial.vouchers, key = { it.id }) { v ->
                            val trs = treasuryMap[v.treasuryAccountId]
                            Card(
                                shape = RoundedCornerShape(16.dp),
                                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                            ) {
                                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                            Text(v.voucherNumber, style = MizanMonoNumericStyle.copy(fontSize = 13.sp), color = MaterialTheme.colorScheme.primary)
                                            MizanStatusBadge(
                                                label = strings.voucherTypeLabel(v.voucherType),
                                                containerColor = MaterialTheme.colorScheme.secondaryContainer,
                                                contentColor = MaterialTheme.colorScheme.onSecondaryContainer
                                            )
                                        }
                                        Text(v.voucherDate, style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                    Text(v.description, style = MaterialTheme.typography.bodyMedium)
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                        Text(
                                            text = trs?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: v.treasuryAccountId,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            modifier = Modifier.weight(1f)
                                        )
                                        MizanAmountText(v.amountMinor, v.currencyCode, fontSize = 14.sp)
                                        Spacer(Modifier.width(6.dp))
                                        OutlinedButton(
                                            onClick = {
                                                val company = state.activeCompany ?: return@OutlinedButton
                                                val cur = currencyMap[v.currencyCode]
                                                val tCur = v.targetCurrencyCode?.let { currencyMap[it] } ?: cur
                                                val trsName = trs?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: v.treasuryAccountId
                                                val targetTrsName = v.targetTreasuryAccountId?.let { tid ->
                                                    treasuryMap[tid]?.let { if (state.isArabic) it.nameAr else it.nameEn }
                                                }
                                                val pName = v.partyId?.let { pid ->
                                                    partyMap[pid]?.let { if (state.isArabic) it.nameAr else it.nameEn }
                                                }
                                                val launchPdf: (List<com.example.data.local.entity.VoucherLineEntity>, List<com.example.data.local.entity.PaymentAllocationEntity>) -> Unit = { vLines, vAllocs ->
                                                    val intent = DocumentExporter.exportVoucherPdf(
                                                        context = context,
                                                        company = company,
                                                        voucher = v,
                                                        lines = vLines,
                                                        allocations = vAllocs,
                                                        partyName = pName,
                                                        treasuryName = trsName,
                                                        targetTreasuryName = targetTrsName,
                                                        scale = cur?.minorUnitScale ?: 2,
                                                        displayScale = cur?.displayScale ?: cur?.minorUnitScale ?: 2,
                                                        targetScale = tCur?.minorUnitScale ?: 2,
                                                        targetDisplayScale = tCur?.displayScale ?: tCur?.minorUnitScale ?: 2,
                                                        isArabic = state.isArabic
                                                    )
                                                    context.startActivity(Intent.createChooser(intent, strings.pick("طباعة السند PDF", "Export Voucher PDF")))
                                                }
                                                if (voucherEditorViewModel != null) {
                                                    voucherEditorViewModel.loadVoucherExportData(state.activeCompanyId, v.id, launchPdf)
                                                } else {
                                                    launchPdf(emptyList(), emptyList())
                                                }
                                            },
                                            modifier = Modifier.testTag("btn_voucher_pdf_${v.voucherNumber}")
                                        ) {
                                            Icon(Icons.Default.PictureAsPdf, contentDescription = strings.pick("PDF", "PDF"), modifier = Modifier.size(15.dp))
                                        }
                                    }
                                    if (thermalPrinterViewModel != null || documentAttachmentsViewModel != null) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            if (thermalPrinterViewModel != null) {
                                                OutlinedButton(
                                                    onClick = {
                                                        val company = state.activeCompany ?: return@OutlinedButton
                                                        val cur = currencyMap[v.currencyCode]
                                                        val trsName = trs?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: v.treasuryAccountId
                                                        val pName = v.partyId?.let { pid -> partyMap[pid]?.let { if (state.isArabic) it.nameAr else it.nameEn } }
                                                        val doThermal: (List<com.example.data.local.entity.VoucherLineEntity>) -> Unit = { vLines ->
                                                            thermalPrinterViewModel.printVoucher(
                                                                context = context,
                                                                company = company,
                                                                voucher = v,
                                                                lines = vLines,
                                                                scale = cur?.minorUnitScale ?: 2,
                                                                displayScale = cur?.displayScale ?: cur?.minorUnitScale ?: 2,
                                                                treasuryName = trsName,
                                                                partyName = pName,
                                                                isArabic = state.isArabic,
                                                                isReprint = true
                                                            )
                                                        }
                                                        if (voucherEditorViewModel != null) {
                                                            voucherEditorViewModel.loadVoucherExportData(state.activeCompanyId, v.id) { vLines, _ ->
                                                                doThermal(vLines)
                                                            }
                                                        } else {
                                                            doThermal(emptyList())
                                                        }
                                                    },
                                                    modifier = Modifier.weight(1f).testTag("btn_voucher_thermal_${v.voucherNumber}")
                                                ) {
                                                    Icon(Icons.Default.Print, contentDescription = null, modifier = Modifier.size(15.dp))
                                                    Spacer(Modifier.width(4.dp))
                                                    Text(strings.pick("طباعة حرارية", "Thermal"), maxLines = 1)
                                                }
                                            }
                                            if (documentAttachmentsViewModel != null) {
                                                OutlinedButton(
                                                    onClick = { voucherForAttachments = v },
                                                    modifier = Modifier.weight(1f).testTag("btn_voucher_attach_${v.voucherNumber}")
                                                ) {
                                                    Icon(Icons.Default.AttachFile, contentDescription = null, modifier = Modifier.size(15.dp))
                                                    Spacer(Modifier.width(4.dp))
                                                    Text(strings.pick("مرفقات", "Attachments"), maxLines = 1)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // 2: Bank Reconciliations
                2 -> {
                    LazyColumn(
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 88.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        if (state.commercial.bankReconciliations.isEmpty()) {
                            item {
                                MizanEmptyState(
                                    icon = Icons.Default.AccountBalance,
                                    title = strings.pick("لا توجد تسويات بنكية مسجلة", "No bank reconciliations yet"),
                                    subtitle = strings.pick("اضغط + لمطابقة رصيد كشف البنك مع الرصيد الدفتري.", "Tap + to reconcile a bank statement balance against the ledger.")
                                )
                            }
                        } else {
                            items(state.commercial.bankReconciliations, key = { it.id }) { rec ->
                                val trs = treasuryMap[rec.treasuryAccountId]
                                val matched = rec.differenceMinor == 0L
                                Card(
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                                ) {
                                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(trs?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: rec.treasuryAccountId, style = MaterialTheme.typography.titleSmall)
                                            MizanStatusBadge(
                                                label = if (matched) strings.balanced else strings.pick("فرق", "Variance"),
                                                containerColor = if (matched) semantic.positiveContainer else semantic.warningContainer,
                                                contentColor = if (matched) semantic.positive else semantic.warning
                                            )
                                        }
                                        Text(rec.statementDate, style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(strings.pick("كشف البنك", "Statement"), style = MaterialTheme.typography.bodySmall)
                                            MizanAmountText(rec.statementBalanceMinor, trs?.currencyCode, fontSize = 13.sp)
                                        }
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(strings.pick("الرصيد الدفتري", "Book Balance"), style = MaterialTheme.typography.bodySmall)
                                            MizanAmountText(rec.bookBalanceMinor, trs?.currencyCode, fontSize = 13.sp)
                                        }
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(strings.pick("الفرق", "Difference"), style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold)
                                            MizanAmountText(rec.differenceMinor, trs?.currencyCode, fontSize = 13.sp, colorBySign = true)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // 3: Fixed Assets & Monthly Depreciation
                3 -> {
                    LazyColumn(
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 88.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        if (state.commercial.fixedAssets.isEmpty()) {
                            item {
                                MizanEmptyState(
                                    icon = Icons.Default.BusinessCenter,
                                    title = strings.pick("لا توجد أصول ثابتة", "No fixed assets registered"),
                                    subtitle = strings.pick("اضغط + لتسجيل أصل ثابت واحتساب الإهلاك الشهري.", "Tap + to register a fixed asset and track depreciation.")
                                )
                            }
                        } else {
                            items(state.commercial.fixedAssets, key = { it.id }) { asset ->
                                val depreciableBase = (asset.acquisitionCostMinor - asset.salvageValueMinor).coerceAtLeast(1L)
                                val progress = (asset.accumulatedDepreciationMinor.toFloat() / depreciableBase.toFloat()).coerceIn(0f, 1f)
                                val bookValue = asset.acquisitionCostMinor - asset.accumulatedDepreciationMinor
                                val runsForAsset = state.commercial.depreciationRuns.filter { it.assetId == asset.id }
                                val nextMonth = remember(runsForAsset) {
                                    val last = runsForAsset.maxOfOrNull { it.periodMonth }
                                    if (last != null) {
                                        runCatching { YearMonth.parse(last).plusMonths(1).toString() }.getOrDefault("2026-12")
                                    } else {
                                        "2026-12"
                                    }
                                }

                                Card(
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                                ) {
                                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            Text(asset.assetCode, style = MizanMonoNumericStyle.copy(fontSize = 13.sp), color = MaterialTheme.colorScheme.primary)
                                            MizanStatusBadge(
                                                label = asset.status.uppercase(),
                                                containerColor = if (asset.status == "active") semantic.positiveContainer else semantic.infoContainer,
                                                contentColor = if (asset.status == "active") semantic.positive else semantic.info
                                            )
                                        }
                                        Text(if (state.isArabic) asset.nameAr else asset.nameEn, style = MaterialTheme.typography.titleSmall)
                                        LinearProgressIndicator(
                                            progress = { progress },
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .height(6.dp)
                                        )
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Column {
                                                Text(strings.pick("التكلفة", "Cost"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                                MizanAmountText(asset.acquisitionCostMinor, asset.currencyCode, fontSize = 12.sp)
                                            }
                                            Column {
                                                Text(strings.pick("مجمع الإهلاك", "Accum. Depr."), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                                MizanAmountText(asset.accumulatedDepreciationMinor, asset.currencyCode, fontSize = 12.sp)
                                            }
                                            Column(horizontalAlignment = Alignment.End) {
                                                Text(strings.pick("القيمة الدفترية", "Book Value"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                                MizanAmountText(bookValue, asset.currencyCode, fontSize = 13.sp)
                                            }
                                        }
                                        if (asset.status == "active" && openPeriod != null) {
                                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                OutlinedButton(
                                                    onClick = { assetToDispose = asset },
                                                    modifier = Modifier.weight(1f).testTag("dispose_asset_${asset.assetCode}")
                                                ) {
                                                    Text(strings.disposeAsset, maxLines = 1)
                                                }
                                                OutlinedButton(
                                                    onClick = {
                                                        val entryDate = openPeriod.endDate
                                                        onRunDepreciation(asset.id, nextMonth, entryDate, openPeriod.id)
                                                    },
                                                    modifier = Modifier.weight(1.2f).testTag("run_depr_${asset.assetCode}")
                                                ) {
                                                    Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(16.dp))
                                                    Spacer(Modifier.width(4.dp))
                                                    Text("${strings.runDepreciation} ($nextMonth)", maxLines = 1)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    voucherForAttachments?.let { voucher ->
        if (documentAttachmentsViewModel != null) {
            DocumentAttachmentsSheet(
                state = state,
                strings = strings,
                entityType = "voucher",
                entityId = voucher.id,
                documentTitle = voucher.voucherNumber,
                attachmentsViewModel = documentAttachmentsViewModel,
                onDismiss = { voucherForAttachments = null }
            )
        }
    }

    if (showNewVoucher) {
        if (voucherEditorViewModel != null) {
            VoucherEditorSheet(
                state = state,
                strings = strings,
                voucherViewModel = voucherEditorViewModel,
                onDismiss = { showNewVoucher = false },
                onPosted = { showNewVoucher = false }
            )
        } else {
            NewVoucherDialog(
                state = state,
                strings = strings,
                onDismiss = { showNewVoucher = false },
                onSubmit = { cmd -> onPostVoucher(cmd) { showNewVoucher = false } }
            )
        }
    }

    if (showNewRecon) {
        NewReconciliationDialog(
            state = state,
            strings = strings,
            onDismiss = { showNewRecon = false },
            onSubmit = { trsId, date, stmtBal ->
                onReconcileBank(trsId, date, stmtBal) { showNewRecon = false }
            }
        )
    }

    if (showNewAsset) {
        NewFixedAssetDialog(
            state = state,
            strings = strings,
            onDismiss = { showNewAsset = false },
            onSubmit = { code, ar, en, cat, date, ccy, cost, salvage, life, method, accAsset, accAccum, accExp, accPay, periodId ->
                onRegisterAsset(code, ar, en, cat, date, ccy, cost, salvage, life, method, accAsset, accAccum, accExp, accPay, periodId) {
                    showNewAsset = false
                }
            }
        )
    }

    assetToDispose?.let { asset ->
        val cashBanks = state.commercial.treasuryAccounts.filter { it.currencyCode == asset.currencyCode }
        val assetCurrency = state.core.currencies.firstOrNull { it.code == asset.currencyCode }
        val assetScale = assetCurrency?.minorUnitScale ?: 2
        val assetDisplay = assetCurrency?.displayScale ?: assetScale
        var proceedsText by remember(asset.id) {
            val nbv = (asset.acquisitionCostMinor - asset.accumulatedDepreciationMinor).coerceAtLeast(0L)
            mutableStateOf(MoneyEngine.formatMinor(nbv, assetScale, assetDisplay).replace(",", ""))
        }
        var targetAccId by remember(asset.id) { mutableStateOf(cashBanks.firstOrNull()?.ledgerAccountId ?: "") }
        Dialog(onDismissRequest = { assetToDispose = null }) {
            Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface) {
                Column(modifier = Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("${strings.disposeAsset} — ${asset.assetCode}", style = MaterialTheme.typography.titleLarge)
                    Text(
                        text = strings.pick("سيتم إقفال تكلفة الأصل ومجمع الإهلاك وترحيل ربح/خسارة الاستبعاد تلقائياً.", "Closes asset cost & accumulated depreciation and posts ASSET-GAIN/LOSS."),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    OutlinedTextField(proceedsText, { proceedsText = it }, label = { Text("${strings.pick("قيمة البيع / المتحصلات", "Disposal Proceeds")} (${asset.currencyCode})") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    if (cashBanks.isNotEmpty()) {
                        MizanDropdownField(
                            label = strings.pick("حساب استلام المتحصلات", "Proceeds Cash/Bank Account"),
                            selectedText = cashBanks.firstOrNull { it.ledgerAccountId == targetAccId }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-",
                            options = cashBanks,
                            optionLabel = { if (state.isArabic) it.nameAr else it.nameEn },
                            onSelect = { targetAccId = it.ledgerAccountId }
                        )
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        TextButton(onClick = { assetToDispose = null }) { Text(strings.cancel) }
                        Spacer(Modifier.width(8.dp))
                        Button(
                            onClick = {
                                val p = openPeriod ?: return@Button
                                val proc = runCatching { MoneyEngine.parseMajorToMinor(proceedsText, assetScale) }.getOrDefault(0L)
                                onDisposeAsset(asset.id, p.id, p.endDate, proc, targetAccId) { assetToDispose = null }
                            },
                            enabled = openPeriod != null && targetAccId.isNotBlank()
                        ) { Text(strings.confirm) }
                    }
                }
            }
        }
    }
}

@Composable
private fun NewVoucherDialog(
    state: MizanUiState,
    strings: MizanStrings,
    onDismiss: () -> Unit,
    onSubmit: (PostVoucherCommand) -> Unit
) {
    val treasuryList = state.commercial.treasuryAccounts
    val openPeriod = state.core.fiscalPeriods.firstOrNull { it.status == "open" }
    var type by remember { mutableStateOf(VoucherType.RECEIPT) }
    var treasuryId by remember { mutableStateOf(treasuryList.firstOrNull()?.id ?: "") }
    val selectedTreasury = treasuryList.firstOrNull { it.id == treasuryId }
    val ccy = selectedTreasury?.currencyCode ?: state.baseCurrency?.code.orEmpty()
    val matchingAccounts = state.core.accounts.filter { it.isActive && it.currencyCode == ccy && it.id != selectedTreasury?.ledgerAccountId }
    var counterpartyAccId by remember { mutableStateOf(matchingAccounts.firstOrNull()?.id ?: "") }
    var targetTreasuryId by remember { mutableStateOf(treasuryList.firstOrNull { it.id != treasuryId && it.currencyCode == ccy }?.id ?: "") }
    var amountText by remember { mutableStateOf("100000") }
    var desc by remember { mutableStateOf("") }

    val date = openPeriod?.let { p ->
        val d = LocalDate.now().toString()
        if (d in p.startDate..p.endDate) d else p.endDate
    } ?: LocalDate.now().toString()

    Dialog(onDismissRequest = onDismiss) {
        Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface) {
            Column(
                modifier = Modifier
                    .verticalScroll(rememberScrollState())
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(strings.newVoucher, style = MaterialTheme.typography.titleLarge)
                MizanDropdownField(
                    label = strings.pick("نوع السند", "Voucher Type"),
                    selectedText = strings.voucherTypeLabel(type.dbValue),
                    options = VoucherType.entries,
                    optionLabel = { strings.voucherTypeLabel(it.dbValue) },
                    onSelect = { type = it }
                )
                MizanDropdownField(
                    label = strings.pick("الصندوق / البنك", "Treasury Account"),
                    selectedText = selectedTreasury?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-",
                    options = treasuryList,
                    optionLabel = { "${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})" },
                    onSelect = { treasuryId = it.id }
                )
                if (type == VoucherType.TRANSFER) {
                    val targets = treasuryList.filter { it.id != treasuryId && it.currencyCode == ccy }
                    MizanDropdownField(
                        label = strings.pick("إلى خزينة / بنك", "Target Treasury"),
                        selectedText = targets.firstOrNull { it.id == targetTreasuryId }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-",
                        options = targets,
                        optionLabel = { if (state.isArabic) it.nameAr else it.nameEn },
                        onSelect = { targetTreasuryId = it.id }
                    )
                } else {
                    MizanDropdownField(
                        label = strings.pick("الحساب المقابل", "Counterparty Account"),
                        selectedText = matchingAccounts.firstOrNull { it.id == counterpartyAccId }?.let { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" } ?: "-",
                        options = matchingAccounts,
                        optionLabel = { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" },
                        onSelect = { counterpartyAccId = it.id }
                    )
                }
                OutlinedTextField(amountText, { amountText = it }, label = { Text("${strings.pick("المبلغ", "Amount")} ($ccy)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(desc, { desc = it }, label = { Text(strings.pick("البيان", "Description")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        onClick = {
                            val ccyScale = state.core.currencies.firstOrNull { it.code == ccy }?.minorUnitScale
                                ?: state.baseCurrency?.minorUnitScale ?: 2
                            val minor = runCatching { MoneyEngine.parseMajorToMinor(amountText, ccyScale) }.getOrDefault(0L)
                            val baseCode = state.baseCurrency?.code.orEmpty()
                            val rate = if (ccy == baseCode) "1.000000" else {
                                state.core.exchangeRates.firstOrNull { it.fromCurrency == ccy && it.toCurrency == baseCode }?.rate ?: "1.000000"
                            }
                            onSubmit(
                                PostVoucherCommand(
                                    companyId = state.activeCompanyId,
                                    voucherType = type,
                                    voucherDate = date,
                                    fiscalPeriodId = openPeriod?.id ?: "",
                                    treasuryAccountId = treasuryId,
                                    targetTreasuryAccountId = if (type == VoucherType.TRANSFER) targetTreasuryId else null,
                                    counterpartyAccountId = if (type == VoucherType.TRANSFER) {
                                        treasuryList.firstOrNull { it.id == targetTreasuryId }?.ledgerAccountId ?: ""
                                    } else counterpartyAccId,
                                    currencyCode = ccy,
                                    exchangeRate = rate,
                                    amountMinor = minor,
                                    description = desc.ifBlank { strings.voucherTypeLabel(type.dbValue) },
                                    idempotencyKey = "vch-${UUID.randomUUID().toString().take(10)}",
                                    actorUserId = state.activeActorId
                                )
                            )
                        },
                        enabled = openPeriod != null && treasuryId.isNotBlank()
                    ) { Text(strings.postEntry) }
                }
            }
        }
    }
}

@Composable
private fun NewReconciliationDialog(
    state: MizanUiState,
    strings: MizanStrings,
    onDismiss: () -> Unit,
    onSubmit: (String, String, Long) -> Unit
) {
    val banks = state.commercial.treasuryAccounts
    var treasuryId by remember { mutableStateOf(banks.firstOrNull { it.accountKind == "bank" }?.id ?: banks.firstOrNull()?.id ?: "") }
    var date by remember { mutableStateOf(LocalDate.now().toString()) }
    var statementBalText by remember { mutableStateOf("") }

    Dialog(onDismissRequest = onDismiss) {
        Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface) {
            Column(modifier = Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(strings.newReconciliation, style = MaterialTheme.typography.titleLarge)
                MizanDropdownField(
                    label = strings.pick("الحساب البنكي / الصندوق", "Bank / Cash Account"),
                    selectedText = banks.firstOrNull { it.id == treasuryId }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-",
                    options = banks,
                    optionLabel = { "${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})" },
                    onSelect = { treasuryId = it.id }
                )
                OutlinedTextField(date, { date = it }, label = { Text(strings.pick("تاريخ الكشف", "Statement Date")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(statementBalText, { statementBalText = it }, label = { Text(strings.pick("رصيد كشف البنك", "Statement Balance")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        onClick = {
                            val trsCcy = banks.firstOrNull { it.id == treasuryId }?.currencyCode
                            val trsScale = state.core.currencies.firstOrNull { it.code == trsCcy }?.minorUnitScale
                                ?: state.baseCurrency?.minorUnitScale ?: 2
                            val bal = runCatching { MoneyEngine.parseMajorToMinor(statementBalText, trsScale) }.getOrDefault(0L)
                            onSubmit(treasuryId, date, bal)
                        },
                        enabled = treasuryId.isNotBlank() && statementBalText.isNotBlank()
                    ) { Text(strings.save) }
                }
            }
        }
    }
}

@Composable
private fun NewFixedAssetDialog(
    state: MizanUiState,
    strings: MizanStrings,
    onDismiss: () -> Unit,
    onSubmit: (String, String, String, String, String, String, Long, Long, Int, DepreciationMethod, String, String, String, String, String) -> Unit
) {
    val baseCode = state.baseCurrency?.code.orEmpty()
    val openPeriod = state.core.fiscalPeriods.firstOrNull { it.status == "open" }
    var code by remember { mutableStateOf("FA-00${state.commercial.fixedAssets.size + 1}") }
    var nameAr by remember { mutableStateOf("") }
    var nameEn by remember { mutableStateOf("") }
    var costText by remember { mutableStateOf("500000") }
    var salvageText by remember { mutableStateOf("50000") }
    var lifeMonthsText by remember { mutableStateOf("36") }
    var method by remember { mutableStateOf(DepreciationMethod.STRAIGHT_LINE) }

    val assetAcc = state.core.accounts.firstOrNull { it.code == "1510" }?.id
        ?: state.core.accounts.firstOrNull { it.accountType == "asset" && it.currencyCode == baseCode }?.id ?: ""
    val accumAcc = state.core.accounts.firstOrNull { it.code == "1590" }?.id ?: assetAcc
    val deprExpAcc = state.core.accounts.firstOrNull { it.code == "5210" }?.id
        ?: state.core.accounts.firstOrNull { it.accountType == "expense" && it.currencyCode == baseCode }?.id ?: ""
    val payAcc = state.commercial.treasuryAccounts.firstOrNull { it.currencyCode == baseCode }?.ledgerAccountId ?: assetAcc
    val date = openPeriod?.endDate ?: LocalDate.now().toString()

    Dialog(onDismissRequest = onDismiss) {
        Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface) {
            Column(
                modifier = Modifier
                    .verticalScroll(rememberScrollState())
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(strings.newAsset, style = MaterialTheme.typography.titleLarge)
                OutlinedTextField(code, { code = it }, label = { Text(strings.pick("رمز الأصل", "Asset Code")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(nameAr, { nameAr = it }, label = { Text(strings.pick("اسم الأصل بالعربية", "Arabic Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(nameEn, { nameEn = it }, label = { Text(strings.pick("اسم الأصل بالإنجليزية", "English Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(costText, { costText = it }, label = { Text(strings.pick("تكلفة الشراء", "Cost")) }, singleLine = true, modifier = Modifier.weight(1f))
                    OutlinedTextField(salvageText, { salvageText = it }, label = { Text(strings.pick("قيمة الخردة", "Salvage")) }, singleLine = true, modifier = Modifier.weight(1f))
                }
                OutlinedTextField(lifeMonthsText, { lifeMonthsText = it }, label = { Text(strings.pick("العمر الإنتاجي (أشهر)", "Useful Life (Months)")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                MizanDropdownField(
                    label = strings.pick("طريقة الإهلاك", "Depreciation Method"),
                    selectedText = method.name,
                    options = DepreciationMethod.entries,
                    optionLabel = { it.name },
                    onSelect = { method = it }
                )
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        onClick = {
                            val baseScale = state.baseCurrency?.minorUnitScale ?: 2
                            val cost = runCatching { MoneyEngine.parseMajorToMinor(costText, baseScale) }.getOrDefault(0L)
                            val salvage = runCatching { MoneyEngine.parseMajorToMinor(salvageText, baseScale) }.getOrDefault(0L)
                            val life = lifeMonthsText.toIntOrNull() ?: 36
                            onSubmit(code, nameAr, nameEn, "معدات", date, baseCode, cost, salvage, life, method, assetAcc, accumAcc, deprExpAcc, payAcc, openPeriod?.id ?: "")
                        },
                        enabled = code.isNotBlank() && nameAr.isNotBlank() && openPeriod != null
                    ) { Text(strings.save) }
                }
            }
        }
    }
}
