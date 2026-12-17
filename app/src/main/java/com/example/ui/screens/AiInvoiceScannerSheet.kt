package com.example.ui.screens

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.domain.model.InvoiceLineCommand
import com.example.domain.model.InvoiceType
import com.example.domain.model.PaymentMethod
import com.example.domain.model.PostInvoiceCommand
import com.example.domain.money.MoneyEngine
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.viewmodel.AiInvoiceScannerViewModel
import com.example.ui.viewmodel.AiScannerUiState
import com.example.ui.viewmodel.MizanUiState
import java.time.LocalDate
import java.util.UUID

/**
 * Zero-permission Android Photo Picker + Gemini AI Invoice/Receipt Scanner sheet.
 * Extracts supplier, date, tax, and line items, letting the user confirm directly into a posted Purchase Invoice.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AiInvoiceScannerSheet(
    state: MizanUiState,
    strings: MizanStrings,
    scannerViewModel: AiInvoiceScannerViewModel,
    onDismiss: () -> Unit,
    onPostInvoice: (PostInvoiceCommand, () -> Unit) -> Unit
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    val scanState by scannerViewModel.uiState.collectAsStateWithLifecycle()
    val baseCur = state.baseCurrency
    val baseCode = baseCur?.code.orEmpty()
    val baseScale = baseCur?.minorUnitScale ?: 2
    val baseDisplay = baseCur?.displayScale ?: 2

    val photoPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri: Uri? ->
        if (uri != null) {
            val bitmap = decodeScaledBitmap(context, uri, maxDimension = 1440)
            if (bitmap != null) {
                scannerViewModel.scanInvoiceBitmap(
                    bitmap = bitmap,
                    defaultCurrencyCode = baseCode,
                    minorUnitScale = baseScale
                )
            }
        }
    }

    ModalBottomSheet(
        onDismissRequest = {
            scannerViewModel.reset()
            onDismiss()
        }
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Icon(Icons.Default.AutoAwesome, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                Text(
                    text = strings.pick("مسح الفاتورة بالذكاء الاصطناعي", "AI Invoice & Receipt Scanner"),
                    style = MaterialTheme.typography.titleLarge
                )
            }
            Text(
                text = strings.pick(
                    "اختر صورة أي فاتورة مشتريات أو إيصال مصروف من جهازك، وسيقوم الذكاء الاصطناعي باستخراج المورد والتاريخ والأصناف والمبالغ تلقائياً للمراجعة والترحيل المحاسبي الفوري.",
                    "Pick any purchase invoice or expense receipt image; AI extracts supplier, date, line items, and exact totals for instant review and ledger posting."
                ),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )

            Button(
                onClick = {
                    photoPickerLauncher.launch(
                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                    )
                },
                enabled = scanState !is AiScannerUiState.Analyzing,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("ai_scanner_pick_photo_btn")
            ) {
                Icon(Icons.Default.PhotoLibrary, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(strings.pick("اختيار صورة فاتورة أو إيصال", "Choose Invoice / Receipt Photo"))
            }

            when (val current = scanState) {
                AiScannerUiState.Idle -> Unit

                AiScannerUiState.Analyzing -> {
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.65f),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            modifier = Modifier.padding(18.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            CircularProgressIndicator(modifier = Modifier.size(26.dp), strokeWidth = 2.5.dp)
                            Column {
                                Text(
                                    text = strings.pick("جاري قراءة وتحليل بيانات الفاتورة...", "Analyzing invoice details..."),
                                    style = MaterialTheme.typography.titleSmall
                                )
                                Text(
                                    text = strings.pick("استخراج المبالغ بالوحدة الصغرى الصحيحة بدون تقريب عائم", "Extracting exact minor-unit amounts"),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                    }
                }

                is AiScannerUiState.Error -> {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = semantic.negativeContainer,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                text = current.message,
                                style = MaterialTheme.typography.bodySmall,
                                color = semantic.negative
                            )
                            TextButton(onClick = scannerViewModel::reset) {
                                Text(strings.pick("إعادة المحاولة", "Try Again"))
                            }
                        }
                    }
                }

                is AiScannerUiState.Extracted -> {
                    val data = current.data
                    val suppliers = state.commercial.parties.filter { it.partyType == "supplier" }
                        .ifEmpty { state.commercial.parties }
                    val openPeriod = state.core.fiscalPeriods.firstOrNull { it.status == "open" }
                    val treasuryAccounts = state.commercial.treasuryAccounts

                    var selectedPartyId by remember(data) {
                        val matched = suppliers.firstOrNull {
                            it.nameAr.contains(data.supplierName, ignoreCase = true) ||
                                it.nameEn.contains(data.supplierName, ignoreCase = true)
                        }
                        mutableStateOf(matched?.id ?: suppliers.firstOrNull()?.id ?: "")
                    }
                    var editableNotes by remember(data) {
                        mutableStateOf(
                            buildString {
                                append(data.supplierName)
                                if (data.notes.isNotBlank()) append(" — ${data.notes}")
                            }
                        )
                    }
                    var editableTotalText by remember(data) {
                        mutableStateOf(MoneyEngine.formatMinor(data.totalMinor, baseScale, baseScale).replace(",", ""))
                    }
                    var paymentMethod by remember { mutableStateOf(PaymentMethod.CASH) }
                    var settlementAccId by remember { mutableStateOf(treasuryAccounts.firstOrNull()?.ledgerAccountId ?: "") }

                    LaunchedEffect(data) {
                        if (selectedPartyId.isBlank()) {
                            selectedPartyId = suppliers.firstOrNull()?.id ?: ""
                        }
                    }

                    Card(
                        shape = RoundedCornerShape(16.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        border = BorderStroke(1.dp, semantic.positive.copy(alpha = 0.4f))
                    ) {
                        Column(
                            modifier = Modifier.padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                Icon(Icons.Default.CheckCircle, contentDescription = null, tint = semantic.positive, modifier = Modifier.size(18.dp))
                                Text(
                                    text = strings.pick("تم استخراج بيانات الفاتورة — راجع قبل الترحيل", "Invoice Extracted — Review Before Posting"),
                                    style = MaterialTheme.typography.titleSmall,
                                    color = semantic.positive
                                )
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(
                                    text = "${strings.pick("المورد المكتشف", "Detected Supplier")}: ${data.supplierName}",
                                    style = MaterialTheme.typography.bodySmall
                                )
                                Text(
                                    text = data.invoiceDate,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }

                            if (data.items.isNotEmpty()) {
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                data.items.take(6).forEach { line ->
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween
                                    ) {
                                        Text(
                                            text = "${line.description} × ${line.quantityText}",
                                            style = MaterialTheme.typography.bodySmall,
                                            modifier = Modifier.weight(1f)
                                        )
                                        MizanAmountText(
                                            amountMinor = line.unitPriceMinor,
                                            currencyCode = baseCode,
                                            minorUnitScale = baseScale,
                                            displayScale = baseDisplay,
                                            fontSize = 12.sp
                                        )
                                    }
                                }
                            }

                            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

                            if (suppliers.isNotEmpty()) {
                                MizanDropdownField(
                                    label = strings.pick("المورد في ميزان", "Supplier in Mizan"),
                                    selectedText = suppliers.firstOrNull { it.id == selectedPartyId }
                                        ?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-",
                                    options = suppliers,
                                    optionLabel = { "${it.code} — ${if (state.isArabic) it.nameAr else it.nameEn}" },
                                    onSelect = { selectedPartyId = it.id }
                                )
                            } else {
                                Text(
                                    text = strings.pick(
                                        "أضف مورداً واحداً على الأقل في شاشة «العملاء والموردون» لترحيل فاتورة المشتريات.",
                                        "Add at least one supplier under Parties to post this purchase invoice."
                                    ),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = semantic.warning
                                )
                            }

                            OutlinedTextField(
                                value = editableTotalText,
                                onValueChange = { editableTotalText = it },
                                label = { Text(strings.pick("إجمالي الفاتورة ($baseCode)", "Invoice Total ($baseCode)")) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )

                            OutlinedTextField(
                                value = editableNotes,
                                onValueChange = { editableNotes = it },
                                label = { Text(strings.pick("الوصف والملاحظات", "Description & Notes")) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )

                            MizanDropdownField(
                                label = strings.pick("طريقة الدفع", "Payment Method"),
                                selectedText = if (paymentMethod == PaymentMethod.CASH) strings.pick("نقدي", "Cash")
                                else if (paymentMethod == PaymentMethod.BANK) strings.pick("بنكي", "Bank")
                                else strings.pick("آجل", "Credit"),
                                options = PaymentMethod.entries,
                                optionLabel = {
                                    when (it) {
                                        PaymentMethod.CASH -> strings.pick("نقدي", "Cash")
                                        PaymentMethod.BANK -> strings.pick("بنكي", "Bank")
                                        PaymentMethod.CREDIT -> strings.pick("آجل", "Credit")
                                    }
                                },
                                onSelect = { paymentMethod = it }
                            )

                            if (paymentMethod != PaymentMethod.CREDIT && treasuryAccounts.isNotEmpty()) {
                                MizanDropdownField(
                                    label = strings.pick("حساب الدفع", "Payment Account"),
                                    selectedText = treasuryAccounts.firstOrNull { it.ledgerAccountId == settlementAccId }
                                        ?.let { if (state.isArabic) it.nameAr else it.nameEn } ?: "-",
                                    options = treasuryAccounts,
                                    optionLabel = { if (state.isArabic) it.nameAr else it.nameEn },
                                    onSelect = { settlementAccId = it.ledgerAccountId }
                                )
                            }

                            val confirmedTotalMinor = runCatching {
                                MoneyEngine.parseMajorToMinor(editableTotalText, baseScale)
                            }.getOrDefault(0L)

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                OutlinedButton(
                                    onClick = scannerViewModel::reset,
                                    modifier = Modifier.weight(1f)
                                ) {
                                    Text(strings.pick("مسح أخرى", "Scan Another"))
                                }
                                Button(
                                    onClick = {
                                        val period = openPeriod ?: return@Button
                                        val safeDate = if (data.invoiceDate in period.startDate..period.endDate) {
                                            data.invoiceDate
                                        } else {
                                            val today = LocalDate.now().toString()
                                            if (today in period.startDate..period.endDate) today else period.endDate
                                        }
                                        val cmd = PostInvoiceCommand(
                                            companyId = state.activeCompanyId,
                                            invoiceType = InvoiceType.PURCHASE,
                                            partyId = selectedPartyId,
                                            fiscalPeriodId = period.id,
                                            issueDate = safeDate,
                                            dueDate = safeDate,
                                            currencyCode = baseCode,
                                            exchangeRate = "1.000000",
                                            paymentMethod = paymentMethod,
                                            settlementAccountId = settlementAccId.ifBlank { null },
                                            notes = editableNotes,
                                            idempotencyKey = "ai-inv-${UUID.randomUUID().toString().take(10)}",
                                            actorUserId = state.activeActorId,
                                            lines = listOf(
                                                InvoiceLineCommand(
                                                    itemId = null,
                                                    warehouseId = state.commercial.warehouses.firstOrNull { it.isActive }?.id,
                                                    description = editableNotes.ifBlank { data.supplierName },
                                                    qtyScaled = 100L,
                                                    unitPriceMinor = confirmedTotalMinor,
                                                    discountMinor = 0L,
                                                    taxRateBps = 0
                                                )
                                            )
                                        )
                                        onPostInvoice(cmd) {
                                            scannerViewModel.reset()
                                            onDismiss()
                                        }
                                    },
                                    enabled = openPeriod != null && selectedPartyId.isNotBlank() && confirmedTotalMinor > 0L,
                                    modifier = Modifier
                                        .weight(1.4f)
                                        .testTag("ai_scanner_confirm_post_btn")
                                ) {
                                    Text(strings.pick("ترحيل كفاتورة مشتريات", "Post Purchase Invoice"))
                                }
                            }
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(24.dp))
        }
    }
}

private fun decodeScaledBitmap(context: Context, uri: Uri, maxDimension: Int): Bitmap? {
    return runCatching {
        val boundsOpts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        context.contentResolver.openInputStream(uri)?.use { stream ->
            BitmapFactory.decodeStream(stream, null, boundsOpts)
        }
        var sampleSize = 1
        while (boundsOpts.outWidth / sampleSize > maxDimension || boundsOpts.outHeight / sampleSize > maxDimension) {
            sampleSize *= 2
        }
        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        context.contentResolver.openInputStream(uri)?.use { stream ->
            BitmapFactory.decodeStream(stream, null, decodeOpts)
        }
    }.getOrNull()
}
