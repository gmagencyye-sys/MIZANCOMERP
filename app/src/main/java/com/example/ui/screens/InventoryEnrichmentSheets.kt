package com.example.ui.screens

import android.content.Intent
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
import androidx.compose.material.icons.automirrored.filled.FactCheck
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.PictureAsPdf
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.data.local.entity.InventoryItemEntity
import com.example.domain.export.DocumentExporter
import com.example.domain.money.MoneyEngine
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.InventoryAndGovernanceViewModel
import com.example.ui.viewmodel.MizanUiState
import java.time.LocalDate

@Composable
fun ItemBarcodesAndTiersSheet(
    state: MizanUiState,
    strings: MizanStrings,
    item: InventoryItemEntity,
    govViewModel: InventoryAndGovernanceViewModel,
    onDismiss: () -> Unit
) {
    val semantic = LocalMizanSemanticColors.current
    val barcodes by govViewModel.itemBarcodes.collectAsStateWithLifecycle()
    val priceTiers by govViewModel.itemPriceTiers.collectAsStateWithLifecycle()
    val uiState by govViewModel.uiState.collectAsStateWithLifecycle()

    val itemBarcodes = remember(barcodes, item.id) { barcodes.filter { it.itemId == item.id } }
    val itemTiers = remember(priceTiers, item.id) { priceTiers.filter { it.itemId == item.id } }

    val curMeta = state.core.currencies.firstOrNull { it.code == item.currencyCode } ?: state.baseCurrency
    val scale = curMeta?.minorUnitScale ?: 2
    val disp = curMeta?.displayScale ?: scale

    var newBarcode by remember { mutableStateOf("") }
    var packFactorText by remember { mutableStateOf("1") }
    var packLabelAr by remember { mutableStateOf("كرتون") }

    var tierCode by remember { mutableStateOf("wholesale") }
    var tierNameAr by remember { mutableStateOf("سعر الجملة") }
    var tierPriceText by remember {
        mutableStateOf(MoneyEngine.formatMinor(item.salePriceMinor, scale, scale).replace(",", ""))
    }
    var minQtyText by remember { mutableStateOf("5") }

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
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = if (state.isArabic) item.nameAr else item.nameEn,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                        Text("${item.sku} • ${item.barcode}", style = MizanMonoNumericStyle.copy(fontSize = 11.sp))
                    }
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                }

                // Multi-Barcode Section
                Text(strings.pick("الباركودات المتعددة ومعامل التعبئة", "Alternate Barcodes & Pack Factors"), fontWeight = FontWeight.Bold)
                itemBarcodes.forEach { bc ->
                    Card(
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column {
                                Text(bc.barcode, style = MizanMonoNumericStyle.copy(fontSize = 13.sp), color = MaterialTheme.colorScheme.primary)
                                Text(
                                    "${bc.labelAr} • x${MoneyEngine.formatQtyScaled(bc.packFactorScaled)}",
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                            IconButton(onClick = {
                                govViewModel.deleteBarcode(state.activeCompanyId, bc.id, state.activeActorId)
                            }) {
                                Icon(Icons.Default.DeleteOutline, contentDescription = strings.pick("حذف", "Delete"))
                            }
                        }
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = newBarcode,
                        onValueChange = { newBarcode = it },
                        label = { Text(strings.pick("باركود إضافي", "Barcode")) },
                        singleLine = true,
                        modifier = Modifier.weight(1.4f)
                    )
                    OutlinedTextField(
                        value = packFactorText,
                        onValueChange = { packFactorText = it },
                        label = { Text(strings.pick("المعامل", "Factor")) },
                        singleLine = true,
                        modifier = Modifier.weight(0.8f)
                    )
                    OutlinedTextField(
                        value = packLabelAr,
                        onValueChange = { packLabelAr = it },
                        label = { Text(strings.pick("الوحدة", "UOM")) },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }
                FilledTonalButton(
                    onClick = {
                        val factor = runCatching { MoneyEngine.parseMajorToMinor(packFactorText, 2) }.getOrDefault(100L)
                        govViewModel.addBarcode(
                            companyId = state.activeCompanyId,
                            itemId = item.id,
                            barcode = newBarcode,
                            packFactorScaled = factor,
                            uomLabelAr = packLabelAr,
                            actorUserId = state.activeActorId
                        ) { newBarcode = "" }
                    },
                    enabled = newBarcode.isNotBlank() && !uiState.isBusy,
                    modifier = Modifier.fillMaxWidth().testTag("item_add_barcode_btn")
                ) {
                    Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(strings.pick("إضافة باركود للصنف", "Add Alternate Barcode"))
                }

                HorizontalDivider()

                // Multi-Tier Pricing Section
                Text(strings.pick("شرائح التسعير (جملة / قطاعي / VIP)", "Multi-Tier Pricing"), fontWeight = FontWeight.Bold)
                itemTiers.forEach { t ->
                    Card(
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column {
                                Text("${t.tierNameAr} (${t.tierCode})", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                                Text(
                                    "${strings.pick("الحد الأدنى:", "Min Qty:")} ${MoneyEngine.formatQtyScaled(t.minQtyScaled)}",
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                MizanAmountText(t.unitPriceMinor, t.currencyCode, scale, disp, 14.sp, color = MaterialTheme.colorScheme.primary)
                                IconButton(onClick = {
                                    govViewModel.deletePriceTier(state.activeCompanyId, t.id, state.activeActorId)
                                }) {
                                    Icon(Icons.Default.DeleteOutline, contentDescription = strings.pick("حذف", "Delete"))
                                }
                            }
                        }
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    MizanDropdownField(
                        label = strings.pick("الشريحة", "Tier"),
                        selectedLabel = tierCode,
                        options = listOf(
                            "retail" to strings.pick("قطاعي (retail)", "Retail"),
                            "wholesale" to strings.pick("جملة (wholesale)", "Wholesale"),
                            "vip" to strings.pick("مميز (vip)", "VIP"),
                            "min_sale" to strings.pick("حد أدنى (min_sale)", "Min Sale")
                        ),
                        onSelect = {
                            tierCode = it
                            tierNameAr = when (it) {
                                "wholesale" -> "سعر الجملة"
                                "vip" -> "سعر VIP"
                                "min_sale" -> "الحد الأدنى للبيع"
                                else -> "سعر القطاعي"
                            }
                        },
                        modifier = Modifier.weight(1.1f)
                    )
                    OutlinedTextField(
                        value = tierPriceText,
                        onValueChange = { tierPriceText = it },
                        label = { Text(strings.pick("السعر", "Price")) },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = minQtyText,
                        onValueChange = { minQtyText = it },
                        label = { Text(strings.pick("أدنى كمية", "Min Qty")) },
                        singleLine = true,
                        modifier = Modifier.weight(0.9f)
                    )
                }
                Button(
                    onClick = {
                        val priceMinor = runCatching { MoneyEngine.parseMajorToMinor(tierPriceText, scale) }.getOrDefault(0L)
                        val minQty = runCatching { MoneyEngine.parseMajorToMinor(minQtyText, 2) }.getOrDefault(100L)
                        govViewModel.savePriceTier(
                            companyId = state.activeCompanyId,
                            itemId = item.id,
                            tierCode = tierCode,
                            tierNameAr = tierNameAr,
                            currencyCode = item.currencyCode,
                            unitPriceMinor = priceMinor,
                            minQtyScaled = minQty,
                            actorUserId = state.activeActorId
                        )
                    },
                    enabled = !uiState.isBusy,
                    modifier = Modifier.fillMaxWidth().height(48.dp).testTag("item_save_tier_btn")
                ) {
                    Text(strings.pick("حفظ شريحة السعر", "Save Price Tier"))
                }

                uiState.statusMessage?.let { MizanStatusBadge(it, semantic.positiveContainer, semantic.positive) }
                uiState.errorMessage?.let { MizanStatusBadge(it, semantic.negativeContainer, semantic.negative) }
            }
        }
    }
}

@Composable
fun StockCountWorkflowSheet(
    state: MizanUiState,
    strings: MizanStrings,
    govViewModel: InventoryAndGovernanceViewModel,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    val sessions by govViewModel.stockCountSessions.collectAsStateWithLifecycle()
    val allLines by govViewModel.stockCountLines.collectAsStateWithLifecycle()
    val uiState by govViewModel.uiState.collectAsStateWithLifecycle()

    val baseCur = state.baseCurrency
    val baseCode = baseCur?.code.orEmpty()
    val baseScale = baseCur?.minorUnitScale ?: 2
    val baseDisp = baseCur?.displayScale ?: baseScale
    val openPeriod = state.core.fiscalPeriods.firstOrNull { it.status == "open" }
    val activeDate = openPeriod?.let { p ->
        val d = LocalDate.now().toString()
        if (d in p.startDate..p.endDate) d else p.endDate
    } ?: LocalDate.now().toString()

    val activeWarehouses = remember(state.commercial.warehouses) { state.commercial.warehouses.filter { it.isActive } }
    var selectedWarehouseId by remember { mutableStateOf(activeWarehouses.firstOrNull()?.id ?: "") }
    var activeSessionId by remember { mutableStateOf<String?>(sessions.firstOrNull()?.id) }
    var sessionNotes by remember { mutableStateOf("") }

    val activeSession = sessions.firstOrNull { it.id == activeSessionId } ?: sessions.firstOrNull()
    val sessionLines = remember(allLines, activeSession?.id) {
        if (activeSession == null) emptyList() else allLines.filter { it.sessionId == activeSession.id }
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
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.AutoMirrored.Filled.FactCheck, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Text(strings.pick("الجرد الفعلي وفروقات المخزون", "Physical Stock Count & Variance"), fontWeight = FontWeight.Bold)
                    }
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                }

                // Start New Session Panel
                Card(
                    shape = RoundedCornerShape(14.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f))
                ) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        MizanDropdownField(
                            label = strings.pick("المستودع المراد جرده", "Warehouse to Count"),
                            selectedLabel = activeWarehouses.firstOrNull { it.id == selectedWarehouseId }?.let {
                                if (state.isArabic) it.nameAr else it.nameEn
                            } ?: "",
                            options = activeWarehouses.map { it.id to (if (state.isArabic) it.nameAr else it.nameEn) },
                            onSelect = { selectedWarehouseId = it }
                        )
                        OutlinedTextField(
                            value = sessionNotes,
                            onValueChange = { sessionNotes = it },
                            label = { Text(strings.pick("ملاحظة الجرد", "Count Notes")) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        FilledTonalButton(
                            onClick = {
                                val period = openPeriod ?: return@FilledTonalButton
                                govViewModel.createStockCountSession(
                                    companyId = state.activeCompanyId,
                                    warehouseId = selectedWarehouseId,
                                    fiscalPeriodId = period.id,
                                    countDate = activeDate,
                                    notes = sessionNotes,
                                    actorUserId = state.activeActorId,
                                    branchId = state.activeBranchId
                                ) { created ->
                                    activeSessionId = created.id
                                    sessionNotes = ""
                                }
                            },
                            enabled = openPeriod != null && selectedWarehouseId.isNotBlank() && !uiState.isBusy,
                            modifier = Modifier.fillMaxWidth().testTag("stock_count_create_btn")
                        ) {
                            Text(strings.pick("بدء جلسة جرد فعلي جديدة (لقطة دفترية)", "Start New Stock Count Session"))
                        }
                    }
                }

                // Session Picker
                if (sessions.isNotEmpty()) {
                    MizanDropdownField(
                        label = strings.pick("جلسة الجرد النشطة", "Active Session"),
                        selectedLabel = activeSession?.let { "${it.sessionNumber} (${it.status})" } ?: "",
                        options = sessions.map { it.id to "${it.sessionNumber} — ${it.countDate} [${it.status}]" },
                        onSelect = { activeSessionId = it }
                    )
                }

                activeSession?.let { sess ->
                    val isEditable = sess.status == "counting" || sess.status == "draft"
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        MizanStatusBadge(
                            label = "${sess.sessionNumber} • ${sess.status.uppercase()}",
                            containerColor = when (sess.status) {
                                "posted" -> semantic.positiveContainer
                                "pending_approval" -> semantic.warningContainer
                                "rejected" -> semantic.negativeContainer
                                else -> semantic.infoContainer
                            },
                            contentColor = when (sess.status) {
                                "posted" -> semantic.positive
                                "pending_approval" -> semantic.warning
                                "rejected" -> semantic.negative
                                else -> semantic.info
                            }
                        )
                        MizanAmountText(sess.netVarianceValueMinor, baseCode, baseScale, baseDisp, 14.sp, colorBySign = true)
                    }

                    sessionLines.forEach { ln ->
                        var countInput by remember(ln.id, ln.countedQtyScaled) {
                            mutableStateOf(MoneyEngine.formatQtyScaled(ln.countedQtyScaled).replace(",", ""))
                        }
                        Card(
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                        ) {
                            Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("${ln.sku} — ${ln.itemNameAr}", fontWeight = FontWeight.SemiBold, fontSize = 13.sp, modifier = Modifier.weight(1f))
                                    Text(
                                        "${strings.pick("دفتري:", "Book:")} ${MoneyEngine.formatQtyScaled(ln.systemQtyScaled)}",
                                        style = MizanMonoNumericStyle.copy(fontSize = 11.sp)
                                    )
                                }
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    OutlinedTextField(
                                        value = countInput,
                                        onValueChange = { countInput = it },
                                        enabled = isEditable,
                                        label = { Text(strings.pick("الجرد الفعلي", "Counted")) },
                                        singleLine = true,
                                        modifier = Modifier.weight(1f)
                                    )
                                    if (isEditable) {
                                        OutlinedButton(
                                            onClick = {
                                                val parsed = runCatching { MoneyEngine.parseMajorToMinor(countInput, 2) }.getOrDefault(ln.systemQtyScaled)
                                                govViewModel.updateStockCountLine(state.activeCompanyId, sess.id, ln.id, parsed, state.activeActorId)
                                            }
                                        ) { Text(strings.pick("تحديث", "Set")) }
                                    }
                                    Column(horizontalAlignment = Alignment.End) {
                                        Text(
                                            "${strings.pick("فرق:", "Diff:")} ${MoneyEngine.formatQtyScaled(ln.varianceQtyScaled)}",
                                            style = MizanMonoNumericStyle.copy(fontSize = 11.sp),
                                            color = if (ln.varianceQtyScaled == 0L) semantic.positive else semantic.warning
                                        )
                                        MizanAmountText(ln.varianceValueMinor, baseCode, baseScale, baseDisp, 12.sp, colorBySign = true)
                                    }
                                }
                            }
                        }
                    }

                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(
                            onClick = {
                                val company = state.activeCompany ?: return@OutlinedButton
                                val intent = DocumentExporter.exportStockCountReportPdf(
                                    context = context,
                                    company = company,
                                    session = sess,
                                    lines = sessionLines,
                                    baseCurrencyCode = baseCode,
                                    scale = baseScale,
                                    displayScale = baseDisp,
                                    isArabic = state.isArabic
                                )
                                context.startActivity(Intent.createChooser(intent, strings.pick("تقرير الجرد PDF", "Stock Count PDF")))
                            },
                            modifier = Modifier.weight(1f).height(48.dp).testTag("stock_count_pdf_btn")
                        ) {
                            Icon(Icons.Default.PictureAsPdf, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(4.dp))
                            Text("PDF")
                        }
                        if (isEditable) {
                            Button(
                                onClick = {
                                    govViewModel.submitStockCount(
                                        companyId = state.activeCompanyId,
                                        sessionId = sess.id,
                                        actorUserId = state.activeActorId,
                                        requireApproval = state.makerCheckerEnabled
                                    )
                                },
                                enabled = !uiState.isBusy,
                                modifier = Modifier.weight(1.4f).height(48.dp).testTag("stock_count_submit_btn")
                            ) {
                                Text(
                                    if (state.makerCheckerEnabled) strings.pick("رفع لاعتماد Maker-Checker", "Submit for Approval")
                                    else strings.pick("اعتماد وترحيل التسوية", "Post Stock Adjustment")
                                )
                            }
                        }
                    }
                }

                uiState.statusMessage?.let { MizanStatusBadge(it, semantic.positiveContainer, semantic.positive) }
                uiState.errorMessage?.let { MizanStatusBadge(it, semantic.negativeContainer, semantic.negative) }
            }
        }
    }
}
