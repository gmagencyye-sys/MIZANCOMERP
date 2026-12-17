package com.example.ui.screens

import android.content.Intent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Assessment
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.GridOn
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.PictureAsPdf
import androidx.compose.material.icons.filled.TableChart
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.domain.export.DocumentExporter
import com.example.domain.export.LightweightXlsxWriter
import com.example.domain.export.ReportPngExporter
import com.example.domain.money.MoneyEngine
import com.example.domain.reports.ReportCalculator
import com.example.domain.security.RbacEngine
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanEmptyState
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.Batch3CloudViewModel
import com.example.ui.viewmodel.MizanUiState
import com.example.ui.viewmodel.ReportsViewModel
import java.time.Instant
import java.time.ZoneOffset

@Composable
fun ReportsScreen(
    state: MizanUiState,
    strings: MizanStrings,
    reportsViewModel: ReportsViewModel,
    onOpenAiAdvisor: () -> Unit = {},
    batch3CloudViewModel: Batch3CloudViewModel? = null,
    userUid: String = ""
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    val reportsState by reportsViewModel.uiState.collectAsStateWithLifecycle()
    var selectedTab by remember { mutableIntStateOf(0) }
    var showBatch3Cloud by rememberSaveable { mutableStateOf(false) }

    val postableAccounts = remember(state.core.accounts) {
        state.core.accounts.filter { it.isPostable }
    }
    LaunchedEffect(postableAccounts, reportsState.selectedAccountId) {
        val currentValid = postableAccounts.any { it.id == reportsState.selectedAccountId }
        if (!currentValid) {
            val defaultId = postableAccounts.firstOrNull()?.id ?: state.core.accounts.firstOrNull()?.id.orEmpty()
            if (defaultId.isNotBlank()) {
                reportsViewModel.selectAccount(defaultId)
            }
        }
    }

    val tabs = listOf(
        strings.trialBalance,
        strings.fxEquilibrium,
        strings.incomeStatement,
        strings.balanceSheet,
        strings.cashFlowTab,
        strings.subledgerReconTab,
        strings.accountStatement,
        strings.agingReport
    )

    val baseCur = state.baseCurrency
    val baseCode = baseCur?.code.orEmpty()
    val baseScale = baseCur?.minorUnitScale ?: 2
    val baseDisplay = baseCur?.displayScale ?: 2
    val currenciesByCode = remember(state.core.currencies) {
        state.core.currencies.associateBy { it.code }
    }

    val effectiveTrialBalance = remember(reportsState.sqlTrialBalance, state.trialBalance, reportsState.hasValidDateFilter) {
        if (reportsState.sqlTrialBalance.isNotEmpty() || reportsState.hasValidDateFilter) {
            reportsState.sqlTrialBalance
        } else {
            state.trialBalance
        }
    }
    val effectiveCashFlow = reportsState.sqlCashFlow ?: state.cashFlow
    val dateError = if (state.isArabic) reportsState.dateErrorAr else reportsState.dateErrorEn

    Column(
        modifier = Modifier
            .fillMaxSize()
            .testTag("reports_screen")
    ) {
        ScrollableTabRow(selectedTabIndex = selectedTab, edgePadding = 12.dp) {
            tabs.forEachIndexed { idx, title ->
                Tab(selected = selectedTab == idx, onClick = { selectedTab = idx }, text = { Text(title) })
            }
        }

        if (batch3CloudViewModel != null) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.End
            ) {
                FilledTonalButton(
                    onClick = { showBatch3Cloud = true },
                    modifier = Modifier.testTag("btn_open_batch3_reports_cloud")
                ) {
                    Text(strings.pick("التقارير وإغلاق الفترات السحابي (V1.0)", "Cloud Reports & Close (V1.0)"))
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
                        initialTab = 5,
                        onClose = { showBatch3Cloud = false }
                    )
                }
            }
        }

        // Export action bar (Arabic RTL PDF + UTF-8 BOM CSV — exports active SQL-filtered dataset)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            FilledTonalButton(
                onClick = {
                    val companyName = state.activeCompany?.let { if (state.isArabic) it.legalNameAr else it.legalNameEn } ?: "Mizan ERP"
                    val intent = if (selectedTab == 4 || selectedTab == 5) {
                        DocumentExporter.exportCashFlowAndReconPdf(
                            context, companyName, effectiveCashFlow, state.subledgerReconciliation, state.isArabic
                        )
                    } else {
                        DocumentExporter.exportTrialBalancePdf(
                            context, companyName, effectiveTrialBalance, state.currencyEquilibrium, state.isArabic
                        )
                    }
                    context.startActivity(Intent.createChooser(intent, strings.exportPdf))
                },
                modifier = Modifier.weight(1f).testTag("btn_export_pdf")
            ) {
                Icon(Icons.Default.PictureAsPdf, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text(strings.exportPdf)
            }
            FilledTonalButton(
                onClick = {
                    val intent = DocumentExporter.exportTrialBalanceCsv(context, effectiveTrialBalance, baseScale, baseDisplay)
                    context.startActivity(Intent.createChooser(intent, strings.exportCsv))
                },
                modifier = Modifier.weight(1f).testTag("btn_export_csv")
            ) {
                Icon(Icons.Default.TableChart, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text(strings.exportCsv)
            }
            if (RbacEngine.canUseAiFinancialAdvisor(state.activeUser)) {
                FilledTonalButton(
                    onClick = onOpenAiAdvisor,
                    modifier = Modifier.testTag("btn_reports_ai_advisor")
                ) {
                    Icon(Icons.Default.AutoAwesome, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text(strings.pick("تحليل AI", "AI"))
                }
            }
        }

        // Second Export Row: Lightweight OpenXML Excel (.xlsx) + Visual Executive PNG Snapshot ($0 local)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, end = 16.dp, bottom = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            FilledTonalButton(
                onClick = {
                    val company = state.activeCompany ?: return@FilledTonalButton
                    val intent = LightweightXlsxWriter.exportFinancialWorkbookXlsx(
                        context = context,
                        company = company,
                        trialBalance = effectiveTrialBalance,
                        incomeStatement = state.incomeStatement,
                        balanceSheet = state.balanceSheet,
                        invoices = state.commercial.invoices,
                        items = state.commercial.inventoryItems,
                        parties = state.commercial.parties,
                        baseCode = baseCode,
                        baseScale = baseScale,
                        isArabic = state.isArabic
                    )
                    context.startActivity(Intent.createChooser(intent, strings.pick("تصدير Excel (.xlsx)", "Export Excel (.xlsx)")))
                },
                modifier = Modifier.weight(1f).testTag("btn_export_xlsx")
            ) {
                Icon(Icons.Default.GridOn, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text(strings.pick("Excel (.xlsx)", "Excel (.xlsx)"), maxLines = 1)
            }
            FilledTonalButton(
                onClick = {
                    val company = state.activeCompany ?: return@FilledTonalButton
                    val rangeLabel = if (reportsState.fromDate.isNotBlank() || reportsState.toDate.isNotBlank()) {
                        "${reportsState.fromDate.ifBlank { "..." }} → ${reportsState.toDate.ifBlank { "..." }}"
                    } else {
                        strings.pick("كامل الفترة", "All Dates")
                    }
                    val intent = ReportPngExporter.exportVisualFinancialSummaryPng(
                        context = context,
                        company = company,
                        trialBalance = effectiveTrialBalance,
                        incomeStatement = state.incomeStatement,
                        balanceSheet = state.balanceSheet,
                        baseCode = baseCode,
                        baseScale = baseScale,
                        baseDisplay = baseDisplay,
                        dateRangeLabel = rangeLabel,
                        isArabic = state.isArabic
                    )
                    context.startActivity(Intent.createChooser(intent, strings.pick("مشاركة تقرير PNG", "Share Visual PNG")))
                },
                modifier = Modifier.weight(1f).testTag("btn_export_png")
            ) {
                Icon(Icons.Default.Image, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text(strings.pick("صورة PNG", "Visual PNG"), maxLines = 1)
            }
        }

        when (selectedTab) {
            // 0: Pure SQL Trial Balance (with Material 3 DatePicker & SQL-computed opening balance prior to fromDate)
            0 -> {
                val displayedRows = remember(effectiveTrialBalance) {
                    effectiveTrialBalance.filter { it.postingCount > 0 || it.openingBalanceMinor != 0L }
                }
                LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    item {
                        DateRangeFilterRow(
                            fromDate = reportsState.fromDate,
                            toDate = reportsState.toDate,
                            dateError = dateError,
                            onFromChange = reportsViewModel::setFromDate,
                            onToChange = reportsViewModel::setToDate,
                            onClear = reportsViewModel::clearDateRange,
                            strings = strings
                        )
                    }
                    if (displayedRows.isEmpty()) {
                        item {
                            MizanEmptyState(
                                Icons.Default.Assessment,
                                strings.pick("لا توجد أرصدة ضمن هذا النطاق", "No balances in this date range"),
                                strings.pick("جرّب توسيع نطاق التاريخ أو مسح الفلتر.", "Try widening the date range or clearing the filter.")
                            )
                        }
                    } else {
                        items(displayedRows, key = { it.accountId }) { row ->
                            Card(
                                shape = RoundedCornerShape(14.dp),
                                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                            ) {
                                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                        Text("${row.accountCode} — ${if (state.isArabic) row.accountNameAr else row.accountNameEn}", style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                                        MizanStatusBadge(row.currencyCode, MaterialTheme.colorScheme.secondaryContainer, MaterialTheme.colorScheme.onSecondaryContainer)
                                    }
                                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                    if (reportsState.fromDate.isNotBlank() || row.openingBalanceMinor != 0L) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(
                                                strings.pick("الرصيد الافتتاحي", "Opening Balance"),
                                                style = MaterialTheme.typography.labelSmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant
                                            )
                                            MizanAmountText(row.openingBalanceMinor, row.currencyCode, row.minorUnitScale, row.displayScale, 12.sp, colorBySign = true)
                                        }
                                    }
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Column {
                                            Text(strings.debit, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            MizanAmountText(row.totalDebitMinor, null, row.minorUnitScale, row.displayScale, 12.sp, color = semantic.positive)
                                        }
                                        Column {
                                            Text(strings.credit, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            MizanAmountText(row.totalCreditMinor, null, row.minorUnitScale, row.displayScale, 12.sp, color = semantic.negative)
                                        }
                                        Column(horizontalAlignment = Alignment.End) {
                                            Text(strings.pick(if (reportsState.hasValidDateFilter) "الرصيد الختامي" else "الصافي", if (reportsState.hasValidDateFilter) "Closing" else "Net"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            MizanAmountText(row.netBalanceMinor, row.currencyCode, row.minorUnitScale, row.displayScale, 13.sp, colorBySign = true)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // 1: SQL Currency & FX Equilibrium
            1 -> {
                LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    items(state.currencyEquilibrium, key = { it.currencyCode }) { eq ->
                        Card(shape = RoundedCornerShape(16.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
                            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Text(eq.currencyCode, style = MizanMonoNumericStyle.copy(fontSize = 18.sp), color = MaterialTheme.colorScheme.primary)
                                    MizanStatusBadge(if (eq.isBalanced) strings.balanced else strings.unbalanced, if (eq.isBalanced) semantic.positiveContainer else semantic.negativeContainer, if (eq.isBalanced) semantic.positive else semantic.negative)
                                }
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) { Text(strings.debit, style = MaterialTheme.typography.bodySmall); MizanAmountText(eq.grossDebitMinor, eq.currencyCode, eq.minorUnitScale, eq.displayScale, 13.sp) }
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) { Text(strings.credit, style = MaterialTheme.typography.bodySmall); MizanAmountText(eq.grossCreditMinor, eq.currencyCode, eq.minorUnitScale, eq.displayScale, 13.sp) }
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) { Text(strings.pick("صافي مركز الصرف", "FX Position Net"), style = MaterialTheme.typography.bodySmall); MizanAmountText(eq.fxPositionMinor, eq.currencyCode, eq.minorUnitScale, eq.displayScale, 13.sp, colorBySign = true) }
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) { Text(strings.pick("مركز الصرف بالأساس", "FX Position (Base)"), style = MaterialTheme.typography.bodySmall); MizanAmountText(eq.fxPositionBaseMinor, baseCode, baseScale, baseDisplay, 13.sp, colorBySign = true) }
                            }
                        }
                    }
                }
            }

            // 2: Income Statement
            2 -> {
                val stmt = state.incomeStatement
                LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    item {
                        Surface(shape = RoundedCornerShape(16.dp), color = if (stmt.netIncomeBaseMinor >= 0L) semantic.positiveContainer else semantic.negativeContainer) {
                            Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                Text(strings.netIncome, style = MaterialTheme.typography.titleMedium, color = if (stmt.netIncomeBaseMinor >= 0L) semantic.positive else semantic.negative)
                                MizanAmountText(stmt.netIncomeBaseMinor, stmt.baseCurrencyCode, stmt.baseScale, stmt.baseDisplayScale, 18.sp, color = if (stmt.netIncomeBaseMinor >= 0L) semantic.positive else semantic.negative)
                            }
                        }
                    }
                    item { ReportGroupCard(strings.pick("الإيرادات", "Revenues"), stmt.revenueRows.map { "${it.accountCode} ${if (state.isArabic) it.accountNameAr else it.accountNameEn}" to -it.netBaseBalanceMinor }, strings.totalRevenue, stmt.totalRevenueBaseMinor, stmt.baseCurrencyCode, stmt.baseScale, stmt.baseDisplayScale) }
                    item { ReportGroupCard(strings.pick("المصروفات والتكاليف", "Expenses & COGS"), stmt.expenseRows.map { "${it.accountCode} ${if (state.isArabic) it.accountNameAr else it.accountNameEn}" to it.netBaseBalanceMinor }, strings.pick("إجمالي المصروفات", "Total Expenses"), stmt.totalExpenseBaseMinor, stmt.baseCurrencyCode, stmt.baseScale, stmt.baseDisplayScale) }
                }
            }

            // 3: Balance Sheet
            3 -> {
                val bs = state.balanceSheet
                LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    item {
                        Surface(shape = RoundedCornerShape(14.dp), color = if (bs.isBalanced) semantic.positiveContainer else semantic.negativeContainer) {
                            Row(Modifier.fillMaxWidth().padding(14.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                Text(strings.pick("معادلة الميزانية: الأصول = الالتزامات + حقوق الملكية", "Equation: Assets = Liabilities + Equity"), style = MaterialTheme.typography.labelLarge, color = if (bs.isBalanced) semantic.positive else semantic.negative, modifier = Modifier.weight(1f))
                                MizanStatusBadge(if (bs.isBalanced) strings.balanced else strings.unbalanced, MaterialTheme.colorScheme.surface, if (bs.isBalanced) semantic.positive else semantic.negative)
                            }
                        }
                    }
                    item { ReportGroupCard(strings.pick("الأصول", "Assets"), bs.assetRows.map { "${it.accountCode} ${if (state.isArabic) it.accountNameAr else it.accountNameEn}" to it.netBaseBalanceMinor }, strings.totalAssets, bs.totalAssetsBaseMinor, bs.baseCurrencyCode, bs.baseScale, bs.baseDisplayScale) }
                    item { ReportGroupCard(strings.pick("الالتزامات", "Liabilities"), bs.liabilityRows.map { "${it.accountCode} ${if (state.isArabic) it.accountNameAr else it.accountNameEn}" to -it.netBaseBalanceMinor }, strings.pick("إجمالي الالتزامات", "Total Liabilities"), bs.totalLiabilitiesBaseMinor, bs.baseCurrencyCode, bs.baseScale, bs.baseDisplayScale) }
                    item {
                        val equityPairs = bs.equityRows.map { "${it.accountCode} ${if (state.isArabic) it.accountNameAr else it.accountNameEn}" to -it.netBaseBalanceMinor } +
                            listOf(strings.pick("أرباح الفترة المحتجزة", "Current Period Net Income") to bs.retainedNetIncomeBaseMinor)
                        ReportGroupCard(strings.pick("حقوق الملكية", "Equity"), equityPairs, strings.pick("إجمالي حقوق الملكية", "Total Equity"), bs.totalEquityWithNetIncomeBaseMinor, bs.baseCurrencyCode, bs.baseScale, bs.baseDisplayScale)
                    }
                }
            }

            // 4: Pure SQL Cash Flow Statement (date-filterable)
            4 -> {
                val cf = effectiveCashFlow
                LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    item {
                        DateRangeFilterRow(
                            fromDate = reportsState.fromDate,
                            toDate = reportsState.toDate,
                            dateError = dateError,
                            onFromChange = reportsViewModel::setFromDate,
                            onToChange = reportsViewModel::setToDate,
                            onClear = reportsViewModel::clearDateRange,
                            strings = strings
                        )
                    }
                    item {
                        Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.6f)) {
                            Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                Text(strings.pick("رصيد النقد والبنوك النهائي (SQL)", "Ending Cash & Bank Balance (SQL)"), style = MaterialTheme.typography.titleSmall)
                                MizanAmountText(cf.endingCashBaseMinor, cf.baseCurrencyCode, cf.baseScale, cf.baseDisplayScale, 18.sp, color = MaterialTheme.colorScheme.primary)
                            }
                        }
                    }
                    item {
                        ReportGroupCard(
                            title = strings.pick("ملخص التدفقات النقدية بالعملة الأساس", "Cash Flow Statement (Base Currency)"),
                            rows = listOf(
                                strings.pick("الأنشطة التشغيلية (Operating)", "Operating Activities") to cf.operatingBaseMinor,
                                strings.pick("الأنشطة الاستثمارية (Investing)", "Investing Activities") to cf.investingBaseMinor,
                                strings.pick("الأنشطة التمويلية (Financing)", "Financing Activities") to cf.financingBaseMinor
                            ),
                            totalLabel = strings.pick("صافي التغير في النقد", "Net Cash Change"),
                            totalMinor = cf.netCashChangeBaseMinor,
                            currencyCode = cf.baseCurrencyCode,
                            scale = cf.baseScale,
                            displayScale = cf.baseDisplayScale
                        )
                    }
                }
            }

            // 5: SQL Subledger-to-GL Reconciliation
            5 -> {
                LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    items(state.subledgerReconciliation, key = { it.key }) { rec ->
                        Card(
                            shape = RoundedCornerShape(16.dp),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                            border = BorderStroke(1.dp, if (rec.isMatched) semantic.positive.copy(alpha = 0.4f) else semantic.warning.copy(alpha = 0.5f))
                        ) {
                            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Text(if (state.isArabic) rec.titleAr else rec.titleEn, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                                    MizanStatusBadge(
                                        if (rec.isMatched) strings.pick("مطابق ✓", "MATCHED") else strings.pick("فرق", "VARIANCE"),
                                        if (rec.isMatched) semantic.positiveContainer else semantic.warningContainer,
                                        if (rec.isMatched) semantic.positive else semantic.warning
                                    )
                                }
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(strings.pick("الدفتر الفرعي", "Subledger"), style = MaterialTheme.typography.bodySmall)
                                    MizanAmountText(rec.subledgerMinor, baseCode, baseScale, baseDisplay, 13.sp)
                                }
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(strings.pick("حساب الرقابة (الأستاذ)", "GL Control"), style = MaterialTheme.typography.bodySmall)
                                    MizanAmountText(rec.glControlMinor, baseCode, baseScale, baseDisplay, 13.sp)
                                }
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(strings.pick("الفارق", "Variance"), style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold)
                                    MizanAmountText(rec.varianceMinor, baseCode, baseScale, baseDisplay, 13.sp, colorBySign = true)
                                }
                            }
                        }
                    }
                }
            }

            // 6: Pure SQL Account Statement (with SQL Opening Balance prior to fromDate)
            6 -> {
                val chosenAcc = state.core.accounts.firstOrNull { it.id == reportsState.selectedAccountId }
                val chosenCurrency = chosenAcc?.currencyCode?.let { currenciesByCode[it] }
                val accScale = chosenCurrency?.minorUnitScale ?: 2
                val accDisplay = chosenCurrency?.displayScale ?: accScale
                val accCurCode = chosenAcc?.currencyCode ?: baseCode
                val stmtReport = reportsState.sqlAccountStatement
                val lines = stmtReport.lines
                LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    item {
                        MizanDropdownField(
                            label = strings.pick("اختر الحساب", "Select Account"),
                            selectedText = chosenAcc?.let { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})" } ?: "-",
                            options = postableAccounts,
                            optionLabel = { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})" },
                            onSelect = { reportsViewModel.selectAccount(it.id) }
                        )
                    }
                    item {
                        DateRangeFilterRow(
                            fromDate = reportsState.fromDate,
                            toDate = reportsState.toDate,
                            dateError = dateError,
                            onFromChange = reportsViewModel::setFromDate,
                            onToChange = reportsViewModel::setToDate,
                            onClear = reportsViewModel::clearDateRange,
                            strings = strings
                        )
                    }
                    if (reportsState.fromDate.isNotBlank() || stmtReport.openingBalanceMinor != 0L) {
                        item {
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.65f)
                            ) {
                                Row(
                                    Modifier.fillMaxWidth().padding(14.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(
                                        strings.pick(
                                            "الرصيد الافتتاحي (قبل ${reportsState.fromDate.trim()})",
                                            "Opening Balance (before ${reportsState.fromDate.trim()})"
                                        ),
                                        style = MaterialTheme.typography.labelLarge,
                                        color = MaterialTheme.colorScheme.onSecondaryContainer,
                                        modifier = Modifier.weight(1f)
                                    )
                                    MizanAmountText(
                                        stmtReport.openingBalanceMinor,
                                        accCurCode,
                                        accScale,
                                        accDisplay,
                                        14.sp,
                                        colorBySign = true
                                    )
                                }
                            }
                        }
                    }
                    if (lines.isEmpty()) {
                        item { MizanEmptyState(Icons.Default.Assessment, strings.pick("لا توجد حركات على هذا الحساب", "No postings for this account"), strings.pick("اختر حساباً آخر أو وسّع نطاق التاريخ.", "Choose another account or widen the date range.")) }
                    } else {
                        items(lines) { line ->
                            Card(shape = RoundedCornerShape(14.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
                                Row(Modifier.fillMaxWidth().padding(14.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text("#${line.entryNumber} • ${line.entryDate}", style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.primary)
                                        Text(line.memo.ifBlank { line.description }, style = MaterialTheme.typography.bodySmall, maxLines = 2)
                                    }
                                    Spacer(Modifier.width(8.dp))
                                    Column(horizontalAlignment = Alignment.End) {
                                        MizanAmountText(line.amountMinor, line.currencyCode, accScale, accDisplay, fontSize = 13.sp, colorBySign = true, showPlusSign = true)
                                        Text("${strings.pick("الرصيد", "Bal")}: ${MoneyEngine.formatMinor(line.runningBalanceMinor, accScale, accDisplay)}", style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                }
                            }
                        }
                        item {
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f)
                            ) {
                                Row(
                                    Modifier.fillMaxWidth().padding(14.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(
                                        strings.pick("الرصيد الختامي للحساب", "Closing Account Balance"),
                                        style = MaterialTheme.typography.titleSmall,
                                        color = MaterialTheme.colorScheme.onPrimaryContainer
                                    )
                                    MizanAmountText(
                                        stmtReport.closingBalanceMinor,
                                        accCurCode,
                                        accScale,
                                        accDisplay,
                                        15.sp,
                                        colorBySign = true
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 7: Aging Report (using real per-currency minorUnitScale & displayScale)
            else -> {
                val agingRows = remember(state.commercial.parties, state.commercial.invoices, state.isArabic) {
                    ReportCalculator.computeAgingReport(state.commercial.parties, state.commercial.invoices, isArabic = state.isArabic)
                }
                LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (agingRows.isEmpty()) {
                        item { MizanEmptyState(Icons.Default.Assessment, strings.pick("لا توجد فواتير مفتوحة", "No open receivables or payables"), strings.pick("جميع الفواتير مسددة بالكامل.", "All posted invoices are settled.")) }
                    } else {
                        items(agingRows, key = { it.partyId }) { row ->
                            val rowCur = currenciesByCode[row.currencyCode]
                            val rowScale = rowCur?.minorUnitScale ?: baseScale
                            val rowDisplay = rowCur?.displayScale ?: rowScale
                            Card(shape = RoundedCornerShape(14.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
                                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text("${row.partyCode} — ${row.partyName}", style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                                        MizanAmountText(row.totalOpenMinor, row.currencyCode, rowScale, rowDisplay, fontSize = 14.sp)
                                    }
                                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text("0-30d: ${MoneyEngine.formatMinor(row.currentMinor, rowScale, rowDisplay)}", style = MizanMonoNumericStyle.copy(fontSize = 11.sp))
                                        Text("31-60d: ${MoneyEngine.formatMinor(row.days31To60Minor, rowScale, rowDisplay)}", style = MizanMonoNumericStyle.copy(fontSize = 11.sp))
                                        Text("61+: ${MoneyEngine.formatMinor(row.days61To90Minor + row.over90DaysMinor, rowScale, rowDisplay)}", style = MizanMonoNumericStyle.copy(fontSize = 11.sp))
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

@Composable
private fun ReportGroupCard(
    title: String,
    rows: List<Pair<String, Long>>,
    totalLabel: String,
    totalMinor: Long,
    currencyCode: String,
    scale: Int,
    displayScale: Int
) {
    Card(
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            rows.forEach { (label, amount) ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(label, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.width(8.dp))
                    MizanAmountText(amount, currencyCode, scale, displayScale, 12.sp)
                }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(totalLabel, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                MizanAmountText(totalMinor, currencyCode, scale, displayScale, 14.sp)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DateRangeFilterRow(
    fromDate: String,
    toDate: String,
    dateError: String?,
    onFromChange: (String) -> Unit,
    onToChange: (String) -> Unit,
    onClear: () -> Unit,
    strings: MizanStrings
) {
    var pickingTarget by remember { mutableStateOf<String?>(null) }

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            OutlinedTextField(
                value = fromDate,
                onValueChange = onFromChange,
                label = { Text(strings.pick("من", "From"), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                placeholder = { Text("YYYY-MM-DD", style = MizanMonoNumericStyle.copy(fontSize = 11.sp)) },
                singleLine = true,
                isError = dateError != null,
                trailingIcon = {
                    IconButton(
                        onClick = { pickingTarget = "from" },
                        modifier = Modifier.testTag("btn_pick_report_from_date")
                    ) {
                        Icon(
                            imageVector = Icons.Default.CalendarMonth,
                            contentDescription = strings.pick("اختيار تاريخ البداية", "Pick start date")
                        )
                    }
                },
                modifier = Modifier.weight(1f).testTag("report_filter_from_date")
            )
            OutlinedTextField(
                value = toDate,
                onValueChange = onToChange,
                label = { Text(strings.pick("إلى", "To"), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                placeholder = { Text("YYYY-MM-DD", style = MizanMonoNumericStyle.copy(fontSize = 11.sp)) },
                singleLine = true,
                isError = dateError != null,
                trailingIcon = {
                    IconButton(
                        onClick = { pickingTarget = "to" },
                        modifier = Modifier.testTag("btn_pick_report_to_date")
                    ) {
                        Icon(
                            imageVector = Icons.Default.CalendarMonth,
                            contentDescription = strings.pick("اختيار تاريخ النهاية", "Pick end date")
                        )
                    }
                },
                modifier = Modifier.weight(1f).testTag("report_filter_to_date")
            )
            if (fromDate.isNotBlank() || toDate.isNotBlank()) {
                IconButton(
                    onClick = onClear,
                    modifier = Modifier.testTag("btn_clear_report_date_filter")
                ) {
                    Icon(
                        imageVector = Icons.Default.Clear,
                        contentDescription = strings.pick("مسح فلتر التاريخ", "Clear date filter")
                    )
                }
            }
        }
        if (!dateError.isNullOrBlank()) {
            Text(
                text = dateError,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.testTag("report_date_range_error")
            )
        }
    }

    if (pickingTarget != null) {
        val pickerState = rememberDatePickerState()
        DatePickerDialog(
            onDismissRequest = { pickingTarget = null },
            confirmButton = {
                TextButton(
                    onClick = {
                        pickerState.selectedDateMillis?.let { millis ->
                            val iso = Instant.ofEpochMilli(millis).atOffset(ZoneOffset.UTC).toLocalDate().toString()
                            if (pickingTarget == "from") onFromChange(iso) else onToChange(iso)
                        }
                        pickingTarget = null
                    }
                ) { Text(strings.confirm) }
            },
            dismissButton = {
                TextButton(onClick = { pickingTarget = null }) { Text(strings.cancel) }
            }
        ) {
            DatePicker(state = pickerState)
        }
    }
}
