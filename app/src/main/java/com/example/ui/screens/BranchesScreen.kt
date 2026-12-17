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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddBusiness
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.LocationOn
import androidx.compose.material.icons.filled.Store
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.local.dao.BranchProfitabilitySqlRow
import com.example.data.local.entity.BranchEntity
import com.example.ui.components.FinancialBarChartItem
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanEmptyState
import com.example.ui.components.MizanFinancialBarChartCard
import com.example.ui.components.MizanSectionHeader
import com.example.ui.components.MizanStatusBadge
import com.example.ui.theme.LocalMizanSemanticColors

@Composable
fun BranchesScreen(
    isArabic: Boolean,
    branches: List<BranchEntity>,
    branchProfitability: List<BranchProfitabilitySqlRow>,
    activeBranchId: String?,
    baseCurrencyCode: String,
    baseScale: Int,
    onSelectActiveBranch: (String?) -> Unit,
    onCreateBranch: (code: String, nameAr: String, city: String, phone: String, manager: String) -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    var showCreateDialog by remember { mutableStateOf(false) }

    Scaffold(
        floatingActionButton = {
            ExtendedFloatingActionButton(
                onClick = { showCreateDialog = true },
                icon = { Icon(Icons.Default.AddBusiness, contentDescription = null) },
                text = { Text(if (isArabic) "إضافة فرع جديد" else "Add Branch") },
                modifier = Modifier.testTag("add_branch_fab")
            )
        }
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .testTag("branches_screen"),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 96.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            item {
                MizanSectionHeader(
                    title = if (isArabic) "إدارة الفروع وتقارير الربحية" else "Multi-Branch Management",
                    subtitle = if (isArabic)
                        "اختر فرعاً لتصفية العمليات أو قارن مبيعات وصافي أرباح كل فرع لحظياً"
                    else
                        "Filter operations by branch or compare per-branch sales and profitability"
                )
            }

            // Active Branch Quick Filter
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    FilterChip(
                        selected = activeBranchId == null,
                        onClick = { onSelectActiveBranch(null) },
                        label = { Text(if (isArabic) "كل الفروع (${branches.size})" else "All Branches") }
                    )
                    branches.take(3).forEach { branch ->
                        FilterChip(
                            selected = activeBranchId == branch.id,
                            onClick = { onSelectActiveBranch(branch.id) },
                            label = { Text(branch.code) }
                        )
                    }
                }
            }

            // Per-Branch Sales Comparison Chart
            if (branchProfitability.isNotEmpty()) {
                item {
                    val chartItems = branchProfitability.mapIndexed { idx, row ->
                        val color = when (idx % 3) {
                            0 -> MaterialTheme.colorScheme.primary
                            1 -> semantic.positive
                            else -> MaterialTheme.colorScheme.tertiary
                        }
                        FinancialBarChartItem(
                            label = row.branchCode,
                            amountMinor = row.salesMinor,
                            color = color
                        )
                    }
                    MizanFinancialBarChartCard(
                        title = if (isArabic) "مقارنة مبيعات الفروع" else "Branch Sales Comparison",
                        subtitle = if (isArabic) "إجمالي المبيعات المرحّلة لكل فرع" else "Posted sales by branch",
                        items = chartItems,
                        currencyCode = baseCurrencyCode,
                        minorUnitScale = baseScale
                    )
                }
            }

            if (branches.isEmpty()) {
                item {
                    MizanEmptyState(
                        icon = Icons.Default.Store,
                        title = if (isArabic) "لا توجد فروع مضافة بعد" else "No Branches Yet",
                        subtitle = if (isArabic) "اضغط «إضافة فرع جديد» لتقسيم مبيعاتك ومستودعاتك حسب الفروع" else "Tap Add Branch to segment sales and warehouses"
                    )
                }
            } else {
                items(branches, key = { it.id }) { branch ->
                    val stats = branchProfitability.firstOrNull { it.branchId == branch.id }
                    val netEstimate = (stats?.salesMinor ?: 0L) - (stats?.purchasesMinor ?: 0L) - (stats?.expensesMinor ?: 0L)
                    val isSelected = activeBranchId == branch.id

                    Card(
                        onClick = { onSelectActiveBranch(if (isSelected) null else branch.id) },
                        shape = RoundedCornerShape(18.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        border = BorderStroke(
                            if (isSelected) 1.5.dp else 1.dp,
                            if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
                        )
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    modifier = Modifier.weight(1f)
                                ) {
                                    Icon(
                                        imageVector = if (isSelected) Icons.Default.CheckCircle else Icons.Default.Store,
                                        contentDescription = null,
                                        tint = MaterialTheme.colorScheme.primary
                                    )
                                    Column {
                                        Text(
                                            text = "${branch.code} · ${if (isArabic) branch.nameAr else branch.nameEn}",
                                            style = MaterialTheme.typography.titleSmall,
                                            fontWeight = FontWeight.Bold
                                        )
                                        if (branch.city.isNotBlank() || branch.managerName.isNotBlank()) {
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(4.dp)
                                            ) {
                                                Icon(
                                                    Icons.Default.LocationOn,
                                                    contentDescription = null,
                                                    modifier = Modifier.size(14.dp),
                                                    tint = MaterialTheme.colorScheme.onSurfaceVariant
                                                )
                                                Text(
                                                    text = listOf(branch.city, branch.managerName).filter { it.isNotBlank() }.joinToString(" · "),
                                                    style = MaterialTheme.typography.bodySmall,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                                )
                                            }
                                        }
                                    }
                                }
                                if (branch.isMain) {
                                    MizanStatusBadge(
                                        label = if (isArabic) "رئيسي" else "Main",
                                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer
                                    )
                                }
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Column {
                                    Text(
                                        text = if (isArabic) "المبيعات" else "Sales",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                    MizanAmountText(
                                        amountMinor = stats?.salesMinor ?: 0L,
                                        currencyCode = baseCurrencyCode,
                                        minorUnitScale = baseScale,
                                        fontSize = 13.sp,
                                        color = semantic.positive
                                    )
                                }
                                Column {
                                    Text(
                                        text = if (isArabic) "المصروفات" else "Expenses",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                    MizanAmountText(
                                        amountMinor = stats?.expensesMinor ?: 0L,
                                        currencyCode = baseCurrencyCode,
                                        minorUnitScale = baseScale,
                                        fontSize = 13.sp,
                                        color = semantic.negative
                                    )
                                }
                                Column(horizontalAlignment = Alignment.End) {
                                    Text(
                                        text = if (isArabic) "صافي الفرع" else "Branch Net",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                    MizanAmountText(
                                        amountMinor = netEstimate,
                                        currencyCode = baseCurrencyCode,
                                        minorUnitScale = baseScale,
                                        fontSize = 13.sp,
                                        colorBySign = true
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showCreateDialog) {
        var code by remember { mutableStateOf("B${(branches.size + 1).toString().padStart(2, '0')}") }
        var nameAr by remember { mutableStateOf("") }
        var city by remember { mutableStateOf("") }
        var phone by remember { mutableStateOf("") }
        var manager by remember { mutableStateOf("") }

        AlertDialog(
            onDismissRequest = { showCreateDialog = false },
            title = { Text(if (isArabic) "إضافة فرع جديد" else "Create New Branch") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = code,
                        onValueChange = { code = it.uppercase().take(8) },
                        label = { Text(if (isArabic) "رمز الفرع (مثل B02)" else "Branch Code") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = nameAr,
                        onValueChange = { nameAr = it },
                        label = { Text(if (isArabic) "اسم الفرع *" else "Branch Name *") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = city,
                        onValueChange = { city = it },
                        label = { Text(if (isArabic) "المدينة / الموقع" else "City / Location") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = manager,
                        onValueChange = { manager = it },
                        label = { Text(if (isArabic) "اسم مدير الفرع" else "Branch Manager") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = phone,
                        onValueChange = { phone = it },
                        label = { Text(if (isArabic) "هاتف الفرع" else "Phone") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = nameAr.trim().isNotBlank(),
                    onClick = {
                        onCreateBranch(code, nameAr, city, phone, manager)
                        showCreateDialog = false
                    }
                ) {
                    Text(if (isArabic) "حفظ الفرع" else "Save Branch")
                }
            },
            dismissButton = {
                TextButton(onClick = { showCreateDialog = false }) {
                    Text(if (isArabic) "إلغاء" else "Cancel")
                }
            }
        )
    }
}
