package com.example.ui.screens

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
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.local.entity.ApprovalRequestEntity
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanEmptyState
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.MizanUiState

@Composable
fun ApprovalsScreen(
    state: MizanUiState,
    strings: MizanStrings,
    onDecideApproval: (String, Boolean, String) -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    var selectedTab by remember { mutableIntStateOf(0) }
    var pendingDecision by remember { mutableStateOf<Pair<ApprovalRequestEntity, Boolean>?>(null) }

    val userById = remember(state.enterprise.localUsers) { state.enterprise.localUsers.associateBy { it.id } }
    val baseCur = state.baseCurrency
    val baseScale = baseCur?.minorUnitScale ?: 2
    val baseDisplay = baseCur?.displayScale ?: 2

    val pendingList = state.enterprise.approvalRequests.filter { it.status == "pending" }
    val historyList = state.enterprise.approvalRequests.filter { it.status != "pending" }
    val shown = if (selectedTab == 0) pendingList else historyList

    Column(
        modifier = Modifier
            .fillMaxSize()
            .testTag("approvals_screen")
    ) {
        TabRow(selectedTabIndex = selectedTab) {
            Tab(selected = selectedTab == 0, onClick = { selectedTab = 0 }, text = { Text("${strings.pendingTab} (${pendingList.size})") })
            Tab(selected = selectedTab == 1, onClick = { selectedTab = 1 }, text = { Text("${strings.historyTab} (${historyList.size})") })
        }

        LazyColumn(
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.25f))
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(12.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(Icons.Default.VerifiedUser, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Text(
                            text = if (state.makerCheckerEnabled) {
                                strings.pick(
                                    "قاعدة الصانع والمدقق (Maker-Checker) مفعّلة: لا يمكن لمنشئ الطلب اعتماد طلبه نفسه.",
                                    "Maker-Checker active: requesters cannot self-approve. Switch user in Security to approve."
                                )
                            } else {
                                strings.pick("الاعتماد المباشر مفعّل (Maker-Checker متوقف).", "Direct approval enabled (Maker-Checker off).")
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onPrimaryContainer
                        )
                    }
                }
            }

            if (shown.isEmpty()) {
                item {
                    MizanEmptyState(
                        icon = Icons.Default.VerifiedUser,
                        title = strings.pick("لا توجد طلبات في هذا القسم", "No requests here"),
                        subtitle = strings.pick("ستظهر طلبات الرواتب والمصروفات والإشعارات وإعادة فتح الفترات هنا.", "Payroll, expense claims, credit notes, and period reopens appear here.")
                    )
                }
            } else {
                items(shown, key = { it.id }) { req ->
                    val requester = userById[req.requestedBy]
                    val isSelfRequest = state.makerCheckerEnabled && state.activeUser?.id == req.requestedBy
                    val (bg, fg) = when (req.status) {
                        "approved" -> semantic.positiveContainer to semantic.positive
                        "rejected" -> semantic.negativeContainer to semantic.negative
                        else -> semantic.warningContainer to semantic.warning
                    }
                    Card(
                        shape = RoundedCornerShape(16.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                    ) {
                        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                MizanStatusBadge(req.requestType.uppercase(), MaterialTheme.colorScheme.secondaryContainer, MaterialTheme.colorScheme.onSecondaryContainer)
                                MizanStatusBadge(req.status.uppercase(), bg, fg)
                            }
                            Text(
                                text = if (state.isArabic) req.titleAr else req.titleEn,
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold
                            )
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(
                                    text = "${strings.pick("مقدم الطلب", "Maker")}: ${requester?.let { if (state.isArabic) it.displayNameAr else it.displayNameEn } ?: req.requestedBy}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                                if (req.amountMinor > 0L) {
                                    MizanAmountText(req.amountMinor, req.currencyCode, baseScale, baseDisplay, 14.sp)
                                }
                            }
                            Text(
                                text = "SHA256: ${req.payloadHash.take(18)}...",
                                style = MizanMonoNumericStyle.copy(fontSize = 10.sp),
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            if (req.decisionNote.isNotBlank()) {
                                Text(
                                    text = "${strings.pick("ملاحظة", "Note")}: ${req.decisionNote}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                            if (req.status == "pending") {
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                if (isSelfRequest) {
                                    Text(
                                        text = strings.pick(
                                            "تنبيه Maker-Checker: بدّل المستخدم إلى مدير/مالك آخر من شاشة الأمان لاعتماد هذا الطلب.",
                                            "Maker-Checker notice: switch to another authorized approver in Security to approve."
                                        ),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = semantic.warning
                                    )
                                }
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    OutlinedButton(
                                        onClick = { pendingDecision = req to false },
                                        modifier = Modifier.weight(1f).testTag("btn_reject_${req.id}")
                                    ) {
                                        Icon(Icons.Default.Close, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(4.dp))
                                        Text(strings.rejectAction)
                                    }
                                    Button(
                                        onClick = { pendingDecision = req to true },
                                        modifier = Modifier.weight(1f).testTag("btn_approve_${req.id}")
                                    ) {
                                        Icon(Icons.Default.CheckCircle, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(4.dp))
                                        Text(strings.approveAction)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    pendingDecision?.let { (req, approve) ->
        var note by remember(req.id, approve) { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { pendingDecision = null },
            title = { Text(if (approve) strings.approveAction else strings.rejectAction) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(if (state.isArabic) req.titleAr else req.titleEn, style = MaterialTheme.typography.bodyMedium)
                    OutlinedTextField(
                        value = note,
                        onValueChange = { note = it },
                        label = { Text(strings.pick("ملاحظة القرار (اختياري)", "Decision Note (optional)")) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(onClick = {
                    onDecideApproval(req.id, approve, note)
                    pendingDecision = null
                }) { Text(strings.confirm) }
            },
            dismissButton = { TextButton(onClick = { pendingDecision = null }) { Text(strings.cancel) } }
        )
    }
}
