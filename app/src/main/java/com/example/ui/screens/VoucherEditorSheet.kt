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
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.DeleteOutline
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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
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
import com.example.data.local.entity.VoucherEntity
import com.example.domain.model.NearDuplicateMatch
import com.example.domain.model.PostVoucherCommand
import com.example.domain.model.VoucherAllocationCommand
import com.example.domain.model.VoucherAllocationMode
import com.example.domain.model.VoucherLineCommand
import com.example.domain.model.VoucherType
import com.example.domain.money.MoneyEngine
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.viewmodel.MizanUiState
import com.example.ui.viewmodel.VoucherEditorViewModel
import java.time.LocalDate
import java.util.UUID

private data class EditableVoucherRow(
    val uid: String = UUID.randomUUID().toString(),
    val accountId: String,
    val description: String = "",
    val amountText: String = "0"
)

@Composable
fun VoucherEditorSheet(
    state: MizanUiState,
    strings: MizanStrings,
    voucherViewModel: VoucherEditorViewModel,
    onDismiss: () -> Unit,
    onPosted: (VoucherEntity) -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    val vState by voucherViewModel.uiState.collectAsStateWithLifecycle()

    val openPeriod = state.core.fiscalPeriods.firstOrNull { it.status == "open" }
    val activeDate = openPeriod?.let { p ->
        val d = LocalDate.now().toString()
        if (d in p.startDate..p.endDate) d else p.endDate
    } ?: LocalDate.now().toString()

    val treasuries = state.commercial.treasuryAccounts
    val accounts = state.core.accounts.filter { !it.isArchived }
    val parties = state.commercial.parties.filter { !it.isArchived }

    var voucherType by remember { mutableStateOf(VoucherType.RECEIPT) }
    var sourceTreasuryId by remember { mutableStateOf(treasuries.firstOrNull()?.id ?: "") }
    var targetTreasuryId by remember { mutableStateOf(treasuries.lastOrNull()?.id ?: "") }
    var selectedPartyId by remember { mutableStateOf<String?>(null) }
    var allocationMode by remember { mutableStateOf(VoucherAllocationMode.FIFO) }
    var exchangeRateText by remember { mutableStateOf("1.000000") }
    var targetAmountText by remember { mutableStateOf("0") }
    var targetRateText by remember { mutableStateOf("1.000000") }
    var feeText by remember { mutableStateOf("0") }
    var transferAmountText by remember { mutableStateOf("0") }
    var description by remember { mutableStateOf("") }
    var pendingDupMatches by remember { mutableStateOf<List<NearDuplicateMatch>>(emptyList()) }
    var validationError by remember { mutableStateOf<String?>(null) }

    val sourceTreasury = treasuries.firstOrNull { it.id == sourceTreasuryId }
    val targetTreasury = treasuries.firstOrNull { it.id == targetTreasuryId }
    val currencyCode = sourceTreasury?.currencyCode ?: state.baseCurrency?.code.orEmpty()
    val targetCurrencyCode = targetTreasury?.currencyCode ?: currencyCode
    val isCrossCurrencyTransfer = voucherType == VoucherType.TRANSFER && currencyCode != targetCurrencyCode

    val curMeta = state.core.currencies.firstOrNull { it.code == currencyCode }
    val scale = curMeta?.minorUnitScale ?: 2
    val disp = curMeta?.displayScale ?: scale
    val targetMeta = state.core.currencies.firstOrNull { it.code == targetCurrencyCode }
    val targetScale = targetMeta?.minorUnitScale ?: 2

    val rows = remember {
        mutableStateListOf(
            EditableVoucherRow(
                accountId = accounts.firstOrNull()?.id ?: "",
                description = "",
                amountText = "0"
            )
        )
    }
    val manualAllocInputs = remember { mutableStateMapOf<String, String>() }

    val openPartyInvoices = remember(selectedPartyId, voucherType, currencyCode, state.commercial.invoices) {
        if (selectedPartyId.isNullOrBlank() || voucherType == VoucherType.TRANSFER) emptyList()
        else {
            val wantType = if (voucherType == VoucherType.RECEIPT) "sales" else "purchase"
            state.commercial.invoices.filter {
                it.partyId == selectedPartyId && it.invoiceType == wantType && it.currencyCode == currencyCode &&
                    it.status != "draft" && (it.totalMinor - it.paidMinor) > 0L
            }
        }
    }

    val totalVoucherMinor: Long = if (voucherType == VoucherType.TRANSFER) {
        runCatching { MoneyEngine.parseMajorToMinor(transferAmountText, scale) }.getOrDefault(0L).coerceAtLeast(0L)
    } else {
        rows.fold(0L) { acc, r ->
            val v = runCatching { MoneyEngine.parseMajorToMinor(r.amountText, scale) }.getOrDefault(0L).coerceAtLeast(0L)
            MoneyEngine.safeAdd(acc, v)
        }
    }

    fun buildCommand(overrideReason: String? = null): PostVoucherCommand? {
        val period = openPeriod ?: return null
        val src = sourceTreasury ?: return null
        if (totalVoucherMinor <= 0L) {
            validationError = strings.pick("أدخل مبلغاً موجباً للسند.", "Enter a positive voucher amount.")
            return null
        }
        val feeMinor = runCatching { MoneyEngine.parseMajorToMinor(feeText, scale) }.getOrDefault(0L).coerceAtLeast(0L)
        val lineCmds = if (voucherType == VoucherType.TRANSFER) {
            emptyList()
        } else {
            rows.mapNotNull { r ->
                val amt = runCatching { MoneyEngine.parseMajorToMinor(r.amountText, scale) }.getOrDefault(0L)
                if (amt <= 0L || r.accountId.isBlank()) null
                else VoucherLineCommand(
                    accountId = r.accountId,
                    partyId = selectedPartyId,
                    description = r.description.ifBlank { description.ifBlank { strings.pick("بند سند", "Voucher Line") } },
                    amountMinor = amt
                )
            }
        }
        val manualAllocs = if (allocationMode == VoucherAllocationMode.MANUAL && openPartyInvoices.isNotEmpty()) {
            openPartyInvoices.mapNotNull { inv ->
                val txt = manualAllocInputs[inv.id].orEmpty()
                val amt = runCatching { MoneyEngine.parseMajorToMinor(txt, scale) }.getOrDefault(0L)
                if (amt > 0L) VoucherAllocationCommand(inv.id, amt) else null
            }
        } else emptyList()

        val counterpartyId = when {
            voucherType == VoucherType.TRANSFER -> targetTreasury?.ledgerAccountId ?: src.ledgerAccountId
            !selectedPartyId.isNullOrBlank() -> parties.firstOrNull { it.id == selectedPartyId }?.ledgerAccountId
                ?: lineCmds.firstOrNull()?.accountId ?: src.ledgerAccountId
            else -> lineCmds.firstOrNull()?.accountId ?: src.ledgerAccountId
        }
        val tAmt = if (isCrossCurrencyTransfer) {
            runCatching { MoneyEngine.parseMajorToMinor(targetAmountText, targetScale) }.getOrNull()?.takeIf { it > 0L }
        } else null

        return PostVoucherCommand(
            companyId = state.activeCompanyId,
            voucherType = voucherType,
            voucherDate = activeDate,
            fiscalPeriodId = period.id,
            treasuryAccountId = src.id,
            targetTreasuryAccountId = if (voucherType == VoucherType.TRANSFER) targetTreasury?.id else null,
            counterpartyAccountId = counterpartyId,
            partyId = if (voucherType == VoucherType.TRANSFER) null else selectedPartyId,
            currencyCode = currencyCode,
            exchangeRate = exchangeRateText,
            amountMinor = totalVoucherMinor,
            description = description.ifBlank { strings.voucherTypeLabel(voucherType.dbValue) },
            idempotencyKey = "vch-v6-${UUID.randomUUID().toString().take(12)}",
            actorUserId = state.activeActorId,
            branchId = state.activeBranchId,
            lines = lineCmds,
            allocationMode = allocationMode,
            manualAllocations = manualAllocs,
            targetCurrencyCode = if (isCrossCurrencyTransfer) targetCurrencyCode else null,
            targetAmountMinor = tAmt,
            targetExchangeRate = if (isCrossCurrencyTransfer) targetRateText else null,
            feeMinor = feeMinor,
            nearDuplicateOverrideReason = overrideReason
        )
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
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = strings.pick("محرر السندات والتحويلات متعددة العملات", "Multi-Line & FX Voucher Editor"),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold
                    )
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                }

                SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                    val types = listOf(
                        VoucherType.RECEIPT to strings.pick("قبض", "Receipt"),
                        VoucherType.PAYMENT to strings.pick("صرف", "Payment"),
                        VoucherType.TRANSFER to strings.pick("تحويل خزائن", "Transfer")
                    )
                    types.forEachIndexed { idx, (t, lbl) ->
                        SegmentedButton(
                            selected = voucherType == t,
                            onClick = { voucherType = t },
                            shape = SegmentedButtonDefaults.itemShape(idx, types.size)
                        ) { Text(lbl, maxLines = 1) }
                    }
                }

                MizanDropdownField(
                    label = strings.pick("الخزينة / البنك المصدر", "Source Treasury"),
                    selectedLabel = sourceTreasury?.let { "${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})" } ?: "",
                    options = treasuries.map { it.id to "${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})" },
                    onSelect = { sourceTreasuryId = it }
                )

                if (voucherType == VoucherType.TRANSFER) {
                    MizanDropdownField(
                        label = strings.pick("الخزينة / البنك المستلم", "Target Treasury"),
                        selectedLabel = targetTreasury?.let { "${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})" } ?: "",
                        options = treasuries.map { it.id to "${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})" },
                        onSelect = { targetTreasuryId = it }
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = transferAmountText,
                            onValueChange = { transferAmountText = it },
                            label = { Text("${strings.pick("المبلغ", "Amount")} ($currencyCode)") },
                            singleLine = true,
                            modifier = Modifier.weight(1f)
                        )
                        OutlinedTextField(
                            value = exchangeRateText,
                            onValueChange = { exchangeRateText = it },
                            label = { Text(strings.pick("سعر الصرف", "Src Rate")) },
                            singleLine = true,
                            modifier = Modifier.weight(1f)
                        )
                    }
                    if (isCrossCurrencyTransfer) {
                        MizanStatusBadge(
                            label = strings.pick("تحويل متعدد العملات عبر حساب مركز الصرف (fx_position)", "Cross-Currency Transfer via FX Position"),
                            containerColor = semantic.infoContainer,
                            contentColor = semantic.info
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = targetAmountText,
                                onValueChange = { targetAmountText = it },
                                label = { Text("${strings.pick("المبلغ المستلم", "Target Amt")} ($targetCurrencyCode)") },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            OutlinedTextField(
                                value = targetRateText,
                                onValueChange = { targetRateText = it },
                                label = { Text(strings.pick("سعر صرف الهدف", "Target Rate")) },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                        }
                    }
                    OutlinedTextField(
                        value = feeText,
                        onValueChange = { feeText = it },
                        label = { Text("${strings.pick("عمولة التحويل (اختياري)", "Transfer Fee")} ($currencyCode)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                } else {
                    // Receipt / Payment: optional Party + Allocation Mode + Multi-line breakdown
                    MizanDropdownField(
                        label = strings.pick("الطرف التجاري (اختياري)", "Party (Optional)"),
                        selectedLabel = parties.firstOrNull { it.id == selectedPartyId }?.let {
                            if (state.isArabic) it.nameAr else it.nameEn
                        } ?: strings.pick("بدون طرف — حسابات مباشرة", "No Party — Direct Accounts"),
                        options = listOf("" to strings.pick("بدون طرف", "None")) + parties.map {
                            it.id to "${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})"
                        },
                        onSelect = { pid ->
                            selectedPartyId = pid.ifBlank { null }
                            val partyAcc = parties.firstOrNull { it.id == pid }?.ledgerAccountId
                            if (partyAcc != null && rows.isNotEmpty()) {
                                rows[0] = rows[0].copy(accountId = partyAcc)
                            }
                        }
                    )

                    if (!selectedPartyId.isNullOrBlank()) {
                        Text(strings.pick("سياسة تخصيص السداد على الفواتير", "Invoice Allocation Mode"), style = MaterialTheme.typography.labelLarge)
                        SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                            listOf(
                                VoucherAllocationMode.FIFO to strings.pick("تلقائي FIFO", "Auto FIFO"),
                                VoucherAllocationMode.MANUAL to strings.pick("يدوي", "Manual"),
                                VoucherAllocationMode.ADVANCE to strings.pick("دفعة مقدمة", "Advance")
                            ).forEachIndexed { idx, (m, lbl) ->
                                SegmentedButton(
                                    selected = allocationMode == m,
                                    onClick = { allocationMode = m },
                                    shape = SegmentedButtonDefaults.itemShape(idx, 3)
                                ) { Text(lbl, maxLines = 1, fontSize = 11.sp) }
                            }
                        }

                        if (allocationMode == VoucherAllocationMode.MANUAL && openPartyInvoices.isNotEmpty()) {
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                openPartyInvoices.forEach { inv ->
                                    val rem = inv.totalMinor - inv.paidMinor
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(inv.invoiceNumber, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                                            Text(
                                                "${strings.pick("متبقي:", "Due:")} ${MoneyEngine.formatMinor(rem, scale, disp)}",
                                                style = MaterialTheme.typography.bodySmall
                                            )
                                        }
                                        OutlinedTextField(
                                            value = manualAllocInputs[inv.id] ?: "",
                                            onValueChange = { manualAllocInputs[inv.id] = it },
                                            label = { Text(strings.pick("المخصص", "Alloc")) },
                                            singleLine = true,
                                            modifier = Modifier.width(120.dp)
                                        )
                                    }
                                }
                            }
                        }
                    }

                    HorizontalDivider()
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(strings.pick("بنود السند (${rows.size})", "Voucher Lines (${rows.size})"), fontWeight = FontWeight.Bold)
                        FilledTonalButton(
                            onClick = {
                                rows.add(EditableVoucherRow(accountId = accounts.firstOrNull()?.id ?: ""))
                            },
                            modifier = Modifier.testTag("voucher_add_line_btn")
                        ) {
                            Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(4.dp))
                            Text(strings.pick("سطر", "Line"))
                        }
                    }

                    rows.forEachIndexed { idx, row ->
                        Card(
                            shape = RoundedCornerShape(12.dp),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f)),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                        ) {
                            Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Text("#${idx + 1}", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
                                    if (rows.size > 1) {
                                        IconButton(onClick = { rows.removeAt(idx) }) {
                                            Icon(Icons.Default.DeleteOutline, contentDescription = strings.pick("حذف", "Delete"))
                                        }
                                    }
                                }
                                MizanDropdownField(
                                    label = strings.pick("الحساب المقابل", "Account"),
                                    selectedLabel = accounts.firstOrNull { it.id == row.accountId }?.let {
                                        "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}"
                                    } ?: "",
                                    options = accounts.map { it.id to "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" },
                                    onSelect = { rows[idx] = row.copy(accountId = it) }
                                )
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    OutlinedTextField(
                                        value = row.description,
                                        onValueChange = { rows[idx] = row.copy(description = it) },
                                        label = { Text(strings.pick("البيان", "Memo")) },
                                        singleLine = true,
                                        modifier = Modifier.weight(1.3f)
                                    )
                                    OutlinedTextField(
                                        value = row.amountText,
                                        onValueChange = { rows[idx] = row.copy(amountText = it) },
                                        label = { Text(strings.pick("المبلغ", "Amount")) },
                                        singleLine = true,
                                        modifier = Modifier.weight(1f)
                                    )
                                }
                            }
                        }
                    }
                }

                OutlinedTextField(
                    value = description,
                    onValueChange = { description = it },
                    label = { Text(strings.pick("بيان السند الرئيسي", "Voucher Description")) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )

                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(strings.pick("إجمالي السند:", "Voucher Total:"), fontWeight = FontWeight.Bold)
                        MizanAmountText(totalVoucherMinor, currencyCode, scale, disp, 16.sp, color = MaterialTheme.colorScheme.primary)
                    }
                }

                (validationError ?: vState.errorMessage)?.let { err ->
                    MizanStatusBadge(err, semantic.negativeContainer, semantic.negative)
                }

                Button(
                    onClick = {
                        validationError = null
                        val cmd = buildCommand() ?: return@Button
                        voucherViewModel.checkNearDuplicates(
                            companyId = state.activeCompanyId,
                            voucherType = voucherType,
                            partyId = cmd.partyId,
                            counterpartyAccountId = cmd.counterpartyAccountId,
                            currencyCode = cmd.currencyCode,
                            amountMinor = cmd.amountMinor,
                            voucherDate = cmd.voucherDate
                        ) { matches ->
                            if (matches.isNotEmpty()) {
                                pendingDupMatches = matches
                            } else {
                                voucherViewModel.postVoucher(cmd, onPosted)
                            }
                        }
                    },
                    enabled = !vState.isBusy && openPeriod != null && totalVoucherMinor > 0L,
                    modifier = Modifier.fillMaxWidth().height(48.dp).testTag("voucher_editor_post_btn")
                ) {
                    Text(strings.pick("ترحيل السند", "Post Voucher"))
                }
            }
        }
    }

    if (pendingDupMatches.isNotEmpty()) {
        val first = pendingDupMatches.first()
        AlertDialog(
            onDismissRequest = { pendingDupMatches = emptyList() },
            icon = { Icon(Icons.Default.Warning, contentDescription = null, tint = semantic.warning) },
            title = { Text(strings.pick("تحذير سند مشابه!", "Near-Duplicate Voucher")) },
            text = {
                Text(
                    strings.pick(
                        "يوجد سند مطابق خلال 24 ساعة: ${first.documentNumber} (${first.documentDate}). هل تريد المتابعة بالترحيل؟",
                        "A matching voucher exists within 24h: ${first.documentNumber} (${first.documentDate}). Proceed anyway?"
                    )
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        pendingDupMatches = emptyList()
                        buildCommand(overrideReason = "user_confirmed_duplicate_${first.documentNumber}")?.let { cmd ->
                            voucherViewModel.postVoucher(cmd, onPosted)
                        }
                    }
                ) { Text(strings.pick("متابعة والترحيل", "Proceed & Post")) }
            },
            dismissButton = {
                TextButton(onClick = { pendingDupMatches = emptyList() }) { Text(strings.cancel) }
            }
        )
    }
}
