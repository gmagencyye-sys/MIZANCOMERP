package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.FactCheck
import androidx.compose.material.icons.automirrored.filled.ReceiptLong
import androidx.compose.material.icons.filled.AccountBalanceWallet
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.domain.reports.DailyDatePreset
import com.example.domain.reports.DailyMovementCategory
import com.example.domain.reports.DailyMovementRow
import com.example.domain.reports.DailyMovementsAggregator
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanEmptyState
import com.example.ui.components.MizanSectionHeader
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.DailyMovementsReviewViewModel
import com.example.ui.viewmodel.MizanUiState
import java.time.LocalDate

@Composable
fun DailyMovementsReviewScreen(
    state: MizanUiState,
    strings: MizanStrings,
    reviewViewModel: DailyMovementsReviewViewModel,
    onOpenInvoices: () -> Unit = {},
    onOpenVouchers: () -> Unit = {},
    onOpenLedger: () -> Unit = {},
    onOpenInventory: () -> Unit = {}
) {
    val semantic = LocalMizanSemanticColors.current
    val filter by reviewViewModel.filterState.collectAsStateWithLifecycle()

    val baseCur = state.baseCurrency
    val baseCode = baseCur?.code.orEmpty()
    val baseScale = baseCur?.minorUnitScale ?: 2
    val baseDisplay = baseCur?.displayScale ?: baseScale
    val currencyScales = remember(state.core.currencies) {
        state.core.currencies.associate { it.code to it.minorUnitScale }
    }
    val currencyDisplayScales = remember(state.core.currencies) {
        state.core.currencies.associate { it.code to it.displayScale }
    }

    val (fromDate, toDate) = remember(filter.datePreset) {
        filter.resolveDateRange(LocalDate.now())
    }

    val summary = remember(
        fromDate,
        toDate,
        filter.category,
        filter.searchQuery,
        baseCode,
        baseScale,
        currencyScales,
        state.commercial.invoices,
        state.commercial.vouchers,
        state.core.journalEntries,
        state.core.postings,
        state.commercial.stockMovements,
        state.commercial.parties,
        state.commercial.treasuryAccounts,
        state.commercial.inventoryItems
    ) {
        DailyMovementsAggregator.aggregate(
            fromDate = fromDate,
            toDate = toDate,
            category = filter.category,
            searchQuery = filter.searchQuery,
            baseCurrencyCode = baseCode,
            baseCurrencyScale = baseScale,
            currencyScales = currencyScales,
            invoices = state.commercial.invoices,
            vouchers = state.commercial.vouchers,
            journalEntries = state.core.journalEntries,
            postings = state.core.postings,
            stockMovements = state.commercial.stockMovements,
            parties = state.commercial.parties,
            treasuries = state.commercial.treasuryAccounts,
            items = state.commercial.inventoryItems
        )
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("daily_movements_review_screen"),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            MizanSectionHeader(
                title = if (strings.isArabic) "مراجعة الحركات اليومية" else "Daily Movements Review",
                subtitle = if (strings.isArabic) {
                    "تدقيق زمني موحّد للفواتير، السندات، القيود، وحركات المخزون"
                } else {
                    "Unified chronological audit of invoices, vouchers, journal entries, and stock"
                }
            )
        }

        // Date Range Preset Chips
        item {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                val presets = listOf(
                    DailyDatePreset.TODAY to (if (strings.isArabic) "اليوم" else "Today"),
                    DailyDatePreset.YESTERDAY to (if (strings.isArabic) "الأمس" else "Yesterday"),
                    DailyDatePreset.LAST_7_DAYS to (if (strings.isArabic) "آخر 7 أيام" else "Last 7 Days"),
                    DailyDatePreset.ALL to (if (strings.isArabic) "كل السجل" else "All History")
                )
                presets.forEach { (preset, label) ->
                    FilterChip(
                        selected = filter.datePreset == preset,
                        onClick = { reviewViewModel.selectDatePreset(preset) },
                        label = { Text(label) },
                        modifier = Modifier.testTag("daily_preset_${preset.name.lowercase()}")
                    )
                }
            }
        }

        // Exact-integer Daily KPI Summary Card
        item {
            Card(
                shape = RoundedCornerShape(16.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = if (strings.isArabic) "ملخص الفترة المحددة ($baseCode)" else "Selected Window Summary ($baseCode)",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold
                        )
                        MizanStatusBadge(
                            label = if (strings.isArabic) "${summary.totalCount} حركة" else "${summary.totalCount} items",
                            containerColor = MaterialTheme.colorScheme.primaryContainer,
                            contentColor = MaterialTheme.colorScheme.onPrimaryContainer
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        DailyKpiCell(
                            modifier = Modifier.weight(1f),
                            label = if (strings.isArabic) "صافي المبيعات" else "Net Sales",
                            amountMinor = summary.salesBaseMinor,
                            currencyCode = baseCode,
                            minorScale = baseScale,
                            displayScale = baseDisplay,
                            tint = semantic.positive
                        )
                        DailyKpiCell(
                            modifier = Modifier.weight(1f),
                            label = if (strings.isArabic) "صافي المشتريات" else "Net Purchases",
                            amountMinor = summary.purchasesBaseMinor,
                            currencyCode = baseCode,
                            minorScale = baseScale,
                            displayScale = baseDisplay,
                            tint = semantic.warning
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        DailyKpiCell(
                            modifier = Modifier.weight(1f),
                            label = if (strings.isArabic) "المقبوضات النقدية" else "Cash Receipts",
                            amountMinor = summary.receiptsBaseMinor,
                            currencyCode = baseCode,
                            minorScale = baseScale,
                            displayScale = baseDisplay,
                            tint = semantic.positive
                        )
                        DailyKpiCell(
                            modifier = Modifier.weight(1f),
                            label = if (strings.isArabic) "المدفوعات والمصاريف" else "Cash Outflows",
                            amountMinor = summary.paymentsBaseMinor,
                            currencyCode = baseCode,
                            minorScale = baseScale,
                            displayScale = baseDisplay,
                            tint = semantic.negative
                        )
                    }
                    HorizontalDivider()
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = if (strings.isArabic) "صافي التدفق النقدي للفترة" else "Net Cash Flow",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold
                        )
                        MizanAmountText(
                            amountMinor = summary.netCashFlowBaseMinor,
                            currencyCode = baseCode,
                            minorUnitScale = baseScale,
                            displayScale = baseDisplay,
                            color = if (summary.netCashFlowBaseMinor >= 0L) semantic.positive else semantic.negative,
                            fontSize = 15.sp
                        )
                    }
                }
            }
        }

        // Category Filter Chips
        item {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                val categories = listOf(
                    DailyMovementCategory.ALL to (if (strings.isArabic) "الكل (${summary.totalCount})" else "All (${summary.totalCount})"),
                    DailyMovementCategory.INVOICES to (if (strings.isArabic) "الفواتير (${summary.invoiceCount})" else "Invoices (${summary.invoiceCount})"),
                    DailyMovementCategory.VOUCHERS to (if (strings.isArabic) "السندات (${summary.voucherCount})" else "Vouchers (${summary.voucherCount})"),
                    DailyMovementCategory.LEDGER to (if (strings.isArabic) "القيود (${summary.ledgerCount})" else "Ledger (${summary.ledgerCount})"),
                    DailyMovementCategory.INVENTORY to (if (strings.isArabic) "المخزون (${summary.inventoryCount})" else "Stock (${summary.inventoryCount})")
                )
                categories.forEach { (cat, label) ->
                    FilterChip(
                        selected = filter.category == cat,
                        onClick = { reviewViewModel.selectCategory(cat) },
                        label = { Text(label) },
                        modifier = Modifier.testTag("daily_cat_${cat.name.lowercase()}")
                    )
                }
            }
        }

        // Search input
        item {
            OutlinedTextField(
                value = filter.searchQuery,
                onValueChange = { reviewViewModel.updateSearchQuery(it) },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("daily_review_search_input"),
                singleLine = true,
                leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                trailingIcon = {
                    if (filter.searchQuery.isNotEmpty()) {
                        IconButton(
                            onClick = { reviewViewModel.updateSearchQuery("") },
                            modifier = Modifier.testTag("daily_review_clear_search")
                        ) {
                            Icon(
                                Icons.Filled.Clear,
                                contentDescription = if (strings.isArabic) "مسح البحث" else "Clear search"
                            )
                        }
                    }
                },
                label = {
                    Text(
                        if (strings.isArabic) "ابحث برقم المستند، الطرف، البيان، أو العملة..." else "Search by ref, party, memo, or currency..."
                    )
                }
            )
        }

        if (summary.rows.isEmpty()) {
            item {
                MizanEmptyState(
                    icon = Icons.AutoMirrored.Filled.FactCheck,
                    title = if (strings.isArabic) "لا توجد حركات مطابقة للفترة" else "No Movements Match Filter",
                    subtitle = if (strings.isArabic) {
                        "جرّب توسيع نطاق التاريخ إلى «آخر 7 أيام» أو «كل السجل» لعرض الحركات السابقة."
                    } else {
                        "Try expanding the date preset to Last 7 Days or All History."
                    }
                )
                if (filter.datePreset != DailyDatePreset.ALL) {
                    Spacer(Modifier.height(8.dp))
                    androidx.compose.material3.FilledTonalButton(
                        onClick = { reviewViewModel.selectDatePreset(DailyDatePreset.ALL) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("daily_review_show_all_btn")
                    ) {
                        Text(if (strings.isArabic) "عرض كل السجل" else "Show All History")
                    }
                }
            }
        } else {
            items(summary.rows, key = { it.id }) { row ->
                val rowScale = currencyScales[row.currencyCode] ?: 2
                val rowDisplay = currencyDisplayScales[row.currencyCode] ?: rowScale
                DailyMovementCard(
                    row = row,
                    isArabic = strings.isArabic,
                    minorScale = rowScale,
                    displayScale = rowDisplay,
                    onClick = {
                        when (row.category) {
                            DailyMovementCategory.INVOICES -> onOpenInvoices()
                            DailyMovementCategory.VOUCHERS -> onOpenVouchers()
                            DailyMovementCategory.LEDGER -> onOpenLedger()
                            DailyMovementCategory.INVENTORY -> onOpenInventory()
                            DailyMovementCategory.ALL -> onOpenLedger()
                        }
                    }
                )
            }
        }

        item { Spacer(Modifier.height(24.dp)) }
    }
}

@Composable
private fun DailyKpiCell(
    modifier: Modifier,
    label: String,
    amountMinor: Long,
    currencyCode: String,
    minorScale: Int,
    displayScale: Int,
    tint: Color
) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surface
    ) {
        Column(
            modifier = Modifier.padding(10.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            MizanAmountText(
                amountMinor = amountMinor,
                currencyCode = currencyCode,
                minorUnitScale = minorScale,
                displayScale = displayScale,
                color = tint,
                fontSize = 13.sp
            )
        }
    }
}

@Composable
private fun DailyMovementCard(
    row: DailyMovementRow,
    isArabic: Boolean,
    minorScale: Int,
    displayScale: Int,
    onClick: () -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    val icon = when (row.category) {
        DailyMovementCategory.INVOICES -> Icons.AutoMirrored.Filled.ReceiptLong
        DailyMovementCategory.VOUCHERS -> Icons.Filled.AccountBalanceWallet
        DailyMovementCategory.LEDGER -> Icons.AutoMirrored.Filled.FactCheck
        DailyMovementCategory.INVENTORY -> Icons.Filled.Inventory2
        DailyMovementCategory.ALL -> Icons.Filled.Menu
    }
    val amountColor = when (row.isInflow) {
        true -> semantic.positive
        false -> semantic.negative
        null -> MaterialTheme.colorScheme.onSurface
    }

    Card(
        onClick = onClick,
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("daily_row_${row.id}")
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Surface(
                shape = RoundedCornerShape(10.dp),
                color = MaterialTheme.colorScheme.secondaryContainer,
                modifier = Modifier.size(40.dp)
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSecondaryContainer,
                    modifier = Modifier.padding(8.dp)
                )
            }
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Text(
                        text = row.referenceNumber,
                        style = MizanMonoNumericStyle.copy(fontSize = 11.sp, fontWeight = FontWeight.Bold),
                        color = MaterialTheme.colorScheme.primary
                    )
                    Text(
                        text = row.date,
                        style = MizanMonoNumericStyle.copy(fontSize = 11.sp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                Text(
                    text = if (isArabic) row.titleAr else row.titleEn,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = if (isArabic) row.subtitleAr else row.subtitleEn,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Spacer(Modifier.width(4.dp))
            Column(
                horizontalAlignment = Alignment.End,
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                MizanAmountText(
                    amountMinor = row.amountMinor,
                    currencyCode = row.currencyCode,
                    minorUnitScale = minorScale,
                    displayScale = displayScale,
                    color = amountColor,
                    fontSize = 13.sp
                )
                MizanStatusBadge(
                    label = if (isArabic) row.statusBadgeAr else row.statusBadgeEn,
                    containerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                    contentColor = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
    }
}
