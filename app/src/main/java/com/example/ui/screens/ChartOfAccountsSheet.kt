package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountTree
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Archive
import androidx.compose.material.icons.filled.Unarchive
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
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
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.domain.model.AccountType
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.InventoryAndGovernanceViewModel
import com.example.ui.viewmodel.MizanUiState

@Composable
fun ChartOfAccountsSheet(
    state: MizanUiState,
    strings: MizanStrings,
    govViewModel: InventoryAndGovernanceViewModel,
    onDismiss: () -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    val uiState by govViewModel.uiState.collectAsStateWithLifecycle()

    var showCreateForm by remember { mutableStateOf(false) }
    var code by remember { mutableStateOf("") }
    var nameAr by remember { mutableStateOf("") }
    var nameEn by remember { mutableStateOf("") }
    var selectedType by remember { mutableStateOf(AccountType.ASSET) }
    var parentId by remember { mutableStateOf<String?>(null) }
    var isFxPosition by remember { mutableStateOf(false) }

    val baseCur = state.baseCurrency
    val baseCode = baseCur?.code.orEmpty()
    val baseScale = baseCur?.minorUnitScale ?: 2
    val baseDisp = baseCur?.displayScale ?: baseScale

    val balancesByAccountId = remember(state.trialBalance) {
        state.trialBalance.groupBy { it.accountId }.mapValues { (_, list) ->
            list.sumOf { it.netBaseBalanceMinor }
        }
    }

    val accounts = state.core.accounts
    val parentCandidates = remember(accounts, selectedType) {
        accounts.filter { !it.isArchived && it.accountType == selectedType.dbValue }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.95f)
                .padding(vertical = 16.dp),
            shape = RoundedCornerShape(22.dp),
            color = MaterialTheme.colorScheme.surface
        ) {
            Column(
                modifier = Modifier
                    .padding(16.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.AccountTree, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Text(strings.pick("شجرة دليل الحسابات والحوكمة", "Chart of Accounts Tree & Governance"), fontWeight = FontWeight.Bold)
                    }
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                }

                Button(
                    onClick = { showCreateForm = !showCreateForm },
                    modifier = Modifier.fillMaxWidth().testTag("coa_toggle_create_btn")
                ) {
                    Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(strings.pick("إضافة حساب محاسبي جديد", "Add New Ledger Account"))
                }

                if (showCreateForm) {
                    Card(
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f))
                    ) {
                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedTextField(
                                    value = code,
                                    onValueChange = { code = it },
                                    label = { Text(strings.pick("رقم الحساب", "Code")) },
                                    singleLine = true,
                                    modifier = Modifier.weight(0.9f)
                                )
                                MizanDropdownField(
                                    label = strings.pick("التصنيف", "Type"),
                                    selectedLabel = selectedType.dbValue,
                                    options = AccountType.entries.map { it.dbValue to it.dbValue.uppercase() },
                                    onSelect = {
                                        selectedType = AccountType.fromDb(it)
                                        parentId = null
                                    },
                                    modifier = Modifier.weight(1.1f)
                                )
                            }
                            OutlinedTextField(
                                value = nameAr,
                                onValueChange = { nameAr = it },
                                label = { Text(strings.pick("الاسم بالعربية", "Arabic Name")) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            OutlinedTextField(
                                value = nameEn,
                                onValueChange = { nameEn = it },
                                label = { Text(strings.pick("الاسم بالإنجليزية", "English Name")) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            MizanDropdownField(
                                label = strings.pick("الحساب الأب (اختياري)", "Parent Account (Optional)"),
                                selectedLabel = parentCandidates.firstOrNull { it.id == parentId }?.let { "${it.code} — ${it.nameAr}" }
                                    ?: strings.pick("حساب رئيسي (بدون أب)", "Top-Level Root"),
                                options = listOf("" to strings.pick("بدون أب", "None")) + parentCandidates.map {
                                    it.id to "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}"
                                },
                                onSelect = { parentId = it.ifBlank { null } }
                            )
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(checked = isFxPosition, onCheckedChange = { isFxPosition = it })
                                Text(strings.pick("حساب مركز صرف عملات (FX Position)", "FX Position Account"), style = MaterialTheme.typography.bodySmall)
                            }
                            Button(
                                onClick = {
                                    govViewModel.createLedgerAccount(
                                        companyId = state.activeCompanyId,
                                        code = code,
                                        nameAr = nameAr,
                                        nameEn = nameEn,
                                        accountType = selectedType,
                                        parentAccountId = parentId,
                                        isFxPosition = isFxPosition,
                                        actorUserId = state.activeActorId
                                    ) {
                                        code = ""
                                        nameAr = ""
                                        nameEn = ""
                                        showCreateForm = false
                                    }
                                },
                                enabled = code.isNotBlank() && nameAr.isNotBlank() && !uiState.isBusy,
                                modifier = Modifier.fillMaxWidth().height(48.dp).testTag("coa_create_save_btn")
                            ) {
                                Text(strings.pick("حفظ الحساب في الدليل", "Save Account"))
                            }
                        }
                    }
                }

                uiState.statusMessage?.let { MizanStatusBadge(it, semantic.positiveContainer, semantic.positive) }
                uiState.errorMessage?.let { MizanStatusBadge(it, semantic.negativeContainer, semantic.negative) }

                HorizontalDivider()

                // Hierarchical Tree grouped by Account Type
                AccountType.entries.forEach { accType ->
                    val group = accounts.filter { it.accountType == accType.dbValue }
                    if (group.isNotEmpty()) {
                        Text(
                            text = "${accType.dbValue.uppercase()} (${group.size})",
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.primary
                        )
                        group.forEach { acc ->
                            val isChild = !acc.parentAccountId.isNullOrBlank()
                            val bal = balancesByAccountId[acc.id] ?: 0L
                            Card(
                                modifier = Modifier.padding(start = if (isChild) 18.dp else 0.dp),
                                shape = RoundedCornerShape(12.dp),
                                colors = CardDefaults.cardColors(
                                    containerColor = if (acc.isArchived) MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)
                                    else MaterialTheme.colorScheme.surface
                                ),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                            Text(acc.code, style = MizanMonoNumericStyle.copy(fontSize = 12.sp), color = MaterialTheme.colorScheme.primary)
                                            if (acc.isArchived) {
                                                MizanStatusBadge(strings.pick("مؤرشف", "ARCHIVED"), semantic.warningContainer, semantic.warning)
                                            }
                                            if (acc.isFxPosition) {
                                                MizanStatusBadge("FX", semantic.infoContainer, semantic.info)
                                            }
                                        }
                                        Text(
                                            text = if (state.isArabic) acc.nameAr else acc.nameEn,
                                            style = MaterialTheme.typography.bodyMedium
                                        )
                                    }
                                    MizanAmountText(bal, baseCode, baseScale, baseDisp, 12.sp, colorBySign = true)
                                    IconButton(
                                        onClick = {
                                            govViewModel.toggleArchiveAccount(state.activeCompanyId, acc.id, state.activeActorId)
                                        },
                                        modifier = Modifier.testTag("coa_archive_${acc.code}")
                                    ) {
                                        Icon(
                                            imageVector = if (acc.isArchived) Icons.Default.Unarchive else Icons.Default.Archive,
                                            contentDescription = if (acc.isArchived) strings.pick("استعادة", "Restore") else strings.pick("أرشفة", "Archive")
                                        )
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
