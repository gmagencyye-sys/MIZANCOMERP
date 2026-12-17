package com.example.ui.screens

import android.content.Intent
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
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.PointOfSale
import androidx.compose.material.icons.filled.Print
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.ShoppingCart
import androidx.compose.material3.IconButton
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.repository.PosCheckoutResult
import com.example.domain.export.DocumentExporter
import com.example.domain.model.PosCartLine
import com.example.domain.model.PosCheckoutCommand
import com.example.domain.money.MoneyEngine
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanEmptyState
import com.example.ui.components.MizanSectionHeader
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.MizanUiState
import com.example.ui.viewmodel.PosCheckoutViewModel
import com.example.ui.viewmodel.ThermalPrinterViewModel
import java.time.LocalDate
import java.util.UUID

@Composable
fun PosScreen(
    state: MizanUiState,
    strings: MizanStrings,
    onOpenCashSession: (String, Long, () -> Unit) -> Unit,
    onCheckoutPosSale: (PosCheckoutCommand, (PosCheckoutResult) -> Unit) -> Unit,
    onCloseCashSession: (String, Long, String, String, String, () -> Unit) -> Unit,
    posCheckoutViewModel: PosCheckoutViewModel? = null,
    thermalPrinterViewModel: ThermalPrinterViewModel? = null
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    val openSession = state.openCashSession
    val baseCur = state.baseCurrency
    val baseCode = baseCur?.code.orEmpty()
    val baseScale = baseCur?.minorUnitScale ?: 2
    val baseDisplay = baseCur?.displayScale ?: 2
    val openPeriod = state.core.fiscalPeriods.firstOrNull { it.status == "open" }
    val defaultWarehouseId = state.commercial.warehouses.firstOrNull { it.isActive }?.id ?: ""
    val defaultCustomerId = state.commercial.parties.firstOrNull { it.partyType == "customer" }?.id
        ?: state.commercial.parties.firstOrNull()?.id ?: ""
    val defaultBankAccId = state.commercial.treasuryAccounts.firstOrNull { it.accountKind == "bank" && it.currencyCode == baseCode }?.ledgerAccountId

    var searchQuery by remember { mutableStateOf("") }
    var paymentMode by remember { mutableIntStateOf(0) } // 0=Cash, 1=Card, 2=Credit, 3=Mixed
    var cashTenderText by remember { mutableStateOf("") }
    var cardTenderText by remember { mutableStateOf("") }
    var selectedTaxBps by remember { mutableIntStateOf(state.commercial.taxRates.firstOrNull { it.rateBps == 500 }?.rateBps ?: 0) }
    var showOpenShiftDialog by remember { mutableStateOf(false) }
    var showCloseShiftDialog by remember { mutableStateOf(false) }
    var showBarcodeScanner by remember { mutableStateOf(false) }
    var showPrinterSettings by remember { mutableStateOf(false) }
    var thermalPrintStatus by remember { mutableStateOf<String?>(null) }
    var lastReceipt by remember { mutableStateOf<PosCheckoutResult?>(null) }

    // itemId -> whole quantity units
    val cartUnits = remember { mutableStateMapOf<String, Int>() }
    val cartTierPrices = remember { mutableStateMapOf<String, Long>() }
    val itemsById = remember(state.commercial.inventoryItems) { state.commercial.inventoryItems.associateBy { it.id } }

    val filteredItems = remember(state.commercial.inventoryItems, searchQuery) {
        val q = searchQuery.trim().lowercase()
        if (q.isEmpty()) state.commercial.inventoryItems
        else state.commercial.inventoryItems.filter {
            it.nameAr.lowercase().contains(q) ||
                it.nameEn.lowercase().contains(q) ||
                it.sku.lowercase().contains(q) ||
                it.barcode.lowercase().contains(q)
        }
    }

    // Pure integer cart total calculation
    var cartSubtotal = 0L
    var cartTax = 0L
    cartUnits.forEach { (itemId, qty) ->
        val item = itemsById[itemId] ?: return@forEach
        if (qty > 0) {
            val qtyScaled = qty.toLong() * 100L
            val unitPrice = cartTierPrices[itemId] ?: item.salePriceMinor
            val gross = MoneyEngine.computeLineGrossMinor(qtyScaled, unitPrice)
            val tax = MoneyEngine.computeTaxMinor(gross, selectedTaxBps)
            cartSubtotal = MoneyEngine.safeAdd(cartSubtotal, gross)
            cartTax = MoneyEngine.safeAdd(cartTax, tax)
        }
    }
    val cartTotal = MoneyEngine.safeAdd(cartSubtotal, cartTax)

    val saleDate = openPeriod?.let { p ->
        val d = LocalDate.now().toString()
        if (d in p.startDate..p.endDate) d else p.endDate
    } ?: LocalDate.now().toString()

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("pos_screen"),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 96.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // Active Cash Session Banner
        item {
            Card(
                shape = RoundedCornerShape(18.dp),
                colors = CardDefaults.cardColors(
                    containerColor = if (openSession != null) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f)
                    else semantic.warningContainer.copy(alpha = 0.55f)
                ),
                border = BorderStroke(
                    1.dp,
                    if (openSession != null) MaterialTheme.colorScheme.primary.copy(alpha = 0.3f)
                    else semantic.warning.copy(alpha = 0.4f)
                )
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Default.PointOfSale, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                            Text(
                                text = openSession?.sessionNumber ?: strings.pick("لا توجد وردية صندوق مفتوحة", "No Open Cash Shift"),
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold
                            )
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                            if (thermalPrinterViewModel != null) {
                                IconButton(
                                    onClick = { showPrinterSettings = true },
                                    modifier = Modifier.testTag("btn_pos_printer_settings")
                                ) {
                                    Icon(
                                        Icons.Default.Print,
                                        contentDescription = strings.pick("إعداد الطابعة الحرارية", "Thermal Printer Settings"),
                                        tint = MaterialTheme.colorScheme.primary
                                    )
                                }
                            }
                            MizanStatusBadge(
                                label = if (openSession != null) strings.pick("مفتوحة", "OPEN") else strings.pick("مغلقة", "CLOSED"),
                                containerColor = if (openSession != null) semantic.positiveContainer else semantic.warningContainer,
                                contentColor = if (openSession != null) semantic.positive else semantic.warning
                            )
                        }
                    }

                    if (openSession != null) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Column {
                                Text(strings.pick("النقد المتوقع بالصندوق", "Expected Cash"), style = MaterialTheme.typography.labelSmall)
                                MizanAmountText(openSession.expectedCashMinor, openSession.currencyCode, baseScale, baseDisplay, 16.sp)
                            }
                            Column(horizontalAlignment = Alignment.End) {
                                Text(strings.pick("مبيعات الوردية", "Shift Sales"), style = MaterialTheme.typography.labelSmall)
                                val shiftTotal = openSession.cashSalesMinor + openSession.cardSalesMinor + openSession.creditSalesMinor
                                MizanAmountText(shiftTotal, openSession.currencyCode, baseScale, baseDisplay, 15.sp, color = semantic.positive)
                            }
                        }
                        OutlinedButton(
                            onClick = { showCloseShiftDialog = true },
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("btn_pos_close_shift")
                        ) {
                            Text(strings.posCloseShift)
                        }
                    } else {
                        Button(
                            onClick = { showOpenShiftDialog = true },
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("btn_pos_open_shift")
                        ) {
                            Text(strings.posOpenShift)
                        }
                    }
                }
            }
        }

        // Latest Receipt Instant 80mm Print Bar
        lastReceipt?.let { receipt ->
            item {
                Card(
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = semantic.positiveContainer.copy(alpha = 0.55f)),
                    border = BorderStroke(1.dp, semantic.positive.copy(alpha = 0.4f))
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "${strings.pick("تم إصدار الإيصال", "Receipt Issued")}: ${receipt.invoice.invoiceNumber}",
                                style = MaterialTheme.typography.titleSmall,
                                color = semantic.positive
                            )
                            MizanAmountText(receipt.invoice.totalMinor, receipt.invoice.currencyCode, baseScale, baseDisplay, 14.sp)
                            if (receipt.changeMinor > 0L) {
                                Text(
                                    text = "${strings.pick("الباقي المرتجع للعميل", "Change Returned")}: ${MoneyEngine.formatMinor(receipt.changeMinor, baseScale, baseDisplay, receipt.invoice.currencyCode)}",
                                    style = MizanMonoNumericStyle.copy(fontSize = 11.sp),
                                    color = semantic.warning
                                )
                            }
                        }
                        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (thermalPrinterViewModel != null) {
                                Button(
                                    onClick = {
                                        val company = state.activeCompany ?: return@Button
                                        val cashier = state.activeUser?.let { if (state.isArabic) it.displayNameAr else it.displayNameEn } ?: "Cashier"
                                        thermalPrinterViewModel.printInvoiceOrReceipt(
                                            context = context,
                                            company = company,
                                            invoice = receipt.invoice,
                                            lines = receipt.lines,
                                            scale = baseScale,
                                            displayScale = baseDisplay,
                                            cashierOrPartyName = cashier,
                                            sessionNumber = receipt.updatedSession.sessionNumber,
                                            isArabic = state.isArabic
                                        ) { _, msg -> thermalPrintStatus = msg }
                                    },
                                    modifier = Modifier.testTag("btn_pos_print_escpos")
                                ) {
                                    Icon(Icons.Default.Print, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text(strings.pick("حراري ESC/POS", "ESC/POS"), maxLines = 1)
                                }
                            }
                            OutlinedButton(
                                onClick = {
                                    val company = state.activeCompany ?: return@OutlinedButton
                                    val cashier = state.activeUser?.let { if (state.isArabic) it.displayNameAr else it.displayNameEn } ?: "Cashier"
                                    val intent = DocumentExporter.exportThermalReceipt80mmPdf(
                                        context = context,
                                        company = company,
                                        invoice = receipt.invoice,
                                        lines = receipt.lines,
                                        sessionNumber = receipt.updatedSession.sessionNumber,
                                        cashierName = cashier,
                                        scale = baseScale,
                                        displayScale = baseDisplay,
                                        isArabic = state.isArabic
                                    )
                                    context.startActivity(Intent.createChooser(intent, strings.posPrint80mm))
                                },
                                modifier = Modifier.testTag("btn_pos_print_80mm")
                            ) {
                                Text(strings.posPrint80mm, maxLines = 1)
                            }
                        }
                    }
                    thermalPrintStatus?.let { status ->
                        Text(
                            text = status,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(start = 14.dp, end = 14.dp, bottom = 10.dp)
                        )
                    }
                }
            }
        }

        // Cart Summary & Checkout Card
        if (cartUnits.values.any { it > 0 }) {
            item {
                Card(
                    shape = RoundedCornerShape(18.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.5.dp, MaterialTheme.colorScheme.primary)
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Default.ShoppingCart, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                                Text(strings.posCart, style = MaterialTheme.typography.titleMedium)
                            }
                            TextButton(onClick = { cartUnits.clear() }) {
                                Text(strings.pick("تفريغ", "Clear"))
                            }
                        }

                        SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                            listOf(
                                strings.pick("نقدي", "Cash"),
                                strings.pick("بطاقة", "Card"),
                                strings.pick("آجل", "Credit"),
                                strings.pick("مختلط", "Mixed")
                            ).forEachIndexed { idx, label ->
                                SegmentedButton(
                                    selected = paymentMode == idx,
                                    onClick = { paymentMode = idx },
                                    shape = SegmentedButtonDefaults.itemShape(idx, 4)
                                ) { Text(label, maxLines = 1) }
                            }
                        }

                        if (paymentMode == 0 || paymentMode == 3) {
                            val parsedCash = if (cashTenderText.isBlank()) {
                                if (paymentMode == 0) cartTotal else 0L
                            } else {
                                runCatching { MoneyEngine.parseMajorToMinor(cashTenderText, baseScale) }.getOrDefault(0L)
                            }
                            val parsedCard = if (paymentMode == 3 && cardTenderText.isNotBlank()) {
                                runCatching { MoneyEngine.parseMajorToMinor(cardTenderText, baseScale) }.getOrDefault(0L)
                            } else 0L
                            val nonCashPaid = if (paymentMode == 3) parsedCard else 0L
                            val remainingAfterCard = (cartTotal - nonCashPaid).coerceAtLeast(0L)
                            val previewChange = (parsedCash - remainingAfterCard).coerceAtLeast(0L)
                            val previewCredit = (cartTotal - nonCashPaid - parsedCash).coerceAtLeast(0L)

                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedTextField(
                                    value = cashTenderText,
                                    onValueChange = { cashTenderText = it },
                                    label = { Text(strings.pick("المستلم نقداً", "Cash Tendered")) },
                                    placeholder = { Text(MoneyEngine.formatMinor(cartTotal, baseScale, baseDisplay)) },
                                    singleLine = true,
                                    modifier = Modifier.weight(1f).testTag("pos_cash_tender_input")
                                )
                                if (paymentMode == 3) {
                                    OutlinedTextField(
                                        value = cardTenderText,
                                        onValueChange = { cardTenderText = it },
                                        label = { Text(strings.pick("مبلغ البطاقة/البنك", "Card/Bank")) },
                                        singleLine = true,
                                        modifier = Modifier.weight(1f).testTag("pos_card_tender_input")
                                    )
                                }
                            }
                            if (previewChange > 0L) {
                                Surface(shape = RoundedCornerShape(10.dp), color = semantic.warningContainer) {
                                    Row(Modifier.fillMaxWidth().padding(10.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(strings.pick("الباقي المرتجع (لا يُرحّل للصندوق):", "Change to Return:"), style = MaterialTheme.typography.labelMedium)
                                        MizanAmountText(previewChange, baseCode, baseScale, baseDisplay, 13.sp, color = semantic.warning)
                                    }
                                }
                            }
                            if (paymentMode == 3 && previewCredit > 0L) {
                                Surface(shape = RoundedCornerShape(10.dp), color = semantic.infoContainer) {
                                    Row(Modifier.fillMaxWidth().padding(10.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(strings.pick("المتبقي على الذمة (آجل):", "Remaining Credit:"), style = MaterialTheme.typography.labelMedium)
                                        MizanAmountText(previewCredit, baseCode, baseScale, baseDisplay, 13.sp, color = semantic.info)
                                    }
                                }
                            }
                        }

                        HorizontalDivider()
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(strings.pick("المجموع الفرعي", "Subtotal"), style = MaterialTheme.typography.bodySmall)
                            MizanAmountText(cartSubtotal, baseCode, baseScale, baseDisplay, 13.sp)
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text("${strings.pick("الضريبة", "Tax")} (${MoneyEngine.formatBps(selectedTaxBps)})", style = MaterialTheme.typography.bodySmall)
                            MizanAmountText(cartTax, baseCode, baseScale, baseDisplay, 13.sp)
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(strings.pick("الإجمالي المستحق", "Grand Total"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                            MizanAmountText(cartTotal, baseCode, baseScale, baseDisplay, 18.sp, color = MaterialTheme.colorScheme.primary)
                        }

                        Button(
                            onClick = {
                                val session = openSession ?: return@Button
                                val period = openPeriod ?: return@Button
                                val lines = cartUnits.entries.filter { it.value > 0 }.mapNotNull { (itemId, qty) ->
                                    val itm = itemsById[itemId] ?: return@mapNotNull null
                                    PosCartLine(
                                        itemId = itm.id,
                                        warehouseId = defaultWarehouseId,
                                        description = if (state.isArabic) itm.nameAr else itm.nameEn,
                                        qtyScaled = qty.toLong() * 100L,
                                        unitPriceMinor = cartTierPrices[itemId] ?: itm.salePriceMinor,
                                        discountMinor = 0L,
                                        taxRateBps = selectedTaxBps
                                    )
                                }
                                val resolvedCashTender = when (paymentMode) {
                                    0 -> if (cashTenderText.isBlank()) cartTotal else runCatching { MoneyEngine.parseMajorToMinor(cashTenderText, baseScale) }.getOrDefault(cartTotal)
                                    3 -> if (cashTenderText.isBlank()) 0L else runCatching { MoneyEngine.parseMajorToMinor(cashTenderText, baseScale) }.getOrDefault(0L)
                                    else -> 0L
                                }
                                val resolvedCardTender = when (paymentMode) {
                                    1 -> cartTotal
                                    3 -> if (cardTenderText.isBlank()) 0L else runCatching { MoneyEngine.parseMajorToMinor(cardTenderText, baseScale) }.getOrDefault(0L)
                                    else -> 0L
                                }
                                val cmd = PosCheckoutCommand(
                                    companyId = state.activeCompanyId,
                                    sessionId = session.id,
                                    partyId = defaultCustomerId,
                                    fiscalPeriodId = period.id,
                                    saleDate = saleDate,
                                    currencyCode = baseCode,
                                    lines = lines,
                                    cashTenderMinor = resolvedCashTender,
                                    cardTenderMinor = resolvedCardTender,
                                    bankAccountId = if (resolvedCardTender > 0L) defaultBankAccId else null,
                                    idempotencyKey = "pos-${UUID.randomUUID().toString().take(10)}",
                                    actorUserId = state.activeActorId
                                )
                                val onDone: (PosCheckoutResult) -> Unit = { result ->
                                    lastReceipt = result
                                    cartUnits.clear()
                                    cartTierPrices.clear()
                                    cashTenderText = ""
                                    cardTenderText = ""
                                }
                                if (posCheckoutViewModel != null) {
                                    posCheckoutViewModel.checkoutMixedPos(cmd, onDone)
                                } else {
                                    onCheckoutPosSale(cmd, onDone)
                                }
                            },
                            enabled = openSession != null && openPeriod != null && defaultCustomerId.isNotBlank() && cartTotal > 0L,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp)
                                .testTag("btn_pos_checkout")
                        ) {
                            Text(strings.posCheckout)
                        }
                    }
                }
            }
        }

        // Item Search + Offline Camera Barcode Scanner
        item {
            OutlinedTextField(
                value = searchQuery,
                onValueChange = { searchQuery = it },
                placeholder = { Text(strings.pick("بحث بالاسم أو الباركود أو الرمز...", "Search item name, barcode or SKU...")) },
                leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                trailingIcon = {
                    IconButton(
                        onClick = { showBarcodeScanner = true },
                        modifier = Modifier.testTag("pos_scan_barcode_btn")
                    ) {
                        Icon(
                            imageVector = Icons.Default.QrCodeScanner,
                            contentDescription = strings.pick("مسح باركود بالكاميرا", "Scan Barcode"),
                            tint = MaterialTheme.colorScheme.primary
                        )
                    }
                },
                singleLine = true,
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("pos_search_input")
            )
        }

        // Item Catalog
        item {
            MizanSectionHeader(
                title = strings.pick("كتالوج الأصناف السريع", "Quick POS Catalog"),
                subtitle = strings.pick("اضغط + لإضافة الأصناف للسلة", "Tap + to add items to the cart")
            )
        }

        if (filteredItems.isEmpty()) {
            item {
                MizanEmptyState(
                    icon = Icons.Default.PointOfSale,
                    title = strings.pick("لا توجد أصناف مطابقة", "No matching items"),
                    subtitle = strings.pick("أضف أصنافاً من شاشة المخزون.", "Add inventory items to sell via POS.")
                )
            }
        } else {
            items(filteredItems, key = { it.id }) { item ->
                val inCart = cartUnits[item.id] ?: 0
                Card(
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, if (inCart > 0) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                text = if (state.isArabic) item.nameAr else item.nameEn,
                                style = MaterialTheme.typography.titleSmall,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text(item.sku, style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                MizanStatusBadge(
                                    label = "${MoneyEngine.formatQtyScaled(item.qtyOnHandScaled)} ${item.unitAr}",
                                    containerColor = semantic.infoContainer,
                                    contentColor = semantic.info
                                )
                            }
                            MizanAmountText(item.salePriceMinor, item.currencyCode, baseScale, baseDisplay, 14.sp, color = MaterialTheme.colorScheme.primary)
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (inCart > 0) {
                                FilledTonalIconButton(
                                    onClick = {
                                        if (inCart <= 1) cartUnits.remove(item.id) else cartUnits[item.id] = inCart - 1
                                    },
                                    modifier = Modifier.testTag("pos_dec_${item.sku}")
                                ) {
                                    Icon(Icons.Default.Remove, contentDescription = strings.pick("إنقاص", "Decrease"))
                                }
                                Text(
                                    text = "$inCart",
                                    style = MizanMonoNumericStyle.copy(fontSize = 15.sp),
                                    modifier = Modifier.padding(horizontal = 4.dp)
                                )
                            }
                            FilledTonalIconButton(
                                onClick = { cartUnits[item.id] = inCart + 1 },
                                modifier = Modifier.testTag("pos_inc_${item.sku}")
                            ) {
                                Icon(Icons.Default.Add, contentDescription = strings.pick("إضافة", "Add"))
                            }
                        }
                    }
                }
            }
        }

        // Shift History
        if (state.enterprise.cashSessions.isNotEmpty()) {
            item {
                MizanSectionHeader(title = strings.pick("سجل ورديات الصندوق", "Cash Shift History"))
            }
            items(state.enterprise.cashSessions.take(5), key = { it.id }) { s ->
                Card(
                    shape = RoundedCornerShape(14.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column {
                            Text(s.sessionNumber, style = MizanMonoNumericStyle.copy(fontSize = 13.sp), color = MaterialTheme.colorScheme.primary)
                            Text(
                                text = "${strings.pick("متوقع", "Exp")}: ${MoneyEngine.formatMinor(s.expectedCashMinor, baseScale, baseDisplay)}",
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            MizanStatusBadge(
                                label = s.status.uppercase(),
                                containerColor = if (s.status == "open") semantic.positiveContainer else MaterialTheme.colorScheme.surfaceVariant,
                                contentColor = if (s.status == "open") semantic.positive else MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            if (s.status == "closed") {
                                Text(
                                    text = "${strings.pick("الفرق", "Var")}: ${MoneyEngine.formatMinor(s.varianceMinor, baseScale, baseDisplay)}",
                                    style = MizanMonoNumericStyle.copy(fontSize = 11.sp),
                                    color = if (s.varianceMinor == 0L) semantic.positive else semantic.warning
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (showOpenShiftDialog) {
        val cashboxes = state.commercial.treasuryAccounts.filter { it.currencyCode == baseCode }
        var selectedCashboxId by remember { mutableStateOf(cashboxes.firstOrNull()?.id ?: "") }
        var floatText by remember { mutableStateOf("50000") }
        AlertDialog(
            onDismissRequest = { showOpenShiftDialog = false },
            title = { Text(strings.posOpenShift) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    MizanDropdownField(
                        label = strings.pick("الصندوق", "Cashbox"),
                        selectedText = cashboxes.firstOrNull { it.id == selectedCashboxId }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-",
                        options = cashboxes,
                        optionLabel = { if (state.isArabic) it.nameAr else it.nameEn },
                        onSelect = { selectedCashboxId = it.id }
                    )
                    OutlinedTextField(
                        value = floatText,
                        onValueChange = { floatText = it },
                        label = { Text("${strings.pick("العهدة الافتتاحية", "Opening Float")} ($baseCode)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val floatMinor = runCatching { MoneyEngine.parseMajorToMinor(floatText, baseScale) }.getOrDefault(0L)
                        onOpenCashSession(selectedCashboxId, floatMinor) { showOpenShiftDialog = false }
                    },
                    enabled = selectedCashboxId.isNotBlank()
                ) { Text(strings.confirm) }
            },
            dismissButton = { TextButton(onClick = { showOpenShiftDialog = false }) { Text(strings.cancel) } }
        )
    }

    if (showCloseShiftDialog && openSession != null) {
        var countedText by remember {
            mutableStateOf(MoneyEngine.formatMinor(openSession.expectedCashMinor, baseScale, baseDisplay).replace(",", ""))
        }
        var notes by remember { mutableStateOf("") }
        val countedMinor = runCatching { MoneyEngine.parseMajorToMinor(countedText, baseScale) }.getOrDefault(0L)
        val previewVar = countedMinor - openSession.expectedCashMinor

        AlertDialog(
            onDismissRequest = { showCloseShiftDialog = false },
            title = { Text("${strings.posCloseShift} (${openSession.sessionNumber})") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = "${strings.pick("النقد المتوقع", "Expected Cash")}: ${MoneyEngine.formatMinor(openSession.expectedCashMinor, baseScale, baseDisplay, baseCode)}",
                        style = MaterialTheme.typography.bodyMedium
                    )
                    OutlinedTextField(
                        value = countedText,
                        onValueChange = { countedText = it },
                        label = { Text(strings.pick("النقد الفعلي المعدود", "Actual Counted Cash")) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = if (previewVar == 0L) semantic.positiveContainer else semantic.warningContainer
                    ) {
                        Row(Modifier.fillMaxWidth().padding(10.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(strings.pick("فرق الصندوق (CASH-VARIANCE):", "Cash Variance:"), style = MaterialTheme.typography.labelMedium)
                            MizanAmountText(previewVar, baseCode, baseScale, baseDisplay, 13.sp, colorBySign = true)
                        }
                    }
                    OutlinedTextField(
                        value = notes,
                        onValueChange = { notes = it },
                        label = { Text(strings.pick("ملاحظات الإغلاق", "Closing Notes")) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val period = openPeriod ?: return@Button
                        onCloseCashSession(openSession.id, countedMinor, period.id, saleDate, notes) {
                            showCloseShiftDialog = false
                        }
                    },
                    enabled = openPeriod != null
                ) { Text(strings.confirm) }
            },
            dismissButton = { TextButton(onClick = { showCloseShiftDialog = false }) { Text(strings.cancel) } }
        )
    }

    if (showBarcodeScanner) {
        BarcodeScannerDialog(
            isArabic = state.isArabic,
            onDismiss = { showBarcodeScanner = false },
            onBarcodeScanned = { code ->
                if (posCheckoutViewModel != null) {
                    posCheckoutViewModel.lookupBarcodeWithTierPrice(
                        companyId = state.activeCompanyId,
                        rawCode = code,
                        partyId = defaultCustomerId.ifBlank { null },
                        currencyCode = baseCode,
                        onFound = { lookup, tierUnitPrice ->
                            val addUnits = (lookup.packFactorScaled / 100L).toInt().coerceAtLeast(1)
                            cartUnits[lookup.item.id] = (cartUnits[lookup.item.id] ?: 0) + addUnits
                            cartTierPrices[lookup.item.id] = tierUnitPrice
                            searchQuery = ""
                        },
                        onNotFound = { searchQuery = code }
                    )
                } else {
                    val matched = state.commercial.inventoryItems.firstOrNull {
                        it.barcode.equals(code, ignoreCase = true) || it.sku.equals(code, ignoreCase = true)
                    }
                    if (matched != null) {
                        cartUnits[matched.id] = (cartUnits[matched.id] ?: 0) + 1
                        searchQuery = ""
                    } else {
                        searchQuery = code
                    }
                }
            }
        )
    }

    if (showPrinterSettings && thermalPrinterViewModel != null) {
        ThermalPrinterSettingsSheet(
            state = state,
            strings = strings,
            printerViewModel = thermalPrinterViewModel,
            onDismiss = { showPrinterSettings = false }
        )
    }
}
