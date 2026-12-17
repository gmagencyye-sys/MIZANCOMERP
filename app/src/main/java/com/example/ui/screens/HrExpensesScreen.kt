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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Badge
import androidx.compose.material.icons.filled.Payments
import androidx.compose.material.icons.filled.PictureAsPdf
import androidx.compose.material.icons.filled.Receipt
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import com.example.domain.export.DocumentExporter
import com.example.domain.money.MoneyEngine
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanEmptyState
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.Batch3CloudViewModel
import com.example.ui.viewmodel.MizanUiState
import java.time.LocalDate
import java.time.YearMonth

@Composable
fun HrExpensesScreen(
    state: MizanUiState,
    strings: MizanStrings,
    onCreateEmployee: (String, String, String, String, String, String, String, Long, Long, Long, String, () -> Unit) -> Unit,
    onGeneratePayrollRun: (String, String, String, () -> Unit) -> Unit,
    onDisbursePayrollRun: (String, String, String) -> Unit,
    onSubmitExpenseClaim: (String, String, String, String, String, String, String, Long, String, () -> Unit) -> Unit,
    onReimburseExpenseClaim: (String, String, String) -> Unit,
    batch3CloudViewModel: Batch3CloudViewModel? = null,
    userUid: String = ""
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    var selectedTab by remember { mutableIntStateOf(0) }
    var showNewEmployee by remember { mutableStateOf(false) }
    var showNewPayroll by remember { mutableStateOf(false) }
    var showNewClaim by remember { mutableStateOf(false) }
    var showBatch3Cloud by rememberSaveable { mutableStateOf(false) }

    val baseCur = state.baseCurrency
    val baseCode = baseCur?.code.orEmpty()
    val baseScale = baseCur?.minorUnitScale ?: 2
    val baseDisplay = baseCur?.displayScale ?: 2
    val openPeriod = state.core.fiscalPeriods.firstOrNull { it.status == "open" }
    val defaultTreasuryId = state.commercial.treasuryAccounts.firstOrNull { it.currencyCode == baseCode }?.id ?: ""
    val empById = remember(state.enterprise.employees) { state.enterprise.employees.associateBy { it.id } }
    val activeDate = openPeriod?.let { p ->
        val d = LocalDate.now().toString()
        if (d in p.startDate..p.endDate) d else p.endDate
    } ?: LocalDate.now().toString()

    Scaffold(
        floatingActionButton = {
            FloatingActionButton(
                onClick = {
                    when (selectedTab) {
                        0 -> showNewEmployee = true
                        1 -> showNewPayroll = true
                        else -> showNewClaim = true
                    }
                },
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                modifier = Modifier.testTag("fab_hr_action")
            ) {
                Icon(Icons.Default.Add, contentDescription = strings.pick("إضافة", "Add"))
            }
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .testTag("hr_expenses_screen")
        ) {
            TabRow(selectedTabIndex = selectedTab) {
                Tab(selected = selectedTab == 0, onClick = { selectedTab = 0 }, text = { Text("${strings.employeesTab} (${state.enterprise.employees.size})") })
                Tab(selected = selectedTab == 1, onClick = { selectedTab = 1 }, text = { Text("${strings.payrollTab} (${state.enterprise.payrollRuns.size})") })
                Tab(selected = selectedTab == 2, onClick = { selectedTab = 2 }, text = { Text("${strings.expensesTab} (${state.enterprise.expenseClaims.size})") })
            }

            if (batch3CloudViewModel != null) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.End
                ) {
                    FilledTonalButton(
                        onClick = { showBatch3Cloud = true },
                        modifier = Modifier.testTag("btn_open_batch3_expenses_cloud")
                    ) {
                        Text(strings.pick("المصروفات السحابية (V1.0)", "Cloud Expenses (V1.0)"))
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
                            initialTab = 1,
                            onClose = { showBatch3Cloud = false }
                        )
                    }
                }
            }

            when (selectedTab) {
                // 0: Employees
                0 -> {
                    LazyColumn(
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 88.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        if (state.enterprise.employees.isEmpty()) {
                            item {
                                MizanEmptyState(
                                    icon = Icons.Default.Badge,
                                    title = strings.pick("لا يوجد موظفون مسجلون", "No employees yet"),
                                    subtitle = strings.pick("اضغط + لإضافة موظف وتحديد الراتب والبدلات.", "Tap + to register employees and salary packages.")
                                )
                            }
                        } else {
                            items(state.enterprise.employees, key = { it.id }) { emp ->
                                val netMinor = (emp.basicSalaryMinor + emp.allowancesMinor - emp.deductionsMinor).coerceAtLeast(0L)
                                Card(
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                                ) {
                                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            Text("${emp.employeeCode} — ${if (state.isArabic) emp.nameAr else emp.nameEn}", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                                            MizanStatusBadge(emp.status.uppercase(), semantic.positiveContainer, semantic.positive)
                                        }
                                        Text("${emp.departmentAr} • ${emp.jobTitleAr}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(strings.pick("صافي الراتب الشهري", "Monthly Net Salary"), style = MaterialTheme.typography.bodySmall)
                                            MizanAmountText(netMinor, emp.currencyCode, baseScale, baseDisplay, 14.sp, color = MaterialTheme.colorScheme.primary)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // 1: Payroll Runs
                1 -> {
                    LazyColumn(
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 88.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        if (state.enterprise.payrollRuns.isEmpty()) {
                            item {
                                MizanEmptyState(
                                    icon = Icons.Default.Payments,
                                    title = strings.pick("لا توجد مسيرات رواتب", "No payroll runs"),
                                    subtitle = strings.pick("اضغط + لتوليد مسير رواتب شهري وإرساله للاعتماد.", "Tap + to generate a monthly payroll run.")
                                )
                            }
                        } else {
                            items(state.enterprise.payrollRuns, key = { it.id }) { run ->
                                val lines = state.enterprise.payrollLines.filter { it.payrollRunId == run.id }
                                val (bg, fg) = when (run.status) {
                                    "paid" -> semantic.positiveContainer to semantic.positive
                                    "posted" -> semantic.infoContainer to semantic.info
                                    else -> semantic.warningContainer to semantic.warning
                                }
                                Card(
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                                ) {
                                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            Text("${run.runNumber} (${run.periodMonth})", style = MizanMonoNumericStyle.copy(fontSize = 13.sp), color = MaterialTheme.colorScheme.primary)
                                            MizanStatusBadge(run.status.uppercase(), bg, fg)
                                        }
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text("${run.employeeCount} ${strings.pick("موظفين", "employees")}", style = MaterialTheme.typography.bodySmall)
                                            MizanAmountText(run.totalNetMinor, run.currencyCode, baseScale, baseDisplay, 15.sp)
                                        }
                                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                        lines.forEach { line ->
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                verticalAlignment = Alignment.CenterVertically
                                            ) {
                                                Text(
                                                    text = if (state.isArabic) line.employeeNameAr else line.employeeNameEn,
                                                    style = MaterialTheme.typography.bodySmall,
                                                    modifier = Modifier.weight(1f)
                                                )
                                                MizanAmountText(line.netSalaryMinor, run.currencyCode, baseScale, baseDisplay, 12.sp)
                                                Spacer(Modifier.width(8.dp))
                                                OutlinedButton(
                                                    onClick = {
                                                        val coName = state.activeCompany?.let { if (state.isArabic) it.legalNameAr else it.legalNameEn } ?: "Mizan"
                                                        val intent = DocumentExporter.exportPayslipPdf(
                                                            context, coName, run, line, baseScale, baseDisplay, state.isArabic
                                                        )
                                                        context.startActivity(Intent.createChooser(intent, "Payslip PDF"))
                                                    }
                                                ) {
                                                    Icon(Icons.Default.PictureAsPdf, contentDescription = null, modifier = Modifier.size(14.dp))
                                                    Spacer(Modifier.width(4.dp))
                                                    Text("PDF", fontSize = 11.sp)
                                                }
                                            }
                                        }
                                        if (run.status == "posted" && defaultTreasuryId.isNotBlank()) {
                                            Button(
                                                onClick = { onDisbursePayrollRun(run.id, defaultTreasuryId, activeDate) },
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .testTag("btn_disburse_${run.runNumber}")
                                            ) {
                                                Text(strings.pick("صرف الرواتب من الخزينة", "Disburse Payroll from Treasury"))
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // 2: Expense Claims
                else -> {
                    LazyColumn(
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 88.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        if (state.enterprise.expenseClaims.isEmpty()) {
                            item {
                                MizanEmptyState(
                                    icon = Icons.Default.Receipt,
                                    title = strings.pick("لا توجد مطالبات مصروفات", "No expense claims"),
                                    subtitle = strings.pick("اضغط + لتقديم مطالبة مصروف للاعتماد والتعويض.", "Tap + to submit an employee expense claim.")
                                )
                            }
                        } else {
                            items(state.enterprise.expenseClaims, key = { it.id }) { claim ->
                                val emp = empById[claim.employeeId]
                                val (bg, fg) = when (claim.status) {
                                    "reimbursed" -> semantic.positiveContainer to semantic.positive
                                    "posted" -> semantic.infoContainer to semantic.info
                                    "rejected" -> semantic.negativeContainer to semantic.negative
                                    else -> semantic.warningContainer to semantic.warning
                                }
                                Card(
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                                ) {
                                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            Text(claim.claimNumber, style = MizanMonoNumericStyle.copy(fontSize = 13.sp), color = MaterialTheme.colorScheme.primary)
                                            MizanStatusBadge(claim.status.uppercase(), bg, fg)
                                        }
                                        Text(
                                            text = "${emp?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: claim.employeeId} • ${claim.categoryAr}",
                                            style = MaterialTheme.typography.titleSmall
                                        )
                                        Text(claim.description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            Text(claim.claimDate, style = MizanMonoNumericStyle.copy(fontSize = 11.sp))
                                            MizanAmountText(claim.amountMinor, claim.currencyCode, baseScale, baseDisplay, 14.sp)
                                        }
                                        if (claim.status == "posted" && defaultTreasuryId.isNotBlank()) {
                                            FilledTonalButton(
                                                onClick = { onReimburseExpenseClaim(claim.id, defaultTreasuryId, activeDate) },
                                                modifier = Modifier.fillMaxWidth()
                                            ) {
                                                Text(strings.pick("تعويض وصرف المطالبة", "Reimburse Expense Claim"))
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

    if (showNewEmployee) {
        var code by remember { mutableStateOf("EMP-00${state.enterprise.employees.size + 1}") }
        var nameAr by remember { mutableStateOf("") }
        var nameEn by remember { mutableStateOf("") }
        var dept by remember { mutableStateOf("المالية والمحاسبة") }
        var title by remember { mutableStateOf("محاسب") }
        var phone by remember { mutableStateOf("770000000") }
        var basicText by remember { mutableStateOf("250000") }
        var allowText by remember { mutableStateOf("40000") }
        var deductText by remember { mutableStateOf("10000") }
        Dialog(onDismissRequest = { showNewEmployee = false }) {
            Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface) {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()).padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text(strings.pick("تسجيل موظف جديد", "Register Employee"), style = MaterialTheme.typography.titleLarge)
                    OutlinedTextField(code, { code = it }, label = { Text(strings.pick("الرمز", "Code")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(nameAr, { nameAr = it }, label = { Text(strings.pick("الاسم بالعربية", "Arabic Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(nameEn, { nameEn = it }, label = { Text(strings.pick("الاسم بالإنجليزية", "English Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(dept, { dept = it }, label = { Text(strings.pick("القسم", "Department")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(title, { title = it }, label = { Text(strings.pick("المسمى الوظيفي", "Job Title")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(basicText, { basicText = it }, label = { Text("${strings.pick("الأساسي", "Basic")} ($baseCode)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(allowText, { allowText = it }, label = { Text(strings.pick("بدلات", "Allow.")) }, singleLine = true, modifier = Modifier.weight(1f))
                        OutlinedTextField(deductText, { deductText = it }, label = { Text(strings.pick("استقطاع", "Deduct")) }, singleLine = true, modifier = Modifier.weight(1f))
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        TextButton(onClick = { showNewEmployee = false }) { Text(strings.cancel) }
                        Spacer(Modifier.width(8.dp))
                        Button(
                            onClick = {
                                val b = runCatching { MoneyEngine.parseMajorToMinor(basicText, baseScale) }.getOrDefault(0L)
                                val a = runCatching { MoneyEngine.parseMajorToMinor(allowText, baseScale) }.getOrDefault(0L)
                                val d = runCatching { MoneyEngine.parseMajorToMinor(deductText, baseScale) }.getOrDefault(0L)
                                onCreateEmployee(code, nameAr, nameEn, dept, title, phone, baseCode, b, a, d, activeDate) {
                                    showNewEmployee = false
                                }
                            },
                            enabled = code.isNotBlank() && nameAr.isNotBlank()
                        ) { Text(strings.save) }
                    }
                }
            }
        }
    }

    if (showNewPayroll) {
        var month by remember { mutableStateOf(YearMonth.now().toString()) }
        Dialog(onDismissRequest = { showNewPayroll = false }) {
            Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface) {
                Column(modifier = Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(strings.pick("توليد مسير رواتب شهري", "Generate Monthly Payroll"), style = MaterialTheme.typography.titleLarge)
                    OutlinedTextField(month, { month = it }, label = { Text(strings.pick("الشهر (YYYY-MM)", "Period Month (YYYY-MM)")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Text(
                        text = strings.pick("سيتم إرسال المسير لصندوق الاعتمادات (Maker-Checker) قبل ترحيله للأستاذ.", "Run will be queued in Maker-Checker Approvals before GL posting."),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        TextButton(onClick = { showNewPayroll = false }) { Text(strings.cancel) }
                        Spacer(Modifier.width(8.dp))
                        Button(
                            onClick = {
                                val p = openPeriod ?: return@Button
                                onGeneratePayrollRun(month, p.id, activeDate) { showNewPayroll = false }
                            },
                            enabled = openPeriod != null && state.enterprise.employees.isNotEmpty()
                        ) { Text(strings.confirm) }
                    }
                }
            }
        }
    }

    if (showNewClaim) {
        val employees = state.enterprise.employees
        val expAccounts = state.core.accounts.filter { it.isActive && it.isPostable && it.accountType == "expense" && it.currencyCode == baseCode }
        var empId by remember { mutableStateOf(employees.firstOrNull()?.id ?: "") }
        var accId by remember { mutableStateOf(expAccounts.firstOrNull()?.id ?: "") }
        var category by remember { mutableStateOf("مصروفات سفر وتنقل") }
        var amountText by remember { mutableStateOf("25000") }
        var desc by remember { mutableStateOf("") }
        Dialog(onDismissRequest = { showNewClaim = false }) {
            Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface) {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()).padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text(strings.pick("مطالبة مصروف جديدة", "New Expense Claim"), style = MaterialTheme.typography.titleLarge)
                    MizanDropdownField(
                        label = strings.pick("الموظف", "Employee"),
                        selectedText = employees.firstOrNull { it.id == empId }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-",
                        options = employees,
                        optionLabel = { "${it.employeeCode} — ${if (state.isArabic) it.nameAr else it.nameEn}" },
                        onSelect = { empId = it.id }
                    )
                    MizanDropdownField(
                        label = strings.pick("حساب المصروف", "Expense Account"),
                        selectedText = expAccounts.firstOrNull { it.id == accId }?.let { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" } ?: "-",
                        options = expAccounts,
                        optionLabel = { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" },
                        onSelect = { accId = it.id }
                    )
                    OutlinedTextField(category, { category = it }, label = { Text(strings.pick("التصنيف", "Category")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(amountText, { amountText = it }, label = { Text("${strings.pick("المبلغ", "Amount")} ($baseCode)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(desc, { desc = it }, label = { Text(strings.pick("البيان", "Description")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        TextButton(onClick = { showNewClaim = false }) { Text(strings.cancel) }
                        Spacer(Modifier.width(8.dp))
                        Button(
                            onClick = {
                                val p = openPeriod ?: return@Button
                                val amt = runCatching { MoneyEngine.parseMajorToMinor(amountText, baseScale) }.getOrDefault(0L)
                                onSubmitExpenseClaim(empId, p.id, activeDate, category, accId, baseCode, "1.000000", amt, desc) {
                                    showNewClaim = false
                                }
                            },
                            enabled = openPeriod != null && empId.isNotBlank() && accId.isNotBlank() && desc.isNotBlank()
                        ) { Text(strings.confirm) }
                    }
                }
            }
        }
    }
}
