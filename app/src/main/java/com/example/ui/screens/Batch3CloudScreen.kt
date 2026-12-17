package com.example.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.data.cloud.RestAnnualCloseFiscalPeriodPayload
import com.example.data.cloud.RestCloseFiscalPeriodPayload
import com.example.data.cloud.RestCreateDepreciationRunPayload
import com.example.data.cloud.RestCreateFxRevaluationBatchPayload
import com.example.data.cloud.RestCreateTreasuryTransferPayload
import com.example.data.cloud.RestFinancialReportExportCsvPayload
import com.example.data.cloud.RestReopenFiscalPeriodPayload
import com.example.data.cloud.RestRequestReopenFiscalPeriodPayload
import com.example.data.cloud.RestTransitionBankReconPayload
import com.example.data.cloud.RestTransitionDepreciationRunPayload
import com.example.data.cloud.RestTransitionExpenseClaimPayload
import com.example.data.cloud.RestTransitionFxRevaluationBatchPayload
import com.example.data.local.entity.CompanyEntity
import com.example.ui.viewmodel.Batch3CloudViewModel
import kotlinx.coroutines.launch

/**
 * Operational Jetpack Compose workspace for Batch 3 Final V1.0 (Online PostgreSQL Only).
 *
 * Covers:
 * - Treasury & Bank Reconciliation (M25, M26, M27, M29)
 * - Operating Expenses (M34)
 * - Fixed Assets & Depreciation (M32, M33)
 * - FX Governance & Monetary Revaluation
 * - Fiscal Period Close, Annual Close & Lock (M03)
 * - Core Financial Reports & Audited CSV Export (M52, M58)
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Batch3CloudScreen(
    company: CompanyEntity?,
    accountingEntityId: String,
    userUid: String,
    isArabic: Boolean,
    viewModel: Batch3CloudViewModel,
    initialTab: Int = 0,
    onClose: (() -> Unit)? = null
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var selectedTab by rememberSaveable { mutableIntStateOf(initialTab.coerceIn(0, 5)) }

    val activeCompany = company?.takeIf { !it.isDemo && !it.cloudWorkspaceId.isNullOrBlank() }

    val refreshWorkspace = {
        if (activeCompany != null && accountingEntityId.isNotBlank() && userUid.isNotBlank()) {
            viewModel.launchRefresh(activeCompany, accountingEntityId, userUid)
        } else {
            viewModel.clearOnEntitySwitchOrSignOut()
        }
    }

    LaunchedEffect(activeCompany?.id, accountingEntityId, userUid) {
        if (activeCompany != null && accountingEntityId.isNotBlank() && userUid.isNotBlank()) {
            refreshWorkspace()
        } else {
            viewModel.clearOnEntitySwitchOrSignOut()
        }
    }

    val tabs = if (isArabic) {
        listOf("الخزينة والبنك", "المصروفات", "الأصول والإهلاك", "الصرف الأجنبي", "إغلاق الفترات", "التقارير المالية")
    } else {
        listOf("Treasury & Bank", "Expenses", "Fixed Assets", "FX Reval", "Period Close", "Reports")
    }

    var trFromId by remember { mutableStateOf("") }
    var trToId by remember { mutableStateOf("") }
    var trAmountMinor by remember { mutableStateOf("10000") }
    var periodReopenReason by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(12.dp)
            .testTag("batch3_cloud_screen")
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = if (isArabic) "السحابة الموحدة V1.0 — الخزينة والأصول والتقارير" else "Cloud V1.0 — Treasury, Expenses, Assets & Reports",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )
                val ctx = state.entityContext
                Text(
                    text = if (ctx != null) {
                        "${ctx.accountingEntityName} • ${ctx.baseCurrency?.code.orEmpty()} (${ctx.actorRoleCode})"
                    } else {
                        accountingEntityId
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (activeCompany != null) {
                    OutlinedButton(onClick = { refreshWorkspace() }) {
                        Text(if (isArabic) "تحديث" else "Sync")
                    }
                }
                if (onClose != null) {
                    TextButton(onClick = onClose) {
                        Text(if (isArabic) "إغلاق" else "Close")
                    }
                }
            }
        }

        if (activeCompany == null || accountingEntityId.isBlank()) {
            Spacer(Modifier.height(16.dp))
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
                Text(
                    text = if (isArabic) {
                        "هذه الشاشة مخصصة للشركات المربوطة سحابياً بقاعدة PostgreSQL المركزية فقط (CON-11)."
                    } else {
                        "Batch 3 Cloud Workspace is exclusively available for Cloud-Linked companies (CON-11)."
                    },
                    modifier = Modifier.padding(16.dp),
                    style = MaterialTheme.typography.bodyMedium
                )
            }
            return
        }

        if (state.isLoading) {
            Spacer(Modifier.height(8.dp))
            CircularProgressIndicator(modifier = Modifier.align(Alignment.CenterHorizontally))
        }

        state.errorMessage?.let { err ->
            Spacer(Modifier.height(8.dp))
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer)) {
                Text(
                    text = "${state.errorCode ?: "ERR"}: $err",
                    modifier = Modifier.padding(10.dp),
                    color = MaterialTheme.colorScheme.onErrorContainer,
                    style = MaterialTheme.typography.bodySmall
                )
            }
        }

        state.lastOutcome?.let { out ->
            Spacer(Modifier.height(6.dp))
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer)) {
                Text(
                    text = "HTTP ${out.httpStatus} · ${out.operationState} · ${out.documentNumber.ifBlank { out.resourceId }}",
                    modifier = Modifier.padding(8.dp),
                    style = MaterialTheme.typography.labelMedium
                )
            }
        }

        Spacer(Modifier.height(8.dp))
        ScrollableTabRow(selectedTabIndex = selectedTab) {
            tabs.forEachIndexed { idx, title ->
                Tab(
                    selected = selectedTab == idx,
                    onClick = { selectedTab = idx },
                    text = { Text(title, maxLines = 1) },
                    modifier = Modifier.testTag("batch3_tab_$idx")
                )
            }
        }

        Spacer(Modifier.height(10.dp))
        val openPeriodId = state.fiscalPeriods.firstOrNull { it.status == "open" }?.id
            ?: state.entityContext?.fiscalPeriods?.firstOrNull { it.status == "open" }?.id.orEmpty()
        val defaultDate = state.fiscalPeriods.firstOrNull { it.id == openPeriodId }?.endDate ?: "2026-04-30"

        when (selectedTab) {
            // 0: Treasury & Bank Reconciliation
            0 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                item {
                    Card {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                text = if (isArabic) "الصناديق (${state.cashAccounts.size}) والبنوك (${state.bankAccounts.size})" else "Cash (${state.cashAccounts.size}) & Bank Accounts (${state.bankAccounts.size})",
                                fontWeight = FontWeight.SemiBold
                            )
                            if (state.hasPermission("treasury_transfer.create") && state.cashAccounts.isNotEmpty() && state.bankAccounts.isNotEmpty()) {
                                OutlinedTextField(
                                    value = trAmountMinor,
                                    onValueChange = { trAmountMinor = it },
                                    label = { Text(if (isArabic) "مبلغ التحويل (وحدة صغرى)" else "Transfer Amount (Minor)") },
                                    modifier = Modifier.fillMaxWidth()
                                )
                                Button(
                                    onClick = {
                                        val src = trFromId.ifBlank { state.cashAccounts.first().id }
                                        val dst = trToId.ifBlank { state.bankAccounts.first().id }
                                        scope.launch {
                                            viewModel.createTreasuryTransferOnline(
                                                activeCompany,
                                                accountingEntityId,
                                                RestCreateTreasuryTransferPayload(
                                                    fiscal_period_id = openPeriodId,
                                                    transfer_date = defaultDate,
                                                    from_account_type = "cash",
                                                    from_account_id = src,
                                                    to_account_type = "bank",
                                                    to_account_id = dst,
                                                    from_amount_minor = trAmountMinor,
                                                    notes = "Android Treasury Transfer"
                                                )
                                            )
                                            refreshWorkspace()
                                        }
                                    }
                                ) {
                                    Text(if (isArabic) "إنشاء تحويل خزينة" else "Create Cash→Bank Transfer")
                                }
                            }
                        }
                    }
                }
                items(state.treasuryTransfers) { tr ->
                    Card {
                        Row(Modifier.fillMaxWidth().padding(10.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                            Column(Modifier.weight(1f)) {
                                Text("${tr.code} · ${tr.status}", fontWeight = FontWeight.Medium)
                                Text("${tr.amountMinor} ${tr.currencyCode} (${tr.date})", style = MaterialTheme.typography.bodySmall)
                            }
                            if (tr.status == "draft" && state.hasPermission("treasury_transfer.post")) {
                                Button(onClick = {
                                    scope.launch {
                                        viewModel.postTreasuryTransferOnline(activeCompany, accountingEntityId, tr.id)
                                        refreshWorkspace()
                                    }
                                }) {
                                    Text(if (isArabic) "ترحيل" else "Post")
                                }
                            }
                        }
                    }
                }
                items(state.bankReconciliations) { br ->
                    Card {
                        Row(Modifier.fillMaxWidth().padding(10.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                            Column(Modifier.weight(1f)) {
                                Text("${br.code} · ${br.status}", fontWeight = FontWeight.Medium)
                                Text("${br.title} (${br.amountMinor} ${br.currencyCode})", style = MaterialTheme.typography.bodySmall)
                            }
                            if (br.status != "closed" && state.hasPermission("bank_reconciliation.finalize")) {
                                OutlinedButton(onClick = {
                                    scope.launch {
                                        viewModel.transitionBankReconciliationOnline(
                                            activeCompany,
                                            accountingEntityId,
                                            br.id,
                                            RestTransitionBankReconPayload(if (br.status == "draft" || br.status == "open") "review" else "close")
                                        )
                                        refreshWorkspace()
                                    }
                                }) {
                                    Text(if (br.status == "reviewed") (if (isArabic) "إغلاق" else "Close") else (if (isArabic) "مراجعة" else "Review"))
                                }
                            }
                        }
                    }
                }
            }

            // 1: Operating Expenses
            1 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(state.expenses) { exp ->
                    Card {
                        Column(Modifier.fillMaxWidth().padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("${exp.code} · ${exp.title} · ${exp.status}", fontWeight = FontWeight.Medium)
                            Text("${exp.amountMinor} ${exp.currencyCode} (${exp.date})", style = MaterialTheme.typography.bodySmall)
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                if (exp.status == "submitted" && state.hasPermission("expense_claim.approve")) {
                                    Button(onClick = {
                                        scope.launch {
                                            viewModel.transitionExpenseOnline(activeCompany, accountingEntityId, exp.id, RestTransitionExpenseClaimPayload("approve"))
                                            refreshWorkspace()
                                        }
                                    }) { Text(if (isArabic) "اعتماد" else "Approve") }
                                }
                                if (exp.status == "approved" && state.hasPermission("expense_claim.approve")) {
                                    Button(onClick = {
                                        scope.launch {
                                            viewModel.transitionExpenseOnline(activeCompany, accountingEntityId, exp.id, RestTransitionExpenseClaimPayload("post", confirm_post = true))
                                            refreshWorkspace()
                                        }
                                    }) { Text(if (isArabic) "ترحيل" else "Post") }
                                }
                            }
                        }
                    }
                }
            }

            // 2: Fixed Assets & Depreciation
            2 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                item {
                    state.fixedAssetsRecon?.let { rec ->
                        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
                            Column(Modifier.padding(10.dp)) {
                                Text("FA Recon: Sub=${rec.subledgerNetBookMinor} GL=${rec.glNetBookMinor} Var=${rec.varianceMinor} (${if (rec.reconciled) "RECONCILED" else "FAIL"})", fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                    if (state.hasPermission("depreciation.preview")) {
                        Spacer(Modifier.height(6.dp))
                        Button(onClick = {
                            scope.launch {
                                viewModel.createDepreciationRunOnline(activeCompany, accountingEntityId, RestCreateDepreciationRunPayload(openPeriodId, defaultDate))
                                refreshWorkspace()
                            }
                        }) {
                            Text(if (isArabic) "إنشاء تشغيل إهلاك شهري" else "Create Depreciation Run")
                        }
                    }
                }
                items(state.fixedAssets) { asset ->
                    Card {
                        Column(Modifier.padding(10.dp)) {
                            Text("${asset.code} — ${asset.title} (${asset.status})", fontWeight = FontWeight.Medium)
                            Text("NBV: ${asset.amountMinor} ${asset.currencyCode}", style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
                items(state.depreciationRuns) { run ->
                    Card {
                        Row(Modifier.fillMaxWidth().padding(10.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                            Column(Modifier.weight(1f)) {
                                Text("${run.code} · ${run.status}", fontWeight = FontWeight.Medium)
                                Text("Total: ${run.amountMinor}", style = MaterialTheme.typography.bodySmall)
                            }
                            if (run.status == "approved" && state.hasPermission("depreciation.post")) {
                                Button(onClick = {
                                    scope.launch {
                                        viewModel.transitionDepreciationRunOnline(activeCompany, accountingEntityId, run.id, RestTransitionDepreciationRunPayload("post", confirm_post = true))
                                        refreshWorkspace()
                                    }
                                }) { Text(if (isArabic) "ترحيل" else "Post") }
                            }
                        }
                    }
                }
            }

            // 3: FX Governance & Revaluation
            3 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                item {
                    if (state.hasPermission("ledger.read") && openPeriodId.isNotBlank()) {
                        Button(onClick = {
                            scope.launch {
                                viewModel.createFxRevaluationOnline(
                                    activeCompany,
                                    accountingEntityId,
                                    RestCreateFxRevaluationBatchPayload(openPeriodId, defaultDate, defaultDate)
                                )
                                refreshWorkspace()
                            }
                        }) {
                            Text(if (isArabic) "حساب دفعة إعادة التقييم" else "Compute FX Revaluation Batch")
                        }
                    }
                }
                items(state.fxRevaluations) { rev ->
                    Card {
                        Row(Modifier.fillMaxWidth().padding(10.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                            Column(Modifier.weight(1f)) {
                                Text("${rev.code} · ${rev.status}", fontWeight = FontWeight.Medium)
                                Text("Net Gain/Loss: ${rev.amountMinor}", style = MaterialTheme.typography.bodySmall)
                            }
                            if (rev.status == "approved" && state.hasPermission("journal_entry.post")) {
                                Button(onClick = {
                                    scope.launch {
                                        viewModel.transitionFxRevaluationOnline(activeCompany, accountingEntityId, rev.id, RestTransitionFxRevaluationBatchPayload("post", confirm_post = true))
                                        refreshWorkspace()
                                    }
                                }) { Text(if (isArabic) "ترحيل" else "Post") }
                            }
                        }
                    }
                }
            }

            // 4: Fiscal Period Close & Audited Reopen
            4 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                item {
                    OutlinedTextField(
                        value = periodReopenReason,
                        onValueChange = { periodReopenReason = it },
                        label = { Text(if (isArabic) "سبب إعادة الفتح (5+ أحرف)" else "Reopen Reason (min 5 chars)") },
                        modifier = Modifier.fillMaxWidth()
                    )
                }
                items(state.fiscalPeriods) { fp ->
                    Card {
                        Column(Modifier.fillMaxWidth().padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("${fp.periodCode} (${fp.startDate}..${fp.endDate}) — ${fp.status} v${fp.closeVersion}", fontWeight = FontWeight.Medium)
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                if (fp.status == "open" && state.hasPermission("fiscal_period.close")) {
                                    Button(onClick = {
                                        scope.launch {
                                            viewModel.closeFiscalPeriodOnline(activeCompany, accountingEntityId, fp.id, RestCloseFiscalPeriodPayload())
                                            refreshWorkspace()
                                        }
                                    }) { Text(if (isArabic) "إغلاق الفترة" else "Close Period") }

                                    OutlinedButton(onClick = {
                                        scope.launch {
                                            viewModel.annualCloseFiscalPeriodOnline(activeCompany, accountingEntityId, fp.id, RestAnnualCloseFiscalPeriodPayload(fp.endDate, "Year-End Retained Earnings Close"))
                                            refreshWorkspace()
                                        }
                                    }) { Text(if (isArabic) "إقفال سنوي" else "Annual Close") }
                                }
                                if (fp.status == "closed" && state.hasPermission("fiscal_period.close") && periodReopenReason.length >= 5) {
                                    OutlinedButton(onClick = {
                                        scope.launch {
                                            viewModel.requestReopenFiscalPeriodOnline(activeCompany, accountingEntityId, fp.id, RestRequestReopenFiscalPeriodPayload(periodReopenReason))
                                            refreshWorkspace()
                                        }
                                    }) { Text(if (isArabic) "طلب إعادة فتح" else "Req Reopen") }
                                }
                                if (fp.status == "closed" && state.hasPermission("fiscal_period.reopen") && periodReopenReason.length >= 5) {
                                    OutlinedButton(onClick = {
                                        scope.launch {
                                            viewModel.reopenFiscalPeriodOnline(activeCompany, accountingEntityId, fp.id, RestReopenFiscalPeriodPayload(reason = periodReopenReason))
                                            refreshWorkspace()
                                        }
                                    }) { Text(if (isArabic) "اعتماد إعادة الفتح" else "Reopen") }
                                }
                                if (fp.status != "locked" && state.hasPermission("fiscal_period.lock")) {
                                    Button(onClick = {
                                        scope.launch {
                                            viewModel.lockFiscalPeriodOnline(activeCompany, accountingEntityId, fp.id)
                                            refreshWorkspace()
                                        }
                                    }) { Text(if (isArabic) "قفل نهائي" else "Lock") }
                                }
                            }
                        }
                    }
                }
            }

            // 5: Core Financial Reports & Audited Safe CSV Export
            5 -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                item {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("trial_balance", "income_statement", "balance_sheet", "general_ledger", "cash_flow").forEach { repType ->
                            OutlinedButton(onClick = {
                                scope.launch {
                                    viewModel.loadFinancialReportSummaryOnline(activeCompany, accountingEntityId, repType, openPeriodId.ifBlank { null }, defaultDate)
                                }
                            }) {
                                Text(repType.replace('_', ' '))
                            }
                        }
                        if (state.hasPermission("export.csv")) {
                            Button(onClick = {
                                scope.launch {
                                    viewModel.exportFinancialReportCsvOnline(
                                        activeCompany,
                                        accountingEntityId,
                                        RestFinancialReportExportCsvPayload(
                                            report_type = "income_statement",
                                            locale = if (isArabic) "ar" else "en",
                                            fiscal_period_id = openPeriodId.ifBlank { null }
                                        )
                                    )
                                }
                            }) {
                                Text(if (isArabic) "تصدير CSV آمن" else "Safe Export CSV")
                            }
                        }
                    }
                    state.lastReportSummary?.let { summary ->
                        Spacer(Modifier.height(8.dp))
                        Card {
                            Text(summary, modifier = Modifier.padding(12.dp), fontWeight = FontWeight.Medium)
                        }
                    }
                    state.lastCsvExport?.let { csv ->
                        Spacer(Modifier.height(8.dp))
                        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer)) {
                            Column(Modifier.padding(12.dp)) {
                                Text("${csv.filename} (${csv.rowCount} rows)", fontWeight = FontWeight.SemiBold)
                                Text(csv.csvContent.take(240), style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }
            }
        }
    }
}
