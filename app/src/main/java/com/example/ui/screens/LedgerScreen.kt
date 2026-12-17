package com.example.ui.screens

import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Undo
import androidx.compose.material.icons.filled.AccountTree
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Book
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.CurrencyExchange
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.EditNote
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Publish
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.data.local.entity.FiscalPeriodEntity
import com.example.data.local.entity.JournalEntryEntity
import com.example.domain.model.PostJournalEntryCommand
import com.example.domain.model.PostingDraftLine
import com.example.domain.model.SaveJournalDraftCommand
import com.example.domain.money.MoneyEngine
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanEmptyState
import com.example.ui.components.MizanSectionHeader
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.InventoryAndGovernanceViewModel
import com.example.ui.viewmodel.MizanUiState
import java.time.LocalDate
import java.util.UUID

@Composable
fun LedgerScreen(
    state: MizanUiState,
    strings: MizanStrings,
    onPostJournalEntry: (PostJournalEntryCommand, () -> Unit) -> Unit,
    onReverseJournalEntry: (String, String, String, String) -> Unit,
    onSaveJournalDraft: (SaveJournalDraftCommand, () -> Unit) -> Unit,
    onDeleteJournalDraft: (String) -> Unit,
    onPostJournalDraft: (String) -> Unit,
    onClosePeriodWithChecklist: (String, String) -> Unit,
    onRequestPeriodReopen: (String, String) -> Unit,
    onRunAnnualClose: (String, String) -> Unit,
    onRunFxRevaluation: (String, String, String, String) -> Unit,
    governanceViewModel: InventoryAndGovernanceViewModel? = null
) {
    val semantic = LocalMizanSemanticColors.current
    var selectedTab by remember { mutableIntStateOf(0) }
    var searchQuery by remember { mutableStateOf("") }
    var expandedEntryId by remember { mutableStateOf<String?>(null) }
    var showComposer by remember { mutableStateOf(false) }
    var showCoaSheet by remember { mutableStateOf(false) }
    var entryToReverse by remember { mutableStateOf<JournalEntryEntity?>(null) }
    var periodToReopen by remember { mutableStateOf<FiscalPeriodEntity?>(null) }

    val accountById = remember(state.core.accounts) { state.core.accounts.associateBy { it.id } }
    val currencyByCode = remember(state.core.currencies) { state.core.currencies.associateBy { it.code } }
    val reversedOriginalIds = remember(state.core.journalEntries) {
        state.core.journalEntries.mapNotNull { it.reversalOfId }.toSet()
    }
    val baseCur = state.baseCurrency
    val baseCode = baseCur?.code.orEmpty()
    val baseScale = baseCur?.minorUnitScale ?: 2
    val baseDisplay = baseCur?.displayScale ?: 2
    val openDrafts = state.enterprise.journalDrafts.filter { it.status != "posted" }

    val filteredEntries = remember(state.core.journalEntries, searchQuery) {
        val q = searchQuery.trim().lowercase()
        if (q.isEmpty()) state.core.journalEntries
        else state.core.journalEntries.filter {
            it.description.lowercase().contains(q) ||
                it.entryNumber.toString().contains(q) ||
                it.entryDate.contains(q)
        }
    }

    Scaffold(
        floatingActionButton = {
            if (selectedTab != 2) {
                FloatingActionButton(
                    onClick = { showComposer = true },
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary,
                    modifier = Modifier.testTag("fab_new_journal")
                ) {
                    Icon(Icons.Default.Add, contentDescription = strings.newJournalEntry)
                }
            }
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .testTag("ledger_screen")
        ) {
            TabRow(selectedTabIndex = selectedTab) {
                Tab(selected = selectedTab == 0, onClick = { selectedTab = 0 }, text = { Text("${strings.postedTab} (${state.core.journalEntries.size})", maxLines = 1) })
                Tab(selected = selectedTab == 1, onClick = { selectedTab = 1 }, text = { Text("${strings.draftsTab} (${openDrafts.size})", maxLines = 1) })
                Tab(selected = selectedTab == 2, onClick = { selectedTab = 2 }, text = { Text(strings.closeRevalTab, maxLines = 1) })
            }

            when (selectedTab) {
                // 0: Posted Append-Only Entries
                0 -> {
                    LazyColumn(
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 88.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        item {
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.25f))
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                                ) {
                                    Icon(Icons.Default.Lock, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
                                    Text(strings.appendOnlyNotice, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onPrimaryContainer)
                                }
                            }
                        }
                        item {
                            OutlinedTextField(
                                value = searchQuery,
                                onValueChange = { searchQuery = it },
                                placeholder = { Text(strings.searchEntriesHint) },
                                leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                                singleLine = true,
                                shape = RoundedCornerShape(14.dp),
                                modifier = Modifier.fillMaxWidth().testTag("ledger_search_input")
                            )
                        }
                        if (governanceViewModel != null) {
                            item {
                                FilledTonalButton(
                                    onClick = { showCoaSheet = true },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .testTag("btn_open_coa_tree")
                                ) {
                                    Icon(Icons.Default.AccountTree, contentDescription = null, modifier = Modifier.size(18.dp))
                                    Spacer(Modifier.width(8.dp))
                                    Text(strings.pick("شجرة دليل الحسابات وحوكمة الأرشفة", "Chart of Accounts Tree & Archive Governance"))
                                }
                            }
                        }
                        if (filteredEntries.isEmpty()) {
                            item {
                                MizanEmptyState(
                                    icon = Icons.Default.Book,
                                    title = strings.pick("لا توجد قيود مطابقة", "No matching journal entries"),
                                    subtitle = strings.pick("أضف قيداً جديداً من الزر العائم أو عدّل البحث.", "Tap + to post a balanced entry.")
                                )
                            }
                        } else {
                            items(filteredEntries, key = { it.id }) { entry ->
                                val entryPostings = state.core.postings.filter { it.journalEntryId == entry.id }
                                val debitTotalBase = entryPostings.filter { it.baseAmountMinor > 0L }.sumOf { it.baseAmountMinor }
                                val isExpanded = expandedEntryId == entry.id
                                val isReversed = entry.id in reversedOriginalIds
                                val isReversal = entry.reversalOfId != null

                                Card(
                                    onClick = { expandedEntryId = if (isExpanded) null else entry.id },
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                    modifier = Modifier.fillMaxWidth().testTag("journal_card_${entry.entryNumber}")
                                ) {
                                    Column(modifier = Modifier.padding(14.dp)) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.primaryContainer) {
                                                    Text(
                                                        text = "#${entry.entryNumber}",
                                                        style = MizanMonoNumericStyle.copy(fontSize = 12.sp),
                                                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                                                    )
                                                }
                                                Text(entry.entryDate, style = MizanMonoNumericStyle.copy(fontSize = 12.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                                if (isReversed) MizanStatusBadge(strings.reversedBadge, semantic.negativeContainer, semantic.negative)
                                                if (isReversal) MizanStatusBadge(strings.reversalBadge, semantic.warningContainer, semantic.warning)
                                            }
                                            Icon(if (isExpanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                                        }
                                        Spacer(Modifier.height(6.dp))
                                        Text(entry.description, style = MaterialTheme.typography.titleSmall)
                                        Spacer(Modifier.height(6.dp))
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            Text("${entryPostings.size} ${strings.pick("أسطر", "lines")} • tx:${entry.postedTxid}", style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            MizanAmountText(debitTotalBase, baseCode, baseScale, baseDisplay, 14.sp)
                                        }
                                        AnimatedVisibility(visible = isExpanded) {
                                            Column(modifier = Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                                entryPostings.forEach { line ->
                                                    val acc = accountById[line.accountId]
                                                    val cur = currencyByCode[line.currencyCode]
                                                    val isDebit = line.amountMinor > 0L
                                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.Top) {
                                                        Column(modifier = Modifier.weight(1f)) {
                                                            Text(
                                                                text = "${acc?.code ?: ""} ${if (state.isArabic) acc?.nameAr ?: line.accountId else acc?.nameEn ?: line.accountId}",
                                                                style = MaterialTheme.typography.bodySmall,
                                                                fontWeight = FontWeight.SemiBold,
                                                                maxLines = 2,
                                                                overflow = TextOverflow.Ellipsis
                                                            )
                                                            if (line.memo.isNotBlank()) {
                                                                Text(line.memo, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                                            }
                                                            if (line.currencyCode != baseCode) {
                                                                Text(
                                                                    text = "${strings.rateLabel}: ${line.exchangeRate} • ${strings.baseEquivalent}: ${MoneyEngine.formatMinor(line.baseAmountMinor, baseScale, baseDisplay, baseCode)}",
                                                                    style = MizanMonoNumericStyle.copy(fontSize = 10.sp),
                                                                    color = semantic.info
                                                                )
                                                            }
                                                        }
                                                        Spacer(Modifier.width(8.dp))
                                                        Column(horizontalAlignment = Alignment.End) {
                                                            MizanStatusBadge(
                                                                if (isDebit) strings.debit else strings.credit,
                                                                if (isDebit) semantic.positiveContainer else semantic.negativeContainer,
                                                                if (isDebit) semantic.positive else semantic.negative
                                                            )
                                                            Spacer(Modifier.height(3.dp))
                                                            MizanAmountText(kotlin.math.abs(line.amountMinor), line.currencyCode, cur?.minorUnitScale ?: 2, cur?.displayScale ?: 2, 13.sp, color = if (isDebit) semantic.positive else semantic.negative)
                                                        }
                                                    }
                                                }
                                                if (!isReversed && !isReversal) {
                                                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                                                        OutlinedButton(onClick = { entryToReverse = entry }, modifier = Modifier.testTag("reverse_entry_${entry.entryNumber}")) {
                                                            Icon(Icons.AutoMirrored.Filled.Undo, contentDescription = null, modifier = Modifier.size(16.dp))
                                                            Spacer(Modifier.width(6.dp))
                                                            Text(strings.reverseEntry)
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

                // 1: Editable Journal Drafts
                1 -> {
                    LazyColumn(
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 88.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        if (state.enterprise.journalDrafts.isEmpty()) {
                            item {
                                MizanEmptyState(
                                    icon = Icons.Default.EditNote,
                                    title = strings.pick("لا توجد مسودات قيود", "No journal drafts"),
                                    subtitle = strings.pick("اضغط + ثم اختر «حفظ كمسودة» للمراجعة قبل الترحيل النهائي.", "Tap + and choose Save Draft to stage entries before posting.")
                                )
                            }
                        } else {
                            items(state.enterprise.journalDrafts, key = { it.id }) { draft ->
                                val dLines = state.enterprise.journalDraftLines.filter { it.draftId == draft.id }
                                val (bg, fg) = when (draft.status) {
                                    "posted" -> semantic.positiveContainer to semantic.positive
                                    "validated" -> semantic.infoContainer to semantic.info
                                    else -> semantic.warningContainer to semantic.warning
                                }
                                Card(
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                                ) {
                                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            Text(draft.draftDate, style = MizanMonoNumericStyle.copy(fontSize = 12.sp), color = MaterialTheme.colorScheme.primary)
                                            MizanStatusBadge(draft.status.uppercase(), bg, fg)
                                        }
                                        Text(draft.description, style = MaterialTheme.typography.titleSmall)
                                        Text("${dLines.size} ${strings.pick("أسطر", "lines")}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        if (draft.status != "posted") {
                                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                OutlinedButton(onClick = { onDeleteJournalDraft(draft.id) }, modifier = Modifier.weight(1f)) {
                                                    Icon(Icons.Default.DeleteOutline, contentDescription = null, modifier = Modifier.size(16.dp))
                                                    Spacer(Modifier.width(4.dp))
                                                    Text(strings.pick("حذف", "Delete"))
                                                }
                                                Button(onClick = { onPostJournalDraft(draft.id) }, modifier = Modifier.weight(1f).testTag("btn_post_draft_${draft.id}")) {
                                                    Icon(Icons.Default.Publish, contentDescription = null, modifier = Modifier.size(16.dp))
                                                    Spacer(Modifier.width(4.dp))
                                                    Text(strings.postDraft)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // 2: Period Close Checklist, Annual Close & Unrealized FX Revaluation
                else -> {
                    CloseAndFxRevalTab(
                        state = state,
                        strings = strings,
                        openDraftCount = openDrafts.size,
                        onClosePeriod = onClosePeriodWithChecklist,
                        onRequestReopen = { periodToReopen = it },
                        onRunAnnualClose = onRunAnnualClose,
                        onRunFxRevaluation = onRunFxRevaluation
                    )
                }
            }
        }
    }

    if (showComposer) {
        NewJournalEntryDialog(
            state = state,
            strings = strings,
            onDismiss = { showComposer = false },
            onSubmitPost = { cmd -> onPostJournalEntry(cmd) { showComposer = false } },
            onSubmitDraft = { cmd -> onSaveJournalDraft(cmd) { showComposer = false } }
        )
    }

    entryToReverse?.let { original ->
        val openPeriods = state.core.fiscalPeriods.filter { it.status == "open" }
        var selectedPeriodId by remember(original.id) { mutableStateOf(openPeriods.firstOrNull()?.id ?: "") }
        var reversalDate by remember(original.id) {
            val today = LocalDate.now().toString()
            mutableStateOf(if (today >= original.entryDate) today else original.entryDate)
        }
        var reason by remember(original.id) { mutableStateOf("") }

        AlertDialog(
            onDismissRequest = { entryToReverse = null },
            title = { Text("${strings.reverseEntry} #${original.entryNumber}") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = strings.pick("سيتم إنشاء قيد عكسي مطابق مع عكس الإشارات والاحتفاظ بأسعار الصرف التاريخية.", "Creates an exact sign-inverted mirror entry keeping historical rates."),
                        style = MaterialTheme.typography.bodySmall
                    )
                    OutlinedTextField(reversalDate, { reversalDate = it }, label = { Text(strings.pick("تاريخ العكس (YYYY-MM-DD)", "Reversal Date")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(reason, { reason = it }, label = { Text(strings.pick("السبب (اختياري)", "Reason (optional)")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        onReverseJournalEntry(original.id, selectedPeriodId, reversalDate, reason)
                        entryToReverse = null
                    },
                    enabled = selectedPeriodId.isNotEmpty()
                ) { Text(strings.confirm) }
            },
            dismissButton = { TextButton(onClick = { entryToReverse = null }) { Text(strings.cancel) } }
        )
    }

    periodToReopen?.let { period ->
        var reason by remember(period.id) { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { periodToReopen = null },
            title = { Text("${strings.pick("طلب إعادة فتح الفترة", "Request Period Reopen")}: ${period.code}") },
            text = {
                OutlinedTextField(
                    value = reason,
                    onValueChange = { reason = it },
                    label = { Text(strings.pick("السبب التدقيقي الموثّق", "Audited Reopen Reason")) },
                    modifier = Modifier.fillMaxWidth()
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        onRequestPeriodReopen(period.id, reason)
                        periodToReopen = null
                    },
                    enabled = reason.trim().length >= 4
                ) { Text(strings.confirm) }
            },
            dismissButton = { TextButton(onClick = { periodToReopen = null }) { Text(strings.cancel) } }
        )
    }

    if (showCoaSheet && governanceViewModel != null) {
        ChartOfAccountsSheet(
            state = state,
            strings = strings,
            govViewModel = governanceViewModel,
            onDismiss = { showCoaSheet = false }
        )
    }
}

@Composable
private fun CloseAndFxRevalTab(
    state: MizanUiState,
    strings: MizanStrings,
    openDraftCount: Int,
    onClosePeriod: (String, String) -> Unit,
    onRequestReopen: (FiscalPeriodEntity) -> Unit,
    onRunAnnualClose: (String, String) -> Unit,
    onRunFxRevaluation: (String, String, String, String) -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    val baseCode = state.baseCurrency?.code.orEmpty()
    val openPeriod = state.core.fiscalPeriods.firstOrNull { it.status == "open" }
    val foreignCurrencies = state.core.currencies.filter { !it.isBase }
    var selectedFxCcy by remember(foreignCurrencies) { mutableStateOf(foreignCurrencies.firstOrNull()?.code ?: "USD") }
    var closingRateText by remember(selectedFxCcy) {
        val current = state.core.exchangeRates.firstOrNull { it.fromCurrency == selectedFxCcy && it.toCurrency == baseCode }?.rate ?: "540.000000"
        mutableStateOf(current)
    }

    LazyColumn(
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // Fiscal Periods & Close Checklist
        item {
            MizanSectionHeader(
                title = strings.pick("قائمة التحقق وإقفال الفترات المالية", "Period Close Checklist & Audited Reopen"),
                subtitle = "${strings.pick("المسودات المفتوحة", "Open Drafts")}: $openDraftCount • ${strings.pick("التوازن", "Balanced")}: ${if (state.allCurrenciesBalanced) "✓" else "✗"}"
            )
        }
        items(state.core.fiscalPeriods, key = { it.id }) { period ->
            Card(
                shape = RoundedCornerShape(14.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Column {
                            Text("${period.code} — ${if (state.isArabic) period.nameAr else period.nameEn}", style = MaterialTheme.typography.titleSmall)
                            Text("${period.startDate} .. ${period.endDate}", style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        MizanStatusBadge(
                            strings.periodStatusLabel(period.status),
                            if (period.status == "open") semantic.positiveContainer else semantic.warningContainer,
                            if (period.status == "open") semantic.positive else semantic.warning
                        )
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (period.status == "open") {
                            FilledTonalButton(
                                onClick = { onClosePeriod(period.id, "إقفال دوري معتمد للفترة ${period.code}") },
                                modifier = Modifier.weight(1f)
                            ) { Text(strings.pick("إقفال بالفحص", "Checklist Close")) }
                            OutlinedButton(
                                onClick = { onRunAnnualClose(period.id, period.endDate) },
                                modifier = Modifier.weight(1f).testTag("btn_annual_close")
                            ) { Text(strings.pick("إقفال سنوي", "Annual Close")) }
                        } else if (period.status == "closed") {
                            OutlinedButton(
                                onClick = { onRequestReopen(period) },
                                modifier = Modifier.fillMaxWidth()
                            ) { Text(strings.pick("طلب إعادة فتح موثّق", "Request Audited Reopen")) }
                        }
                    }
                }
            }
        }

        // Unrealized FX Revaluation
        if (foreignCurrencies.isNotEmpty() && openPeriod != null) {
            item {
                MizanSectionHeader(
                    title = strings.fxRevaluation,
                    subtitle = strings.pick("احتساب وترحيل فروق إعادة تقييم الأرصدة الأجنبية بسعر الإقفال", "Revalue foreign monetary balances at period-end closing rate")
                )
            }
            item {
                Card(
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        MizanDropdownField(
                            label = strings.pick("العملة الأجنبية", "Foreign Currency"),
                            selectedText = selectedFxCcy,
                            options = foreignCurrencies,
                            optionLabel = { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" },
                            onSelect = { selectedFxCcy = it.code }
                        )
                        OutlinedTextField(
                            value = closingRateText,
                            onValueChange = { closingRateText = it },
                            label = { Text("${strings.pick("سعر الإقفال", "Closing Rate")} ($selectedFxCcy → $baseCode)") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Button(
                            onClick = { onRunFxRevaluation(openPeriod.id, openPeriod.endDate, selectedFxCcy, closingRateText) },
                            modifier = Modifier.fillMaxWidth().testTag("btn_run_fx_reval")
                        ) {
                            Icon(Icons.Default.CurrencyExchange, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("تشغيل وترحيل إعادة التقييم", "Post FX Revaluation"))
                        }
                    }
                }
            }
        }
    }
}

private data class ComposerLineState(
    val id: String = UUID.randomUUID().toString(),
    val accountId: String,
    val isDebit: Boolean,
    val amountText: String = "",
    val exchangeRate: String = "1.000000",
    val memo: String = ""
)

@Composable
private fun NewJournalEntryDialog(
    state: MizanUiState,
    strings: MizanStrings,
    onDismiss: () -> Unit,
    onSubmitPost: (PostJournalEntryCommand) -> Unit,
    onSubmitDraft: (SaveJournalDraftCommand) -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    val activeAccounts = remember(state.core.accounts) { state.core.accounts.filter { it.isActive && it.isPostable } }
    val openPeriods = remember(state.core.fiscalPeriods) { state.core.fiscalPeriods.filter { it.status == "open" } }
    val currencyMap = remember(state.core.currencies) { state.core.currencies.associateBy { it.code } }
    val baseCur = state.baseCurrency
    val baseCode = baseCur?.code.orEmpty()
    val baseScale = baseCur?.minorUnitScale ?: 2

    fun defaultRateFor(currencyCode: String): String {
        if (currencyCode == baseCode) return "1.000000"
        return state.core.exchangeRates.firstOrNull { it.fromCurrency == currencyCode && it.toCurrency == baseCode }?.rate ?: "1.000000"
    }

    var selectedPeriodId by remember { mutableStateOf(openPeriods.firstOrNull()?.id ?: "") }
    var entryDate by remember {
        mutableStateOf(openPeriods.firstOrNull()?.let { p ->
            val today = LocalDate.now().toString()
            if (today in p.startDate..p.endDate) today else p.endDate
        } ?: LocalDate.now().toString())
    }
    var description by remember { mutableStateOf("") }

    val lines = remember {
        mutableStateListOf(
            ComposerLineState(accountId = activeAccounts.getOrNull(0)?.id ?: "", isDebit = true, exchangeRate = activeAccounts.getOrNull(0)?.let { defaultRateFor(it.currencyCode) } ?: "1.000000"),
            ComposerLineState(accountId = activeAccounts.getOrNull(1)?.id ?: activeAccounts.getOrNull(0)?.id ?: "", isDebit = false, exchangeRate = activeAccounts.getOrNull(1)?.let { defaultRateFor(it.currencyCode) } ?: "1.000000")
        )
    }

    val previewBalance = remember(lines.toList(), state.core.accounts, state.core.currencies) {
        val perCurrency = linkedMapOf<String, Long>()
        var totalBase = 0L
        var validLines = 0
        for (line in lines) {
            val acc = activeAccounts.firstOrNull { it.id == line.accountId } ?: continue
            val scale = currencyMap[acc.currencyCode]?.minorUnitScale ?: 2
            val parsed = runCatching { MoneyEngine.parseMajorToMinor(line.amountText, scale) }.getOrNull() ?: continue
            if (parsed <= 0L) continue
            val signed = if (line.isDebit) parsed else -parsed
            val baseVal = runCatching {
                if (acc.currencyCode == baseCode) signed
                else MoneyEngine.convertMinorToBase(signed, line.exchangeRate, scale, baseScale)
            }.getOrNull() ?: continue
            perCurrency[acc.currencyCode] = (perCurrency[acc.currencyCode] ?: 0L) + signed
            totalBase += baseVal
            validLines++
        }
        Triple(validLines >= 2 && totalBase == 0L && perCurrency.values.all { it == 0L }, totalBase, perCurrency)
    }

    fun buildDraftLines(): List<PostingDraftLine> = lines.mapNotNull { l ->
        val acc = activeAccounts.firstOrNull { it.id == l.accountId } ?: return@mapNotNull null
        val scale = currencyMap[acc.currencyCode]?.minorUnitScale ?: 2
        val minor = runCatching { MoneyEngine.parseMajorToMinor(l.amountText, scale) }.getOrNull() ?: return@mapNotNull null
        PostingDraftLine(
            accountId = acc.id,
            currencyCode = acc.currencyCode,
            amountMinor = if (l.isDebit) minor else -minor,
            exchangeRate = if (acc.currencyCode == baseCode) "1.000000" else l.exchangeRate,
            memo = l.memo
        )
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            modifier = Modifier.fillMaxWidth(0.95f).padding(vertical = 24.dp),
            shape = RoundedCornerShape(22.dp),
            color = MaterialTheme.colorScheme.surface
        ) {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()).padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(strings.newJournalEntry, style = MaterialTheme.typography.titleLarge)
                    MizanStatusBadge(
                        if (previewBalance.first) strings.balanced else strings.unbalanced,
                        if (previewBalance.first) semantic.positiveContainer else semantic.negativeContainer,
                        if (previewBalance.first) semantic.positive else semantic.negative
                    )
                }
                MizanDropdownField(
                    label = strings.fiscalPeriods,
                    selectedText = openPeriods.firstOrNull { it.id == selectedPeriodId }?.let { "${it.code} (${it.startDate}..${it.endDate})" } ?: "-",
                    options = openPeriods,
                    optionLabel = { "${it.code} (${it.startDate}..${it.endDate})" },
                    onSelect = { selectedPeriodId = it.id }
                )
                OutlinedTextField(entryDate, { entryDate = it }, label = { Text(strings.pick("تاريخ القيد (YYYY-MM-DD)", "Entry Date")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(description, { description = it }, label = { Text(strings.pick("وصف القيد اليومي", "Journal Description")) }, maxLines = 2, modifier = Modifier.fillMaxWidth().testTag("journal_desc_input"))
                HorizontalDivider()

                lines.forEachIndexed { idx, line ->
                    val acc = activeAccounts.firstOrNull { it.id == line.accountId }
                    Card(
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f)),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                    ) {
                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                Text("${strings.pick("سطر", "Line")} #${idx + 1} (${acc?.currencyCode ?: baseCode})", style = MaterialTheme.typography.labelLarge)
                                if (lines.size > 2) {
                                    IconButton(onClick = { lines.removeAt(idx) }) { Icon(Icons.Default.DeleteOutline, contentDescription = null) }
                                }
                            }
                            MizanDropdownField(
                                label = strings.pick("الحساب", "Account"),
                                selectedText = acc?.let { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})" } ?: "-",
                                options = activeAccounts,
                                optionLabel = { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})" },
                                onSelect = { picked -> lines[idx] = line.copy(accountId = picked.id, exchangeRate = defaultRateFor(picked.currencyCode)) }
                            )
                            SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                                SegmentedButton(selected = line.isDebit, onClick = { lines[idx] = line.copy(isDebit = true) }, shape = SegmentedButtonDefaults.itemShape(0, 2)) { Text(strings.debit) }
                                SegmentedButton(selected = !line.isDebit, onClick = { lines[idx] = line.copy(isDebit = false) }, shape = SegmentedButtonDefaults.itemShape(1, 2)) { Text(strings.credit) }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedTextField(line.amountText, { lines[idx] = line.copy(amountText = it) }, label = { Text(strings.pick("المبلغ", "Amount")) }, singleLine = true, modifier = Modifier.weight(1f))
                                if (acc != null && acc.currencyCode != baseCode) {
                                    OutlinedTextField(line.exchangeRate, { lines[idx] = line.copy(exchangeRate = it) }, label = { Text(strings.rateLabel) }, singleLine = true, modifier = Modifier.weight(0.9f))
                                }
                            }
                            OutlinedTextField(line.memo, { lines[idx] = line.copy(memo = it) }, label = { Text(strings.pick("البيان", "Line Memo")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                        }
                    }
                }

                FilledTonalButton(
                    onClick = {
                        val fb = activeAccounts.firstOrNull()
                        lines.add(ComposerLineState(accountId = fb?.id ?: "", isDebit = true, exchangeRate = fb?.let { defaultRateFor(it.currencyCode) } ?: "1.000000"))
                    },
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(strings.addLine)
                }

                Surface(shape = RoundedCornerShape(12.dp), color = if (previewBalance.first) semantic.positiveContainer else semantic.negativeContainer) {
                    Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Icon(Icons.Default.CheckCircle, contentDescription = null, tint = if (previewBalance.first) semantic.positive else semantic.negative, modifier = Modifier.size(18.dp))
                            Text(strings.pick("صافي الفرق بالأساس:", "Base Net Delta:"), style = MaterialTheme.typography.labelLarge, color = if (previewBalance.first) semantic.positive else semantic.negative)
                        }
                        MizanAmountText(previewBalance.second, baseCode, baseScale, fontSize = 14.sp, color = if (previewBalance.first) semantic.positive else semantic.negative)
                    }
                }

                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                    Spacer(Modifier.weight(1f))
                    OutlinedButton(
                        onClick = {
                            onSubmitDraft(
                                SaveJournalDraftCommand(
                                    companyId = state.activeCompanyId,
                                    fiscalPeriodId = selectedPeriodId,
                                    draftDate = entryDate,
                                    description = description,
                                    lines = buildDraftLines(),
                                    actorUserId = state.activeActorId
                                )
                            )
                        },
                        enabled = description.trim().length >= 3 && buildDraftLines().isNotEmpty() && selectedPeriodId.isNotEmpty(),
                        modifier = Modifier.testTag("save_draft_button")
                    ) { Text(strings.saveDraft) }
                    Button(
                        onClick = {
                            onSubmitPost(
                                PostJournalEntryCommand(
                                    companyId = state.activeCompanyId,
                                    fiscalPeriodId = selectedPeriodId,
                                    entryDate = entryDate,
                                    description = description,
                                    idempotencyKey = "manual-${UUID.randomUUID().toString().take(10)}",
                                    actorUserId = state.activeActorId,
                                    lines = buildDraftLines()
                                )
                            )
                        },
                        enabled = description.trim().length >= 3 && previewBalance.first && selectedPeriodId.isNotEmpty(),
                        modifier = Modifier.testTag("submit_journal_button")
                    ) { Text(strings.postEntry) }
                }
            }
        }
    }
}
