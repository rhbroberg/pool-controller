package com.rhbroberg.poolstatus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Air
import androidx.compose.material.icons.filled.Bathtub
import androidx.compose.material.icons.filled.BubbleChart
import androidx.compose.material.icons.filled.Celebration
import androidx.compose.material.icons.filled.Cloud
import androidx.compose.material.icons.filled.Cyclone
import androidx.compose.material.icons.filled.Grain
import androidx.compose.material.icons.filled.Light
import androidx.compose.material.icons.filled.Lightbulb
import androidx.compose.material.icons.filled.LocalFireDepartment
import androidx.compose.material.icons.filled.Pool
import androidx.compose.material.icons.filled.Thunderstorm
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.filled.WaterDrop
import androidx.compose.material.icons.filled.WbCloudy
import androidx.compose.material.icons.filled.WbSunny
import androidx.compose.material.icons.outlined.AcUnit
import androidx.compose.material.icons.outlined.Air
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.material.icons.outlined.Light
import androidx.compose.material.icons.outlined.Lightbulb
import androidx.compose.material.icons.outlined.Thermostat
import androidx.compose.material.icons.outlined.WaterDrop
import androidx.compose.material.icons.outlined.WbSunny
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rhbroberg.poolstatus.core.EquipmentControl
import com.rhbroberg.poolstatus.core.EventKind
import com.rhbroberg.poolstatus.core.PoolTask
import com.rhbroberg.poolstatus.core.ReadingName
import com.rhbroberg.poolstatus.core.WeatherCondition

val CardCorner = 16.dp
val TileCorner = 14.dp
val PageMaxWidth = 640.dp

@Composable
fun poolCardColor() = LocalPoolPalette.current.card

@Composable
fun PoolCard(
    modifier: Modifier = Modifier,
    corner: Dp = CardCorner,
    contentPadding: PaddingValues = PaddingValues(14.dp),
    content: @Composable ColumnScope.() -> Unit
) {
    Column(
        modifier
            .clip(RoundedCornerShape(corner))
            .background(poolCardColor())
            .padding(contentPadding),
        content = content
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PoolTopBar(
    title: @Composable () -> Unit,
    navigationIcon: @Composable () -> Unit = {},
    actions: @Composable RowScope.() -> Unit = {}
) {
    TopAppBar(
        title = title,
        navigationIcon = navigationIcon,
        actions = actions,
        colors = TopAppBarDefaults.topAppBarColors(
            containerColor = MaterialTheme.colorScheme.background,
            titleContentColor = MaterialTheme.colorScheme.onBackground,
            navigationIconContentColor = MaterialTheme.colorScheme.primary,
            actionIconContentColor = MaterialTheme.colorScheme.primary
        )
    )
}

@Composable
fun ControlSection(
    title: String,
    modifier: Modifier = Modifier,
    trailing: @Composable (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit
) {
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            trailing?.invoke()
        }
        content()
    }
}

@Composable
fun AccessNote(text: String = "View only. Your account can see equipment but not change it.") {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Icon(Icons.Default.Visibility, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(16.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
fun IconBadge(
    icon: ImageVector,
    tint: Color,
    active: Boolean,
    modifier: Modifier = Modifier,
    size: Dp = 36.dp
) {
    Box(
        modifier
            .size(size)
            .clip(RoundedCornerShape(9.dp))
            .background(if (active) tint else tint.copy(alpha = 0.15f)),
        contentAlignment = Alignment.Center
    ) {
        Icon(icon, contentDescription = null, tint = if (active) Color.White else tint, modifier = Modifier.size(20.dp))
    }
}

@Composable
fun DashboardLinkRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
    modifier: Modifier = Modifier,
    value: String? = null,
    onClick: () -> Unit
) {
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(TileCorner))
            .background(poolCardColor())
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            Modifier.size(36.dp).clip(RoundedCornerShape(9.dp)).background(MaterialTheme.colorScheme.primary),
            contentAlignment = Alignment.Center
        ) {
            Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(20.dp))
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleSmall)
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (value != null) {
            Text(value, style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(end = 6.dp))
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
fun CheckSystemBar(modifier: Modifier = Modifier) {
    val amber = LocalPoolPalette.current.amber
    Row(
        modifier
            .fillMaxWidth()
            .background(amber)
            .padding(vertical = 10.dp)
            .testTag("check-system"),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(Icons.Default.Warning, contentDescription = null, tint = Color.Black, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(8.dp))
        Text("Check System", color = Color.Black, fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
    }
}

@Composable
fun OfflineBanner(
    host: String,
    reason: String?,
    retrying: Boolean,
    onRetry: () -> Unit,
    onChange: () -> Unit
) {
    PoolCard(Modifier.fillMaxWidth(), contentPadding = PaddingValues(12.dp)) {
        Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(Icons.Default.Warning, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 2.dp).size(20.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("Can’t reach $host", style = MaterialTheme.typography.titleSmall)
                if (retrying) {
                    Text("Reconnecting…", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                reason?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
        }
        Spacer(Modifier.height(10.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
            OutlinedButton(onClick = onChange, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) { Text("Change") }
            if (retrying) {
                CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
            } else {
                Button(onClick = onRetry, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) { Text("Retry") }
            }
        }
    }
}

@Composable
fun ErrorCard(message: String) {
    PoolCard(Modifier.fillMaxWidth()) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.Warning, contentDescription = null, tint = LocalPoolPalette.current.warning)
            Text(message, color = LocalPoolPalette.current.warning, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
fun SectionLabel(text: String) {
    Text(
        text.uppercase(),
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(start = 4.dp, top = 8.dp, bottom = 4.dp)
    )
}

@Composable
fun GroupedBlock(content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(CardCorner))
            .background(poolCardColor())
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
        content = content
    )
}

fun PoolTask.tint(): Color = when (this) {
    PoolTask.POOL -> PoolTint.blue
    PoolTask.SPA_PREHEAT -> PoolTint.orange
    PoolTask.SPA_PARTY -> PoolTint.pink
}

fun PoolTask.icon(): ImageVector = when (this) {
    PoolTask.POOL -> Icons.Default.Pool
    PoolTask.SPA_PREHEAT -> Icons.Outlined.Thermostat
    PoolTask.SPA_PARTY -> Icons.Default.Celebration
}

fun EquipmentControl.tint(): Color = when (name) {
    ReadingName.heatPump -> PoolTint.pink
    ReadingName.heater -> PoolTint.orange
    ReadingName.filter -> PoolTint.blue
    ReadingName.spaFilter -> PoolTint.cyan
    ReadingName.lights -> PoolTint.yellow
    ReadingName.yardLights -> PoolTint.green
    ReadingName.blower -> PoolTint.mint
    ReadingName.superchlorinate -> PoolTint.teal
    else -> PoolTint.blue
}

fun EquipmentControl.icon(on: Boolean): ImageVector = when (name) {
    ReadingName.heatPump -> if (on) Icons.Filled.Air else Icons.Outlined.Air
    ReadingName.heater -> Icons.Default.LocalFireDepartment
    ReadingName.filter -> Icons.Default.Cyclone
    ReadingName.spaFilter -> Icons.Default.Bathtub
    ReadingName.lights -> if (on) Icons.Filled.Lightbulb else Icons.Outlined.Lightbulb
    ReadingName.yardLights -> if (on) Icons.Filled.Light else Icons.Outlined.Light
    ReadingName.blower -> Icons.Default.Air
    ReadingName.superchlorinate -> Icons.Default.BubbleChart
    else -> Icons.Default.WaterDrop
}

fun EventKind.tint(): Color = when (this) {
    EventKind.EQUIPMENT -> PoolTint.blue
    EventKind.READINGS -> PoolTint.teal
    EventKind.KEYPAD -> PoolTint.indigo
    EventKind.ACTIONS -> PoolTint.green
    EventKind.PROTOCOL_ERRORS -> PoolTint.orange
}

fun weatherIcon(condition: WeatherCondition?): ImageVector = when (condition) {
    WeatherCondition.SUNNY -> Icons.Filled.WbSunny
    WeatherCondition.PARTLY_CLOUDY -> Icons.Filled.WbCloudy
    WeatherCondition.CLOUDY -> Icons.Filled.Cloud
    WeatherCondition.FOG -> Icons.Outlined.Cloud
    WeatherCondition.RAIN -> Icons.Filled.Grain
    WeatherCondition.SNOW -> Icons.Outlined.AcUnit
    WeatherCondition.STORM -> Icons.Filled.Thunderstorm
    null -> Icons.Outlined.WbSunny
}

@Composable
fun TileSurface(
    on: Boolean,
    running: Boolean,
    tint: Color,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit
) {
    val shape = RoundedCornerShape(TileCorner)
    Box(
        modifier
            .clip(shape)
            .background(if (running) tint.copy(alpha = 0.16f) else poolCardColor())
            .then(if (on) Modifier.border(1.5.dp, tint.copy(alpha = 0.55f), shape) else Modifier)
    ) { content() }
}

@Composable
fun PrimaryWideButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true
) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.fillMaxWidth().height(48.dp),
        shape = RoundedCornerShape(12.dp),
        colors = ButtonDefaults.buttonColors()
    ) { Text(text, fontWeight = FontWeight.SemiBold) }
}

fun Modifier.pageWidth(): Modifier = this.widthIn(max = PageMaxWidth).fillMaxWidth()
