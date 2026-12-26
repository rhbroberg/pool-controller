package com.rhbroberg.poolstatus.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

data class PoolPalette(
    val groupedBackground: Color,
    val card: Color,
    val fill: Color,
    val amber: Color,
    val success: Color,
    val warning: Color,
    val separator: Color,
    val lcdBackground: Color,
    val lcdLit: Color
)

val LocalPoolPalette = staticCompositionLocalOf {
    PoolPalette(
        groupedBackground = Color(0xFFF2F2F7),
        card = Color.White,
        fill = Color(0xFFE5E5EA),
        amber = Color(0xFFFFBF00),
        success = Color(0xFF34C759),
        warning = Color(0xFFFF9500),
        separator = Color(0xFFC6C6C8),
        lcdBackground = Color(0xFF122417),
        lcdLit = Color(0xFF8CFF99)
    )
}

private val LightPalette = PoolPalette(
    groupedBackground = Color(0xFFF2F2F7),
    card = Color.White,
    fill = Color(0xFFE5E5EA),
    amber = Color(0xFFFFBF00),
    success = Color(0xFF34C759),
    warning = Color(0xFFFF9500),
    separator = Color(0xFFC6C6C8),
    lcdBackground = Color(0xFF122417),
    lcdLit = Color(0xFF8CFF99)
)

private val DarkPalette = PoolPalette(
    groupedBackground = Color(0xFF000000),
    card = Color(0xFF1C1C1E),
    fill = Color(0xFF2C2C2E),
    amber = Color(0xFFFFD60A),
    success = Color(0xFF30D158),
    warning = Color(0xFFFF9F0A),
    separator = Color(0xFF38383A),
    lcdBackground = Color(0xFF0B160E),
    lcdLit = Color(0xFF8CFF99)
)

private val Light = lightColorScheme(
    primary = Color(0xFF007AFF),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFD6E9FF),
    onPrimaryContainer = Color(0xFF003366),
    secondary = Color(0xFF5AC8FA),
    onSecondary = Color.White,
    tertiary = Color(0xFFFF9500),
    onTertiary = Color.White,
    background = Color(0xFFF2F2F7),
    onBackground = Color(0xFF000000),
    surface = Color.White,
    onSurface = Color(0xFF000000),
    surfaceVariant = Color(0xFFE5E5EA),
    onSurfaceVariant = Color(0xFF8E8E93),
    outline = Color(0xFFC6C6C8),
    error = Color(0xFFFF3B30),
    onError = Color.White
)

private val Dark = darkColorScheme(
    primary = Color(0xFF0A84FF),
    onPrimary = Color.White,
    primaryContainer = Color(0xFF0A3A66),
    onPrimaryContainer = Color(0xFFD6E9FF),
    secondary = Color(0xFF64D2FF),
    onSecondary = Color.Black,
    tertiary = Color(0xFFFF9F0A),
    onTertiary = Color.Black,
    background = Color(0xFF000000),
    onBackground = Color.White,
    surface = Color(0xFF1C1C1E),
    onSurface = Color.White,
    surfaceVariant = Color(0xFF2C2C2E),
    onSurfaceVariant = Color(0xFF8E8E93),
    outline = Color(0xFF38383A),
    error = Color(0xFFFF453A),
    onError = Color.White
)

private val PoolTypography = Typography(
    headlineLarge = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 32.sp, lineHeight = 38.sp),
    headlineMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 26.sp, lineHeight = 32.sp),
    headlineSmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 22.sp, lineHeight = 28.sp),
    titleLarge = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 20.sp, lineHeight = 26.sp),
    titleMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 17.sp, lineHeight = 22.sp),
    titleSmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, lineHeight = 20.sp),
    bodyLarge = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Normal, fontSize = 17.sp, lineHeight = 22.sp),
    bodyMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Normal, fontSize = 15.sp, lineHeight = 20.sp),
    bodySmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Normal, fontSize = 13.sp, lineHeight = 18.sp),
    labelLarge = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Medium, fontSize = 15.sp, lineHeight = 20.sp),
    labelMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Medium, fontSize = 12.sp, lineHeight = 16.sp),
    labelSmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Medium, fontSize = 11.sp, lineHeight = 14.sp)
)

private val PoolShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(16.dp),
    extraLarge = RoundedCornerShape(20.dp)
)

@Composable
fun PoolTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    CompositionLocalProvider(LocalPoolPalette provides if (dark) DarkPalette else LightPalette) {
        MaterialTheme(
            colorScheme = if (dark) Dark else Light,
            typography = PoolTypography,
            shapes = PoolShapes,
            content = content
        )
    }
}

object PoolTint {
    val blue = Color(0xFF007AFF)
    val orange = Color(0xFFFF9500)
    val pink = Color(0xFFFF2D55)
    val cyan = Color(0xFF32ADE6)
    val yellow = Color(0xFFFFCC00)
    val green = Color(0xFF34C759)
    val mint = Color(0xFF00C7BE)
    val teal = Color(0xFF30B0C7)
    val indigo = Color(0xFF5856D6)
}
