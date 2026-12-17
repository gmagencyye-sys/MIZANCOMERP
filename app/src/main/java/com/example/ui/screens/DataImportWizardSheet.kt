package com.example.ui.screens

import androidx.activity.compose.rememberLauncherForActivityResult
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
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.FileOpen
import androidx.compose.material.icons.filled.TableChart
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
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
import com.example.data.repository.ImportTargetKind
import com.example.data.repository.StagedRowStatus
import com.example.domain.money.MoneyEngine
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.DataImportViewModel
import com.example.ui.viewmodel.MizanUiState

@Composable
fun DataImportWizardSheet(
    state: MizanUiState,
    strings: MizanStrings,
    importViewModel: DataImportViewModel,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val semantic = LocalMizanSemanticColors.current
    val uiState by importViewModel.uiState.collectAsStateWithLifecycle()

    val baseCur = state.baseCurrency
    val baseCode = baseCur?.code.orEmpty()
    val baseScale = baseCur?.minorUnitScale ?: 2
    val baseDisp = baseCur?.displayScale ?: baseScale

    val filePicker = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) {
            importViewModel.loadFileForPreview(
                context = context,
                companyId = state.activeCompanyId,
                uri = uri,
                defaultCurrencyCode = baseCode,
                minorUnitScale = baseScale
            )
        }
    }

    val validCount = when (uiState.targetKind) {
        ImportTargetKind.INVENTORY_ITEMS -> uiState.stagedItems.count { it.status == StagedRowStatus.VALID_NEW }
        ImportTargetKind.PARTIES -> uiState.stagedParties.count { it.status == StagedRowStatus.VALID_NEW }
    }
    val dupCount = when (uiState.targetKind) {
        ImportTargetKind.INVENTORY_ITEMS -> uiState.stagedItems.count { it.status == StagedRowStatus.DUPLICATE_EXISTING }
        ImportTargetKind.PARTIES -> uiState.stagedParties.count { it.status == StagedRowStatus.DUPLICATE_EXISTING }
    }
    val invalidCount = when (uiState.targetKind) {
        ImportTargetKind.INVENTORY_ITEMS -> uiState.stagedItems.count { it.status == StagedRowStatus.INVALID }
        ImportTargetKind.PARTIES -> uiState.stagedParties.count { it.status == StagedRowStatus.INVALID }
    }
    val hasStagedRows = uiState.stagedItems.isNotEmpty() || uiState.stagedParties.isNotEmpty()
    val committableCount = validCount + if (uiState.updateDuplicates) dupCount else 0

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
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.TableChart, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Text(
                            text = strings.pick("معالج استيراد Excel / CSV الآمن", "Safe Excel / CSV Import Wizard"),
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                    }
                    TextButton(onClick = onDismiss) { Text(strings.cancel) }
                }

                // Step 1: Target entity selector
                SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                    listOf(
                        ImportTargetKind.INVENTORY_ITEMS to strings.pick("أصناف المخزون", "Inventory Items"),
                        ImportTargetKind.PARTIES to strings.pick("العملاء والموردون", "Parties")
                    ).forEachIndexed { idx, (kind, label) ->
                        SegmentedButton(
                            selected = uiState.targetKind == kind,
                            onClick = { importViewModel.setTargetKind(kind) },
                            shape = SegmentedButtonDefaults.itemShape(idx, 2)
                        ) { Text(label, maxLines = 1) }
                    }
                }

                // Expected columns hint
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)
                ) {
                    Text(
                        text = if (uiState.targetKind == ImportTargetKind.INVENTORY_ITEMS) {
                            strings.pick(
                                "الأعمدة المدعومة (.xlsx / .csv): sku, barcode, name_ar, name_en, unit, sale_price, cost, qty",
                                "Supported columns (.xlsx / .csv): sku, barcode, name_ar, name_en, unit, sale_price, cost, qty"
                            )
                        } else {
                            strings.pick(
                                "الأعمدة المدعومة (.xlsx / .csv): code, type, name_ar, name_en, phone, tax_number, currency, credit_limit, price_tier",
                                "Supported columns (.xlsx / .csv): code, type, name_ar, name_en, phone, tax_number, currency, credit_limit, price_tier"
                            )
                        },
                        style = MizanMonoNumericStyle.copy(fontSize = 11.sp),
                        modifier = Modifier.padding(10.dp)
                    )
                }

                FilledTonalButton(
                    onClick = {
                        filePicker.launch(
                            arrayOf(
                                "text/csv",
                                "text/comma-separated-values",
                                "text/plain",
                                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                "*/*"
                            )
                        )
                    },
                    enabled = !uiState.isBusy,
                    modifier = Modifier.fillMaxWidth().height(48.dp).testTag("btn_pick_import_file")
                ) {
                    Icon(Icons.Default.FileOpen, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(
                        if (uiState.selectedFileName.isBlank()) strings.pick("اختيار ملف CSV أو Excel (.xlsx)", "Choose CSV or Excel (.xlsx)")
                        else "${strings.pick("الملف:", "File:")} ${uiState.selectedFileName}"
                    )
                }

                // Step 2: Staging Preview Table
                if (hasStagedRows) {
                    HorizontalDivider()
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        MizanStatusBadge("${strings.pick("جديد صالح", "Valid")}: $validCount", semantic.positiveContainer, semantic.positive)
                        MizanStatusBadge("${strings.pick("موجود مسبقاً", "Duplicate")}: $dupCount", semantic.warningContainer, semantic.warning)
                        MizanStatusBadge("${strings.pick("أخطاء", "Invalid")}: $invalidCount", semantic.negativeContainer, semantic.negative)
                    }

                    if (dupCount > 0) {
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(
                                checked = uiState.updateDuplicates,
                                onCheckedChange = importViewModel::setUpdateDuplicates
                            )
                            Text(
                                strings.pick("تحديث السجلات المكررة الموجودة بدلاً من تجاوزها", "Update existing duplicate records instead of skipping"),
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                    }

                    // Show first 15 staged preview cards
                    if (uiState.targetKind == ImportTargetKind.INVENTORY_ITEMS) {
                        uiState.stagedItems.take(15).forEach { row ->
                            Card(
                                shape = RoundedCornerShape(12.dp),
                                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                            ) {
                                Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text("#${row.rowNumber} • ${row.sku.ifBlank { "-" }} — ${row.nameAr.ifBlank { "-" }}", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                                        val (bg, fg, lbl) = when (row.status) {
                                            StagedRowStatus.VALID_NEW -> Triple(semantic.positiveContainer, semantic.positive, strings.pick("جديد", "NEW"))
                                            StagedRowStatus.DUPLICATE_EXISTING -> Triple(semantic.warningContainer, semantic.warning, strings.pick("مكرر", "DUP"))
                                            StagedRowStatus.INVALID -> Triple(semantic.negativeContainer, semantic.negative, strings.pick("خطأ", "ERR"))
                                        }
                                        MizanStatusBadge(lbl, bg, fg)
                                    }
                                    Text(
                                        "${strings.pick("بيع", "Sale")}: ${MoneyEngine.formatMinor(row.salePriceMinor, baseScale, baseDisp)} • " +
                                            "${strings.pick("تكلفة", "Cost")}: ${MoneyEngine.formatMinor(row.costMinor, baseScale, baseDisp)} • " +
                                            "${strings.pick("كمية", "Qty")}: ${MoneyEngine.formatQtyScaled(row.openingQtyScaled)}",
                                        style = MizanMonoNumericStyle.copy(fontSize = 11.sp)
                                    )
                                    row.errorReason?.let {
                                        Text(it, style = MaterialTheme.typography.labelSmall, color = semantic.negative)
                                    }
                                }
                            }
                        }
                    } else {
                        uiState.stagedParties.take(15).forEach { row ->
                            Card(
                                shape = RoundedCornerShape(12.dp),
                                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                            ) {
                                Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text("#${row.rowNumber} • ${row.code.ifBlank { "-" }} — ${row.nameAr.ifBlank { "-" }}", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                                        val (bg, fg, lbl) = when (row.status) {
                                            StagedRowStatus.VALID_NEW -> Triple(semantic.positiveContainer, semantic.positive, strings.pick("جديد", "NEW"))
                                            StagedRowStatus.DUPLICATE_EXISTING -> Triple(semantic.warningContainer, semantic.warning, strings.pick("مكرر", "DUP"))
                                            StagedRowStatus.INVALID -> Triple(semantic.negativeContainer, semantic.negative, strings.pick("خطأ", "ERR"))
                                        }
                                        MizanStatusBadge(lbl, bg, fg)
                                    }
                                    Text(
                                        "${row.partyType} • ${row.phone.ifBlank { "-" }} • ${row.currencyCode} • ${row.priceTierCode}",
                                        style = MizanMonoNumericStyle.copy(fontSize = 11.sp)
                                    )
                                    row.errorReason?.let {
                                        Text(it, style = MaterialTheme.typography.labelSmall, color = semantic.negative)
                                    }
                                }
                            }
                        }
                    }

                    // Step 3: Atomic Commit Button
                    Button(
                        onClick = {
                            importViewModel.commitImport(
                                companyId = state.activeCompanyId,
                                currencyCode = baseCode,
                                actorUserId = state.activeActorId
                            )
                        },
                        enabled = committableCount > 0 && !uiState.isBusy,
                        modifier = Modifier.fillMaxWidth().height(48.dp).testTag("btn_commit_staged_import")
                    ) {
                        Icon(Icons.Default.CloudUpload, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(strings.pick("اعتماد الاستيراد الذري ($committableCount سجل)", "Commit Atomic Import ($committableCount rows)"))
                    }
                }

                uiState.commitSummary?.let { s ->
                    MizanStatusBadge(
                        label = strings.pick(
                            "تم الاستيراد بنجاح: أُضيف ${s.insertedCount} • حُدّث ${s.updatedCount} • تُجوهل ${s.skippedCount}",
                            "Import Done: Inserted ${s.insertedCount} • Updated ${s.updatedCount} • Skipped ${s.skippedCount}"
                        ),
                        containerColor = semantic.positiveContainer,
                        contentColor = semantic.positive
                    )
                }
                uiState.errorMessage?.let { MizanStatusBadge(it, semantic.negativeContainer, semantic.negative) }
            }
        }
    }
}
