package com.rhbroberg.poolstatus.ui

import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.SettingsRemote
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.rhbroberg.poolstatus.SiteSession
import com.rhbroberg.poolstatus.core.Connection
import com.rhbroberg.poolstatus.core.WaterBody
import kotlinx.coroutines.launch

@Composable
fun PoolStatusRoot(session: SiteSession) {
    val openId by session.openId.collectAsState()
    val addingSite by session.addingSite.collectAsState()
    val authTick = session.store?.auth?.revision?.collectAsState()?.value
    var adding by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    @Suppress("UNUSED_VARIABLE")
    val observedAuth = authTick

    LaunchedEffect(session.pendingGuest) {
        session.pendingGuest?.let { link ->
            runCatching { session.open(link) }
            session.pendingGuest = null
        }
    }

    when {
        adding || addingSite -> AddSiteScreen(session, onDone = {
            adding = false
            session.setAddingSite(false)
        }, onCancel = {
            adding = false
            session.setAddingSite(false)
        })
        openId == null -> SitesScreen(session, onAdd = { adding = true })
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
    var tab by remember { mutableIntStateOf(0) }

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

    Scaffold(
        bottomBar = {
            if (state.readings.isNotEmpty()) {
                NavigationBar {
                    NavigationBarItem(selected = tab == 0, onClick = { tab = 0; nav.navigate("home") { popUpTo("home") } },
                        icon = { Icon(Icons.Default.Tune, contentDescription = "Pool") }, label = { Text("Pool") })
                    NavigationBarItem(selected = tab == 1, onClick = { tab = 1; nav.navigate("equipment") },
                        icon = { Icon(Icons.Default.Tune, contentDescription = "Equipment") }, label = { Text("Equipment") })
                    NavigationBarItem(selected = tab == 2, onClick = { tab = 2; nav.navigate("panel") },
                        icon = { Icon(Icons.Default.SettingsRemote, contentDescription = "Remote Menu") }, label = { Text("Remote Menu") })
                    NavigationBarItem(selected = tab == 3, onClick = { tab = 3; nav.navigate("events") },
                        icon = { Icon(Icons.Default.List, contentDescription = "Event Log") }, label = { Text("Event Log") })
                    if (store.auth.isAdmin) {
                        NavigationBarItem(selected = tab == 4, onClick = { tab = 4; nav.navigate("maintenance") },
                            icon = { Icon(Icons.Default.Build, contentDescription = "Maintenance") }, label = { Text("Maintenance") })
                    }
                }
            }
        }
    ) { padding ->
        NavHost(navController = nav, startDestination = "home", modifier = Modifier.padding(padding)) {
            composable("home") { DashboardScreen(session, nav) }
            composable("equipment") { EquipmentScreen(session, nav) }
            composable("panel") { PanelScreen(session) }
            composable("events") { EventLogScreen(session) }
            composable("maintenance") { MaintenanceScreen(session, nav) }
            composable("settings") { SettingsScreen(session, nav) }
            composable("thermostat/{water}") { entry ->
                ThermostatScreen(session, WaterBody.valueOf(entry.arguments?.getString("water")!!.uppercase()))
            }
            composable("history/{water}") { entry ->
                HistoryScreen(session, entry.arguments?.getString("water") ?: "pool")
            }
            composable("salt") { HistoryScreen(session, "salt") }
            composable("accounts") { AccountsScreen(session) }
            composable("estimates") { HeatingEstimatesScreen(session) }
            composable("reprocess") { ReprocessScreen(session) }
            composable("signin-settings") { SignInSettingsScreen(session) }
            composable("change-password") { ChangePasswordScreen(session) }
            composable("site-editor") { SiteEditorScreen(session) }
        }
    }
}
