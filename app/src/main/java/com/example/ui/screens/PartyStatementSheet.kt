package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import com.example.data.local.entity.PartyEntity
import com.example.domain.money.MoneyEngine
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.InventoryAndGovernanceViewModel
import com.example.ui.viewmodel.MizanUiState

@Composable
fun PartyStatementSheet(
    state: MizanUiState,
    strings: MizanStrings,
    party: PartyEntity,
    governanceViewModel: InventoryAndGovernanceViewModel,
    onDismiss: () -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    val govState by governanceViewModel.uiState.collectAsStateWithLifecycle()
    val curMeta = state.core.currencies.firstOrNull { it.code == party.currencyCode } ?: state.baseCurrency
    val scale = curMeta?.minorUnitScale ?: 2
    val disp = curMeta?.displayScale ?: scale

    var priceTier by remember(party.id) { mutableStateOf(party.priceTierCode) }
    var creditLimitText by remember(party.id) {
        mutableStateOf(MoneyEngine.formatMinor(party.creditLimitMinor, scale, scale).replace(",", ""))
    }
    var archived by remember(party.id) { mutableStateOf(party.isArchived) }

    LaunchedEffect(party.id) {
        governanceViewModel.loadPartyStatement(state.activeCompanyId, party.id)
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.95f)
                .padding(vertical = 18.dp),
            shape = RoundedCornerShape(22.dp),
            color = MaterialTheme.colorScheme.surface
        ) {
            Column(
                modifier = Modifier
                    .padding(16.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = if (state.isArabic) party.nameAr else party.nameEn,
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = "${party.code} • ${party.currencyCode} • ${strings.pick("شريحة السعر:", "Price Tier:")} ${party.priceTierCode}",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                }

                val report = govState.activePartyStatement
                if (govState.isBusy && report == null) {
                    CircularProgressIndicator(modifier = Modifier.align(Alignment.CenterHorizontally))
                } else if (report != null && report.partyId == party.id) {
                    // KPI Summary Strip
                    Card(
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.4f))
                    ) {
                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(strings.pick("إجمالي الفواتير:", "Invoiced:"), style = MaterialTheme.typography.bodySmall)
                                MizanAmountText(report.totalInvoicedMinor, report.currencyCode, scale, disp, 13.sp)
                            }
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(strings.pick("المحصّل / المسدّد:", "Collected / Paid:"), style = MaterialTheme.typography.bodySmall)
                                MizanAmountText(report.totalCollectedOrPaidMinor, report.currencyCode, scale, disp, 13.sp, color = semantic.positive)
                            }
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(strings.pick("المتبقي بالفواتير المفتوحة:", "Open Invoices:"), style = MaterialTheme.typography.bodySmall)
                                MizanAmountText(report.openInvoicesBalanceMinor, report.currencyCode, scale, disp, 13.sp)
                            }
                            if (report.advanceCreditBalanceMinor > 0L) {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(strings.pick("رصيد الدفعات المقدمة:", "Advance Credits:"), style = MaterialTheme.typography.bodySmall)
                                    MizanAmountText(report.advanceCreditBalanceMinor, report.currencyCode, scale, disp, 13.sp, color = semantic.info)
                                }
                            }
                            HorizontalDivider()
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(strings.pick("الرصيد الختامي:", "Closing Balance:"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                                MizanAmountText(report.closingBalanceMinor, report.currencyCode, scale, disp, 15.sp, colorBySign = true)
                            }
                        }
                    }

                    // Statement Ledger Lines
                    Text(
                        text = strings.pick("كشف الحركات والتخصيصات (${report.entries.size})", "Statement & Allocations (${report.entries.size})"),
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold
                    )
                    if (report.entries.isEmpty()) {
                        Text(
                            text = strings.pick("لا توجد حركات مسجلة لهذا الطرف بعد.", "No transactions posted for this party yet."),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    } else {
                        report.entries.forEach { entry ->
                            Card(
                                shape = RoundedCornerShape(12.dp),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                            ) {
                                Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(entry.docNumber, style = MizanMonoNumericStyle.copy(fontSize = 12.sp), color = MaterialTheme.colorScheme.primary)
                                        Text(entry.date, style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                    Text(entry.description, style = MaterialTheme.typography.bodySmall)
                                    if (entry.allocationSummary.isNotBlank()) {
                                        MizanStatusBadge(entry.allocationSummary, semantic.infoContainer, semantic.info)
                                    }
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(
                                            text = if (entry.debitMinor > 0L) {
                                                "${strings.pick("مدين", "Dr")}: ${MoneyEngine.formatMinor(entry.debitMinor, scale, disp)}"
                                            } else {
                                                "${strings.pick("دائن", "Cr")}: ${MoneyEngine.formatMinor(entry.creditMinor, scale, disp)}"
                                            },
                                            style = MizanMonoNumericStyle.copy(fontSize = 12.sp)
                                        )
                                        MizanAmountText(entry.runningBalanceMinor, entry.currencyCode, scale, disp, 13.sp, colorBySign = true)
                                    }
                                }
                            }
                        }
                    }
                }

                HorizontalDivider()

                // Party Governance Panel (Price Tier + Credit Limit + Archive)
                Text(
                    text = strings.pick("حوكمة الطرف وشريحة التسعير", "Party Governance & Price Tier"),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    MizanDropdownField(
                        label = strings.pick("شريحة السعر", "Price Tier"),
                        selectedLabel = priceTier,
                        options = listOf(
                            "retail" to strings.pick("قطاعي (retail)", "Retail"),
                            "wholesale" to strings.pick("جملة (wholesale)", "Wholesale"),
                            "vip" to strings.pick("مميز (vip)", "VIP")
                        ),
                        onSelect = { priceTier = it },
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = creditLimitText,
                        onValueChange = { creditLimitText = it },
                        label = { Text(strings.pick("سقف الائتمان", "Credit Limit")) },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(strings.pick("أرشفة الطرف (إخفاء من الفواتير الجديدة)", "Archive Party"), style = MaterialTheme.typography.bodyMedium)
                    Switch(checked = archived, onCheckedChange = { archived = it })
                }

                govState.statusMessage?.let { MizanStatusBadge(it, semantic.positiveContainer, semantic.positive) }
                govState.errorMessage?.let { MizanStatusBadge(it, semantic.negativeContainer, semantic.negative) }

                Button(
                    onClick = {
                        val limitMinor = runCatching { MoneyEngine.parseMajorToMinor(creditLimitText, scale) }.getOrDefault(0L)
                        governanceViewModel.updatePartyGovernance(
                            companyId = state.activeCompanyId,
                            partyId = party.id,
                            priceTierCode = priceTier,
                            creditLimitMinor = limitMinor,
                            isArchived = archived,
                            actorUserId = state.activeActorId
                        )
                    },
                    modifier = Modifier.fillMaxWidth().height(48.dp).testTag("party_governance_save_btn")
                ) {
                    Text(strings.pick("حفظ إعدادات الطرف", "Save Party Governance"))
                }
            }
        }
    }
}
