package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Backspace
import androidx.compose.material.icons.filled.Calculate
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.domain.money.CalcOperator
import com.example.domain.money.FinancialCalculatorEngine
import com.example.ui.i18n.MizanStrings
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle

/**
 * MIZAN ERP — Reusable Exact Financial Calculator Dialog (OD-2026-12-13-04)
 *
 * - Uses `FinancialCalculatorEngine` (`BigDecimal` + `HALF_UP`, zero floats).
 * - Can be opened standalone from the top app bar OR inline from any numeric field
 *   (passing `onApplyResult` to populate price, quantity, discount, or credit limit).
 * - All interactive buttons satisfy >= 48dp touch target requirements.
 */
@Composable
fun FinancialCalculatorDialog(
    strings: MizanStrings,
    initialValue: String? = null,
    targetFieldLabel: String? = null,
    targetScale: Int = 2,
    onDismiss: () -> Unit,
    onApplyResult: ((String) -> Unit)? = null
) {
    val semantic = LocalMizanSemanticColors.current
    var calcState by remember(initialValue) {
        mutableStateOf(FinancialCalculatorEngine.initial(initialValue))
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.94f)
                .testTag("financial_calculator_dialog"),
            shape = RoundedCornerShape(24.dp),
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 6.dp
        ) {
            Column(
                modifier = Modifier.padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.weight(1f)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Calculate,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary
                        )
                        Column {
                            Text(
                                text = strings.pick("آلة ميزان المالية الدقيقة", "MIZAN Exact Calculator"),
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                text = targetFieldLabel
                                    ?: strings.pick("حساب عشري دقيق بدون قيود تلقائية", "Exact decimal tool — no auto-posting"),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                    IconButton(
                        onClick = onDismiss,
                        modifier = Modifier.testTag("calc_btn_close")
                    ) {
                        Icon(
                            imageVector = Icons.Default.Close,
                            contentDescription = strings.cancel
                        )
                    }
                }

                // Numeric display panel
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 14.dp),
                        horizontalAlignment = Alignment.End,
                        verticalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Text(
                            text = calcState.expressionPreview.ifBlank { " " },
                            style = MizanMonoNumericStyle.copy(fontSize = 13.sp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = calcState.errorMessage ?: calcState.display,
                            style = MizanMonoNumericStyle.copy(
                                fontSize = if (calcState.errorMessage != null) 15.sp else 30.sp,
                                fontWeight = FontWeight.Bold
                            ),
                            color = if (calcState.errorMessage != null) semantic.negative else MaterialTheme.colorScheme.onSurface,
                            textAlign = TextAlign.End,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("calc_display_text")
                        )
                    }
                }

                // Recent tape preview (last 2 calculations)
                if (calcState.history.isNotEmpty()) {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        calcState.history.take(2).forEach { entry ->
                            Text(
                                text = entry,
                                style = MizanMonoNumericStyle.copy(fontSize = 11.sp),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                    }
                }

                // Row 1: C, ⌫, %, ÷
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    CalcActionKey(
                        label = "C",
                        tag = "calc_key_clear",
                        containerColor = semantic.negativeContainer,
                        contentColor = semantic.negative,
                        modifier = Modifier.weight(1f),
                        onClick = { calcState = FinancialCalculatorEngine.clearAll(calcState) }
                    )
                    FilledTonalButton(
                        onClick = { calcState = FinancialCalculatorEngine.backspace(calcState) },
                        shape = RoundedCornerShape(14.dp),
                        modifier = Modifier
                            .weight(1f)
                            .height(52.dp)
                            .testTag("calc_key_backspace")
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.Backspace,
                            contentDescription = strings.pick("حذف رقم", "Backspace")
                        )
                    }
                    CalcActionKey(
                        label = "%",
                        tag = "calc_key_percent",
                        containerColor = MaterialTheme.colorScheme.secondaryContainer,
                        contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                        modifier = Modifier.weight(1f),
                        onClick = { calcState = FinancialCalculatorEngine.applyPercent(calcState) }
                    )
                    CalcActionKey(
                        label = "÷",
                        tag = "calc_key_div",
                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier.weight(1f),
                        onClick = { calcState = FinancialCalculatorEngine.applyOperator(calcState, CalcOperator.DIVIDE) }
                    )
                }

                // Row 2: 7, 8, 9, ×
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf('7', '8', '9').forEach { d ->
                        CalcDigitKey(d, Modifier.weight(1f)) {
                            calcState = FinancialCalculatorEngine.inputDigit(calcState, d)
                        }
                    }
                    CalcActionKey(
                        label = "×",
                        tag = "calc_key_mul",
                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier.weight(1f),
                        onClick = { calcState = FinancialCalculatorEngine.applyOperator(calcState, CalcOperator.MULTIPLY) }
                    )
                }

                // Row 3: 4, 5, 6, −
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf('4', '5', '6').forEach { d ->
                        CalcDigitKey(d, Modifier.weight(1f)) {
                            calcState = FinancialCalculatorEngine.inputDigit(calcState, d)
                        }
                    }
                    CalcActionKey(
                        label = "−",
                        tag = "calc_key_sub",
                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier.weight(1f),
                        onClick = { calcState = FinancialCalculatorEngine.applyOperator(calcState, CalcOperator.SUBTRACT) }
                    )
                }

                // Row 4: 1, 2, 3, +
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf('1', '2', '3').forEach { d ->
                        CalcDigitKey(d, Modifier.weight(1f)) {
                            calcState = FinancialCalculatorEngine.inputDigit(calcState, d)
                        }
                    }
                    CalcActionKey(
                        label = "+",
                        tag = "calc_key_add",
                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier.weight(1f),
                        onClick = { calcState = FinancialCalculatorEngine.applyOperator(calcState, CalcOperator.ADD) }
                    )
                }

                // Row 5: ±, 0, ., =
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    CalcActionKey(
                        label = "±",
                        tag = "calc_key_sign",
                        containerColor = MaterialTheme.colorScheme.surfaceVariant,
                        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f),
                        onClick = { calcState = FinancialCalculatorEngine.toggleSign(calcState) }
                    )
                    CalcDigitKey('0', Modifier.weight(1f)) {
                        calcState = FinancialCalculatorEngine.inputDigit(calcState, '0')
                    }
                    CalcActionKey(
                        label = ".",
                        tag = "calc_key_dot",
                        containerColor = MaterialTheme.colorScheme.surfaceVariant,
                        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f),
                        onClick = { calcState = FinancialCalculatorEngine.inputDecimalPoint(calcState) }
                    )
                    Button(
                        onClick = { calcState = FinancialCalculatorEngine.evaluate(calcState) },
                        shape = RoundedCornerShape(14.dp),
                        modifier = Modifier
                            .weight(1f)
                            .height(52.dp)
                            .testTag("calc_key_equals")
                    ) {
                        Text("=", fontSize = 20.sp, fontWeight = FontWeight.Bold)
                    }
                }

                if (onApplyResult != null) {
                    val formatted = FinancialCalculatorEngine.formatForTargetScale(calcState, targetScale)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        OutlinedButton(
                            onClick = onDismiss,
                            modifier = Modifier
                                .weight(1f)
                                .height(48.dp)
                        ) {
                            Text(strings.cancel)
                        }
                        Button(
                            onClick = {
                                if (formatted != null) {
                                    onApplyResult(formatted)
                                    onDismiss()
                                }
                            },
                            enabled = formatted != null,
                            modifier = Modifier
                                .weight(1.4f)
                                .height(48.dp)
                                .testTag("calc_btn_apply_result")
                        ) {
                            Icon(Icons.Default.Check, contentDescription = null)
                            Spacer(Modifier.width(6.dp))
                            Text(strings.pick("استخدام النتيجة", "Apply Result"))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CalcDigitKey(
    digit: Char,
    modifier: Modifier,
    onClick: () -> Unit
) {
    FilledTonalButton(
        onClick = onClick,
        shape = RoundedCornerShape(14.dp),
        colors = ButtonDefaults.filledTonalButtonColors(
            containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.7f),
            contentColor = MaterialTheme.colorScheme.onSurface
        ),
        modifier = modifier
            .height(52.dp)
            .testTag("calc_key_$digit")
    ) {
        Text(
            text = digit.toString(),
            style = MizanMonoNumericStyle.copy(fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
        )
    }
}

@Composable
private fun CalcActionKey(
    label: String,
    tag: String,
    containerColor: androidx.compose.ui.graphics.Color,
    contentColor: androidx.compose.ui.graphics.Color,
    modifier: Modifier,
    onClick: () -> Unit
) {
    FilledTonalButton(
        onClick = onClick,
        shape = RoundedCornerShape(14.dp),
        colors = ButtonDefaults.filledTonalButtonColors(
            containerColor = containerColor,
            contentColor = contentColor
        ),
        modifier = modifier
            .height(52.dp)
            .testTag(tag)
    ) {
        Text(
            text = label,
            style = MizanMonoNumericStyle.copy(fontSize = 18.sp, fontWeight = FontWeight.Bold)
        )
    }
}
