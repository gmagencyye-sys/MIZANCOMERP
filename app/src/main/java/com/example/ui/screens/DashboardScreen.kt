package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.FactCheck
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.automirrored.filled.ReceiptLong
import androidx.compose.material.icons.automirrored.filled.TrendingDown
import androidx.compose.material.icons.automirrored.filled.TrendingUp
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.AccountBalanceWallet
import androidx.compose.material.icons.filled.AddCircleOutline
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Backup
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.CurrencyExchange
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.DirectionsCar
import androidx.compose.material.icons.filled.Payments
import androidx.compose.material.icons.filled.PointOfSale
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.local.entity.TreasuryAccountEntity
import com.example.domain.money.MoneyEngine
import com.example.domain.security.RbacEngine
import com.example.ui.components.FinancialBarChartItem
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanFinancialBarChartCard
import com.example.ui.components.MizanHelpTooltipIcon
import com.example.ui.components.MizanKpiCard
import com.example.ui.components.MizanSectionHeader
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.MizanUiState

@Composable
fun DashboardScreen(
    state: MizanUiState,
    strings: MizanStrings,
    onNavigatePos: () -> Unit,
    onNavigateApprovals: () -> Unit,
    onNavigateLedger: () -> Unit,
    onNavigateCommercial: () -> Unit,
    onNavigateTreasury: () -> Unit,
    onNavigateReports: () -> Unit,
    onNavigateInventory: () -> Unit,
    onNavigateLearningGuide: () -> Unit,
    onNavigateSecurityCloud: () -> Unit,
    onOpenAiScanner: () -> Unit,
    onOpenAiAdvisor: () -> Unit = {},
    onDismissGuideBanner: () -> Unit,
    onDismissLocalProtectionReminder: () -> Unit,
    rentalOverdueCount: Int = 0,
    rentalExpiringCount: Int = 0,
    isPaidPlan: Boolean = false,
    onNavigateRentals: () -> Unit = {},
    onNavigatePlans: () -> Unit = {},
    onNavigateCurrencyExchange: (String?) -> Unit = {},
    onNavigateDailyReview: () -> Unit = {}
) {
    val semantic = LocalMizanSemanticColors.current
    val baseCur = state.baseCurrency
    val baseCode = baseCur?.code.orEmpty()
    val baseScale = baseCur?.minorUnitScale ?: 2
    val baseDisplay = baseCur?.displayScale ?: 2
    var selectedTreasuryAction by remember { mutableStateOf<Triple<TreasuryAccountEntity, Long, Int>?>(null) }

    val lowStockItems = state.commercial.inventoryItems.filter {
        it.qtyOnHandScaled <= it.reorderLevelScaled
    }
    val pendingInstallments = state.growth.installmentItems.filter { it.status == "pending" }
    val unpaidReceivablesMinor = state.commercial.invoices
        .filter { it.invoiceType == "sales" && it.status != "paid" && it.status != "draft" }
        .sumOf { (it.totalMinor - it.paidMinor).coerceAtLeast(0L) }

    val treasuryBalances = state.commercial.treasuryAccounts.map { trs ->
        val tbRow = state.trialBalance.firstOrNull { it.accountId == trs.ledgerAccountId }
        Triple(trs, tbRow?.netBalanceMinor ?: 0L, tbRow?.minorUnitScale ?: 2)
    }
    val totalCashBaseMinor = treasuryBalances
        .filter { it.first.currencyCode == baseCode }
        .sumOf { it.second }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("dashboard_screen"),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 96.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // 0. Smart Rental Overdue / Expiring Contracts Alert Card (when active)
        if (rentalOverdueCount > 0 || rentalExpiringCount > 0) {
            item {
                Card(
                    onClick = onNavigateRentals,
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = semantic.warningContainer.copy(alpha = 0.7f)),
                    border = BorderStroke(1.dp, semantic.warning.copy(alpha = 0.5f)),
                    modifier = Modifier.testTag("dashboard_rental_alerts_card")
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.weight(1f)
                        ) {
                            Icon(Icons.Default.DirectionsCar, contentDescription = null, tint = semantic.warning)
                            Column {
                                Text(
                                    text = strings.pick("تنبيهات الإيجارات والأقساط", "Rental & Lease Alerts"),
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.Bold
                                )
                                Text(
                                    text = strings.pick(
                                        "أقساط متأخرة: $rentalOverdueCount • عقود تنتهي خلال 14 يوماً: $rentalExpiringCount",
                                        "Overdue installments: $rentalOverdueCount • Expiring soon: $rentalExpiringCount"
                                    ),
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                        }
                        FilledTonalButton(onClick = onNavigateRentals) {
                            Text(strings.pick("متابعة", "Open"))
                        }
                    }
                }
            }
        }

        // 1. Smart Non-Intrusive Local Data-Protection Reminder Card (ONLY when triggered in LOCAL mode)
        if (state.shouldShowLocalProtectionReminder) {
            item {
                Card(
                    shape = RoundedCornerShape(18.dp),
                    colors = CardDefaults.cardColors(containerColor = semantic.warningContainer.copy(alpha = 0.72f)),
                    border = BorderStroke(1.dp, semantic.warning.copy(alpha = 0.45f)),
                    modifier = Modifier.testTag("local_protection_reminder_card")
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.Top
                        ) {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.weight(1f)
                            ) {
                                Icon(Icons.Default.CloudUpload, contentDescription = null, tint = semantic.warning)
                                Column {
                                    Text(
                                        text = strings.pick("حماية بياناتك المحلية", "Protect Your Local Business Data"),
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.Bold,
                                        color = semantic.warning
                                    )
                                    Text(
                                        text = strings.pick(
                                            "بياناتك محفوظة حالياً على هذا الهاتف فقط. اربط حساب جوجل للمزامنة السحابية أو صدّر نسخة احتياطية مشفرة.",
                                            "Your data is stored on this phone only. Link Google for cloud sync or export an encrypted backup."
                                        ),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurface
                                    )
                                }
                            }
                            IconButton(
                                onClick = onDismissLocalProtectionReminder,
                                modifier = Modifier.testTag("dismiss_local_reminder_btn")
                            ) {
                                Icon(Icons.Default.Close, contentDescription = strings.pick("إخفاء", "Dismiss"), modifier = Modifier.size(18.dp))
                            }
                        }
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = onNavigateSecurityCloud,
                                modifier = Modifier.weight(1f).testTag("reminder_link_google_btn")
                            ) {
                                Icon(Icons.Default.CloudUpload, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(strings.pick("ربط بجوجل", "Link Google"), maxLines = 1)
                            }
                            OutlinedButton(
                                onClick = onNavigateSecurityCloud,
                                modifier = Modifier.weight(1f).testTag("reminder_backup_btn")
                            ) {
                                Icon(Icons.Default.Backup, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(strings.pick("نسخة مشفرة", "Backup"), maxLines = 1)
                            }
                        }
                    }
                }
            }
        }

        // 2. Gentle First-Time Learning Guide Card (until dismissed)
        if (!state.hasDismissedGuideBanner) {
            item {
                Card(
                    onClick = onNavigateLearningGuide,
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.65f)),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.secondary.copy(alpha = 0.3f)),
                    modifier = Modifier.testTag("dashboard_guide_banner")
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.weight(1f)
                        ) {
                            Icon(Icons.AutoMirrored.Filled.MenuBook, contentDescription = null, tint = MaterialTheme.colorScheme.secondary)
                            Column {
                                Text(
                                    text = strings.pick("جديد على ميزان؟ تعلّم الخطوات في دقيقتين", "New to Mizan? Learn in 2 Minutes"),
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.Bold
                                )
                                Text(
                                    text = strings.pick("دليل مبسّط يعمل بدون إنترنت بأمثلة عملية لكل شاشة", "Offline step-by-step guide with practical examples"),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                        IconButton(onClick = onDismissGuideBanner) {
                            Icon(Icons.Default.Close, contentDescription = strings.pick("إغلاق", "Close"), modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        }

        // 3. Editorial Hero Summary Card
        item {
            Surface(
                shape = RoundedCornerShape(22.dp),
                color = MaterialTheme.colorScheme.primary,
                tonalElevation = 2.dp,
                modifier = Modifier.fillMaxWidth()
            ) {
                Box(
                    modifier = Modifier
                        .background(
                            Brush.linearGradient(
                                listOf(
                                    MaterialTheme.colorScheme.primary,
                                    MaterialTheme.colorScheme.primary.copy(alpha = 0.86f)
                                )
                            )
                        )
                        .padding(18.dp)
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = if (state.isMerchantSimpleMode) {
                                        strings.pick("وضع التاجر المبسّط • جاهز للعمل الفوري", "Simple Merchant Mode • Ready")
                                    } else {
                                        strings.offlineLedgerTag
                                    },
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.82f)
                                )
                                Spacer(modifier = Modifier.height(2.dp))
                                Text(
                                    text = state.activeCompany?.let {
                                        if (state.isArabic) it.legalNameAr else it.legalNameEn
                                    } ?: strings.appTitle,
                                    style = MaterialTheme.typography.titleLarge,
                                    color = MaterialTheme.colorScheme.onPrimary,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                            MizanStatusBadge(
                                label = if (state.allCurrenciesBalanced && state.balanceSheet.isBalanced) strings.balanced else strings.unbalanced,
                                containerColor = if (state.allCurrenciesBalanced) semantic.positiveContainer else semantic.negativeContainer,
                                contentColor = if (state.allCurrenciesBalanced) semantic.positive else semantic.negative
                            )
                        }

                        HorizontalDivider(color = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.16f))

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.Bottom
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = if (state.isMerchantSimpleMode) {
                                        strings.pick("الرصيد النقدي والبنكي", "Cash & Bank Balance")
                                    } else {
                                        strings.totalAssets
                                    },
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.82f)
                                )
                                MizanAmountText(
                                    amountMinor = if (state.isMerchantSimpleMode) totalCashBaseMinor else state.balanceSheet.totalAssetsBaseMinor,
                                    currencyCode = baseCode,
                                    minorUnitScale = baseScale,
                                    displayScale = baseDisplay,
                                    fontSize = 23.sp,
                                    color = MaterialTheme.colorScheme.onPrimary
                                )
                            }
                            Column(horizontalAlignment = Alignment.End) {
                                Text(
                                    text = if (state.isMerchantSimpleMode) {
                                        strings.pick("الفواتير المسجّلة", "Total Invoices")
                                    } else {
                                        strings.postedEntries
                                    },
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.82f)
                                )
                                Text(
                                    text = if (state.isMerchantSimpleMode) "${state.commercial.invoices.size}" else "${state.core.journalEntries.size}",
                                    style = MizanMonoNumericStyle.copy(fontSize = 20.sp),
                                    color = MaterialTheme.colorScheme.onPrimary
                                )
                            }
                        }
                    }
                }
            }
        }

        // 4. Quick Daily Actions (4 Large Buttons in Merchant Simple Mode + AI Scanner Shortcut)
        item {
            MizanSectionHeader(
                title = strings.quickActions,
                trailing = {
                    MizanHelpTooltipIcon(
                        termTitle = strings.pick("الإجراءات السريعة", "Quick Actions"),
                        simpleExplanation = strings.pick(
                            "من هنا تسجّل مبيعاتك ومصروفاتك وفواتيرك بضغطة واحدة، ويقوم ميزان بترحيل القيود المحاسبية تلقائياً في الخلفية.",
                            "Record daily sales, expenses, and invoices in one tap while Mizan automatically posts balanced ledger entries."
                        )
                    )
                }
            )
            Spacer(modifier = Modifier.height(6.dp))
            if (state.isMerchantSimpleMode) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilledTonalButton(
                            onClick = onNavigatePos,
                            modifier = Modifier.weight(1f).height(50.dp).testTag("quick_open_pos")
                        ) {
                            Icon(Icons.Default.PointOfSale, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("بيع سريع", "Quick Sale"), maxLines = 1)
                        }
                        FilledTonalButton(
                            onClick = onNavigateCommercial,
                            modifier = Modifier.weight(1f).height(50.dp).testTag("quick_new_invoice")
                        ) {
                            Icon(Icons.AutoMirrored.Filled.ReceiptLong, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.newInvoice, maxLines = 1)
                        }
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilledTonalButton(
                            onClick = onNavigateTreasury,
                            modifier = Modifier.weight(1f).height(50.dp).testTag("quick_new_voucher")
                        ) {
                            Icon(Icons.Default.Payments, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("سند قبض / صرف", "Receipt / Pay"), maxLines = 1)
                        }
                        Button(
                            onClick = onOpenAiScanner,
                            modifier = Modifier.weight(1f).height(50.dp).testTag("quick_ai_scan_invoice")
                        ) {
                            Icon(Icons.Default.AutoAwesome, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("مسح فاتورة AI", "AI Scan"), maxLines = 1)
                        }
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilledTonalButton(
                            onClick = { onNavigateCurrencyExchange(null) },
                            modifier = Modifier.weight(1f).height(50.dp).testTag("quick_currency_exchange")
                        ) {
                            Icon(Icons.Default.CurrencyExchange, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("صرف العملات", "FX Exchange"), maxLines = 1)
                        }
                        FilledTonalButton(
                            onClick = onNavigateDailyReview,
                            modifier = Modifier.weight(1f).height(50.dp).testTag("quick_daily_review")
                        ) {
                            Icon(Icons.AutoMirrored.Filled.FactCheck, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("مراجعة اليوم", "Daily Review"), maxLines = 1)
                        }
                    }
                    if (RbacEngine.canUseAiFinancialAdvisor(state.activeUser)) {
                        FilledTonalButton(
                            onClick = onOpenAiAdvisor,
                            modifier = Modifier.fillMaxWidth().height(48.dp).testTag("quick_ai_financial_advisor")
                        ) {
                            Icon(Icons.Default.AutoAwesome, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("المستشار المالي الذكي (تحليل فوري)", "AI Financial Advisor (Live Insights)"), maxLines = 1)
                        }
                    }
                }
            } else {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    item {
                        Button(onClick = onOpenAiScanner, modifier = Modifier.testTag("quick_ai_scan_invoice")) {
                            Icon(Icons.Default.AutoAwesome, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("مسح فاتورة بالذكاء", "AI Scan Invoice"))
                        }
                    }
                    if (RbacEngine.canUseAiFinancialAdvisor(state.activeUser)) {
                        item {
                            FilledTonalButton(onClick = onOpenAiAdvisor, modifier = Modifier.testTag("quick_ai_financial_advisor")) {
                                Icon(Icons.Default.AutoAwesome, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text(strings.pick("المستشار المالي AI", "AI Advisor"))
                            }
                        }
                    }
                    item {
                        FilledTonalButton(onClick = onNavigatePos, modifier = Modifier.testTag("quick_open_pos")) {
                            Icon(Icons.Default.PointOfSale, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.openPosAction)
                        }
                    }
                    item {
                        FilledTonalButton(onClick = onNavigateLedger, modifier = Modifier.testTag("quick_new_journal")) {
                            Icon(Icons.Default.AddCircleOutline, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.newJournalEntry)
                        }
                    }
                    item {
                        FilledTonalButton(onClick = onNavigateCommercial, modifier = Modifier.testTag("quick_new_invoice")) {
                            Icon(Icons.AutoMirrored.Filled.ReceiptLong, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.newInvoice)
                        }
                    }
                    item {
                        FilledTonalButton(onClick = onNavigateTreasury, modifier = Modifier.testTag("quick_new_voucher")) {
                            Icon(Icons.Default.Payments, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.newVoucher)
                        }
                    }
                    item {
                        FilledTonalButton(onClick = { onNavigateCurrencyExchange(null) }, modifier = Modifier.testTag("quick_currency_exchange")) {
                            Icon(Icons.Default.CurrencyExchange, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("صرف العملات", "FX Exchange"))
                        }
                    }
                    item {
                        FilledTonalButton(onClick = onNavigateDailyReview, modifier = Modifier.testTag("quick_daily_review")) {
                            Icon(Icons.AutoMirrored.Filled.FactCheck, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("مراجعة اليوم", "Daily Review"))
                        }
                    }
                    item {
                        FilledTonalButton(onClick = onNavigateReports, modifier = Modifier.testTag("quick_open_reports")) {
                            Icon(Icons.Default.Description, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.trialBalance)
                        }
                    }
                }
            }
        }

        // 5. KPI Grid (Sales/Revenue, Expenses, Net Profit, Receivables)
        item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    MizanKpiCard(
                        title = strings.totalRevenue,
                        valueMinor = state.incomeStatement.totalRevenueBaseMinor,
                        currencyCode = baseCode,
                        scale = baseScale,
                        displayScale = baseDisplay,
                        icon = Icons.AutoMirrored.Filled.TrendingUp,
                        accentColor = semantic.positive,
                        accentContainer = semantic.positiveContainer,
                        modifier = Modifier.weight(1f)
                    )
                    MizanKpiCard(
                        title = strings.totalExpenses,
                        valueMinor = state.incomeStatement.totalExpenseBaseMinor,
                        currencyCode = baseCode,
                        scale = baseScale,
                        displayScale = baseDisplay,
                        icon = Icons.AutoMirrored.Filled.TrendingDown,
                        accentColor = semantic.negative,
                        accentContainer = semantic.negativeContainer,
                        modifier = Modifier.weight(1f)
                    )
                }
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    MizanKpiCard(
                        title = strings.netIncome,
                        valueMinor = state.incomeStatement.netIncomeBaseMinor,
                        currencyCode = baseCode,
                        scale = baseScale,
                        displayScale = baseDisplay,
                        icon = Icons.Default.AccountBalance,
                        accentColor = if (state.incomeStatement.netIncomeBaseMinor >= 0L) semantic.positive else semantic.negative,
                        accentContainer = if (state.incomeStatement.netIncomeBaseMinor >= 0L) semantic.positiveContainer else semantic.negativeContainer,
                        modifier = Modifier.weight(1f)
                    )
                    MizanKpiCard(
                        title = strings.pick("ديون لك عند العملاء", "Receivables Due"),
                        valueMinor = unpaidReceivablesMinor,
                        currencyCode = baseCode,
                        scale = baseScale,
                        displayScale = baseDisplay,
                        icon = Icons.Default.Schedule,
                        accentColor = semantic.warning,
                        accentContainer = semantic.warningContainer,
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }

        // 6. Interactive Compose Canvas Financial Chart
        item {
            MizanFinancialBarChartCard(
                title = strings.pick("ملخص الأداء المالي (مبيعات مقابل مصروفات)", "Financial Performance Overview"),
                subtitle = strings.pick("مقارنة لحظية من دفتر الأستاذ العام بالوحدة الصحيحة", "Real-time General Ledger comparison"),
                items = listOf(
                    FinancialBarChartItem(
                        label = strings.pick("الإيرادات", "Revenue"),
                        amountMinor = state.incomeStatement.totalRevenueBaseMinor,
                        color = semantic.positive
                    ),
                    FinancialBarChartItem(
                        label = strings.pick("المصروفات", "Expenses"),
                        amountMinor = state.incomeStatement.totalExpenseBaseMinor,
                        color = semantic.negative
                    ),
                    FinancialBarChartItem(
                        label = strings.pick("صافي الربح", "Net Profit"),
                        amountMinor = state.incomeStatement.netIncomeBaseMinor,
                        color = MaterialTheme.colorScheme.primary
                    )
                ),
                currencyCode = baseCode,
                minorUnitScale = baseScale
            )
        }

        // 7. Pending Maker-Checker Approvals Banner
        if (state.pendingApprovalsCount > 0) {
            item {
                Card(
                    onClick = onNavigateApprovals,
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = semantic.infoContainer.copy(alpha = 0.65f)),
                    border = BorderStroke(1.dp, semantic.info.copy(alpha = 0.4f)),
                    modifier = Modifier.testTag("dashboard_approvals_banner")
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.weight(1f)
                        ) {
                            Icon(Icons.Default.VerifiedUser, contentDescription = null, tint = semantic.info)
                            Column {
                                Text(
                                    text = "${strings.navApprovals} (${state.pendingApprovalsCount})",
                                    style = MaterialTheme.typography.titleSmall,
                                    color = semantic.info
                                )
                                Text(
                                    text = strings.pick("طلبات بانتظار الاعتماد الثنائي قبل الترحيل", "Requests awaiting dual approval before posting"),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                        MizanStatusBadge("${state.pendingApprovalsCount}", semantic.info, MaterialTheme.colorScheme.onPrimary)
                    }
                }
            }
        }

        // 8. Smart Business Alerts (Low Stock + Pending Installments)
        if (lowStockItems.isNotEmpty() || pendingInstallments.isNotEmpty()) {
            item {
                Card(
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = semantic.warningContainer.copy(alpha = 0.55f)),
                    border = BorderStroke(1.dp, semantic.warning.copy(alpha = 0.4f))
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(Icons.Default.Warning, contentDescription = null, tint = semantic.warning)
                            Text(
                                text = strings.pick("تنبيهات ذكية للديون والمخزون", "Smart Stock & Receivables Alerts"),
                                style = MaterialTheme.typography.titleSmall,
                                color = semantic.warning
                            )
                        }
                        if (pendingInstallments.isNotEmpty()) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = strings.pick(
                                        "أقساط بانتظار التحصيل: ${pendingInstallments.size}",
                                        "Installments pending collection: ${pendingInstallments.size}"
                                    ),
                                    style = MaterialTheme.typography.bodySmall
                                )
                                Text(
                                    text = MoneyEngine.formatMinor(
                                        pendingInstallments.sumOf { it.amountMinor },
                                        baseScale,
                                        baseDisplay,
                                        baseCode
                                    ),
                                    style = MizanMonoNumericStyle.copy(fontSize = 12.sp),
                                    color = semantic.warning
                                )
                            }
                        }
                        lowStockItems.take(3).forEach { item ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(
                                    text = "${item.sku} — ${if (state.isArabic) item.nameAr else item.nameEn}",
                                    style = MaterialTheme.typography.bodySmall,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f)
                                )
                                Text(
                                    text = "${MoneyEngine.formatQtyScaled(item.qtyOnHandScaled)} ${item.unitAr}",
                                    style = MizanMonoNumericStyle.copy(fontSize = 12.sp),
                                    color = semantic.warning
                                )
                            }
                        }
                    }
                }
            }
        }

        // 9. Interactive Cash & Bank Liquidity Cards
        if (treasuryBalances.isNotEmpty()) {
            item {
                MizanSectionHeader(
                    title = strings.dashboardCashHeadline,
                    subtitle = strings.pick("اضغط على أي خزينة أو بنك للإجراءات السريعة وآخر الحركات", "Tap any cashbox or bank for quick actions & recent activity")
                )
                Spacer(modifier = Modifier.height(6.dp))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    items(treasuryBalances) { (trs, balanceMinor, scale) ->
                        Card(
                            onClick = { selectedTreasuryAction = Triple(trs, balanceMinor, scale) },
                            shape = RoundedCornerShape(16.dp),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier
                                .width(220.dp)
                                .testTag("dashboard_treasury_card_${trs.id}")
                        ) {
                            Column(
                                modifier = Modifier.padding(14.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    Icon(
                                        imageVector = if (trs.accountKind == "bank") Icons.Default.AccountBalance else Icons.Default.AccountBalanceWallet,
                                        contentDescription = null,
                                        tint = MaterialTheme.colorScheme.primary,
                                        modifier = Modifier.size(18.dp)
                                    )
                                    Text(
                                        text = if (state.isArabic) trs.nameAr else trs.nameEn,
                                        style = MaterialTheme.typography.titleSmall,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                                MizanAmountText(
                                    amountMinor = balanceMinor,
                                    currencyCode = trs.currencyCode,
                                    minorUnitScale = scale,
                                    fontSize = 17.sp,
                                    colorBySign = true
                                )
                                Text(
                                    text = trs.ibanOrAccountNo.ifBlank { strings.pick("اضغط للإجراءات السريعة", "Tap for quick actions") },
                                    style = MizanMonoNumericStyle.copy(fontSize = 11.sp),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1
                                )
                            }
                        }
                    }
                }
            }
        }

        // 10. Accountant Pro Mode Extras: Currency Equilibrium + Recent Journal Entries
        if (!state.isMerchantSimpleMode) {
            item {
                MizanSectionHeader(
                    title = strings.currencyEquilibrium,
                    subtitle = strings.pick("التحقق التلقائي من توازن كل عملة على حدة", "Per-currency equilibrium invariant"),
                    trailing = {
                        MizanHelpTooltipIcon(
                            termTitle = strings.currencyEquilibrium,
                            simpleExplanation = strings.pick(
                                "يضمن ميزان أن مجموع المدين يساوي مجموع الدائن لكل عملة منفردة وبعملة الأساس دون أي فواصل عائمة.",
                                "Mizan guarantees total debits equal total credits for every single currency and base currency using exact integer minor units."
                            )
                        )
                    }
                )
                Spacer(modifier = Modifier.height(6.dp))
                Card(
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        state.currencyEquilibrium.forEachIndexed { idx, row ->
                            if (idx > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.CurrencyExchange,
                                        contentDescription = null,
                                        tint = semantic.info,
                                        modifier = Modifier.size(18.dp)
                                    )
                                    Column {
                                        Text(
                                            text = row.currencyCode,
                                            style = MizanMonoNumericStyle.copy(fontSize = 15.sp),
                                            fontWeight = FontWeight.Bold
                                        )
                                        Text(
                                            text = strings.pick("مركز الصرف: ", "FX Pos: ") +
                                                MoneyEngine.formatMinor(row.fxPositionMinor, row.minorUnitScale, row.displayScale),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    Column(horizontalAlignment = Alignment.End) {
                                        MizanAmountText(
                                            amountMinor = row.grossDebitMinor,
                                            currencyCode = row.currencyCode,
                                            minorUnitScale = row.minorUnitScale,
                                            displayScale = row.displayScale,
                                            fontSize = 13.sp
                                        )
                                        Text(
                                            text = strings.pick("حجم الحركة", "Volume"),
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                    Icon(
                                        imageVector = Icons.Default.CheckCircle,
                                        contentDescription = strings.balanced,
                                        tint = if (row.isBalanced) semantic.positive else semantic.negative,
                                        modifier = Modifier.size(20.dp)
                                    )
                                }
                            }
                        }
                    }
                }
            }

            item {
                MizanSectionHeader(
                    title = strings.recentEntries,
                    subtitle = strings.pick("أحدث القيود المرقّمة تلقائياً", "Latest atomically numbered entries")
                )
            }
            items(state.core.journalEntries.take(5), key = { it.id }) { entry ->
                val lines = state.core.postings.filter { it.journalEntryId == entry.id }
                val debitTotalBase = lines.filter { it.baseAmountMinor > 0L }.sumOf { it.baseAmountMinor }
                Card(
                    onClick = onNavigateLedger,
                    shape = RoundedCornerShape(14.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Text(
                                    text = "#${entry.entryNumber}",
                                    style = MizanMonoNumericStyle.copy(fontSize = 13.sp),
                                    color = MaterialTheme.colorScheme.primary
                                )
                                Text(
                                    text = entry.entryDate,
                                    style = MizanMonoNumericStyle.copy(fontSize = 12.sp),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                                if (entry.reversalOfId != null) {
                                    MizanStatusBadge(
                                        label = strings.reversalBadge,
                                        containerColor = semantic.warningContainer,
                                        contentColor = semantic.warning
                                    )
                                }
                            }
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = entry.description,
                                style = MaterialTheme.typography.bodyMedium,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        Spacer(modifier = Modifier.width(10.dp))
                        MizanAmountText(
                            amountMinor = debitTotalBase,
                            currencyCode = baseCode,
                            minorUnitScale = baseScale,
                            displayScale = baseDisplay,
                            fontSize = 14.sp
                        )
                    }
                }
            }
        }
    }

    selectedTreasuryAction?.let { (trs, balanceMinor, scale) ->
        val recentVouchers = state.commercial.vouchers
            .filter { it.treasuryAccountId == trs.id || it.targetTreasuryAccountId == trs.id }
            .take(5)
        AlertDialog(
            onDismissRequest = { selectedTreasuryAction = null },
            modifier = Modifier.testTag("dashboard_treasury_action_dialog"),
            icon = {
                Icon(
                    imageVector = if (trs.accountKind == "bank") Icons.Default.AccountBalance else Icons.Default.AccountBalanceWallet,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary
                )
            },
            title = {
                Text(
                    text = if (state.isArabic) trs.nameAr else trs.nameEn,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.surfaceContainerLow,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = strings.pick("الرصيد الحالي", "Current Balance"),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            MizanAmountText(
                                amountMinor = balanceMinor,
                                currencyCode = trs.currencyCode,
                                minorUnitScale = scale,
                                fontSize = 16.sp,
                                colorBySign = true
                            )
                        }
                    }

                    if (recentVouchers.isNotEmpty()) {
                        Text(
                            text = strings.pick("أحدث حركات هذه الخزينة", "Latest Treasury Activity"),
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold
                        )
                        recentVouchers.forEach { v ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = "${v.voucherNumber} • ${v.voucherDate}",
                                    style = MizanMonoNumericStyle.copy(fontSize = 11.sp),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.weight(1f),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                MizanAmountText(
                                    amountMinor = v.amountMinor,
                                    currencyCode = v.currencyCode,
                                    minorUnitScale = scale,
                                    fontSize = 12.sp
                                )
                            }
                        }
                    }

                    HorizontalDivider()

                    Button(
                        onClick = {
                            val tid = trs.id
                            selectedTreasuryAction = null
                            onNavigateCurrencyExchange(tid)
                        },
                        modifier = Modifier.fillMaxWidth().testTag("treasury_dialog_exchange_btn")
                    ) {
                        Icon(Icons.Default.CurrencyExchange, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(strings.pick("صرف عملة من هذه الخزينة", "Exchange Currency from Treasury"))
                    }
                    FilledTonalButton(
                        onClick = {
                            selectedTreasuryAction = null
                            onNavigateTreasury()
                        },
                        modifier = Modifier.fillMaxWidth().testTag("treasury_dialog_vouchers_btn")
                    ) {
                        Icon(Icons.Default.Payments, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(strings.pick("سند قبض / صرف / تحويل", "Receipt / Payment / Transfer"))
                    }
                    OutlinedButton(
                        onClick = {
                            selectedTreasuryAction = null
                            onNavigateDailyReview()
                        },
                        modifier = Modifier.fillMaxWidth().testTag("treasury_dialog_daily_review_btn")
                    ) {
                        Icon(Icons.AutoMirrored.Filled.FactCheck, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(strings.pick("مراجعة حركات اليوم", "Review Daily Movements"))
                    }
                }
            },
            confirmButton = {},
            dismissButton = {
                TextButton(onClick = { selectedTreasuryAction = null }) {
                    Text(strings.pick("إغلاق", "Close"))
                }
            }
        )
    }
}
