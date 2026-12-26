package com.rhbroberg.poolstatus.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val Light = lightColorScheme(
    primary = Color(0xFF0277BD),
    secondary = Color(0xFF00838F),
    tertiary = Color(0xFFEF6C00)
)

private val Dark = darkColorScheme(
    primary = Color(0xFF4FC3F7),
    secondary = Color(0xFF4DD0E1),
    tertiary = Color(0xFFFFB74D)
)

@Composable
fun PoolTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) Dark else Light, content = content)
}
