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
import androidx.compose.material.icons.filled.Calculate
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Save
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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.data.local.entity.InvoiceEntity
import com.example.domain.model.InvoiceLineCommand
import com.example.domain.model.InvoiceType
import com.example.domain.model.NearDuplicateMatch
import com.example.domain.model.OverpaymentPolicy
import com.example.domain.model.PaymentMethod
import com.example.domain.model.PaymentSplitCommand
import com.example.domain.model.PostInvoiceCommand
import com.example.domain.model.SaveInvoiceDraftCommand
import com.example.domain.money.MoneyEngine
import com.example.ui.components.FinancialCalculatorDialog
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.viewmodel.InvoiceEditorViewModel
import com.example.ui.viewmodel.MizanUiState
import java.time.LocalDate
import java.util.UUID

private data class EditableInvoiceRow(
    val uid: String = UUID.randomUUID().toString(),
    val itemId: String?,
    val warehouseId: String?,
    val description: String,
    val qtyText: String = "1",
    val freeQtyText: String = "0",
    val unitPriceText: String = "0",
    val discountText: String = "0",
    val taxRateId: String? = null,
    val taxRateBps: Int = 0,
    val lineChargeText: String = "0"
)

@Composable
fun CommercialInvoiceEditorSheet(
    state: MizanUiState,
    strings: MizanStrings,
    editorViewModel: InvoiceEditorViewModel,
    editingDraft: InvoiceEntity? = null,
    onDismiss: () -> Unit,
    onPostedOrSaved: (InvoiceEntity) -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    val editorState by editorViewModel.uiState.collectAsStateWithLifecycle()

    val openPeriod = state.core.fiscalPeriods.firstOrNull { it.status == "open" }
    val activeDate = openPeriod?.let { p ->
        val d = LocalDate.now().toString()
        if (d in p.startDate..p.endDate) d else p.endDate
    } ?: LocalDate.now().toString()

    val currencies = state.core.currencies
    val parties = state.commercial.parties.filter { !it.isArchived }
    val itemsList = state.commercial.inventoryItems
    val warehouses = state.commercial.warehouses.filter { it.isActive }
    val taxRates = state.commercial.taxRates
    val treasuries = state.commercial.treasuryAccounts

    var selectedType by remember {
        mutableStateOf(
            editingDraft?.let { InvoiceType.fromDb(it.invoiceType) } ?: InvoiceType.SALES
        )
    }
    var selectedPartyId by remember {
        mutableStateOf(editingDraft?.partyId ?: parties.firstOrNull()?.id ?: "")
    }
    var selectedCurrency by remember {
        mutableStateOf(editingDraft?.currencyCode ?: state.baseCurrency?.code ?: currencies.firstOrNull()?.code ?: "")
    }
    var exchangeRateText by remember { mutableStateOf(editingDraft?.exchangeRate ?: "1.000000") }
    var issueDate by remember { mutableStateOf(editingDraft?.issueDate ?: activeDate) }
    var dueDate by remember { mutableStateOf(editingDraft?.dueDate ?: activeDate) }
    var originalInvoiceId by remember { mutableStateOf(editingDraft?.originalInvoiceId) }
    var additionalChargesText by remember { mutableStateOf("0") }
    var notes by remember { mutableStateOf(editingDraft?.notes ?: "") }

    // Payment mode & mixed splits
    var paymentOption by remember { mutableIntStateOf(0) } // 0=Credit, 1=Full Cash, 2=Full Bank/Card, 3=Mixed Split
    var cashSplitText by remember { mutableStateOf("0") }
    var bankSplitText by remember { mutableStateOf("0") }
    var selectedCashTreasuryId by remember {
        mutableStateOf(treasuries.firstOrNull { it.accountKind == "cash" && it.currencyCode == selectedCurrency }?.id ?: treasuries.firstOrNull()?.id)
    }
    var selectedBankTreasuryId by remember {
        mutableStateOf(treasuries.firstOrNull { it.accountKind == "bank" && it.currencyCode == selectedCurrency }?.id ?: treasuries.lastOrNull()?.id)
    }
    var overpaymentPolicy by remember { mutableStateOf(OverpaymentPolicy.REJECT) }

    var pendingDupMatches by remember { mutableStateOf<List<NearDuplicateMatch>>(emptyList()) }
    var showOverpaymentChoiceDialog by remember { mutableStateOf(false) }
    var validationError by remember { mutableStateOf<String?>(null) }

    // Inline exact financial calculator target: Triple(label, initialValue, Pair(scale, onApply))
    var calcTarget by remember { mutableStateOf<Triple<String, String, Pair<Int, (String) -> Unit>>?>(null) }

    val curMeta = currencies.firstOrNull { it.code == selectedCurrency }
    val curScale = curMeta?.minorUnitScale ?: 2
    val curDisplay = curMeta?.displayScale ?: curScale

    val rows = remember {
        mutableStateListOf<EditableInvoiceRow>().apply {
            if (editingDraft == null) {
                val firstItem = itemsList.firstOrNull()
                add(
                    EditableInvoiceRow(
                        itemId = firstItem?.id,
                        warehouseId = warehouses.firstOrNull()?.id,
                        description = firstItem?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "",
                        qtyText = "1",
                        unitPriceText = firstItem?.let {
                            MoneyEngine.formatMinor(it.salePriceMinor, curScale, curScale).replace(",", "")
                        } ?: "0",
                        taxRateId = taxRates.firstOrNull()?.id,
                        taxRateBps = taxRates.firstOrNull()?.rateBps ?: 0
                    )
                )
            }
        }
    }

    LaunchedEffect(editingDraft?.id) {
        if (editingDraft != null) {
            additionalChargesText = MoneyEngine.formatMinor(editingDraft.additionalChargesMinor, curScale, curScale).replace(",", "")
            editorViewModel.loadDraftLines(state.activeCompanyId, editingDraft.id) { loaded ->
                rows.clear()
                loaded.forEach { l ->
                    rows.add(
                        EditableInvoiceRow(
                            itemId = l.itemId,
                            warehouseId = l.warehouseId,
                            description = l.description,
                            qtyText = MoneyEngine.formatQtyScaled(l.qtyScaled).replace(",", ""),
                            freeQtyText = MoneyEngine.formatQtyScaled(l.freeQtyScaled).replace(",", ""),
                            unitPriceText = MoneyEngine.formatMinor(l.unitPriceMinor, curScale, curScale).replace(",", ""),
                            discountText = MoneyEngine.formatMinor(l.discountMinor, curScale, curScale).replace(",", ""),
                            taxRateId = l.taxRateId,
                            taxRateBps = l.taxRateBps,
                            lineChargeText = MoneyEngine.formatMinor(l.lineChargeMinor, curScale, curScale).replace(",", "")
                        )
                    )
                }
            }
        }
    }

    // Live pure-integer summary calculation
    var previewSubtotal = 0L
    var previewDiscount = 0L
    var previewTax = 0L
    var previewLineCharges = 0L
    rows.forEach { row ->
        val qty = runCatching { MoneyEngine.parseMajorToMinor(row.qtyText, 2) }.getOrDefault(0L)
        val price = runCatching { MoneyEngine.parseMajorToMinor(row.unitPriceText, curScale) }.getOrDefault(0L)
        val disc = runCatching { MoneyEngine.parseMajorToMinor(row.discountText, curScale) }.getOrDefault(0L)
        val chg = runCatching { MoneyEngine.parseMajorToMinor(row.lineChargeText, curScale) }.getOrDefault(0L)
        if (qty > 0L && price >= 0L) {
            val gross = MoneyEngine.computeLineGrossMinor(qty, price)
            val net = MoneyEngine.safeAdd(gross, MoneyEngine.safeNegate(disc)).coerceAtLeast(0L)
            val tax = MoneyEngine.computeTaxMinor(net, row.taxRateBps)
            previewSubtotal = MoneyEngine.safeAdd(previewSubtotal, gross)
            previewDiscount = MoneyEngine.safeAdd(previewDiscount, disc)
            previewTax = MoneyEngine.safeAdd(previewTax, tax)
            previewLineCharges = MoneyEngine.safeAdd(previewLineCharges, chg)
        }
    }
    val headerCharges = runCatching { MoneyEngine.parseMajorToMinor(additionalChargesText, curScale) }.getOrDefault(0L).coerceAtLeast(0L)
    val previewGrandTotal = MoneyEngine.safeAdd(
        MoneyEngine.safeAdd(
            MoneyEngine.safeAdd(previewSubtotal, MoneyEngine.safeNegate(previewDiscount)),
            previewTax
        ),
        MoneyEngine.safeAdd(previewLineCharges, headerCharges)
    ).coerceAtLeast(0L)

    val cashSplitMinor = if (paymentOption == 3) {
        runCatching { MoneyEngine.parseMajorToMinor(cashSplitText, curScale) }.getOrDefault(0L).coerceAtLeast(0L)
    } else if (paymentOption == 1) previewGrandTotal else 0L

    val bankSplitMinor = if (paymentOption == 3) {
        runCatching { MoneyEngine.parseMajorToMinor(bankSplitText, curScale) }.getOrDefault(0L).coerceAtLeast(0L)
    } else if (paymentOption == 2) previewGrandTotal else 0L

    val totalTenderedMinor = MoneyEngine.safeAdd(cashSplitMinor, bankSplitMinor)
    val overpaymentMinor = MoneyEngine.safeAdd(totalTenderedMinor, MoneyEngine.safeNegate(previewGrandTotal)).coerceAtLeast(0L)

    fun buildLineCommands(): List<InvoiceLineCommand> = rows.mapNotNull { row ->
        val qty = runCatching { MoneyEngine.parseMajorToMinor(row.qtyText, 2) }.getOrDefault(0L)
        val freeQty = runCatching { MoneyEngine.parseMajorToMinor(row.freeQtyText, 2) }.getOrDefault(0L).coerceAtLeast(0L)
        if (qty <= 0L && freeQty <= 0L) return@mapNotNull null
        val price = runCatching { MoneyEngine.parseMajorToMinor(row.unitPriceText, curScale) }.getOrDefault(0L)
        val disc = runCatching { MoneyEngine.parseMajorToMinor(row.discountText, curScale) }.getOrDefault(0L).coerceAtLeast(0L)
        val chg = runCatching { MoneyEngine.parseMajorToMinor(row.lineChargeText, curScale) }.getOrDefault(0L).coerceAtLeast(0L)
        val matchedTax = taxRates.firstOrNull { it.id == row.taxRateId }
        InvoiceLineCommand(
            itemId = row.itemId,
            warehouseId = row.warehouseId,
            description = row.description.ifBlank { strings.pick("بند فاتورة", "Invoice Line") },
            qtyScaled = qty,
            unitPriceMinor = price,
            discountMinor = disc,
            taxRateBps = row.taxRateBps,
            freeQtyScaled = freeQty,
            taxRateId = matchedTax?.id,
            taxAccountId = matchedTax?.taxAccountId,
            lineChargeMinor = chg
        )
    }

    fun buildPostCommand(overrideReason: String? = null, policy: OverpaymentPolicy = overpaymentPolicy): PostInvoiceCommand? {
        val period = openPeriod ?: return null
        val lineCmds = buildLineCommands()
        if (lineCmds.isEmpty() || selectedPartyId.isBlank()) {
            validationError = strings.pick("يرجى اختيار الطرف وإدخال سطر واحد صالح على الأقل.", "Please select a party and enter at least one valid line.")
            return null
        }
        val method = when (paymentOption) {
            1 -> PaymentMethod.CASH
            2 -> PaymentMethod.BANK
            3 -> if (cashSplitMinor > 0L && bankSplitMinor > 0L) PaymentMethod.BANK else if (cashSplitMinor > 0L) PaymentMethod.CASH else PaymentMethod.CREDIT
            else -> PaymentMethod.CREDIT
        }
        val splits = buildList {
            if (paymentOption == 3) {
                if (cashSplitMinor > 0L) {
                    val cTrs = treasuries.firstOrNull { it.id == selectedCashTreasuryId } ?: treasuries.firstOrNull()
                    if (cTrs != null) {
                        add(
                            PaymentSplitCommand(
                                method = PaymentMethod.CASH,
                                amountMinor = cashSplitMinor,
                                tenderedMinor = cashSplitMinor,
                                treasuryAccountId = cTrs.id,
                                ledgerAccountId = cTrs.ledgerAccountId,
                                isCard = false
                            )
                        )
                    }
                }
                if (bankSplitMinor > 0L) {
                    val bTrs = treasuries.firstOrNull { it.id == selectedBankTreasuryId } ?: treasuries.lastOrNull()
                    if (bTrs != null) {
                        add(
                            PaymentSplitCommand(
                                method = PaymentMethod.BANK,
                                amountMinor = bankSplitMinor,
                                tenderedMinor = bankSplitMinor,
                                treasuryAccountId = bTrs.id,
                                ledgerAccountId = bTrs.ledgerAccountId,
                                isCard = true
                            )
                        )
                    }
                }
            }
        }
        val singleTreasuryAcc = when (paymentOption) {
            1 -> treasuries.firstOrNull { it.id == selectedCashTreasuryId }?.ledgerAccountId
            2 -> treasuries.firstOrNull { it.id == selectedBankTreasuryId }?.ledgerAccountId
            else -> null
        }
        return PostInvoiceCommand(
            companyId = state.activeCompanyId,
            invoiceType = selectedType,
            partyId = selectedPartyId,
            fiscalPeriodId = period.id,
            issueDate = issueDate,
            dueDate = dueDate,
            currencyCode = selectedCurrency,
            exchangeRate = exchangeRateText,
            paymentMethod = method,
            settlementAccountId = singleTreasuryAcc,
            notes = notes,
            idempotencyKey = "inv-v6-${UUID.randomUUID().toString().take(12)}",
            actorUserId = state.activeActorId,
            lines = lineCmds,
            branchId = state.activeBranchId,
            draftInvoiceId = editingDraft?.id,
            originalInvoiceId = if (selectedType == InvoiceType.SALES_RETURN || selectedType == InvoiceType.PURCHASE_RETURN) originalInvoiceId else null,
            additionalChargesMinor = headerCharges,
            paymentSplits = splits,
            overpaymentPolicy = policy,
            allowCashChange = false,
            nearDuplicateOverrideReason = overrideReason
        )
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.96f)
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
                        text = if (editingDraft != null) {
                            strings.pick("تعديل المسودة ${editingDraft.invoiceNumber}", "Edit Draft ${editingDraft.invoiceNumber}")
                        } else {
                            strings.pick("محرر الفاتورة متعدد السطور", "Multi-Line Invoice Editor")
                        },
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold
                    )
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                }

                // Invoice Type Selector
                SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                    val types = listOf(
                        InvoiceType.SALES to strings.pick("مبيعات", "Sales"),
                        InvoiceType.PURCHASE to strings.pick("مشتريات", "Purchase"),
                        InvoiceType.SALES_RETURN to strings.pick("مرتجع بيع", "S.Ret"),
                        InvoiceType.PURCHASE_RETURN to strings.pick("مرتجع شراء", "P.Ret")
                    )
                    types.forEachIndexed { idx, (t, lbl) ->
                        SegmentedButton(
                            selected = selectedType == t,
                            onClick = { selectedType = t },
                            shape = SegmentedButtonDefaults.itemShape(idx, types.size)
                        ) { Text(lbl, maxLines = 1, fontSize = 11.sp) }
                    }
                }

                // Party & Currency
                MizanDropdownField(
                    label = strings.pick("العميل / المورد", "Customer / Supplier"),
                    selectedLabel = parties.firstOrNull { it.id == selectedPartyId }?.let {
                        val nm = if (state.isArabic) it.nameAr else it.nameEn
                        "$nm [${it.priceTierCode}]"
                    } ?: "",
                    options = parties.map {
                        it.id to "${if (state.isArabic) it.nameAr else it.nameEn} [${it.priceTierCode}]"
                    },
                    onSelect = { selectedPartyId = it },
                    modifier = Modifier.testTag("inv_editor_party_dd")
                )

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    MizanDropdownField(
                        label = strings.pick("العملة", "Currency"),
                        selectedLabel = "$selectedCurrency ($curScale)",
                        options = currencies.map { it.code to "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" },
                        onSelect = { code ->
                            selectedCurrency = code
                            exchangeRateText = if (code == state.baseCurrency?.code) "1.000000" else {
                                state.core.exchangeRates.firstOrNull {
                                    it.fromCurrency == code && it.toCurrency == state.baseCurrency?.code
                                }?.rate ?: "1.000000"
                            }
                        },
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = exchangeRateText,
                        onValueChange = { exchangeRateText = it },
                        label = { Text(strings.pick("سعر الصرف", "FX Rate")) },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }

                // Return Original Invoice Linker
                if (selectedType == InvoiceType.SALES_RETURN || selectedType == InvoiceType.PURCHASE_RETURN) {
                    val targetOrigType = if (selectedType == InvoiceType.SALES_RETURN) "sales" else "purchase"
                    val candidates = state.commercial.invoices.filter {
                        it.invoiceType == targetOrigType && it.partyId == selectedPartyId && it.status != "draft"
                    }
                    MizanDropdownField(
                        label = strings.pick("ربط بالفاتورة الأصلية (للتحقق من الكمية/القيمة)", "Link Original Invoice"),
                        selectedLabel = candidates.firstOrNull { it.id == originalInvoiceId }?.let {
                            "${it.invoiceNumber} (${MoneyEngine.formatMinor(it.totalMinor, curScale, curDisplay)})"
                        } ?: strings.pick("اختياري — بدون ربط", "Optional — Unlinked"),
                        options = listOf("" to strings.pick("بدون ربط", "None")) + candidates.map {
                            it.id to "${it.invoiceNumber} — ${it.issueDate}"
                        },
                        onSelect = { originalInvoiceId = it.ifBlank { null } }
                    )
                }

                HorizontalDivider()

                // Multi-line items list
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = strings.pick("سطور الفاتورة (${rows.size})", "Invoice Lines (${rows.size})"),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold
                    )
                    FilledTonalButton(
                        onClick = {
                            val item = itemsList.firstOrNull()
                            rows.add(
                                EditableInvoiceRow(
                                    itemId = item?.id,
                                    warehouseId = warehouses.firstOrNull()?.id,
                                    description = item?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "",
                                    qtyText = "1",
                                    unitPriceText = item?.let {
                                        MoneyEngine.formatMinor(it.salePriceMinor, curScale, curScale).replace(",", "")
                                    } ?: "0",
                                    taxRateId = taxRates.firstOrNull()?.id,
                                    taxRateBps = taxRates.firstOrNull()?.rateBps ?: 0
                                )
                            )
                        },
                        modifier = Modifier.testTag("inv_editor_add_line_btn")
                    ) {
                        Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(strings.pick("إضافة سطر", "Add Line"))
                    }
                }

                rows.forEachIndexed { idx, row ->
                    Card(
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f)),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                    ) {
                        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text("#${idx + 1}", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
                                if (rows.size > 1) {
                                    IconButton(onClick = { rows.removeAt(idx) }) {
                                        Icon(Icons.Default.DeleteOutline, contentDescription = strings.pick("حذف السطر", "Remove Line"))
                                    }
                                }
                            }
                            MizanDropdownField(
                                label = strings.pick("الصنف", "Item"),
                                selectedLabel = itemsList.firstOrNull { it.id == row.itemId }?.let {
                                    "${it.sku} — ${if (state.isArabic) it.nameAr else it.nameEn}"
                                } ?: strings.pick("بند خدمي بدون مخزون", "Service / Non-Stock"),
                                options = listOf("" to strings.pick("بند خدمي", "Service")) + itemsList.map {
                                    it.id to "${it.sku} — ${if (state.isArabic) it.nameAr else it.nameEn}"
                                },
                                onSelect = { pickedId ->
                                    val itm = itemsList.firstOrNull { it.id == pickedId }
                                    val qtyScaled = runCatching { MoneyEngine.parseMajorToMinor(row.qtyText, 2) }.getOrDefault(100L).coerceAtLeast(100L)
                                    rows[idx] = row.copy(
                                        itemId = itm?.id,
                                        description = itm?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: row.description
                                    )
                                    if (itm != null) {
                                        editorViewModel.resolveItemUnitPrice(
                                            companyId = state.activeCompanyId,
                                            itemId = itm.id,
                                            partyId = selectedPartyId.takeIf { it.isNotBlank() },
                                            qtyScaled = qtyScaled,
                                            currencyCode = selectedCurrency
                                        ) { resolvedPrice ->
                                            val currentIdx = rows.indexOfFirst { it.uid == row.uid }
                                            if (currentIdx >= 0) {
                                                rows[currentIdx] = rows[currentIdx].copy(
                                                    unitPriceText = MoneyEngine.formatMinor(resolvedPrice, curScale, curScale).replace(",", "")
                                                )
                                            }
                                        }
                                    }
                                }
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedTextField(
                                    value = row.qtyText,
                                    onValueChange = { rows[idx] = row.copy(qtyText = it) },
                                    label = { Text(strings.pick("الكمية", "Qty")) },
                                    singleLine = true,
                                    modifier = Modifier.weight(1f)
                                )
                                OutlinedTextField(
                                    value = row.freeQtyText,
                                    onValueChange = { rows[idx] = row.copy(freeQtyText = it) },
                                    label = { Text(strings.pick("مجاني", "Free Qty")) },
                                    singleLine = true,
                                    modifier = Modifier.weight(1f)
                                )
                                OutlinedTextField(
                                    value = row.unitPriceText,
                                    onValueChange = { rows[idx] = row.copy(unitPriceText = it) },
                                    label = { Text(strings.pick("السعر", "Price")) },
                                    trailingIcon = {
                                        IconButton(
                                            onClick = {
                                                val targetUid = row.uid
                                                calcTarget = Triple(
                                                    strings.pick("حساب السعر — سطر #${idx + 1}", "Calculate Price — Line #${idx + 1}"),
                                                    row.unitPriceText,
                                                    curScale to { res ->
                                                        val i = rows.indexOfFirst { it.uid == targetUid }
                                                        if (i >= 0) rows[i] = rows[i].copy(unitPriceText = res)
                                                    }
                                                )
                                            },
                                            modifier = Modifier.testTag("inv_line_price_calc_$idx")
                                        ) {
                                            Icon(
                                                imageVector = Icons.Default.Calculate,
                                                contentDescription = strings.pick("آلة حاسبة للسعر", "Price Calculator"),
                                                modifier = Modifier.size(18.dp)
                                            )
                                        }
                                    },
                                    singleLine = true,
                                    modifier = Modifier.weight(1.35f)
                                )
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedTextField(
                                    value = row.discountText,
                                    onValueChange = { rows[idx] = row.copy(discountText = it) },
                                    label = { Text(strings.pick("خصم", "Disc")) },
                                    trailingIcon = {
                                        IconButton(
                                            onClick = {
                                                val targetUid = row.uid
                                                calcTarget = Triple(
                                                    strings.pick("حساب الخصم — سطر #${idx + 1}", "Calculate Discount — Line #${idx + 1}"),
                                                    row.discountText,
                                                    curScale to { res ->
                                                        val i = rows.indexOfFirst { it.uid == targetUid }
                                                        if (i >= 0) rows[i] = rows[i].copy(discountText = res)
                                                    }
                                                )
                                            },
                                            modifier = Modifier.testTag("inv_line_discount_calc_$idx")
                                        ) {
                                            Icon(
                                                imageVector = Icons.Default.Calculate,
                                                contentDescription = strings.pick("آلة حاسبة للخصم", "Discount Calculator"),
                                                modifier = Modifier.size(18.dp)
                                            )
                                        }
                                    },
                                    singleLine = true,
                                    modifier = Modifier.weight(1.1f)
                                )
                                MizanDropdownField(
                                    label = strings.pick("الضريبة", "Tax"),
                                    selectedLabel = taxRates.firstOrNull { it.id == row.taxRateId }?.let {
                                        "${it.nameAr} (${MoneyEngine.formatBps(it.rateBps)})"
                                    } ?: "0%",
                                    options = listOf("" to "0%") + taxRates.map {
                                        it.id to "${it.nameAr} (${MoneyEngine.formatBps(it.rateBps)})"
                                    },
                                    onSelect = { tid ->
                                        val tr = taxRates.firstOrNull { it.id == tid }
                                        rows[idx] = row.copy(taxRateId = tr?.id, taxRateBps = tr?.rateBps ?: 0)
                                    },
                                    modifier = Modifier.weight(1.3f)
                                )
                            }
                        }
                    }
                }

                // Additional charges & notes
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = additionalChargesText,
                        onValueChange = { additionalChargesText = it },
                        label = { Text(strings.pick("رسوم إضافية / شحن", "Extra Charges")) },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = notes,
                        onValueChange = { notes = it },
                        label = { Text(strings.pick("ملاحظات", "Notes")) },
                        singleLine = true,
                        modifier = Modifier.weight(1.3f)
                    )
                }

                // Payment Method & Mixed Splits
                Text(strings.pick("طريقة السداد", "Payment Method"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                    listOf(
                        strings.pick("آجل", "Credit"),
                        strings.pick("نقدي", "Cash"),
                        strings.pick("بنك", "Bank"),
                        strings.pick("مختلط", "Mixed")
                    ).forEachIndexed { idx, lbl ->
                        SegmentedButton(
                            selected = paymentOption == idx,
                            onClick = { paymentOption = idx },
                            shape = SegmentedButtonDefaults.itemShape(idx, 4)
                        ) { Text(lbl, maxLines = 1, fontSize = 11.sp) }
                    }
                }

                if (paymentOption == 3) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = cashSplitText,
                            onValueChange = { cashSplitText = it },
                            label = { Text(strings.pick("المبلغ النقدي", "Cash Split")) },
                            singleLine = true,
                            modifier = Modifier.weight(1f)
                        )
                        OutlinedTextField(
                            value = bankSplitText,
                            onValueChange = { bankSplitText = it },
                            label = { Text(strings.pick("مبلغ البنك/البطاقة", "Bank Split")) },
                            singleLine = true,
                            modifier = Modifier.weight(1f)
                        )
                    }
                    if (overpaymentMinor > 0L) {
                        Surface(
                            color = semantic.warningContainer,
                            shape = RoundedCornerShape(10.dp)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(10.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = strings.pick("يوجد فائض سداد:", "Overpayment detected:"),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = semantic.warning
                                )
                                MizanAmountText(overpaymentMinor, selectedCurrency, curScale, curDisplay, 13.sp, color = semantic.warning)
                            }
                        }
                    }
                }

                // Totals Summary Card
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f)
                ) {
                    Column(modifier = Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(strings.pick("المجموع الفرعي:", "Subtotal:"), style = MaterialTheme.typography.bodySmall)
                            MizanAmountText(previewSubtotal, selectedCurrency, curScale, curDisplay, 13.sp)
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(strings.pick("الضريبة:", "Tax:"), style = MaterialTheme.typography.bodySmall)
                            MizanAmountText(previewTax, selectedCurrency, curScale, curDisplay, 13.sp)
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(strings.pick("الإجمالي النهائي:", "Grand Total:"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                            MizanAmountText(previewGrandTotal, selectedCurrency, curScale, curDisplay, 17.sp, color = MaterialTheme.colorScheme.primary)
                        }
                    }
                }

                (validationError ?: editorState.errorMessage)?.let { err ->
                    MizanStatusBadge(err, semantic.negativeContainer, semantic.negative)
                }

                // Action Buttons: Save Draft + Post
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = {
                            validationError = null
                            val period = openPeriod ?: return@OutlinedButton
                            val cmds = buildLineCommands()
                            if (cmds.isEmpty() || selectedPartyId.isBlank()) {
                                validationError = strings.pick("أضف سطراً واحداً على الأقل لحفظ المسودة.", "Add at least one line to save draft.")
                                return@OutlinedButton
                            }
                            editorViewModel.saveDraft(
                                SaveInvoiceDraftCommand(
                                    draftId = editingDraft?.id,
                                    companyId = state.activeCompanyId,
                                    branchId = state.activeBranchId,
                                    invoiceType = selectedType,
                                    partyId = selectedPartyId,
                                    fiscalPeriodId = period.id,
                                    issueDate = issueDate,
                                    dueDate = dueDate,
                                    currencyCode = selectedCurrency,
                                    exchangeRate = exchangeRateText,
                                    paymentMethod = PaymentMethod.CREDIT,
                                    originalInvoiceId = originalInvoiceId,
                                    additionalChargesMinor = headerCharges,
                                    notes = notes,
                                    lines = cmds,
                                    actorUserId = state.activeActorId
                                )
                            ) { draft -> onPostedOrSaved(draft) }
                        },
                        enabled = !editorState.isBusy && openPeriod != null,
                        modifier = Modifier.weight(1f).height(48.dp).testTag("inv_editor_save_draft_btn")
                    ) {
                        Icon(Icons.Default.Save, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(strings.pick("حفظ كمسودة", "Save Draft"), maxLines = 1)
                    }

                    Button(
                        onClick = {
                            validationError = null
                            if (overpaymentMinor > 0L && overpaymentPolicy == OverpaymentPolicy.REJECT) {
                                showOverpaymentChoiceDialog = true
                                return@Button
                            }
                            editorViewModel.checkNearDuplicates(
                                companyId = state.activeCompanyId,
                                invoiceType = selectedType,
                                partyId = selectedPartyId,
                                currencyCode = selectedCurrency,
                                totalMinor = previewGrandTotal,
                                issueDate = issueDate
                            ) { matches ->
                                if (matches.isNotEmpty()) {
                                    pendingDupMatches = matches
                                } else {
                                    buildPostCommand()?.let { cmd ->
                                        editorViewModel.postInvoice(cmd, onPostedOrSaved)
                                    }
                                }
                            }
                        },
                        enabled = !editorState.isBusy && openPeriod != null && previewGrandTotal > 0L,
                        modifier = Modifier.weight(1.2f).height(48.dp).testTag("inv_editor_post_btn")
                    ) {
                        Text(strings.pick("ترحيل الفاتورة", "Post Invoice"), maxLines = 1)
                    }
                }
            }
        }
    }

    // Overpayment Policy Choice Dialog (REJECT vs RECORD_AS_ADVANCE)
    if (showOverpaymentChoiceDialog) {
        AlertDialog(
            onDismissRequest = { showOverpaymentChoiceDialog = false },
            icon = { Icon(Icons.Default.Warning, contentDescription = null, tint = semantic.warning) },
            title = { Text(strings.pick("تنبيه فائض سداد", "Overpayment Detected")) },
            text = {
                Text(
                    strings.pick(
                        "المبلغ المدفوع يتجاوز صافي الفاتورة. هل تريد تسجيل الفائض كدفعة مقدمة على حساب الطرف أم التراجع لتعديل المبلغ؟",
                        "Tendered amount exceeds invoice total. Record excess as an advance credit on the party account, or cancel to adjust?"
                    )
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        showOverpaymentChoiceDialog = false
                        overpaymentPolicy = OverpaymentPolicy.RECORD_AS_ADVANCE
                        buildPostCommand(policy = OverpaymentPolicy.RECORD_AS_ADVANCE)?.let { cmd ->
                            editorViewModel.postInvoice(cmd, onPostedOrSaved)
                        }
                    }
                ) { Text(strings.pick("تسجيل كدفعة مقدمة", "Record as Advance")) }
            },
            dismissButton = {
                TextButton(onClick = { showOverpaymentChoiceDialog = false }) {
                    Text(strings.pick("تراجع وتعديل", "Adjust Amount"))
                }
            }
        )
    }

    // Near-Duplicate Warning Dialog
    if (pendingDupMatches.isNotEmpty()) {
        val first = pendingDupMatches.first()
        AlertDialog(
            onDismissRequest = { pendingDupMatches = emptyList() },
            icon = { Icon(Icons.Default.Warning, contentDescription = null, tint = semantic.warning) },
            title = { Text(strings.pick("تحذير عملية مشابهة!", "Near-Duplicate Warning")) },
            text = {
                Text(
                    strings.pick(
                        "توجد فاتورة مطابقة لنفس الطرف والمبلغ خلال 24 ساعة: ${first.documentNumber} (${first.documentDate}). هل أنت متأكد من الترحيل؟",
                        "A matching invoice exists for the same party and amount within 24h: ${first.documentNumber} (${first.documentDate}). Post anyway?"
                    )
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        pendingDupMatches = emptyList()
                        buildPostCommand(overrideReason = "user_confirmed_duplicate_${first.documentNumber}")?.let { cmd ->
                            editorViewModel.postInvoice(cmd, onPostedOrSaved)
                        }
                    }
                ) { Text(strings.pick("متابعة والترحيل", "Proceed & Post")) }
            },
            dismissButton = {
                TextButton(onClick = { pendingDupMatches = emptyList() }) {
                    Text(strings.cancel)
                }
            }
        )
    }

    calcTarget?.let { (label, initVal, scaleAndApply) ->
        FinancialCalculatorDialog(
            strings = strings,
            initialValue = initVal,
            targetFieldLabel = label,
            targetScale = scaleAndApply.first,
            onDismiss = { calcTarget = null },
            onApplyResult = { computed ->
                scaleAndApply.second(computed)
                calcTarget = null
            }
        )
    }
}
