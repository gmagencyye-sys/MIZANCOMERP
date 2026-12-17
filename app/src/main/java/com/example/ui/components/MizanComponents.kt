package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.HelpOutline
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.runtime.staticCompositionLocalOf
import com.example.domain.money.MoneyEngine
import com.example.ui.theme.LocalMizanSemanticColors
import com.example.ui.theme.MizanMonoNumericStyle

data class CurrencyScaleInfo(
    val minorUnitScale: Int,
    val displayScale: Int = minorUnitScale
)

val LocalMizanCurrencyScales = staticCompositionLocalOf<Map<String, CurrencyScaleInfo>> { emptyMap() }
val LocalMizanBaseCurrencyScale = staticCompositionLocalOf { CurrencyScaleInfo(2, 2) }

/**
 * Auto-scaling tabular monospace monetary display.
 * Dynamically scales fontSize down (down to 11.sp) if a large figure would overflow its container,
 * eliminating truncated "..." numbers across KPI cards and compact rows.
 * Automatically resolves actual currency minorUnitScale/displayScale from LocalMizanCurrencyScales
 * when not explicitly overridden (supports 0, 2, 3, etc. decimal currencies).
 */
@Composable
fun MizanAmountText(
    amountMinor: Long,
    currencyCode: String? = null,
    minorUnitScale: Int? = null,
    displayScale: Int? = null,
    fontSize: TextUnit = 14.sp,
    color: Color? = null,
    colorBySign: Boolean = false,
    showPlusSign: Boolean = false,
    modifier: Modifier = Modifier
) {
    val semantic = LocalMizanSemanticColors.current
    val scaleRegistry = LocalMizanCurrencyScales.current
    val baseScaleInfo = LocalMizanBaseCurrencyScale.current
    val resolvedScaleInfo = currencyCode?.uppercase()?.let { scaleRegistry[it] } ?: baseScaleInfo
    val effectiveMinorScale = minorUnitScale ?: resolvedScaleInfo.minorUnitScale
    val effectiveDisplayScale = displayScale ?: if (minorUnitScale != null) minorUnitScale else resolvedScaleInfo.displayScale

    val resolvedColor = color ?: when {
        !colorBySign -> MaterialTheme.colorScheme.onSurface
        amountMinor > 0L -> semantic.positive
        amountMinor < 0L -> semantic.negative
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    val numericPart = MoneyEngine.formatMinor(
        amountMinor = amountMinor,
        minorUnitScale = effectiveMinorScale,
        displayScale = effectiveDisplayScale,
        currencyCode = null,
        showPlusSign = showPlusSign
    )
    var scaledFontSp by remember(numericPart, fontSize) { mutableFloatStateOf(fontSize.value) }

    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Row(
            modifier = modifier,
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text(
                text = numericPart,
                style = MizanMonoNumericStyle.copy(
                    fontSize = scaledFontSp.sp,
                    fontFeatureSettings = "tnum"
                ),
                color = resolvedColor,
                maxLines = 1,
                softWrap = false,
                onTextLayout = { result ->
                    if (result.hasVisualOverflow && scaledFontSp > 11f) {
                        scaledFontSp = (scaledFontSp * 0.88f).coerceAtLeast(11f)
                    }
                }
            )
            if (!currencyCode.isNullOrBlank()) {
                Text(
                    text = currencyCode,
                    style = MaterialTheme.typography.labelSmall.copy(
                        fontSize = (scaledFontSp * 0.62f).coerceIn(9.5f, 12.5f).sp,
                        fontWeight = FontWeight.SemiBold
                    ),
                    color = resolvedColor.copy(alpha = 0.78f),
                    maxLines = 1,
                    softWrap = false
                )
            }
        }
    }
}

/**
 * Inline contextual help icon ("؟") explaining specialized accounting terms in plain everyday Arabic.
 */
@Composable
fun MizanHelpTooltipIcon(
    termTitle: String,
    simpleExplanation: String,
    oneLineExample: String? = null,
    modifier: Modifier = Modifier
) {
    var showDialog by remember { mutableStateOf(false) }

    Box(
        modifier = modifier
            .size(32.dp)
            .clip(CircleShape)
            .clickable { showDialog = true },
        contentAlignment = Alignment.Center
    ) {
        Icon(
            imageVector = Icons.AutoMirrored.Filled.HelpOutline,
            contentDescription = "شرح مصطلح $termTitle",
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(18.dp)
        )
    }

    if (showDialog) {
        AlertDialog(
            onDismissRequest = { showDialog = false },
            icon = {
                Icon(
                    imageVector = Icons.AutoMirrored.Filled.HelpOutline,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary
                )
            },
            title = {
                Text(
                    text = termTitle,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = simpleExplanation,
                        style = MaterialTheme.typography.bodyMedium
                    )
                    if (!oneLineExample.isNullOrBlank()) {
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f)
                        ) {
                            Text(
                                text = "مثال عملي: $oneLineExample",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onPrimaryContainer,
                                modifier = Modifier.padding(10.dp)
                            )
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showDialog = false }) {
                    Text("فهمت")
                }
            }
        )
    }
}

data class FinancialBarChartItem(
    val label: String,
    val amountMinor: Long,
    val color: Color
)

/**
 * Interactive Compose Canvas bar chart for visual cashflow, revenue vs expense, and branch comparison.
 * Financial totals remain exact Long minor units; ratios are computed purely for visual bar heights.
 */
@Composable
fun MizanFinancialBarChartCard(
    title: String,
    subtitle: String,
    items: List<FinancialBarChartItem>,
    currencyCode: String,
    minorUnitScale: Int,
    modifier: Modifier = Modifier
) {
    if (items.isEmpty()) return
    var selectedIdx by remember(items) { mutableIntStateOf(0) }
    val maxVal = items.maxOf { kotlin.math.abs(it.amountMinor) }.coerceAtLeast(1L)
    val safeIdx = selectedIdx.coerceIn(0, items.lastIndex)
    val selectedItem = items[safeIdx]

    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = title,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text(
                        text = selectedItem.label,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.primary
                    )
                    MizanAmountText(
                        amountMinor = selectedItem.amountMinor,
                        currencyCode = currencyCode,
                        minorUnitScale = minorUnitScale,
                        fontSize = 14.sp,
                        color = selectedItem.color
                    )
                }
            }

            val gridLineColor = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f)
            Canvas(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(132.dp)
            ) {
                val barCount = items.size
                val slotWidth = size.width / barCount.coerceAtLeast(1)
                val barWidth = (slotWidth * 0.48f).coerceIn(18.dp.toPx(), 48.dp.toPx())
                val chartHeight = size.height - 8.dp.toPx()

                // Horizontal reference grid lines
                for (step in 0..3) {
                    val y = (chartHeight / 3f) * step + 4.dp.toPx()
                    drawLine(
                        color = gridLineColor,
                        start = Offset(0f, y),
                        end = Offset(size.width, y),
                        strokeWidth = 1.dp.toPx()
                    )
                }

                items.forEachIndexed { index, item ->
                    val ratio = (kotlin.math.abs(item.amountMinor).toDouble() / maxVal.toDouble()).toFloat().coerceIn(0.05f, 1f)
                    val barHeight = chartHeight * ratio
                    val x = slotWidth * index + (slotWidth - barWidth) / 2f
                    val y = size.height - barHeight
                    val alpha = if (index == safeIdx) 1f else 0.72f
                    drawRoundRect(
                        color = item.color.copy(alpha = alpha),
                        topLeft = Offset(x, y),
                        size = Size(barWidth, barHeight),
                        cornerRadius = CornerRadius(10.dp.toPx(), 10.dp.toPx())
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceEvenly
            ) {
                items.forEachIndexed { index, item ->
                    val isSelected = index == safeIdx
                    Surface(
                        shape = RoundedCornerShape(999.dp),
                        color = if (isSelected) item.color.copy(alpha = 0.16f) else Color.Transparent,
                        modifier = Modifier.clickable { selectedIdx = index }
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(8.dp)
                                    .clip(CircleShape)
                                    .background(item.color)
                            )
                            Text(
                                text = item.label,
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun MizanStatusBadge(
    label: String,
    containerColor: Color,
    contentColor: Color,
    modifier: Modifier = Modifier
) {
    Surface(
        color = containerColor,
        contentColor = contentColor,
        shape = RoundedCornerShape(999.dp),
        modifier = modifier
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
        )
    }
}

@Composable
fun MizanSectionHeader(
    title: String,
    subtitle: String? = null,
    helpTitle: String? = null,
    helpText: String? = null,
    helpExample: String? = null,
    trailing: (@Composable () -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.onBackground
                )
                if (!helpTitle.isNullOrBlank() && !helpText.isNullOrBlank()) {
                    Spacer(Modifier.width(4.dp))
                    MizanHelpTooltipIcon(
                        termTitle = helpTitle,
                        simpleExplanation = helpText,
                        oneLineExample = helpExample
                    )
                }
            }
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
        trailing?.invoke()
    }
}

@Composable
fun MizanKpiCard(
    title: String,
    valueMinor: Long,
    currencyCode: String?,
    scale: Int = 2,
    displayScale: Int = 2,
    icon: ImageVector,
    accentColor: Color,
    accentContainer: Color,
    subtitle: String? = null,
    modifier: Modifier = Modifier
) {
    Card(
        modifier = modifier,
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(accentContainer),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = icon,
                        contentDescription = null,
                        tint = accentColor,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }
            MizanAmountText(
                amountMinor = valueMinor,
                currencyCode = currencyCode,
                minorUnitScale = scale,
                displayScale = displayScale,
                fontSize = 18.sp,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.fillMaxWidth()
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

@Composable
fun MizanEmptyState(
    icon: ImageVector,
    title: String,
    subtitle: String,
    modifier: Modifier = Modifier
) {
    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f)),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 32.dp, horizontal = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(40.dp)
            )
            Spacer(modifier = Modifier.height(12.dp))
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.onSurface
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun <T> MizanDropdownField(
    label: String,
    selectedText: String,
    options: List<T>,
    optionLabel: (T) -> String,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier
) {
    var expanded by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(
        expanded = expanded,
        onExpandedChange = { expanded = !expanded },
        modifier = modifier
    ) {
        OutlinedTextField(
            value = selectedText,
            onValueChange = {},
            readOnly = true,
            label = { Text(label) },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded) },
            singleLine = true,
            modifier = Modifier
                .menuAnchor(MenuAnchorType.PrimaryNotEditable)
                .fillMaxWidth()
        )
        ExposedDropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false }
        ) {
            options.forEach { option ->
                DropdownMenuItem(
                    text = { Text(optionLabel(option), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    onClick = {
                        onSelect(option)
                        expanded = false
                    }
                )
            }
        }
    }
}

@Composable
fun MizanDropdownField(
    label: String,
    selectedLabel: String,
    options: List<Pair<String, String>>,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    MizanDropdownField(
        label = label,
        selectedText = selectedLabel,
        options = options,
        optionLabel = { it.second },
        onSelect = { onSelect(it.first) },
        modifier = modifier
    )
}
