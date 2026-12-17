package com.example.ui.screens

import android.app.Activity
import android.content.Intent
import android.provider.ContactsContract
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ReceiptLong
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Calculate
import androidx.compose.material.icons.filled.Contacts
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.EventRepeat
import androidx.compose.material.icons.filled.Payments
import androidx.compose.material.icons.filled.People
import androidx.compose.material.icons.filled.PictureAsPdf
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.SwapHoriz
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
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.data.local.entity.InstallmentItemEntity
import com.example.domain.device.ContactPickerParser
import com.example.ui.components.FinancialCalculatorDialog
import com.example.data.local.entity.InvoiceEntity
import com.example.data.local.entity.RecurringInvoiceTemplateEntity
import com.example.domain.export.DocumentExporter
import com.example.domain.model.CreateTradeOrderCommand
import com.example.domain.model.CreditDebitNoteType
import com.example.domain.model.InvoiceLineCommand
import com.example.domain.model.InvoiceType
import com.example.domain.model.PartyType
import com.example.domain.model.PaymentMethod
import com.example.domain.model.PostInvoiceCommand
import com.example.domain.model.TradeOrderLineCommand
import com.example.domain.model.TradeOrderType
import com.example.domain.money.MoneyEngine
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanEmptyState
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.MizanUiState
import java.time.LocalDate
import java.util.UUID

@Composable
fun CommercialScreen(
    state: MizanUiState,
    strings: MizanStrings,
    onPostInvoice: (PostInvoiceCommand, () -> Unit) -> Unit,
    onCreateParty: (PartyType, String, String, String, String, String, String, Long, String, () -> Unit) -> Unit,
    onCreateTradeOrder: (CreateTradeOrderCommand, () -> Unit) -> Unit,
    onConvertQuotationToOrder: (String, String) -> Unit,
    onConvertOrderToInvoice: (String, String, String, String, PaymentMethod, String?) -> Unit,
    onSubmitCreditDebitNote: (CreditDebitNoteType, String, String, String, Long, Int, String, () -> Unit) -> Unit,
    onOpenAiScanner: () -> Unit,
    onCreateRecurringTemplate: (String, String, String, String, String, String, Long, Long, Int, String, () -> Unit) -> Unit,
    onRunRecurringNow: (RecurringInvoiceTemplateEntity) -> Unit,
    onToggleRecurring: (RecurringInvoiceTemplateEntity) -> Unit,
    onCreateInstallmentPlan: (String, String, String, Long, Int, String, () -> Unit) -> Unit,
    onCollectInstallment: (InstallmentItemEntity, String, String) -> Unit,
    invoiceEditorViewModel: com.example.ui.viewmodel.InvoiceEditorViewModel? = null,
    governanceViewModel: com.example.ui.viewmodel.InventoryAndGovernanceViewModel? = null,
    thermalPrinterViewModel: com.example.ui.viewmodel.ThermalPrinterViewModel? = null,
    documentAttachmentsViewModel: com.example.ui.viewmodel.DocumentAttachmentsViewModel? = null,
    dataImportViewModel: com.example.ui.viewmodel.DataImportViewModel? = null
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    var selectedTab by remember { mutableIntStateOf(0) }
    var showNewInvoice by remember { mutableStateOf(false) }
    var editingDraftInvoice by remember { mutableStateOf<InvoiceEntity?>(null) }
    var partyForStatement by remember { mutableStateOf<com.example.data.local.entity.PartyEntity?>(null) }
    var invoiceForAttachments by remember { mutableStateOf<InvoiceEntity?>(null) }
    var showPartiesImportWizard by remember { mutableStateOf(false) }
    var showNewOrder by remember { mutableStateOf(false) }
    var showNewParty by remember { mutableStateOf(false) }
    var showNewRecurring by remember { mutableStateOf(false) }
    var showNewInstallment by remember { mutableStateOf(false) }
    var invoiceForNote by remember { mutableStateOf<InvoiceEntity?>(null) }

    val partyMap = remember(state.commercial.parties) { state.commercial.parties.associateBy { it.id } }
    val currencyMap = remember(state.core.currencies) { state.core.currencies.associateBy { it.code } }
    val openPeriod = state.core.fiscalPeriods.firstOrNull { it.status == "open" }
    val activeDate = openPeriod?.let { p ->
        val d = LocalDate.now().toString()
        if (d in p.startDate..p.endDate) d else p.endDate
    } ?: LocalDate.now().toString()

    Scaffold(
        floatingActionButton = {
            if (selectedTab != 2 && selectedTab != 4) {
                FloatingActionButton(
                    onClick = {
                        when (selectedTab) {
                            0 -> showNewInvoice = true
                            1 -> showNewOrder = true
                            else -> showNewParty = true
                        }
                    },
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary,
                    modifier = Modifier.testTag("fab_commercial_action")
                ) {
                    Icon(Icons.Default.Add, contentDescription = strings.pick("إضافة", "Add"))
                }
            }
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .testTag("commercial_screen")
        ) {
            ScrollableTabRow(selectedTabIndex = selectedTab, edgePadding = 12.dp) {
                Tab(selected = selectedTab == 0, onClick = { selectedTab = 0 }, text = { Text("${strings.invoicesTab} (${state.commercial.invoices.size})") })
                Tab(selected = selectedTab == 1, onClick = { selectedTab = 1 }, text = { Text("${strings.ordersTab} (${state.enterprise.tradeOrders.size})") })
                Tab(selected = selectedTab == 2, onClick = { selectedTab = 2 }, text = { Text("${strings.notesTab} (${state.enterprise.creditDebitNotes.size})") })
                Tab(selected = selectedTab == 3, onClick = { selectedTab = 3 }, text = { Text("${strings.partiesTab} (${state.commercial.parties.size})") })
                Tab(selected = selectedTab == 4, onClick = { selectedTab = 4 }, text = { Text(strings.pick("الدورية والأقساط", "Recurring & Plans")) })
            }

            when (selectedTab) {
                // 0: Invoices with ZATCA QR A4 PDF, WhatsApp Share, AI Scanner & Credit/Debit Note trigger
                0 -> {
                    LazyColumn(
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 96.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        item {
                            FilledTonalButton(
                                onClick = onOpenAiScanner,
                                modifier = Modifier.fillMaxWidth().testTag("commercial_ai_scan_btn")
                            ) {
                                Icon(Icons.Default.AutoAwesome, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(8.dp))
                                Text(strings.pick("مسح فاتورة مشتريات بالذكاء الاصطناعي", "Scan Purchase Invoice with AI"))
                            }
                        }
                        if (state.commercial.invoices.isEmpty()) {
                            item {
                                MizanEmptyState(
                                    icon = Icons.AutoMirrored.Filled.ReceiptLong,
                                    title = strings.pick("لا توجد فواتير بعد", "No invoices yet"),
                                    subtitle = strings.pick("اضغط + لإصدار فاتورة مبيعات أو مشتريات.", "Tap + to post a sales or purchase invoice.")
                                )
                            }
                        } else {
                            items(state.commercial.invoices, key = { it.id }) { inv ->
                                val party = partyMap[inv.partyId]
                                val cur = currencyMap[inv.currencyCode]
                                val scale = cur?.minorUnitScale ?: 2
                                val disp = cur?.displayScale ?: 2
                                val invLines = state.commercial.invoiceLines.filter { it.invoiceId == inv.id }
                                val (statusBg, statusFg) = when (inv.status) {
                                    "paid" -> semantic.positiveContainer to semantic.positive
                                    "partially_paid" -> semantic.warningContainer to semantic.warning
                                    "draft" -> MaterialTheme.colorScheme.surfaceVariant to MaterialTheme.colorScheme.onSurfaceVariant
                                    else -> semantic.infoContainer to semantic.info
                                }
                                Card(
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                                ) {
                                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                                Text(inv.invoiceNumber, style = MizanMonoNumericStyle.copy(fontSize = 14.sp), color = MaterialTheme.colorScheme.primary)
                                                MizanStatusBadge(strings.invoiceTypeLabel(inv.invoiceType), MaterialTheme.colorScheme.secondaryContainer, MaterialTheme.colorScheme.onSecondaryContainer)
                                            }
                                            MizanStatusBadge(inv.status.uppercase(), statusBg, statusFg)
                                        }
                                        Text(
                                            text = party?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: inv.partyId,
                                            style = MaterialTheme.typography.titleSmall,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Column {
                                                Text("${inv.issueDate} → ${inv.dueDate}", style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                                Text("${strings.pick("الضريبة", "Tax")}: ${MoneyEngine.formatMinor(inv.taxMinor, scale, disp, inv.currencyCode)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            }
                                            Column(horizontalAlignment = Alignment.End) {
                                                MizanAmountText(inv.totalMinor, inv.currencyCode, scale, disp, 15.sp)
                                                val remaining = inv.totalMinor - inv.paidMinor
                                                if (remaining > 0L && inv.status != "draft") {
                                                    Text("${strings.pick("متبقي", "Due")}: ${MoneyEngine.formatMinor(remaining, scale, disp)}", style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = semantic.warning)
                                                }
                                            }
                                        }
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            OutlinedButton(
                                                onClick = {
                                                    val co = state.activeCompany ?: return@OutlinedButton
                                                    val intent = DocumentExporter.exportInvoiceA4Pdf(
                                                        context, co, party, inv, invLines, scale, disp, state.isArabic
                                                    )
                                                    context.startActivity(Intent.createChooser(intent, strings.pick("فاتورة PDF برمز QR", "Invoice A4 PDF")))
                                                },
                                                modifier = Modifier.weight(1f).testTag("btn_inv_pdf_${inv.invoiceNumber}")
                                            ) {
                                                Icon(Icons.Default.PictureAsPdf, contentDescription = null, modifier = Modifier.size(15.dp))
                                                Spacer(Modifier.width(4.dp))
                                                Text("PDF", maxLines = 1)
                                            }
                                            FilledTonalButton(
                                                onClick = {
                                                    val co = state.activeCompany ?: return@FilledTonalButton
                                                    val intent = DocumentExporter.exportInvoiceAndShareWhatsApp(
                                                        context, co, party, inv, invLines, scale, disp, state.isArabic
                                                    )
                                                    context.startActivity(intent)
                                                },
                                                modifier = Modifier.weight(1.2f).testTag("btn_inv_whatsapp_${inv.invoiceNumber}")
                                            ) {
                                                Icon(Icons.Default.Share, contentDescription = null, modifier = Modifier.size(15.dp))
                                                Spacer(Modifier.width(4.dp))
                                                Text(strings.pick("واتساب", "WhatsApp"), maxLines = 1)
                                            }
                                            if (inv.status == "draft" && invoiceEditorViewModel != null) {
                                                Button(
                                                    onClick = { editingDraftInvoice = inv },
                                                    modifier = Modifier.weight(1.2f).testTag("btn_edit_draft_${inv.invoiceNumber}")
                                                ) {
                                                    Text(strings.pick("تعديل المسودة", "Edit Draft"), maxLines = 1)
                                                }
                                            } else if (inv.status != "draft") {
                                                OutlinedButton(
                                                    onClick = { invoiceForNote = inv },
                                                    modifier = Modifier.weight(1.1f)
                                                ) {
                                                    Text(strings.pick("إشعار", "Note"), maxLines = 1)
                                                }
                                            }
                                        }
                                        if (thermalPrinterViewModel != null || documentAttachmentsViewModel != null) {
                                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                                if (thermalPrinterViewModel != null) {
                                                    OutlinedButton(
                                                        onClick = {
                                                            val co = state.activeCompany ?: return@OutlinedButton
                                                            val pLabel = party?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: inv.partyId
                                                            thermalPrinterViewModel.printInvoiceOrReceipt(
                                                                context = context,
                                                                company = co,
                                                                invoice = inv,
                                                                lines = invLines,
                                                                scale = scale,
                                                                displayScale = disp,
                                                                cashierOrPartyName = pLabel,
                                                                isArabic = state.isArabic,
                                                                isReprint = true
                                                            )
                                                        },
                                                        modifier = Modifier.weight(1f).testTag("btn_inv_thermal_${inv.invoiceNumber}")
                                                    ) {
                                                        Text(strings.pick("طباعة حرارية", "Thermal Print"), maxLines = 1)
                                                    }
                                                }
                                                if (documentAttachmentsViewModel != null) {
                                                    OutlinedButton(
                                                        onClick = { invoiceForAttachments = inv },
                                                        modifier = Modifier.weight(1f).testTag("btn_inv_attach_${inv.invoiceNumber}")
                                                    ) {
                                                        Text(strings.pick("مرفقات", "Attachments"), maxLines = 1)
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

                // 1: Quotations, Sales Orders, Purchase Orders & Goods Receipts
                1 -> {
                    LazyColumn(
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 88.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        if (state.enterprise.tradeOrders.isEmpty()) {
                            item {
                                MizanEmptyState(
                                    icon = Icons.Default.Description,
                                    title = strings.pick("لا توجد عروض أسعار أو أوامر", "No quotes or orders yet"),
                                    subtitle = strings.pick("اضغط + لإنشاء عرض سعر أو أمر بيع أو أمر شراء وتحويله لفاتورة.", "Tap + to create a quotation, sales order, or purchase order.")
                                )
                            }
                        } else {
                            items(state.enterprise.tradeOrders, key = { it.id }) { ord ->
                                val party = partyMap[ord.partyId]
                                val cur = currencyMap[ord.currencyCode]
                                val scale = cur?.minorUnitScale ?: 2
                                val disp = cur?.displayScale ?: 2
                                Card(
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                                ) {
                                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                                Text(ord.orderNumber, style = MizanMonoNumericStyle.copy(fontSize = 14.sp), color = MaterialTheme.colorScheme.primary)
                                                MizanStatusBadge(strings.tradeOrderTypeLabel(ord.orderType), MaterialTheme.colorScheme.secondaryContainer, MaterialTheme.colorScheme.onSecondaryContainer)
                                            }
                                            MizanStatusBadge(
                                                ord.status.uppercase(),
                                                if (ord.status == "converted") semantic.positiveContainer else semantic.infoContainer,
                                                if (ord.status == "converted") semantic.positive else semantic.info
                                            )
                                        }
                                        Text(party?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: ord.partyId, style = MaterialTheme.typography.titleSmall)
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(ord.orderDate, style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            MizanAmountText(ord.totalMinor, ord.currencyCode, scale, disp, 14.sp)
                                        }
                                        if (ord.status != "converted" && openPeriod != null) {
                                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                if (ord.orderType == TradeOrderType.QUOTATION.dbValue) {
                                                    OutlinedButton(
                                                        onClick = { onConvertQuotationToOrder(ord.id, activeDate) },
                                                        modifier = Modifier.weight(1f)
                                                    ) {
                                                        Icon(Icons.Default.SwapHoriz, contentDescription = null, modifier = Modifier.size(15.dp))
                                                        Spacer(Modifier.width(4.dp))
                                                        Text(strings.pick("تحويل لأمر بيع", "To Sales Order"), maxLines = 1)
                                                    }
                                                }
                                                Button(
                                                    onClick = {
                                                        onConvertOrderToInvoice(ord.id, openPeriod.id, activeDate, activeDate, PaymentMethod.CREDIT, null)
                                                    },
                                                    modifier = Modifier.weight(1f).testTag("btn_conv_inv_${ord.orderNumber}")
                                                ) {
                                                    Text(strings.pick("تحويل لفاتورة", "Convert to Invoice"), maxLines = 1)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // 2: Credit / Debit Notes
                2 -> {
                    LazyColumn(
                        contentPadding = PaddingValues(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        if (state.enterprise.creditDebitNotes.isEmpty()) {
                            item {
                                MizanEmptyState(
                                    icon = Icons.AutoMirrored.Filled.ReceiptLong,
                                    title = strings.pick("لا توجد إشعارات دائنة أو مدينة", "No credit or debit notes"),
                                    subtitle = strings.pick("أصدر إشعاراً من بطاقة أي فاتورة مرحّلة لإرساله لصندوق الاعتمادات.", "Issue a Credit or Debit Note from any posted invoice card.")
                                )
                            }
                        } else {
                            items(state.enterprise.creditDebitNotes, key = { it.id }) { note ->
                                val party = partyMap[note.partyId]
                                Card(
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                                ) {
                                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(note.noteNumber, style = MizanMonoNumericStyle.copy(fontSize = 14.sp), color = MaterialTheme.colorScheme.primary)
                                            MizanStatusBadge(
                                                note.status.uppercase(),
                                                if (note.status == "posted") semantic.positiveContainer else semantic.warningContainer,
                                                if (note.status == "posted") semantic.positive else semantic.warning
                                            )
                                        }
                                        Text(party?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: note.partyId, style = MaterialTheme.typography.titleSmall)
                                        Text(note.reason, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(note.issueDate, style = MizanMonoNumericStyle.copy(fontSize = 11.sp))
                                            MizanAmountText(note.totalMinor, note.currencyCode, fontSize = 14.sp)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // 3: Parties
                3 -> {
                    LazyColumn(
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 96.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        if (dataImportViewModel != null) {
                            item {
                                FilledTonalButton(
                                    onClick = {
                                        dataImportViewModel.setTargetKind(com.example.data.repository.ImportTargetKind.PARTIES)
                                        showPartiesImportWizard = true
                                    },
                                    modifier = Modifier.fillMaxWidth().testTag("btn_parties_import_excel_csv")
                                ) {
                                    Text(strings.pick("استيراد عملاء وموردين من Excel / CSV", "Import Parties from Excel / CSV"))
                                }
                            }
                        }
                        if (state.commercial.parties.isEmpty()) {
                            item {
                                MizanEmptyState(
                                    icon = Icons.Default.People,
                                    title = strings.pick("لا يوجد عملاء أو موردون", "No parties registered"),
                                    subtitle = strings.pick("اضغط + لتسجيل عميل أو مورد جديد.", "Tap + to register a customer or supplier.")
                                )
                            }
                        } else {
                            items(state.commercial.parties, key = { it.id }) { party ->
                                val cur = currencyMap[party.currencyCode]
                                Card(
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                                ) {
                                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            Text("${party.code} — ${if (state.isArabic) party.nameAr else party.nameEn}", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                                            MizanStatusBadge(if (party.partyType == "supplier") strings.supplier else strings.customer, MaterialTheme.colorScheme.primaryContainer, MaterialTheme.colorScheme.onPrimaryContainer)
                                        }
                                        Text("${party.phone.ifBlank { "-" }} • ${party.taxNumber.ifBlank { "-" }}", style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(strings.pick("الحد الائتماني", "Credit Limit"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            MizanAmountText(party.creditLimitMinor, party.currencyCode, cur?.minorUnitScale ?: 2, fontSize = 13.sp)
                                        }
                                        if (governanceViewModel != null) {
                                            OutlinedButton(
                                                onClick = { partyForStatement = party },
                                                modifier = Modifier.fillMaxWidth().testTag("btn_party_statement_${party.code}")
                                            ) {
                                                Text(strings.pick("كشف الحساب بالتخصيصات والحوكمة (${party.priceTierCode})", "Statement, Allocations & Tier (${party.priceTierCode})"), maxLines = 1)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // 4: Recurring Invoices & Exact Long Installment Schedules
                else -> {
                    val baseCode = state.baseCurrency?.code.orEmpty()
                    val baseScale = state.baseCurrency?.minorUnitScale ?: 2
                    val defaultTreasuryId = state.commercial.treasuryAccounts.firstOrNull()?.id ?: ""
                    LazyColumn(
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 96.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        item {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                FilledTonalButton(
                                    onClick = { showNewRecurring = true },
                                    enabled = state.commercial.parties.isNotEmpty(),
                                    modifier = Modifier.weight(1f).testTag("btn_add_recurring")
                                ) {
                                    Icon(Icons.Default.EventRepeat, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text(strings.pick("فاتورة دورية", "Recurring"), maxLines = 1)
                                }
                                Button(
                                    onClick = { showNewInstallment = true },
                                    enabled = state.commercial.parties.isNotEmpty(),
                                    modifier = Modifier.weight(1f).testTag("btn_add_installment")
                                ) {
                                    Icon(Icons.Default.Payments, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text(strings.pick("خطة أقساط", "Installments"), maxLines = 1)
                                }
                            }
                        }

                        if (state.growth.recurringTemplates.isNotEmpty()) {
                            item {
                                Text(
                                    text = strings.pick("جداول الفواتير الدورية (${state.growth.recurringTemplates.size})", "Recurring Templates (${state.growth.recurringTemplates.size})"),
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                            items(state.growth.recurringTemplates, key = { it.id }) { tpl ->
                                val party = partyMap[tpl.partyId]
                                Card(
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                                ) {
                                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            Text(tpl.titleAr, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                                            MizanStatusBadge(
                                                label = if (tpl.isActive) strings.pick("نشط", "Active") else strings.pick("متوقف", "Paused"),
                                                containerColor = if (tpl.isActive) semantic.positiveContainer else MaterialTheme.colorScheme.surfaceVariant,
                                                contentColor = if (tpl.isActive) semantic.positive else MaterialTheme.colorScheme.onSurfaceVariant
                                            )
                                        }
                                        Text(
                                            text = "${party?.nameAr ?: tpl.partyId} • ${strings.pick("الاستحقاق القادم", "Next")}: ${tpl.nextRunDate} • ${strings.pick("أُصدرت", "Runs")}: ${tpl.runsCompleted}",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            MizanAmountText(tpl.unitPriceMinor, tpl.currencyCode, baseScale, fontSize = 14.sp)
                                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                                OutlinedButton(onClick = { onToggleRecurring(tpl) }) {
                                                    Text(if (tpl.isActive) strings.pick("إيقاف", "Pause") else strings.pick("تفعيل", "Resume"))
                                                }
                                                Button(
                                                    onClick = { onRunRecurringNow(tpl) },
                                                    enabled = tpl.isActive && openPeriod != null
                                                ) {
                                                    Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(16.dp))
                                                    Spacer(Modifier.width(4.dp))
                                                    Text(strings.pick("إصدار الآن", "Run Now"))
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        if (state.growth.installmentPlans.isNotEmpty()) {
                            item {
                                Text(
                                    text = strings.pick("خطط الأقساط وجدولة التحصيل (${state.growth.installmentPlans.size})", "Installment Plans (${state.growth.installmentPlans.size})"),
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                            items(state.growth.installmentPlans, key = { it.id }) { plan ->
                                val party = partyMap[plan.partyId]
                                val planItems = state.growth.installmentItems.filter { it.planId == plan.id }
                                val paidCount = planItems.count { it.status == "paid" }
                                Card(
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                                ) {
                                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(plan.planNumber, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                                                Text(party?.nameAr ?: plan.partyId, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            }
                                            MizanStatusBadge("$paidCount / ${plan.installmentCount}", semantic.infoContainer, semantic.info)
                                        }
                                        MizanAmountText(plan.totalAmountMinor, plan.currencyCode, baseScale, fontSize = 15.sp, color = MaterialTheme.colorScheme.primary)
                                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                        planItems.forEach { inst ->
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                verticalAlignment = Alignment.CenterVertically
                                            ) {
                                                Column {
                                                    Text(
                                                        text = strings.pick("القسط #${inst.installmentNo} — ${inst.dueDate}", "Installment #${inst.installmentNo} — ${inst.dueDate}"),
                                                        style = MaterialTheme.typography.bodySmall
                                                    )
                                                    MizanAmountText(inst.amountMinor, plan.currencyCode, baseScale, fontSize = 13.sp)
                                                }
                                                if (inst.status == "paid") {
                                                    MizanStatusBadge(strings.pick("محصّل", "Paid"), semantic.positiveContainer, semantic.positive)
                                                } else {
                                                    FilledTonalButton(
                                                        onClick = {
                                                            if (openPeriod != null && defaultTreasuryId.isNotBlank()) {
                                                                onCollectInstallment(inst, defaultTreasuryId, openPeriod.id)
                                                            }
                                                        },
                                                        enabled = openPeriod != null && defaultTreasuryId.isNotBlank()
                                                    ) {
                                                        Text(strings.pick("تحصيل القسط", "Collect"))
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        if (state.growth.recurringTemplates.isEmpty() && state.growth.installmentPlans.isEmpty()) {
                            item {
                                MizanEmptyState(
                                    icon = Icons.Default.EventRepeat,
                                    title = strings.pick("لا توجد فواتير دورية أو خطط أقساط بعد", "No recurring invoices or installment plans"),
                                    subtitle = strings.pick("أنشئ اشتراكاً دورياً شهرياً أو قسّط مبلغ عميل بأرقام صحيحة متوازنة.", "Create a monthly subscription or exact integer installment schedule.")
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    invoiceForAttachments?.let { inv ->
        if (documentAttachmentsViewModel != null) {
            DocumentAttachmentsSheet(
                state = state,
                strings = strings,
                entityType = "invoice",
                entityId = inv.id,
                documentTitle = inv.invoiceNumber,
                attachmentsViewModel = documentAttachmentsViewModel,
                onDismiss = { invoiceForAttachments = null }
            )
        }
    }

    if (showPartiesImportWizard && dataImportViewModel != null) {
        DataImportWizardSheet(
            state = state,
            strings = strings,
            importViewModel = dataImportViewModel,
            onDismiss = { showPartiesImportWizard = false }
        )
    }

    if (showNewRecurring) {
        val baseCode = state.baseCurrency?.code.orEmpty()
        val baseScale = state.baseCurrency?.minorUnitScale ?: 2
        val parties = state.commercial.parties
        var titleAr by remember { mutableStateOf("") }
        var partyId by remember { mutableStateOf(parties.firstOrNull()?.id ?: "") }
        var frequency by remember { mutableStateOf("monthly") }
        var priceText by remember { mutableStateOf("50000") }
        AlertDialog(
            onDismissRequest = { showNewRecurring = false },
            title = { Text(strings.pick("جدولة فاتورة دورية جديدة", "New Recurring Invoice")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(titleAr, { titleAr = it }, label = { Text(strings.pick("العنوان (مثل: اشتراك صيانة شهري)", "Title")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    if (parties.isNotEmpty()) {
                        MizanDropdownField(
                            label = strings.pick("العميل", "Customer"),
                            selectedText = parties.firstOrNull { it.id == partyId }?.nameAr ?: "-",
                            options = parties,
                            optionLabel = { "${it.code} — ${it.nameAr}" },
                            onSelect = { partyId = it.id }
                        )
                    }
                    MizanDropdownField(
                        label = strings.pick("التكرار", "Frequency"),
                        selectedText = when (frequency) {
                            "weekly" -> strings.pick("أسبوعي", "Weekly")
                            "quarterly" -> strings.pick("ربع سنوي", "Quarterly")
                            "yearly" -> strings.pick("سنوي", "Yearly")
                            else -> strings.pick("شهري", "Monthly")
                        },
                        options = listOf("weekly", "monthly", "quarterly", "yearly"),
                        optionLabel = {
                            when (it) {
                                "weekly" -> strings.pick("أسبوعي", "Weekly")
                                "quarterly" -> strings.pick("ربع سنوي", "Quarterly")
                                "yearly" -> strings.pick("سنوي", "Yearly")
                                else -> strings.pick("شهري", "Monthly")
                            }
                        },
                        onSelect = { frequency = it }
                    )
                    OutlinedTextField(priceText, { priceText = it }, label = { Text(strings.pick("المبلغ ($baseCode)", "Amount ($baseCode)")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val minor = runCatching { MoneyEngine.parseMajorToMinor(priceText, baseScale) }.getOrDefault(0L)
                        onCreateRecurringTemplate(titleAr, partyId, "sales", frequency, baseCode, titleAr, 100L, minor, 0, activeDate) {
                            showNewRecurring = false
                        }
                    },
                    enabled = titleAr.isNotBlank() && partyId.isNotBlank()
                ) { Text(strings.save) }
            },
            dismissButton = { TextButton(onClick = { showNewRecurring = false }) { Text(strings.cancel) } }
        )
    }

    if (showNewInstallment) {
        val baseCode = state.baseCurrency?.code.orEmpty()
        val baseScale = state.baseCurrency?.minorUnitScale ?: 2
        val parties = state.commercial.parties
        var titleAr by remember { mutableStateOf("") }
        var partyId by remember { mutableStateOf(parties.firstOrNull()?.id ?: "") }
        var totalText by remember { mutableStateOf("100000") }
        var countText by remember { mutableStateOf("4") }
        AlertDialog(
            onDismissRequest = { showNewInstallment = false },
            title = { Text(strings.pick("إنشاء خطة أقساط جديدة", "New Installment Plan")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(titleAr, { titleAr = it }, label = { Text(strings.pick("عنوان الخطة", "Plan Title")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    if (parties.isNotEmpty()) {
                        MizanDropdownField(
                            label = strings.pick("العميل", "Customer"),
                            selectedText = parties.firstOrNull { it.id == partyId }?.nameAr ?: "-",
                            options = parties,
                            optionLabel = { "${it.code} — ${it.nameAr}" },
                            onSelect = { partyId = it.id }
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(totalText, { totalText = it }, label = { Text(strings.pick("الإجمالي ($baseCode)", "Total")) }, singleLine = true, modifier = Modifier.weight(1.3f))
                        OutlinedTextField(countText, { countText = it }, label = { Text(strings.pick("عدد الأقساط", "Count")) }, singleLine = true, modifier = Modifier.weight(1f))
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val totalMinor = runCatching { MoneyEngine.parseMajorToMinor(totalText, baseScale) }.getOrDefault(0L)
                        val count = countText.toIntOrNull()?.coerceIn(2, 60) ?: 4
                        onCreateInstallmentPlan(partyId, titleAr, baseCode, totalMinor, count, activeDate) {
                            showNewInstallment = false
                        }
                    },
                    enabled = titleAr.isNotBlank() && partyId.isNotBlank()
                ) { Text(strings.save) }
            },
            dismissButton = { TextButton(onClick = { showNewInstallment = false }) { Text(strings.cancel) } }
        )
    }

    if (showNewInvoice || editingDraftInvoice != null) {
        if (invoiceEditorViewModel != null) {
            CommercialInvoiceEditorSheet(
                state = state,
                strings = strings,
                editorViewModel = invoiceEditorViewModel,
                editingDraft = editingDraftInvoice,
                onDismiss = {
                    showNewInvoice = false
                    editingDraftInvoice = null
                },
                onPostedOrSaved = {
                    showNewInvoice = false
                    editingDraftInvoice = null
                }
            )
        } else {
            NewInvoiceDialog(state, strings, { showNewInvoice = false }) { cmd -> onPostInvoice(cmd) { showNewInvoice = false } }
        }
    }
    partyForStatement?.let { party ->
        governanceViewModel?.let { gvm ->
            PartyStatementSheet(
                state = state,
                strings = strings,
                party = party,
                governanceViewModel = gvm,
                onDismiss = { partyForStatement = null }
            )
        }
    }
    if (showNewOrder) {
        NewTradeOrderDialog(state, strings, activeDate, { showNewOrder = false }) { cmd -> onCreateTradeOrder(cmd) { showNewOrder = false } }
    }
    if (showNewParty) {
        NewPartyDialog(state, strings, { showNewParty = false }) { type, code, ar, en, tax, phone, ccy, limit, accId ->
            onCreateParty(type, code, ar, en, tax, phone, ccy, limit, accId) { showNewParty = false }
        }
    }
    invoiceForNote?.let { inv ->
        val isSales = inv.invoiceType == InvoiceType.SALES.dbValue
        val noteType = if (isSales) CreditDebitNoteType.CREDIT_NOTE else CreditDebitNoteType.DEBIT_NOTE
        val invCurrency = state.core.currencies.firstOrNull { it.code == inv.currencyCode }
        val invScale = invCurrency?.minorUnitScale ?: 2
        val invDisplay = invCurrency?.displayScale ?: invScale
        var amountText by remember(inv.id) { mutableStateOf(MoneyEngine.formatMinor(inv.subtotalMinor / 2, invScale, invDisplay).replace(",", "")) }
        var reason by remember(inv.id) { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { invoiceForNote = null },
            title = { Text("${if (isSales) strings.pick("إشعار دائن", "Credit Note") else strings.pick("إشعار مدين", "Debit Note")} — ${inv.invoiceNumber}") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(amountText, { amountText = it }, label = { Text("${strings.pick("مبلغ التسوية (قبل الضريبة)", "Subtotal")} (${inv.currencyCode})") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(reason, { reason = it }, label = { Text(strings.pick("سبب الإشعار", "Reason")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val p = openPeriod ?: return@Button
                        val sub = runCatching { MoneyEngine.parseMajorToMinor(amountText, invScale) }.getOrDefault(0L)
                        onSubmitCreditDebitNote(noteType, inv.id, p.id, activeDate, sub, 500, reason) {
                            invoiceForNote = null
                        }
                    },
                    enabled = openPeriod != null && reason.isNotBlank()
                ) { Text(strings.confirm) }
            },
            dismissButton = { TextButton(onClick = { invoiceForNote = null }) { Text(strings.cancel) } }
        )
    }
}

@Composable
private fun NewTradeOrderDialog(
    state: MizanUiState,
    strings: MizanStrings,
    activeDate: String,
    onDismiss: () -> Unit,
    onSubmit: (CreateTradeOrderCommand) -> Unit
) {
    val parties = state.commercial.parties
    val items = state.commercial.inventoryItems
    val warehouses = state.commercial.warehouses.filter { it.isActive }
    val uoms = state.enterprise.unitsOfMeasure
    val baseCode = state.baseCurrency?.code.orEmpty()
    val baseScale = state.baseCurrency?.minorUnitScale ?: 2
    val baseDisplay = state.baseCurrency?.displayScale ?: baseScale

    var orderType by remember { mutableStateOf(TradeOrderType.QUOTATION) }
    var partyId by remember { mutableStateOf(parties.firstOrNull()?.id ?: "") }
    var itemId by remember { mutableStateOf(items.firstOrNull()?.id ?: "") }
    var whId by remember { mutableStateOf(warehouses.firstOrNull()?.id ?: "") }
    var uomCode by remember { mutableStateOf(uoms.firstOrNull()?.code ?: "EA") }
    var qtyText by remember { mutableStateOf("2") }
    var priceText by remember { mutableStateOf(MoneyEngine.formatMinor(items.firstOrNull()?.salePriceMinor ?: 100_000L, baseScale, baseDisplay).replace(",", "")) }
    var notes by remember { mutableStateOf("") }

    Dialog(onDismissRequest = onDismiss) {
        Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface) {
            Column(modifier = Modifier.verticalScroll(rememberScrollState()).padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(strings.newOrder, style = MaterialTheme.typography.titleLarge)
                MizanDropdownField(
                    label = strings.pick("نوع المستند", "Document Type"),
                    selectedText = strings.tradeOrderTypeLabel(orderType.dbValue),
                    options = TradeOrderType.entries,
                    optionLabel = { strings.tradeOrderTypeLabel(it.dbValue) },
                    onSelect = { orderType = it }
                )
                MizanDropdownField(
                    label = strings.pick("الطرف التجاري", "Party"),
                    selectedText = parties.firstOrNull { it.id == partyId }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-",
                    options = parties,
                    optionLabel = { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" },
                    onSelect = { partyId = it.id }
                )
                if (items.isNotEmpty()) {
                    MizanDropdownField(
                        label = strings.pick("الصنف", "Item"),
                        selectedText = items.firstOrNull { it.id == itemId }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-",
                        options = items,
                        optionLabel = { "${it.sku} — ${if (state.isArabic) it.nameAr else it.nameEn}" },
                        onSelect = {
                            itemId = it.id
                            val cur = state.core.currencies.firstOrNull { c -> c.code == it.currencyCode }
                            val sc = cur?.minorUnitScale ?: baseScale
                            val dp = cur?.displayScale ?: baseDisplay
                            priceText = MoneyEngine.formatMinor(it.salePriceMinor, sc, dp).replace(",", "")
                        }
                    )
                }
                if (uoms.isNotEmpty()) {
                    MizanDropdownField(
                        label = strings.pick("وحدة القياس", "UoM"),
                        selectedText = uomCode,
                        options = uoms,
                        optionLabel = { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn} (${it.numerator}/${it.denominator})" },
                        onSelect = { uomCode = it.code }
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(qtyText, { qtyText = it }, label = { Text(strings.pick("الكمية", "Qty")) }, singleLine = true, modifier = Modifier.weight(1f))
                    OutlinedTextField(priceText, { priceText = it }, label = { Text(strings.pick("سعر الوحدة", "Price")) }, singleLine = true, modifier = Modifier.weight(1.2f))
                }
                OutlinedTextField(notes, { notes = it }, label = { Text(strings.pick("ملاحظات", "Notes")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        onClick = {
                            val chosen = items.firstOrNull { it.id == itemId }
                            val qty = runCatching { MoneyEngine.parseQtyToScaled(qtyText) }.getOrDefault(0L)
                            val price = runCatching { MoneyEngine.parseMajorToMinor(priceText, baseScale) }.getOrDefault(0L)
                            onSubmit(
                                CreateTradeOrderCommand(
                                    companyId = state.activeCompanyId,
                                    orderType = orderType,
                                    partyId = partyId,
                                    orderDate = activeDate,
                                    validUntilDate = activeDate,
                                    currencyCode = baseCode,
                                    exchangeRate = "1.000000",
                                    notes = notes,
                                    actorUserId = state.activeActorId,
                                    lines = listOf(
                                        TradeOrderLineCommand(
                                            itemId = chosen?.id,
                                            warehouseId = whId.ifBlank { null },
                                            description = chosen?.nameAr ?: strings.tradeOrderTypeLabel(orderType.dbValue),
                                            uomCode = uomCode,
                                            qtyScaled = qty,
                                            unitPriceMinor = price,
                                            discountMinor = 0L,
                                            taxRateBps = 500
                                        )
                                    )
                                )
                            )
                        },
                        enabled = partyId.isNotBlank()
                    ) { Text(strings.save) }
                }
            }
        }
    }
}

@Composable
private fun NewInvoiceDialog(
    state: MizanUiState,
    strings: MizanStrings,
    onDismiss: () -> Unit,
    onSubmit: (PostInvoiceCommand) -> Unit
) {
    val openPeriods = state.core.fiscalPeriods.filter { it.status == "open" }
    val parties = state.commercial.parties
    val items = state.commercial.inventoryItems
    val warehouses = state.commercial.warehouses.filter { it.isActive }
    val taxRates = state.commercial.taxRates
    val cashBanks = state.commercial.treasuryAccounts
    val baseCode = state.baseCurrency?.code.orEmpty()
    val baseScale = state.baseCurrency?.minorUnitScale ?: 2
    val baseDisplay = state.baseCurrency?.displayScale ?: baseScale

    var invoiceType by remember { mutableStateOf(InvoiceType.SALES) }
    var partyId by remember { mutableStateOf(parties.firstOrNull()?.id ?: "") }
    var paymentMethod by remember { mutableStateOf(PaymentMethod.CREDIT) }
    var settlementAccId by remember { mutableStateOf(cashBanks.firstOrNull()?.ledgerAccountId ?: "") }
    var selectedItemId by remember { mutableStateOf(items.firstOrNull()?.id ?: "") }
    var warehouseId by remember { mutableStateOf(warehouses.firstOrNull()?.id ?: "") }
    var taxBps by remember { mutableIntStateOf(taxRates.firstOrNull { it.rateBps == 500 }?.rateBps ?: taxRates.firstOrNull()?.rateBps ?: 0) }
    var qtyText by remember { mutableStateOf("2") }
    var unitPriceText by remember { mutableStateOf(MoneyEngine.formatMinor(items.firstOrNull()?.salePriceMinor ?: 100_000L, baseScale, baseDisplay).replace(",", "")) }
    var notes by remember { mutableStateOf("") }

    val period = openPeriods.firstOrNull()
    val today = period?.let { p ->
        val d = LocalDate.now().toString()
        if (d in p.startDate..p.endDate) d else p.endDate
    } ?: LocalDate.now().toString()

    val qtyScaled = runCatching { MoneyEngine.parseQtyToScaled(qtyText) }.getOrDefault(0L)
    val unitPriceMinor = runCatching { MoneyEngine.parseMajorToMinor(unitPriceText, baseScale) }.getOrDefault(0L)
    val grossMinor = if (qtyScaled > 0L && unitPriceMinor > 0L) MoneyEngine.computeLineGrossMinor(qtyScaled, unitPriceMinor) else 0L
    val taxMinor = MoneyEngine.computeTaxMinor(grossMinor, taxBps)
    val totalMinor = grossMinor + taxMinor

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(modifier = Modifier.fillMaxWidth(0.94f).padding(vertical = 24.dp), shape = RoundedCornerShape(22.dp), color = MaterialTheme.colorScheme.surface) {
            Column(modifier = Modifier.verticalScroll(rememberScrollState()).padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(strings.newInvoice, style = MaterialTheme.typography.titleLarge)
                MizanDropdownField(strings.pick("نوع الفاتورة", "Invoice Type"), strings.invoiceTypeLabel(invoiceType.dbValue), InvoiceType.entries, { strings.invoiceTypeLabel(it.dbValue) }, { invoiceType = it })
                MizanDropdownField(strings.pick("العميل / المورد", "Customer / Supplier"), parties.firstOrNull { it.id == partyId }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-", parties, { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" }, { partyId = it.id })
                MizanDropdownField(strings.pick("طريقة الدفع", "Payment Method"), paymentMethod.name, PaymentMethod.entries, { it.name }, { paymentMethod = it })
                if (paymentMethod != PaymentMethod.CREDIT && cashBanks.isNotEmpty()) {
                    MizanDropdownField(strings.pick("حساب التسوية", "Settlement Account"), cashBanks.firstOrNull { it.ledgerAccountId == settlementAccId }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-", cashBanks, { if (state.isArabic) it.nameAr else it.nameEn }, { settlementAccId = it.ledgerAccountId })
                }
                if (items.isNotEmpty()) {
                    MizanDropdownField(strings.pick("الصنف", "Inventory Item"), items.firstOrNull { it.id == selectedItemId }?.let { "${it.sku} — ${if (state.isArabic) it.nameAr else it.nameEn}" } ?: "-", items, { "${it.sku} — ${if (state.isArabic) it.nameAr else it.nameEn}" }, {
                        selectedItemId = it.id
                        val suggested = if (invoiceType == InvoiceType.PURCHASE) it.weightedAvgCostMinor else it.salePriceMinor
                        val cur = state.core.currencies.firstOrNull { c -> c.code == it.currencyCode }
                        val sc = cur?.minorUnitScale ?: baseScale
                        val dp = cur?.displayScale ?: baseDisplay
                        unitPriceText = MoneyEngine.formatMinor(suggested, sc, dp).replace(",", "")
                    })
                }
                if (warehouses.isNotEmpty()) {
                    MizanDropdownField(strings.pick("المستودع", "Warehouse"), warehouses.firstOrNull { it.id == warehouseId }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-", warehouses, { if (state.isArabic) it.nameAr else it.nameEn }, { warehouseId = it.id })
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(qtyText, { qtyText = it }, label = { Text(strings.pick("الكمية", "Qty")) }, singleLine = true, modifier = Modifier.weight(1f))
                    OutlinedTextField(unitPriceText, { unitPriceText = it }, label = { Text(strings.pick("سعر الوحدة", "Unit Price")) }, singleLine = true, modifier = Modifier.weight(1.3f))
                }
                if (taxRates.isNotEmpty()) {
                    MizanDropdownField(strings.pick("الضريبة", "Tax Rate"), taxRates.firstOrNull { it.rateBps == taxBps }?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: MoneyEngine.formatBps(taxBps), taxRates, { if (state.isArabic) it.nameAr else it.nameEn }, { taxBps = it.rateBps })
                }
                OutlinedTextField(notes, { notes = it }, label = { Text(strings.pick("ملاحظات", "Notes")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f)) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(strings.pick("الضريبة", "Tax"), style = MaterialTheme.typography.bodySmall)
                            MizanAmountText(taxMinor, baseCode, baseScale, baseDisplay, fontSize = 13.sp)
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(strings.pick("الإجمالي", "Grand Total"), style = MaterialTheme.typography.titleSmall)
                            MizanAmountText(totalMinor, baseCode, baseScale, baseDisplay, fontSize = 15.sp)
                        }
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        onClick = {
                            val chosenItem = items.firstOrNull { it.id == selectedItemId }
                            onSubmit(
                                PostInvoiceCommand(
                                    companyId = state.activeCompanyId,
                                    invoiceType = invoiceType,
                                    partyId = partyId,
                                    fiscalPeriodId = period?.id ?: "",
                                    issueDate = today,
                                    dueDate = today,
                                    currencyCode = baseCode,
                                    exchangeRate = "1.000000",
                                    paymentMethod = paymentMethod,
                                    settlementAccountId = settlementAccId.ifBlank { null },
                                    notes = notes,
                                    idempotencyKey = "inv-${UUID.randomUUID().toString().take(10)}",
                                    actorUserId = state.activeActorId,
                                    lines = listOf(InvoiceLineCommand(chosenItem?.id, warehouseId.ifBlank { null }, chosenItem?.nameAr ?: strings.invoiceTypeLabel(invoiceType.dbValue), qtyScaled, unitPriceMinor, 0L, taxBps))
                                )
                            )
                        },
                        enabled = partyId.isNotBlank() && period != null && qtyScaled > 0L && unitPriceMinor > 0L
                    ) { Text(strings.postEntry) }
                }
            }
        }
    }
}

@Composable
private fun NewPartyDialog(
    state: MizanUiState,
    strings: MizanStrings,
    onDismiss: () -> Unit,
    onSubmit: (PartyType, String, String, String, String, String, String, Long, String) -> Unit
) {
    val context = LocalContext.current
    val baseCode = state.baseCurrency?.code.orEmpty()
    val baseScale = state.baseCurrency?.minorUnitScale ?: 2
    var partyType by remember { mutableStateOf(PartyType.CUSTOMER) }
    var code by remember { mutableStateOf("CUS-00${state.commercial.parties.size + 1}") }
    var nameAr by remember { mutableStateOf("") }
    var nameEn by remember { mutableStateOf("") }
    var taxNo by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var creditLimitText by remember { mutableStateOf("500000") }
    var contactNotice by remember { mutableStateOf<String?>(null) }
    var showCreditCalc by remember { mutableStateOf(false) }

    // Zero-permission System Contact Picker (Google Play Permissions Minimization compliant — NO READ_CONTACTS)
    val contactPickerLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val contactUri = result.data?.data
            if (contactUri != null) {
                val imported = ContactPickerParser.extractFromPickedPhoneUri(context, contactUri)
                if (imported != null) {
                    if (imported.displayName.isNotBlank()) {
                        nameAr = imported.displayName
                        if (nameEn.isBlank()) nameEn = imported.displayName
                    }
                    if (imported.phoneNumber.isNotBlank()) {
                        phone = imported.phoneNumber
                    }
                    contactNotice = strings.pick(
                        "تم استيراد جهة الاتصال — راجع البيانات قبل الحفظ.",
                        "Contact imported — review details before saving."
                    )
                } else {
                    contactNotice = strings.pick(
                        "لم يتم العثور على اسم أو رقم في جهة الاتصال المختارة.",
                        "No name or phone number found in the selected contact."
                    )
                }
            }
        }
    }

    val matchingAccounts = state.core.accounts.filter { it.isPostable && it.currencyCode == baseCode && (it.accountType == "asset" || it.accountType == "liability") }
    var accountId by remember { mutableStateOf(matchingAccounts.firstOrNull()?.id ?: state.core.accounts.firstOrNull { it.isPostable }?.id ?: "") }

    Dialog(onDismissRequest = onDismiss) {
        Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface) {
            Column(modifier = Modifier.verticalScroll(rememberScrollState()).padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(strings.newParty, style = MaterialTheme.typography.titleLarge)
                FilledTonalButton(
                    onClick = {
                        contactNotice = null
                        val pickIntent = Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Phone.CONTENT_URI)
                        runCatching {
                            contactPickerLauncher.launch(pickIntent)
                        }.onFailure {
                            contactNotice = strings.pick(
                                "تطبيق جهات الاتصال غير متاح على هذا الجهاز — يمكنك الإدخال اليدوي.",
                                "Contacts app unavailable on this device — please enter details manually."
                            )
                        }
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("btn_import_contact_party")
                ) {
                    Icon(Icons.Default.Contacts, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(strings.pick("استيراد من جهات الاتصال (بدون صلاحية عامة)", "Import from Contacts (No Permission)"))
                }
                contactNotice?.let { note ->
                    Text(
                        text = note,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary
                    )
                }
                MizanDropdownField(strings.pick("التصنيف", "Type"), partyType.name, PartyType.entries, { it.name }, { partyType = it })
                OutlinedTextField(code, { code = it }, label = { Text(strings.pick("الرمز", "Code")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(nameAr, { nameAr = it }, label = { Text(strings.pick("الاسم بالعربية", "Arabic Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(nameEn, { nameEn = it }, label = { Text(strings.pick("الاسم بالإنجليزية", "English Name")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(phone, { phone = it }, label = { Text(strings.pick("الهاتف", "Phone")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(taxNo, { taxNo = it }, label = { Text(strings.pick("الرقم الضريبي", "Tax Number")) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(
                    value = creditLimitText,
                    onValueChange = { creditLimitText = it },
                    label = { Text(strings.pick("الحد الائتماني", "Credit Limit")) },
                    trailingIcon = {
                        IconButton(
                            onClick = { showCreditCalc = true },
                            modifier = Modifier.testTag("party_credit_limit_calc")
                        ) {
                            Icon(
                                imageVector = Icons.Default.Calculate,
                                contentDescription = strings.pick("حساب الحد الائتماني", "Calculate Credit Limit")
                            )
                        }
                    },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                MizanDropdownField(strings.pick("الحساب المحاسبي المرتبط", "Control Account"), matchingAccounts.firstOrNull { it.id == accountId }?.let { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" } ?: "-", matchingAccounts, { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" }, { accountId = it.id })
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                    Spacer(Modifier.width(8.dp))
                    Button(
                        onClick = {
                            val limit = runCatching { MoneyEngine.parseMajorToMinor(creditLimitText, baseScale) }.getOrDefault(0L)
                            onSubmit(partyType, code, nameAr, nameEn, taxNo, phone, baseCode, limit, accountId)
                        },
                        enabled = code.isNotBlank() && nameAr.isNotBlank() && accountId.isNotBlank()
                    ) { Text(strings.save) }
                }
            }
        }
    }

    if (showCreditCalc) {
        FinancialCalculatorDialog(
            strings = strings,
            initialValue = creditLimitText,
            targetFieldLabel = strings.pick("حساب الحد الائتماني", "Calculate Credit Limit"),
            targetScale = baseScale,
            onDismiss = { showCreditCalc = false },
            onApplyResult = { computed ->
                creditLimitText = computed
                showCreditCalc = false
            }
        )
    }
}
