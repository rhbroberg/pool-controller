package com.rhbroberg.poolstatus.ui

import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.automirrored.filled.ListAlt
import androidx.compose.material.icons.filled.SettingsRemote
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.rhbroberg.poolstatus.SiteSession
import com.rhbroberg.poolstatus.core.WaterBody
import kotlinx.coroutines.launch

@Composable
fun PoolStatusRoot(session: SiteSession) {
    val openId by session.openId.collectAsState()
    val addingSite by session.addingSite.collectAsState()
    val authTick = session.store?.auth?.revision?.collectAsState()?.value
    @Suppress("UNUSED_VARIABLE")
    val observedAuth = authTick

    LaunchedEffect(session.pendingGuest) {
        session.pendingGuest?.let { link ->
            val _ = runCatching { session.open(link) }
            session.pendingGuest = null
        }
    }

    SetpointSaves.error.value?.let { message ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { SetpointSaves.error.value = null },
            title = { Text("Couldn’t save the setpoint") },
            text = { Text(message) },
            confirmButton = {
                androidx.compose.material3.TextButton(onClick = { SetpointSaves.error.value = null }) { Text("OK") }
            }
        )
    }

    when {
        addingSite -> AddSiteScreen(session, onDone = {
            session.setAddingSite(false)
        }, onCancel = {
            session.setAddingSite(false)
        })
        openId == null -> SitesScreen(session, onAdd = { session.setAddingSite(true) })
        session.store?.auth?.commissioning != null -> CommissioningScreen(session)
        session.store?.auth?.credentials == null -> SignInScreen(session)
        else -> SiteNav(session)
    }
}

@Composable
private fun SiteNav(session: SiteSession) {
    val nav = rememberNavController()
    val store = session.store ?: return
    val state by store.state.collectAsState()
    val scope = rememberCoroutineScope()
    val backStack by nav.currentBackStackEntryAsState()
    val route = backStack?.destination?.route

    LaunchedEffect(store) {
        store.start(scope, reconnectSeconds = 30)
        store.refresh()
    }
    LaunchedEffect(session.pendingCallback) {
        session.pendingCallback?.let {
            store.auth.completeSignIn(it)
            session.pendingCallback = null
        }
    }

    fun openTab(destination: String) {
        nav.navigate(destination) {
            popUpTo(nav.graph.findStartDestination().id) { saveState = true }
            launchSingleTop = true
            restoreState = true
        }
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        bottomBar = {
            if (state.readings.isNotEmpty()) {
                NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
                    val colors = NavigationBarItemDefaults.colors(
                        selectedIconColor = MaterialTheme.colorScheme.primary,
                        selectedTextColor = MaterialTheme.colorScheme.primary,
                        unselectedIconColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.7f),
                        unselectedTextColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.7f),
                        indicatorColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.12f)
                    )
                    NavigationBarItem(
                        selected = route == "equipment",
                        onClick = { openTab("equipment") },
                        icon = { Icon(Icons.Default.Tune, contentDescription = "Equipment") },
                        label = { Text("Equipment", maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 11.sp) },
                        colors = colors
                    )
                    NavigationBarItem(
                        selected = route == "panel",
                        onClick = { openTab("panel") },
                        icon = { Icon(Icons.Default.SettingsRemote, contentDescription = "Remote Menu") },
                        label = { Text("Remote Menu", maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 11.sp) },
                        colors = colors
                    )
                    NavigationBarItem(
                        selected = route == "events",
                        onClick = { openTab("events") },
                        icon = { Icon(Icons.AutoMirrored.Filled.ListAlt, contentDescription = "Event Log") },
                        label = { Text("Event Log", maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 11.sp) },
                        colors = colors
                    )
                    if (store.auth.isAdmin) {
                        NavigationBarItem(
                            selected = route == "maintenance",
                            onClick = { openTab("maintenance") },
                            icon = { Icon(Icons.Default.Build, contentDescription = "Maintenance") },
                            label = { Text("Maintenance", maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 11.sp) },
                            colors = colors
                        )
                    }
                }
            }
        }
    ) { padding ->
        NavHost(navController = nav, startDestination = "home", modifier = Modifier.padding(padding)) {
            composable("home") { DashboardScreen(session, nav) }
            composable("equipment") { EquipmentScreen(session, nav) }
            composable("panel") { PanelScreen(session, nav) }
            composable("events") { EventLogScreen(session, nav) }
            composable("maintenance") { MaintenanceScreen(session, nav) }
            composable("maintenance/logs") { ServerLogsScreen(session, nav) }
            composable("maintenance/backups") { DatabaseBackupsScreen(session, nav) }
            composable("settings") { SettingsScreen(session, nav) }
            composable("thermostat/{water}") { entry ->
                ThermostatScreen(session, WaterBody.valueOf(entry.arguments?.getString("water")!!.uppercase()), nav)
            }
            composable("history/{water}") { entry ->
                HistoryScreen(session, entry.arguments?.getString("water") ?: "pool", nav)
            }
            composable("salt") { HistoryScreen(session, "salt", nav) }
            composable("accounts") { AccountsScreen(session, nav) }
            composable("estimates") { HeatingEstimatesScreen(session, nav) }
            composable("reprocess") { ReprocessScreen(session, nav) }
            composable("signin-settings") { SignInSettingsScreen(session, nav) }
            composable("change-password") { ChangePasswordScreen(session, nav) }
            composable("site-editor") { SiteEditorScreen(session, nav) }
        }
    }
}
