package com.example.ui.screens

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
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CurrencyExchange
import androidx.compose.material.icons.filled.SwapVert
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.domain.money.MoneyEngine
import com.example.domain.money.QuickCurrencyExchangeEngine
import com.example.ui.components.MizanAmountText
import com.example.ui.components.MizanDropdownField
import com.example.ui.components.MizanEmptyState
import com.example.ui.components.MizanSectionHeader
import com.example.ui.components.MizanStatusBadge
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle
import com.example.ui.viewmodel.MizanUiState
import com.example.ui.viewmodel.QuickCurrencyExchangeViewModel
import java.time.LocalDate

@Composable
fun QuickCurrencyExchangeScreen(
    state: MizanUiState,
    strings: MizanStrings,
    exchangeViewModel: QuickCurrencyExchangeViewModel,
    preselectedSourceTreasuryId: String? = null
) {
    val semantic = LocalMizanSemanticColors.current
    val uiState by exchangeViewModel.uiState.collectAsStateWithLifecycle()

    val treasuries = state.commercial.treasuryAccounts
    val currenciesByCode = remember(state.core.currencies) { state.core.currencies.associateBy { it.code } }
    val baseCur = state.baseCurrency
    val baseCode = baseCur?.code.orEmpty()
    val baseScale = baseCur?.minorUnitScale ?: 2
    val baseDisplay = baseCur?.displayScale ?: baseScale
    val openPeriod = state.core.fiscalPeriods.firstOrNull { it.status == "open" }
    val activeDate = openPeriod?.let { p ->
        val d = LocalDate.now().toString()
        if (d in p.startDate..p.endDate) d else p.endDate
    } ?: LocalDate.now().toString()

    var sourceTreasuryId by remember(treasuries, preselectedSourceTreasuryId) {
        mutableStateOf(
            preselectedSourceTreasuryId?.takeIf { id -> treasuries.any { it.id == id } }
                ?: treasuries.firstOrNull()?.id.orEmpty()
        )
    }
    var targetTreasuryId by remember(treasuries, sourceTreasuryId) {
        val diffCurrency = treasuries.firstOrNull {
            it.id != sourceTreasuryId && it.currencyCode != treasuries.firstOrNull { s -> s.id == sourceTreasuryId }?.currencyCode
        }
        val fallback = treasuries.firstOrNull { it.id != sourceTreasuryId }
        mutableStateOf((diffCurrency ?: fallback)?.id.orEmpty())
    }

    val sourceTrs = treasuries.firstOrNull { it.id == sourceTreasuryId }
    val targetTrs = treasuries.firstOrNull { it.id == targetTreasuryId }
    val sourceCur = sourceTrs?.let { currenciesByCode[it.currencyCode] }
    val targetCur = targetTrs?.let { currenciesByCode[it.currencyCode] }
    val sourceScale = sourceCur?.minorUnitScale ?: 2
    val sourceDisp = sourceCur?.displayScale ?: sourceScale
    val targetScale = targetCur?.minorUnitScale ?: 2
    val targetDisp = targetCur?.displayScale ?: targetScale

    fun latestRateFor(code: String): String {
        if (code == baseCode) return "1.000000"
        return state.core.exchangeRates
            .filter { it.fromCurrency == code && it.toCurrency == baseCode }
            .maxByOrNull { it.effectiveDate }
            ?.rate ?: "1.000000"
    }

    var sourceAmountText by remember { mutableStateOf("") }
    var sourceRateText by remember(sourceTrs?.currencyCode) {
        mutableStateOf(sourceTrs?.let { latestRateFor(it.currencyCode) } ?: "1.000000")
    }
    var targetRateText by remember(targetTrs?.currencyCode) {
        mutableStateOf(targetTrs?.let { latestRateFor(it.currencyCode) } ?: "1.000000")
    }
    var customTargetAmountText by remember { mutableStateOf("") }
    var feeText by remember { mutableStateOf("") }
    var notesText by remember { mutableStateOf("") }

    val expenseAccounts = remember(state.core.accounts, sourceTrs?.currencyCode) {
        state.core.accounts.filter {
            it.isPostable && it.accountType == "expense" &&
                (sourceTrs == null || it.currencyCode == sourceTrs.currencyCode)
        }
    }
    var feeAccountId by remember(expenseAccounts) {
        mutableStateOf(expenseAccounts.firstOrNull()?.id.orEmpty())
    }

    LaunchedEffect(sourceTrs?.currencyCode, targetTrs?.currencyCode) {
        customTargetAmountText = ""
    }

    val liveQuote = remember(
        sourceTrs?.currencyCode,
        targetTrs?.currencyCode,
        sourceAmountText,
        sourceRateText,
        targetRateText,
        customTargetAmountText,
        feeText,
        sourceScale,
        targetScale,
        baseScale
    ) {
        if (sourceTrs == null || targetTrs == null || sourceAmountText.isBlank()) return@remember null
        runCatching {
            val srcMinor = MoneyEngine.parseMajorToMinor(sourceAmountText, sourceScale)
            val feeMinor = if (feeText.isBlank()) 0L else MoneyEngine.parseMajorToMinor(feeText, sourceScale)
            val customTgt = if (customTargetAmountText.isBlank()) null else MoneyEngine.parseMajorToMinor(customTargetAmountText, targetScale)
            QuickCurrencyExchangeEngine.computeExchangeQuote(
                sourceCurrencyCode = sourceTrs.currencyCode,
                sourceScale = sourceScale,
                sourceAmountMinor = srcMinor,
                sourceRateToBase = sourceRateText,
                targetCurrencyCode = targetTrs.currencyCode,
                targetScale = targetScale,
                targetRateToBase = targetRateText,
                baseScale = baseScale,
                feeMinor = feeMinor,
                customTargetAmountMinor = customTgt
            )
        }.getOrNull()
    }

    val crossRateDisplay = remember(sourceRateText, targetRateText) {
        runCatching { QuickCurrencyExchangeEngine.computeCrossRateDisplay(sourceRateText, targetRateText) }.getOrNull()
    }

    val fxVouchers = remember(state.commercial.vouchers) {
        state.commercial.vouchers.filter { it.voucherType == "transfer" }.take(15)
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("quick_currency_exchange_screen"),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 96.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item {
            MizanSectionHeader(
                title = strings.pick("صرف العملات السريع والتحويل بين الخزائن", "Quick Currency Exchange & Treasury Transfer"),
                subtitle = strings.pick(
                    "حساب صحيح 100% بدون فواصل عائمة مع ترحيل تلقائي لقيد مزدوج متوازن",
                    "Exact integer multi-currency calculation with balanced double-entry posting"
                )
            )
        }

        if (treasuries.size < 2) {
            item {
                MizanEmptyState(
                    icon = Icons.Default.CurrencyExchange,
                    title = strings.pick("تحتاج إلى خزينتين على الأقل", "At least 2 treasuries required"),
                    subtitle = strings.pick(
                        "أضف صندوقاً أو حساباً بنكياً آخر بعملة مختلفة من شاشة الخزينة والبنوك لتنفيذ الصرف الفوري.",
                        "Add another cashbox or bank account in Treasury to run instant currency exchanges."
                    )
                )
            }
        } else {
            item {
                Card(
                    shape = RoundedCornerShape(18.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        // Source Treasury
                        MizanDropdownField(
                            label = strings.pick("من خزينة / صندوق (العملة المصروفة)", "From Treasury (Source)"),
                            selectedText = sourceTrs?.let {
                                "${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})"
                            } ?: "-",
                            options = treasuries,
                            optionLabel = { "${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})" },
                            onSelect = { chosen ->
                                sourceTreasuryId = chosen.id
                                if (targetTreasuryId == chosen.id) {
                                    targetTreasuryId = treasuries.firstOrNull { it.id != chosen.id }?.id.orEmpty()
                                }
                            }
                        )

                        // Swap Direction Button
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            if (sourceTrs != null && targetTrs != null && crossRateDisplay != null) {
                                Text(
                                    text = "1 ${sourceTrs.currencyCode} = $crossRateDisplay ${targetTrs.currencyCode}",
                                    style = MizanMonoNumericStyle.copy(fontSize = 12.sp),
                                    color = MaterialTheme.colorScheme.primary
                                )
                            } else {
                                Spacer(Modifier.width(1.dp))
                            }
                            FilledTonalIconButton(
                                onClick = {
                                    val oldSrc = sourceTreasuryId
                                    sourceTreasuryId = targetTreasuryId
                                    targetTreasuryId = oldSrc
                                },
                                modifier = Modifier.testTag("btn_fx_swap_treasuries")
                            ) {
                                Icon(Icons.Default.SwapVert, contentDescription = strings.pick("عكس الاتجاه", "Swap"))
                            }
                        }

                        // Target Treasury
                        MizanDropdownField(
                            label = strings.pick("إلى خزينة / صندوق (العملة المستلمة)", "To Treasury (Target)"),
                            selectedText = targetTrs?.let {
                                "${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})"
                            } ?: "-",
                            options = treasuries.filter { it.id != sourceTreasuryId },
                            optionLabel = { "${if (state.isArabic) it.nameAr else it.nameEn} (${it.currencyCode})" },
                            onSelect = { targetTreasuryId = it.id }
                        )

                        // Amount & Rates
                        OutlinedTextField(
                            value = sourceAmountText,
                            onValueChange = { sourceAmountText = it },
                            label = {
                                Text(
                                    strings.pick(
                                        "المبلغ المصروف (${sourceTrs?.currencyCode ?: baseCode})",
                                        "Source Amount (${sourceTrs?.currencyCode ?: baseCode})"
                                    )
                                )
                            },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth().testTag("fx_source_amount_input")
                        )

                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = sourceRateText,
                                onValueChange = { sourceRateText = it },
                                enabled = sourceTrs?.currencyCode != baseCode,
                                label = { Text("${sourceTrs?.currencyCode ?: ""} → $baseCode") },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                singleLine = true,
                                modifier = Modifier.weight(1f).testTag("fx_source_rate_input")
                            )
                            OutlinedTextField(
                                value = targetRateText,
                                onValueChange = { targetRateText = it },
                                enabled = targetTrs?.currencyCode != baseCode,
                                label = { Text("${targetTrs?.currencyCode ?: ""} → $baseCode") },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                singleLine = true,
                                modifier = Modifier.weight(1f).testTag("fx_target_rate_input")
                            )
                        }

                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = customTargetAmountText,
                                onValueChange = { customTargetAmountText = it },
                                label = {
                                    Text(
                                        strings.pick(
                                            "تعديل المستلم (اختياري)",
                                            "Override Received (Opt.)"
                                        )
                                    )
                                },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                singleLine = true,
                                modifier = Modifier.weight(1f).testTag("fx_custom_target_input")
                            )
                            OutlinedTextField(
                                value = feeText,
                                onValueChange = { feeText = it },
                                label = {
                                    Text(
                                        strings.pick(
                                            "عمولة (${sourceTrs?.currencyCode ?: ""})",
                                            "Fee (${sourceTrs?.currencyCode ?: ""})"
                                        )
                                    )
                                },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                singleLine = true,
                                modifier = Modifier.weight(1f).testTag("fx_fee_input")
                            )
                        }

                        OutlinedTextField(
                            value = notesText,
                            onValueChange = { notesText = it },
                            label = { Text(strings.pick("البيان / مرجع الصرافة", "Notes / Exchange Ref")) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )

                        // Live Exact Integer Preview Card
                        liveQuote?.let { q ->
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.3f)),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Column(
                                    modifier = Modifier.padding(12.dp),
                                    verticalArrangement = Arrangement.spacedBy(6.dp)
                                ) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(strings.pick("المبلغ المستلم بالخزينة الهدف", "Received in Target"), style = MaterialTheme.typography.labelMedium)
                                        MizanAmountText(
                                            amountMinor = q.targetAmountMinor,
                                            currencyCode = q.targetCurrencyCode,
                                            minorUnitScale = targetScale,
                                            displayScale = targetDisp,
                                            fontSize = 17.sp,
                                            color = semantic.positive
                                        )
                                    }
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(strings.pick("المعادل بعملة الأساس", "Base Equivalent"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        MizanAmountText(
                                            amountMinor = q.sourceBaseMinor,
                                            currencyCode = baseCode,
                                            minorUnitScale = baseScale,
                                            displayScale = baseDisplay,
                                            fontSize = 12.sp
                                        )
                                    }
                                    if (q.fxGainLossBaseMinor != 0L) {
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(strings.pick("فرق الصرف (ربح/خسارة)", "FX Spread (Gain/Loss)"), style = MaterialTheme.typography.bodySmall)
                                            MizanAmountText(
                                                amountMinor = q.fxGainLossBaseMinor,
                                                currencyCode = baseCode,
                                                minorUnitScale = baseScale,
                                                displayScale = baseDisplay,
                                                fontSize = 12.sp,
                                                colorBySign = true
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        uiState.statusMessage?.let { msg ->
                            Text(msg, style = MaterialTheme.typography.bodySmall, color = semantic.positive, fontWeight = FontWeight.Medium)
                        }
                        uiState.errorMessage?.let { err ->
                            Text(err, style = MaterialTheme.typography.bodySmall, color = semantic.negative)
                        }

                        Button(
                            onClick = {
                                val src = sourceTrs ?: return@Button
                                val tgt = targetTrs ?: return@Button
                                val period = openPeriod ?: return@Button
                                val quote = liveQuote ?: return@Button
                                exchangeViewModel.executeExchange(
                                    companyId = state.activeCompanyId,
                                    branchId = state.activeBranchId,
                                    fiscalPeriodId = period.id,
                                    voucherDate = activeDate,
                                    sourceTreasuryId = src.id,
                                    sourceLedgerAccountId = src.ledgerAccountId,
                                    sourceCurrencyCode = src.currencyCode,
                                    sourceScale = sourceScale,
                                    sourceAmountMinor = quote.sourceAmountMinor,
                                    sourceRateToBase = sourceRateText,
                                    targetTreasuryId = tgt.id,
                                    targetLedgerAccountId = tgt.ledgerAccountId,
                                    targetCurrencyCode = tgt.currencyCode,
                                    targetScale = targetScale,
                                    targetRateToBase = targetRateText,
                                    baseScale = baseScale,
                                    feeMinor = quote.feeMinor,
                                    feeAccountId = feeAccountId.ifBlank { null },
                                    customTargetAmountMinor = if (customTargetAmountText.isBlank()) null else quote.targetAmountMinor,
                                    notes = notesText,
                                    actorUserId = state.activeActorId
                                ) {
                                    sourceAmountText = ""
                                    customTargetAmountText = ""
                                    feeText = ""
                                    notesText = ""
                                }
                            },
                            enabled = !uiState.isPosting && liveQuote != null && openPeriod != null && sourceTrs != null && targetTrs != null,
                            modifier = Modifier.fillMaxWidth().height(50.dp).testTag("btn_execute_currency_exchange")
                        ) {
                            Icon(Icons.Default.CurrencyExchange, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(strings.pick("تنفيذ وترحيل الصرف الآن", "Execute & Post Exchange"))
                        }
                    }
                }
            }
        }

        // Recent FX Transfers / Exchanges
        item {
            MizanSectionHeader(
                title = strings.pick("آخر عمليات الصرف والتحويل (${fxVouchers.size})", "Recent Exchanges & Transfers (${fxVouchers.size})")
            )
        }

        if (fxVouchers.isEmpty()) {
            item {
                MizanEmptyState(
                    icon = Icons.Default.CurrencyExchange,
                    title = strings.pick("لا توجد عمليات صرف مسجّلة بعد", "No currency exchanges posted yet"),
                    subtitle = strings.pick("نفّذ أول عملية صرف أعلاه لتظهر هنا مع قيدها المحاسبي.", "Post your first exchange above to see it listed here.")
                )
            }
        } else {
            items(fxVouchers, key = { it.id }) { v ->
                val srcCur = currenciesByCode[v.currencyCode]
                val tgtCur = v.targetCurrencyCode?.let { currenciesByCode[it] } ?: srcCur
                Card(
                    shape = RoundedCornerShape(14.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text(v.voucherNumber, style = MizanMonoNumericStyle.copy(fontSize = 13.sp), color = MaterialTheme.colorScheme.primary)
                            MizanStatusBadge(
                                label = if (v.targetCurrencyCode != null && v.targetCurrencyCode != v.currencyCode) {
                                    "${v.currencyCode} → ${v.targetCurrencyCode}"
                                } else {
                                    v.currencyCode
                                },
                                containerColor = semantic.infoContainer,
                                contentColor = semantic.info
                            )
                        }
                        Text(v.description, style = MaterialTheme.typography.bodyMedium)
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text(v.voucherDate, style = MizanMonoNumericStyle.copy(fontSize = 11.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                MizanAmountText(
                                    amountMinor = v.amountMinor,
                                    currencyCode = v.currencyCode,
                                    minorUnitScale = srcCur?.minorUnitScale ?: 2,
                                    displayScale = srcCur?.displayScale ?: 2,
                                    fontSize = 13.sp
                                )
                                if (v.targetAmountMinor != null && v.targetCurrencyCode != null && v.targetCurrencyCode != v.currencyCode) {
                                    Text("→", style = MaterialTheme.typography.bodySmall)
                                    MizanAmountText(
                                        amountMinor = v.targetAmountMinor,
                                        currencyCode = v.targetCurrencyCode,
                                        minorUnitScale = tgtCur?.minorUnitScale ?: 2,
                                        displayScale = tgtCur?.displayScale ?: 2,
                                        fontSize = 13.sp,
                                        color = semantic.positive
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
