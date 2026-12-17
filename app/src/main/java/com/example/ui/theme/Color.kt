package com.example.ui.theme

import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

// Brand & Semantic Palette anchored to Mizan Design Tokens
val MizanTealPrimary = Color(0xFF155E59)
val MizanTealDark = Color(0xFF0B3F3C)
val MizanTealLight = Color(0xFF5FD3C9)
val MizanTealContainer = Color(0xFFD5EFEA)
val MizanOnTealContainer = Color(0xFF07312E)

val MizanBrassSecondary = Color(0xFF4A6360)
val MizanBrassContainer = Color(0xFFE0ECE9)
val MizanGoldTertiary = Color(0xFF9A5B13)
val MizanGoldContainer = Color(0xFFFDEFD9)

val MizanSurfaceLight = Color(0xFFF7F9F8)
val MizanSurfaceCardLight = Color(0xFFFFFFFF)
val MizanSurfaceVariantLight = Color(0xFFEAF0EE)
val MizanOutlineLight = Color(0xFFD0D5DD)
val MizanOnSurfaceLight = Color(0xFF101828)
val MizanOnSurfaceVariantLight = Color(0xFF475467)

val MizanSurfaceDark = Color(0xFF0E1514)
val MizanSurfaceCardDark = Color(0xFF162120)
val MizanSurfaceVariantDark = Color(0xFF1F2E2D)
val MizanOutlineDark = Color(0xFF334745)
val MizanOnSurfaceDark = Color(0xFFECF2F1)
val MizanOnSurfaceVariantDark = Color(0xFFA8BDBB)

@Immutable
data class MizanSemanticColors(
    val positive: Color,
    val positiveContainer: Color,
    val negative: Color,
    val negativeContainer: Color,
    val warning: Color,
    val warningContainer: Color,
    val info: Color,
    val infoContainer: Color
)

val LightMizanSemanticColors = MizanSemanticColors(
    positive = Color(0xFF16804A),
    positiveContainer = Color(0xFFDCFCE7),
    negative = Color(0xFFB42318),
    negativeContainer = Color(0xFFFEE4E2),
    warning = Color(0xFFB54708),
    warningContainer = Color(0xFFFEF0C7),
    info = Color(0xFF175CD3),
    infoContainer = Color(0xFFEFF8FF)
)

val DarkMizanSemanticColors = MizanSemanticColors(
    positive = Color(0xFF4ADE80),
    positiveContainer = Color(0xFF113522),
    negative = Color(0xFFF87171),
    negativeContainer = Color(0xFF451614),
    warning = Color(0xFFFBBF24),
    warningContainer = Color(0xFF3E2908),
    info = Color(0xFF60A5FA),
    infoContainer = Color(0xFF132A4A)
)

val LocalMizanSemanticColors = staticCompositionLocalOf { LightMizanSemanticColors }

val MizanLightColorScheme = lightColorScheme(
    primary = MizanTealPrimary,
    onPrimary = Color.White,
    primaryContainer = MizanTealContainer,
    onPrimaryContainer = MizanOnTealContainer,
    secondary = MizanBrassSecondary,
    onSecondary = Color.White,
    secondaryContainer = MizanBrassContainer,
    onSecondaryContainer = Color(0xFF142725),
    tertiary = MizanGoldTertiary,
    onTertiary = Color.White,
    tertiaryContainer = MizanGoldContainer,
    onTertiaryContainer = Color(0xFF3D2200),
    background = MizanSurfaceLight,
    onBackground = MizanOnSurfaceLight,
    surface = MizanSurfaceCardLight,
    onSurface = MizanOnSurfaceLight,
    surfaceVariant = MizanSurfaceVariantLight,
    onSurfaceVariant = MizanOnSurfaceVariantLight,
    outline = MizanOutlineLight,
    outlineVariant = Color(0xFFE4E7EC),
    error = Color(0xFFB42318),
    onError = Color.White,
    errorContainer = Color(0xFFFEE4E2),
    onErrorContainer = Color(0xFF55110B)
)

val MizanDarkColorScheme = darkColorScheme(
    primary = MizanTealLight,
    onPrimary = Color(0xFF003734),
    primaryContainer = MizanTealDark,
    onPrimaryContainer = MizanTealContainer,
    secondary = Color(0xFFA6C3BF),
    onSecondary = Color(0xFF16322F),
    secondaryContainer = Color(0xFF28413E),
    onSecondaryContainer = Color(0xFFD5E6E3),
    tertiary = Color(0xFFF5B969),
    onTertiary = Color(0xFF452700),
    tertiaryContainer = Color(0xFF613A05),
    onTertiaryContainer = MizanGoldContainer,
    background = MizanSurfaceDark,
    onBackground = MizanOnSurfaceDark,
    surface = MizanSurfaceCardDark,
    onSurface = MizanOnSurfaceDark,
    surfaceVariant = MizanSurfaceVariantDark,
    onSurfaceVariant = MizanOnSurfaceVariantDark,
    outline = MizanOutlineDark,
    outlineVariant = Color(0xFF263836),
    error = Color(0xFFF87171),
    onError = Color(0xFF55110B),
    errorContainer = Color(0xFF451614),
    onErrorContainer = Color(0xFFFEE4E2)
)
