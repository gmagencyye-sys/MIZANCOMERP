package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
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
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.domain.ai.FinancialAdvisorContext
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.viewmodel.AiFinancialAdvisorViewModel
import com.example.ui.viewmodel.MizanUiState

/**
 * Interactive AI Financial Advisor bottom sheet powered by Firebase AI Logic.
 * Grounded directly in the active company's real integer-computed ledger KPIs.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun AiFinancialAdvisorSheet(
    state: MizanUiState,
    strings: MizanStrings,
    advisorViewModel: AiFinancialAdvisorViewModel,
    rentalOverdueCount: Int,
    rentalExpiringCount: Int,
    isPaidPlan: Boolean = false,
    aiAdvisorUsed: Int = 0,
    aiAdvisorLimit: Int = 5,
    onAskWithQuota: ((prompt: String, onAllowed: () -> Unit) -> Unit)? = null,
    onDismiss: () -> Unit
) {
    val advisorState by advisorViewModel.uiState.collectAsStateWithLifecycle()
    val semantic = LocalMizanSemanticColors.current
    var inputText by remember { mutableStateOf("") }

    val baseCur = state.baseCurrency
    val baseCode = baseCur?.code.orEmpty()
    val baseScale = baseCur?.minorUnitScale ?: 2
    val baseDisplay = baseCur?.displayScale ?: 2

    val advisorContext = remember(state, rentalOverdueCount, rentalExpiringCount) {
        val openSales = state.commercial.invoices.filter {
            it.invoiceType == "sales" && it.status != "paid" && it.status != "draft" && it.status != "void"
        }
        val openPurchases = state.commercial.invoices.filter {
            it.invoiceType == "purchase" && it.status != "paid" && it.status != "draft" && it.status != "void"
        }
        val lowStock = state.commercial.inventoryItems.count { it.qtyOnHandScaled <= it.reorderLevelScaled }
        val companyName = state.activeCompany?.let {
            if (state.isArabic) it.legalNameAr else it.legalNameEn
        } ?: "Mizan ERP"

        FinancialAdvisorContext(
            companyName = companyName,
            baseCurrencyCode = baseCode,
            minorUnitScale = baseScale,
            displayScale = baseDisplay,
            totalRevenueBaseMinor = state.incomeStatement.totalRevenueBaseMinor,
            totalExpenseBaseMinor = state.incomeStatement.totalExpenseBaseMinor,
            netIncomeBaseMinor = state.incomeStatement.netIncomeBaseMinor,
            totalAssetsBaseMinor = state.balanceSheet.totalAssetsBaseMinor,
            totalLiabilitiesBaseMinor = state.balanceSheet.totalLiabilitiesBaseMinor,
            endingCashBaseMinor = state.cashFlow.endingCashBaseMinor,
            unpaidReceivablesMinor = openSales.sumOf { (it.totalMinor - it.paidMinor).coerceAtLeast(0L) },
            unpaidPayablesMinor = openPurchases.sumOf { (it.totalMinor - it.paidMinor).coerceAtLeast(0L) },
            lowStockCount = lowStock,
            openInvoicesCount = openSales.size + openPurchases.size,
            postedEntriesCount = state.core.journalEntries.size,
            rentalOverdueCount = rentalOverdueCount,
            rentalExpiringCount = rentalExpiringCount,
            isArabic = state.isArabic
        )
    }

    val quickPrompts = remember(state.isArabic) {
        if (state.isArabic) {
            listOf(
                "تحليل الربحية والسيولة" to "حلّل الوضع المالي الحالي للمنشأة (الإيرادات، المصروفات، صافي الربح، والسيولة النقدية) وقدّم 3 توصيات عملية فورية.",
                "تنبيهات الديون والمخزون" to "قيّم مخاطر الذمم المدينة والدائنة وتنبيهات نقص المخزون واقترح أولويات التحصيل وإعادة التوريد.",
                "ملخص الإيجارات والتحصيل" to "راجع مؤشرات الأقساط المتأخرة والعقود القريبة من الانتهاء واقترح خطة متابعة سريعة."
            )
        } else {
            listOf(
                "Profit & Liquidity" to "Analyze current revenue, expenses, net income, and cash liquidity, and give 3 immediate action items.",
                "Debts & Inventory" to "Assess receivables/payables risk and low-stock items, and prioritize collection and restocking.",
                "Rentals & Collections" to "Review overdue rental installments and expiring contracts and suggest a collection follow-up plan."
            )
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 18.dp, vertical = 8.dp)
                .testTag("ai_financial_advisor_sheet"),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    Icon(
                        imageVector = Icons.Default.AutoAwesome,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary
                    )
                    Column {
                        Text(
                            text = strings.pick("المستشار المالي الذكي", "AI Financial Advisor"),
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = strings.pick(
                                "تحليل فوري مبني على أرقام دفاترك الفعلية ($baseCode)",
                                "Live insights grounded in your actual ledger ($baseCode)"
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
                if (advisorState.messages.isNotEmpty()) {
                    IconButton(
                        onClick = advisorViewModel::clearSession,
                        modifier = Modifier.testTag("ai_advisor_clear_btn")
                    ) {
                        Icon(
                            imageVector = Icons.Default.DeleteSweep,
                            contentDescription = strings.pick("مسح المحادثة", "Clear conversation")
                        )
                    }
                }
            }

            val dispatchPrompt: (String) -> Unit = { prompt ->
                if (onAskWithQuota != null) {
                    onAskWithQuota(prompt) {
                        advisorViewModel.askAdvisor(prompt, advisorContext)
                    }
                } else {
                    advisorViewModel.askAdvisor(prompt, advisorContext)
                }
            }

            Surface(
                shape = RoundedCornerShape(12.dp),
                color = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.45f),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("ai_advisor_privacy_notice")
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Default.Shield,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.secondary,
                        modifier = Modifier.size(18.dp)
                    )
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = strings.pick(
                                "إشعار الخصوصية: تُرسل مؤشرات مالية إجمالية فقط للتحليل الذكي دون إرسال أسماء أو أرقام العملاء أو بياناتهم الشخصية.",
                                "Privacy notice: Only aggregated financial KPIs are sent for AI analysis — no customer names, phone numbers, or personal records."
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSecondaryContainer
                        )
                        if (!isPaidPlan) {
                            val remaining = (aiAdvisorLimit - aiAdvisorUsed).coerceAtLeast(0)
                            Text(
                                text = strings.pick(
                                    "الحصة الشهرية المتبقية: $remaining من $aiAdvisorLimit استشارات",
                                    "Monthly quota remaining: $remaining of $aiAdvisorLimit insights"
                                ),
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.primary
                            )
                        }
                    }
                }
            }

            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                quickPrompts.forEachIndexed { index, (label, prompt) ->
                    AssistChip(
                        onClick = { dispatchPrompt(prompt) },
                        enabled = !advisorState.isLoading,
                        label = { Text(label) },
                        modifier = Modifier.testTag("ai_advisor_quick_chip_$index")
                    )
                }
            }

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 160.dp, max = 360.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                if (advisorState.messages.isEmpty() && !advisorState.isLoading) {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            text = strings.pick(
                                "اختر أحد التحليلات السريعة أعلاه أو اكتب سؤالك المالي مباشرة (مثل: كيف أحسّن التدفق النقدي هذا الشهر؟).",
                                "Tap any quick insight above or ask a financial question directly (e.g., How can I improve cash flow this month?)."
                            ),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(14.dp)
                        )
                    }
                }

                advisorState.messages.forEach { msg ->
                    Card(
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(
                            containerColor = if (msg.isUser) {
                                MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.6f)
                            } else {
                                MaterialTheme.colorScheme.surface
                            }
                        ),
                        border = BorderStroke(
                            1.dp,
                            if (msg.isUser) MaterialTheme.colorScheme.primary.copy(alpha = 0.25f)
                            else MaterialTheme.colorScheme.outlineVariant
                        ),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(
                            modifier = Modifier.padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Text(
                                text = if (msg.isUser) strings.pick("أنت", "You")
                                else strings.pick("المستشار الذكي", "AI Advisor"),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.primary,
                                fontWeight = FontWeight.SemiBold
                            )
                            Text(
                                text = msg.text,
                                style = MaterialTheme.typography.bodyMedium
                            )
                        }
                    }
                }

                if (advisorState.isLoading) {
                    Card(
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(
                            modifier = Modifier.padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                                Text(
                                    text = strings.pick("جاري تحليل الأرقام المحاسبية...", "Analyzing your ledger figures..."),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.primary
                                )
                            }
                            if (advisorState.streamingReply.isNotBlank()) {
                                Text(
                                    text = advisorState.streamingReply,
                                    style = MaterialTheme.typography.bodyMedium
                                )
                            }
                        }
                    }
                }

                advisorState.errorMessage?.let { err ->
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = semantic.negativeContainer,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            modifier = Modifier.padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                text = err,
                                style = MaterialTheme.typography.bodySmall,
                                color = semantic.negative,
                                modifier = Modifier.weight(1f)
                            )
                            TextButton(onClick = advisorViewModel::clearError) {
                                Text(strings.pick("إغلاق", "Dismiss"))
                            }
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                OutlinedTextField(
                    value = inputText,
                    onValueChange = { inputText = it },
                    placeholder = {
                        Text(strings.pick("اسأل المستشار المالي...", "Ask your financial advisor..."))
                    },
                    singleLine = true,
                    enabled = !advisorState.isLoading,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("ai_advisor_input")
                )
                FilledIconButton(
                    onClick = {
                        val q = inputText.trim()
                        if (q.isNotEmpty()) {
                            inputText = ""
                            dispatchPrompt(q)
                        }
                    },
                    enabled = inputText.isNotBlank() && !advisorState.isLoading,
                    modifier = Modifier
                        .size(48.dp)
                        .testTag("ai_advisor_send_btn")
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.Send,
                        contentDescription = strings.pick("إرسال", "Send")
                    )
                }
            }

            Spacer(modifier = Modifier.height(16.dp))
        }
    }
}
