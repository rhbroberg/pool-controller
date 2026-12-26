package com.rhbroberg.poolstatus.ui

import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.Pool
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavController
import com.rhbroberg.poolstatus.BuildConfig
import com.rhbroberg.poolstatus.SiteSession
import com.rhbroberg.poolstatus.core.AccountExpiry
import com.rhbroberg.poolstatus.core.AccountRole
import com.rhbroberg.poolstatus.core.Connection
import com.rhbroberg.poolstatus.core.EquipmentControl
import com.rhbroberg.poolstatus.core.EventKind
import com.rhbroberg.poolstatus.core.EventLogModel
import com.rhbroberg.poolstatus.core.GuestLink
import com.rhbroberg.poolstatus.core.HeatingDevice
import com.rhbroberg.poolstatus.core.HeatingRules
import com.rhbroberg.poolstatus.core.HistoryResponse
import com.rhbroberg.poolstatus.core.IPv4Network
import com.rhbroberg.poolstatus.core.NetworkScanner
import com.rhbroberg.poolstatus.core.PanelKey
import com.rhbroberg.poolstatus.core.PanelModel
import com.rhbroberg.poolstatus.core.PasswordRules
import com.rhbroberg.poolstatus.core.PoolTask
import com.rhbroberg.poolstatus.core.ReadingName
import com.rhbroberg.poolstatus.core.ServerAddress
import com.rhbroberg.poolstatus.core.SignInChoices
import com.rhbroberg.poolstatus.core.SiteStore
import com.rhbroberg.poolstatus.core.StatusClient
import com.rhbroberg.poolstatus.core.WaterBody
import com.rhbroberg.poolstatus.core.WaterMode
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@Composable
fun SiteTitleMenu(session: SiteSession) {
    var open by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { open = true }, modifier = Modifier.testTag("pool-menu")) {
            Text(session.openSite?.name ?: "Pool")
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            session.sites.sites.forEach { site ->
                DropdownMenuItem(text = { Text(if (site.id == session.openSite?.id) "✓ ${site.name}" else site.name) }, onClick = {
                    open = false
                    session.open(site)
                })
            }
            DropdownMenuItem(text = { Text("Add Site…") }, onClick = {
                open = false
                session.setAddingSite(true)
            })
            DropdownMenuItem(text = { Text("All Sites") }, onClick = {
                open = false
                session.close()
            })
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SitesScreen(session: SiteSession, onAdd: () -> Unit) {
    var editing by remember { mutableStateOf<com.rhbroberg.poolstatus.core.Site?>(null) }
    Scaffold(topBar = { TopAppBar(title = { Text("Pools") }, actions = { TextButton(onClick = onAdd) { Text("Add Site") } }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState())) {
            if (session.sites.sites.isEmpty()) {
                Text("No Pools Yet", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.testTag("no-pools"))
                Text("Add the server attached to your pool controller to get started, or scan the guest QR code an admin shared with you.")
                Spacer(Modifier.height(12.dp))
                Button(onClick = onAdd, modifier = Modifier.testTag("add-site")) { Text("Add Site") }
                Button(onClick = { session.setAddingSite(true) }, modifier = Modifier.testTag("scan-guest")) { Text("Scan a Guest QR Code") }
            } else {
                session.sites.sites.forEach { site ->
                    val signed = session.sites.signIns[site.id]
                    Card(Modifier.fillMaxWidth().padding(vertical = 6.dp).clickable { session.open(site) }.testTag("site-${site.name}")) {
                        Column(Modifier.padding(16.dp)) {
                            Text(site.name, fontWeight = FontWeight.SemiBold)
                            Text(ServerAddress.display(site.address), color = MaterialTheme.colorScheme.secondary)
                            Text(if (signed != null) "Signed in as ${signed.name}" else "Signed out")
                            Row {
                                TextButton(onClick = { editing = site }) { Text("Edit") }
                                TextButton(onClick = { session.sites.remove(site) }) { Text("Remove") }
                            }
                        }
                    }
                }
            }
        }
    }
    editing?.let { site ->
        var name by remember { mutableStateOf(site.name) }
        var address by remember { mutableStateOf(site.address) }
        AlertDialog(onDismissRequest = { editing = null }, confirmButton = {
            TextButton(onClick = {
                session.sites.update(site.copy(name = name, address = address))
                editing = null
            }) { Text("Save") }
        }, title = { Text("Edit Pool") }, text = {
            Column {
                OutlinedTextField(name, { name = it }, label = { Text("Name") })
                OutlinedTextField(address, { address = it }, label = { Text("Address") })
            }
        })
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AddSiteScreen(session: SiteSession, onDone: () -> Unit, onCancel: () -> Unit) {
    var name by remember { mutableStateOf("") }
    var address by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var scanningCode by remember { mutableStateOf(false) }
    var scanningNetwork by remember { mutableStateOf(false) }
    var guestLink by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()

    fun connect(to: String = address) {
        scope.launch {
            busy = true
            error = null
            runCatching { session.add(name, to) }
                .onSuccess { session.open(it); onDone() }
                .onFailure { error = it.message ?: "Couldn’t reach ${ServerAddress.display(to)}." }
            busy = false
        }
    }

    fun openGuest(raw: String) {
        val link = GuestLink.parse(raw)
        if (link == null) error = "That isn’t a guest link."
        else scope.launch {
            busy = true
            runCatching { session.open(link) }.onFailure { error = it.message }.onSuccess { onDone() }
            busy = false
        }
    }

    if (scanningCode) {
        QrScanScreen(onFound = { link ->
            scanningCode = false
            scope.launch {
                busy = true
                runCatching { session.open(link) }.onFailure { error = it.message }.onSuccess { onDone() }
                busy = false
            }
        }, onCancel = { scanningCode = false })
        return
    }
    if (scanningNetwork) {
        NetworkScanScreen(onChoose = { found ->
            scanningNetwork = false
            address = found
            connect(found)
        }, onCancel = { scanningNetwork = false })
        return
    }

    Scaffold(
        topBar = { TopAppBar(title = { Text("Add a pool") }, navigationIcon = { TextButton(onClick = onCancel) { Text("Cancel") } }) },
        bottomBar = {
            Button(
                onClick = { connect() },
                enabled = !busy && address.isNotBlank(),
                modifier = Modifier.fillMaxWidth().padding(16.dp).navigationBarsPadding().imePadding().testTag("connect")
            ) { Text(if (busy) "Connecting…" else "Connect") }
        }
    ) { padding ->
        Column(
            Modifier.padding(padding).padding(16.dp).imePadding().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Icon(Icons.Default.Pool, contentDescription = null, modifier = Modifier.size(48.dp), tint = MaterialTheme.colorScheme.primary)
            Text("Find the server attached to the pool controller on this phone’s Wi‑Fi network, or enter its address.")
            Button(onClick = { scanningCode = true }, enabled = !busy, modifier = Modifier.testTag("scan-qr")) { Text("Scan a Guest QR Code") }
            Text("An admin’s guest QR code adds the pool and signs you in, all at once.")
            OutlinedTextField(guestLink, { guestLink = it }, label = { Text("Guest QR / join link") }, modifier = Modifier.fillMaxWidth().testTag("guest-link"))
            Button(onClick = { openGuest(guestLink) }, enabled = !busy && guestLink.isNotBlank()) { Text("Open Guest Link") }
            OutlinedTextField(name, { name = it }, label = { Text("Name") }, placeholder = { Text(SiteStore.DEFAULT_NAME) }, modifier = Modifier.fillMaxWidth().testTag("site-name"))
            OutlinedTextField(address, { address = it }, label = { Text("Address") }, placeholder = { Text("192.168.1.20:3000") }, modifier = Modifier.fillMaxWidth().testTag("site-address"))
            Button(onClick = { scanningNetwork = true }, enabled = !busy, modifier = Modifier.testTag("search-network")) { Text("Search My Network") }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag("add-error")) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SignInScreen(session: SiteSession) {
    val store = session.store ?: return
    var name by remember { mutableStateOf(session.openSite?.accountName.orEmpty()) }
    var password by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var choices by remember { mutableStateOf(SignInChoices.passwordOnly) }
    var guest by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    LaunchedEffect(store) { choices = store.auth.signInChoices() ?: SignInChoices.passwordOnly }
    Scaffold(topBar = {
        TopAppBar(title = { Text(session.openSite?.name ?: "Pool") }, navigationIcon = {
            TextButton(onClick = { session.close() }) { Text("Pools") }
        })
    }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(ServerAddress.display(store.state.value.serverAddress))
            if (store.auth.signInExpired) Text("Your sign-in is no longer valid. Sign in again.", color = Color(0xFFEF6C00))
            OutlinedTextField(guest, { guest = it }, label = { Text("Guest QR / join link") }, modifier = Modifier.fillMaxWidth())
            Button(onClick = {
                val link = GuestLink.parse(guest) ?: return@Button
                scope.launch {
                    if (link.code != null) runCatching { store.auth.signInAsGuest(link.name, link.code) }.onFailure { error = it.message }
                    else name = link.name
                }
            }) { Text("Sign In with QR Code") }
            if (choices.passwordSignIn) {
                OutlinedTextField(name, { name = it }, label = { Text("Account Name") }, modifier = Modifier.fillMaxWidth().testTag("account-name"))
                OutlinedTextField(password, { password = it }, label = { Text("Password") }, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth().testTag("password"))
                Button(onClick = {
                    scope.launch {
                        error = null
                        runCatching { store.auth.signIn(name.trim(), password) }.onFailure { error = it.message }
                    }
                }, modifier = Modifier.testTag("sign-in")) { Text("Sign In") }
            }
            choices.providers.forEach { provider ->
                OutlinedButton(onClick = {
                    CustomTabsIntent.Builder().build().launchUrl(context, Uri.parse(store.client.signInUrl(provider.id)))
                }) { Text("Sign in with ${provider.displayName}") }
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CommissioningScreen(session: SiteSession) {
    val store = session.store ?: return
    val guest = if (store.auth.commissioningGuest) store.auth.commissioning?.name else null
    var name by remember { mutableStateOf(guest.orEmpty()) }
    var password by remember { mutableStateOf("") }
    var confirmation by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val problem = PasswordRules.problem(password, confirmation)
        ?: if (guest == null && name.trim().equals("admin", true)) "Choose an account name other than admin." else null
    Scaffold(topBar = { TopAppBar(title = { Text(if (guest != null) "Choose a Password" else "Set Up Admin") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (guest == null) OutlinedTextField(name, { name = it }, label = { Text("Account Name") }, modifier = Modifier.fillMaxWidth())
            else Text("Signed in as $guest")
            OutlinedTextField(password, { password = it }, label = { Text("Password") }, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
            OutlinedTextField(confirmation, { confirmation = it }, label = { Text("Confirm Password") }, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
            problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            Button(onClick = {
                scope.launch {
                    runCatching { store.auth.commission(guest ?: name.trim(), password) }.onFailure { error = it.message }
                }
            }, enabled = PasswordRules.acceptable(password, confirmation) && problem == null) { Text("Save") }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DashboardScreen(session: SiteSession, nav: NavController) {
    val store = session.store ?: return
    val state by store.state.collectAsState()
    val scope = rememberCoroutineScope()
    var estimateOpen by remember { mutableStateOf(false) }
    var scheduleOpen by remember { mutableStateOf(false) }
    Scaffold(topBar = {
        TopAppBar(
            title = { SiteTitleMenu(session) },
            navigationIcon = { TextButton(onClick = { session.close() }) { Text("Pools") } },
            actions = {
                IconButton(onClick = { nav.navigate("settings") }, modifier = Modifier.testTag("settings")) { Icon(Icons.Default.AccountCircle, contentDescription = "Settings") }
            }
        )
    }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (state.needsAttention) Text("Check System", color = Color(0xFFEF6C00), fontWeight = FontWeight.Bold, modifier = Modifier.testTag("check-system"))
            if (state.connection == Connection.DISCONNECTED) {
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp)) {
                        Text("Can’t reach ${ServerAddress.display(state.serverAddress)}")
                        state.connectionFailure?.let { Text(it) }
                        Row {
                            TextButton(onClick = { scope.launch { store.refresh() } }) { Text("Retry") }
                            TextButton(onClick = { nav.navigate("settings") }) { Text("Change") }
                        }
                    }
                }
            }
            state.errorMessage?.let { Text(it, color = Color(0xFFEF6C00)) }
            if (state.readings.isEmpty() && state.connection == Connection.CONNECTING) {
                CircularProgressIndicator()
                Text("Connecting…")
            } else if (state.readings.isEmpty() && state.isConnected) {
                Text("No Readings")
            } else if (state.readings.isNotEmpty()) {
                Card(Modifier.fillMaxWidth()) {
                    Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
                        WaterBody.entries.forEach { body ->
                            val reading = state.measurement(body.temperatureName)
                            Column(Modifier.weight(1f).clickable { nav.navigate("thermostat/${body.name.lowercase()}") }.testTag("temp-${body.name.lowercase()}")) {
                                Text(reading.title, color = MaterialTheme.colorScheme.primary, modifier = Modifier.clickable { nav.navigate("history/${body.name.lowercase()}") }.testTag("history-${body.name.lowercase()}"))
                                Text(reading.value, fontSize = 36.sp, fontWeight = FontWeight.SemiBold, color = if (reading.isDimmed) Color.Gray else Color.Unspecified)
                                state.heating?.heating(body)?.let { heat ->
                                    Text("→ ${heat.setpoint}°" + (heat.readyText?.let { "  $it" } ?: ""))
                                }
                            }
                        }
                    }
                    Text(
                        if (state.isLive) "Live" else "Updated ${state.lastRefresh ?: ""}",
                        modifier = Modifier.padding(start = 16.dp, bottom = 8.dp),
                        style = MaterialTheme.typography.bodySmall
                    )
                }
                state.weather?.summary?.let { weather ->
                    Text("${weather.title}  ${weather.highLow}" + (weather.rainChance?.let { "  $it% rain" } ?: ""))
                }
                Text("Tasks", style = MaterialTheme.typography.titleMedium)
                if (!store.auth.canControl) Text("View only. Your account can see equipment but not change it.")
                val tasks = state.tasks
                if (tasks == null) {
                    Text("This server doesn’t offer tasks yet. Use Equipment below.")
                } else {
                    PoolTask.entries.forEach { task ->
                        val pending = state.pendingTasks[task]
                        val scheduled = if (task == PoolTask.SPA_PREHEAT && !tasks.isOn(task)) tasks.scheduledPreheat else null
                        val shownOn = pending ?: (tasks.isOn(task) || scheduled != null)
                        Card(Modifier.fillMaxWidth().testTag("task-${task.rawValue}")) {
                            Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(task.title, fontWeight = FontWeight.SemiBold)
                                    Text(
                                        when {
                                            pending != null -> if (pending) "Turning on…" else "Turning off…"
                                            scheduled != null -> "Scheduled · ${scheduled.readyText()}"
                                            tasks.isOn(task) -> "On"
                                            else -> task.summary
                                        }
                                    )
                                    scheduled?.let { Text(it.startText()) }
                                    if (task == PoolTask.SPA_PREHEAT && !tasks.isOn(task)) {
                                        TextButton(onClick = { scheduleOpen = true }) { Text(if (scheduled == null) "Ready At…" else "Change Time…") }
                                    }
                                }
                                Switch(checked = shownOn, onCheckedChange = { on ->
                                    scope.launch { store.setTask(task, on) }
                                }, enabled = store.auth.canControl && state.isConnected && pending == null)
                            }
                        }
                    }
                    if (tasks.dark || store.state.value.isOn(EquipmentControl.named(ReadingName.lights)!!) || store.state.value.isOn(EquipmentControl.named(ReadingName.yardLights)!!)) {
                        listOf(ReadingName.lights, ReadingName.yardLights).mapNotNull { EquipmentControl.named(it) }.forEach { control ->
                            if (tasks.dark || state.isOn(control)) {
                                Card(Modifier.fillMaxWidth()) {
                                    Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                                        Text(control.title, Modifier.weight(1f))
                                        Switch(checked = state.pending[control.name] ?: state.isOn(control), onCheckedChange = {
                                            scope.launch { store.setControl(control, it) }
                                        }, enabled = store.auth.canControl && state.isConnected)
                                    }
                                }
                            }
                        }
                    }
                }
                state.heating?.estimate?.takeIf { it.isShown }?.let { estimate ->
                    TextButton(onClick = { estimateOpen = true }) { Text(estimate.summary() ?: "Heating estimate") }
                }
            }
        }
    }
    if (estimateOpen) {
        val estimate = state.heating?.estimate
        AlertDialog(onDismissRequest = { estimateOpen = false }, confirmButton = { TextButton(onClick = { estimateOpen = false }) { Text("Close") } },
            title = { Text("Heating Estimate") }, text = { Text(estimate?.explanation ?: "") })
    }
    if (scheduleOpen) {
        AlertDialog(onDismissRequest = { scheduleOpen = false }, confirmButton = {
            TextButton(onClick = {
                scope.launch { store.setTask(PoolTask.SPA_PREHEAT, true, Instant.now().plusSeconds(3 * 3600)) }
                scheduleOpen = false
            }) { Text("Ready in 3 hours") }
        }, title = { Text("Spa Preheat") }, text = { Text("Start so the spa is ready later.") })
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EquipmentScreen(session: SiteSession, nav: NavController) {
    val store = session.store ?: return
    val state by store.state.collectAsState()
    val scope = rememberCoroutineScope()
    var confirmWater by remember { mutableStateOf<WaterMode?>(null) }
    var confirmControl by remember { mutableStateOf<Pair<EquipmentControl, Boolean>?>(null) }
    Scaffold(topBar = { TopAppBar(title = { Text("Equipment") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (!store.auth.canControl) Text("View only. Your account can see equipment but not change it.")
            EquipmentControl.Area.entries.forEach { area ->
                Text(area.title, style = MaterialTheme.typography.titleMedium)
                if (area == EquipmentControl.Area.CIRCULATION) {
                    Text("Water flow")
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        WaterMode.entries.forEach { mode ->
                            FilterChip(selected = (state.pendingWaterMode ?: state.waterMode) == mode, onClick = { confirmWater = mode }, label = { Text(mode.title) }, enabled = store.auth.canControl)
                        }
                    }
                    state.pendingWaterMode?.let { Text("Switching to ${it.title}…") }
                }
                EquipmentControl.controls(area).forEach { control ->
                    val on = state.pending[control.name] ?: state.isOn(control)
                    Card(Modifier.fillMaxWidth()) {
                        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(control.title)
                                Text(state.pending[control.name]?.let { control.pendingText(it) } ?: control.stateText(state.isOn(control)))
                            }
                            Switch(checked = on, onCheckedChange = { wanted ->
                                if (wanted && control.confirmOnTitle != null) confirmControl = control to true
                                else scope.launch { store.setControl(control, wanted) }
                            }, enabled = store.auth.canControl && state.isConnected)
                        }
                    }
                }
            }
            TextButton(onClick = { nav.navigate("salt") }) { Text("Salt  ${state.measurement(ReadingName.salt).value}") }
        }
    }
    confirmWater?.let { mode ->
        AlertDialog(onDismissRequest = { confirmWater = null }, confirmButton = {
            TextButton(onClick = { scope.launch { store.setWaterMode(mode) }; confirmWater = null }) { Text(mode.title) }
        }, dismissButton = { TextButton(onClick = { confirmWater = null }) { Text("Cancel") } },
            title = { Text("Change water flow to ${mode.title}?") },
            text = { Text("The controller steps the valves, which can take up to a minute.") })
    }
    confirmControl?.let { (control, on) ->
        AlertDialog(onDismissRequest = { confirmControl = null }, confirmButton = {
            TextButton(onClick = { scope.launch { store.setControl(control, on) }; confirmControl = null }) { Text(control.confirmOnAction ?: "OK") }
        }, dismissButton = { TextButton(onClick = { confirmControl = null }) { Text("Cancel") } },
            title = { Text(control.confirmOnTitle ?: "") }, text = { Text(control.confirmOnMessage ?: "") })
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ThermostatScreen(session: SiteSession, water: WaterBody) {
    val store = session.store ?: return
    val state by store.state.collectAsState()
    val heating = state.heating
    val range = heating?.range ?: 65..104
    var linked by remember { mutableStateOf(true) }
    var device by remember { mutableStateOf(HeatingDevice.HEATER1) }
    var draft by remember { mutableIntStateOf(heating?.setpoint(HeatingDevice.HEATER1, water) ?: 80) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    Scaffold(topBar = { TopAppBar(title = { Text("${water.title} Thermostat") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(state.measurement(water.temperatureName).value, fontSize = 48.sp)
            Text("$draft°", fontSize = 36.sp, fontWeight = FontWeight.Bold)
            Row {
                Button(onClick = { draft = (draft - 1).coerceIn(range) }) { Text("−") }
                Spacer(Modifier.width(16.dp))
                Button(onClick = { draft = (draft + 1).coerceIn(range) }) { Text("+") }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Keep heater and heat pump together")
                Switch(linked, { linked = it })
            }
            if (!linked) {
                Row {
                    HeatingDevice.entries.forEach { d ->
                        FilterChip(selected = device == d, onClick = { device = d; draft = heating?.setpoint(d, water) ?: draft }, label = { Text(d.title) })
                    }
                }
            }
            if (heating?.setpointsReachController == false) Text("These setpoints stay on the server until it can send them to the controller.")
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            Button(onClick = {
                scope.launch {
                    val targets = if (linked) HeatingDevice.entries.associate { it to draft }.let { map ->
                        // save per device
                        HeatingDevice.entries.forEach { d ->
                            runCatching { store.setSetpoints(mapOf(water to draft), d) }.onFailure { error = it.message }
                        }
                        Unit
                    } else runCatching { store.setSetpoints(mapOf(water to draft), device) }.onFailure { error = it.message }
                }
            }, enabled = store.auth.canControl) { Text("Save") }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HistoryScreen(session: SiteSession, water: String) {
    val store = session.store ?: return
    var range by remember { mutableStateOf("day") }
    var history by remember { mutableStateOf<HistoryResponse?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var scale by remember { mutableFloatStateOf(1f) }
    val names = when (water) {
        "salt" -> listOf(ReadingName.salt)
        "spa" -> listOf(ReadingName.spaTemperature, ReadingName.airTemperature)
        else -> listOf(ReadingName.poolTemperature, ReadingName.airTemperature)
    }
    LaunchedEffect(range, water) {
        val hours = when (range) { "week" -> 24 * 7; "month" -> 24 * 30; else -> 24 }
        val to = Instant.now()
        val from = to.minusSeconds(hours * 3600L)
        runCatching { store.client.fetchHistory(names, from, to, 2000) }
            .onSuccess { history = it; error = null }
            .onFailure { error = it.message }
    }
    Scaffold(topBar = { TopAppBar(title = { Text(if (water == "salt") "Salt" else "${water.replaceFirstChar { it.uppercase() }} Temperature") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp)) {
            Row {
                listOf("day", "week", "month").forEach { choice ->
                    FilterChip(selected = range == choice, onClick = { range = choice }, label = { Text(choice.replaceFirstChar { it.uppercase() }) }, modifier = Modifier.padding(end = 8.dp))
                }
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            val series = history?.series.orEmpty()
            Canvas(Modifier.fillMaxWidth().height(240.dp).pointerInput(Unit) {
                detectTransformGestures { _, _, zoom, _ -> scale = (scale * zoom).coerceIn(0.5f, 8f) }
            }.testTag("history-chart")) {
                val points = series.firstOrNull()?.points.orEmpty().mapNotNull { p -> p.value?.let { p.date to it } }
                if (points.size < 2) return@Canvas
                val minV = points.minOf { it.second }
                val maxV = points.maxOf { it.second }.coerceAtLeast(minV + 1)
                val path = Path()
                points.forEachIndexed { i, (_, v) ->
                    val x = size.width * i / (points.size - 1) * scale
                    val y = size.height - ((v - minV) / (maxV - minV) * size.height).toFloat()
                    if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
                }
                drawPath(path, Color(0xFF0277BD), style = Stroke(4f))
            }
            history?.series?.forEach { s ->
                Text("${s.name.displayName}: ${s.points.lastOrNull()?.value ?: "--"}")
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PanelScreen(session: SiteSession) {
    val store = session.store ?: return
    val model = remember { PanelModel() }
    var tick by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(store) {
        while (true) {
            model.refresh(store.client)
            tick++
            delay(1000)
        }
    }
    Scaffold(topBar = { TopAppBar(title = { Text("Panel Control") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            if (!store.auth.canControl) Text("View only. Your account can see equipment but not change it.")
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp)) {
                    (model.display?.lines ?: listOf("—", "—")).forEach {
                        Text(it.padEnd(20), fontFamily = FontFamily.Monospace, fontSize = 22.sp)
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
            Button(onClick = { scope.launch { model.press(PanelKey.MENU, store); tick++ } }, enabled = store.auth.canControl) { Text("Menu") }
            Row {
                listOf(PanelKey.LEFT, PanelKey.MINUS, PanelKey.PLUS, PanelKey.RIGHT).forEach { key ->
                    Button(onClick = { scope.launch { model.press(key, store); tick++ } }, enabled = store.auth.canControl, modifier = Modifier.padding(4.dp)) {
                        Text(key.label)
                    }
                }
            }
            model.errorMessage?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            model.recentPresses.forEach { Text("${it.first.label} ${it.second}") }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EventLogScreen(session: SiteSession) {
    val store = session.store ?: return
    val model = remember { EventLogModel() }
    var tick by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(store) {
        model.reload(store.client)
        model.loadUsers(store.client)
        store.onLiveEvent { model.ingest(it); tick++ }
        tick++
    }
    Scaffold(topBar = { TopAppBar(title = { Text("Event Log") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState())) {
            Row {
                EventKind.entries.forEach { kind ->
                    FilterChip(selected = kind in model.kinds, onClick = {
                        model.kinds = if (kind in model.kinds) model.kinds - kind else model.kinds + kind
                        scope.launch { model.reload(store.client); tick++ }
                    }, label = { Text(kind.title) }, modifier = Modifier.padding(end = 4.dp))
                }
            }
            model.errorMessage?.let { Text(it) }
            model.events.forEach { event ->
                Card(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                    Column(Modifier.padding(8.dp)) {
                        Text(event.summary)
                        Text("${event.user ?: "Controller"}  ${DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault()).format(event.timestamp)}", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
            if (!model.reachedEnd) Button(onClick = { scope.launch { model.loadMore(store.client); tick++ } }) { Text("More") }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(session: SiteSession, nav: NavController) {
    val store = session.store ?: return
    var info by remember { mutableStateOf<com.rhbroberg.poolstatus.core.SystemInfo?>(null) }
    LaunchedEffect(store) { info = store.systemInfo() }
    Scaffold(topBar = { TopAppBar(title = { Text("Settings") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Pool", style = MaterialTheme.typography.titleMedium)
            Text("${session.openSite?.name}  ${ServerAddress.display(store.state.value.serverAddress)}")
            TextButton(onClick = { nav.navigate("site-editor") }) { Text("Edit Pool") }
            Text("Account", style = MaterialTheme.typography.titleMedium)
            store.auth.credentials?.let { creds ->
                Text("Signed In  ${creds.name} · ${creds.role?.title ?: ""}")
                if (store.auth.hasPassword) TextButton(onClick = { nav.navigate("change-password") }) { Text("Change Password") }
                Button(onClick = { store.auth.signOut() }, modifier = Modifier.testTag("sign-out")) { Text("Sign Out") }
            }
            Text("You stay signed in to this pool on this phone until you sign out.")
            Text(com.rhbroberg.poolstatus.core.SystemInfo.aboutLine(BuildConfig.GIT_COMMIT, info))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SiteEditorScreen(session: SiteSession) {
    val site = session.openSite ?: return
    var name by remember { mutableStateOf(site.name) }
    var address by remember { mutableStateOf(site.address) }
    var error by remember { mutableStateOf<String?>(null) }
    Scaffold(topBar = { TopAppBar(title = { Text("Pool") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(name, { name = it }, label = { Text("Name") })
            OutlinedTextField(address, { address = it }, label = { Text("Address") })
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            Button(onClick = {
                runCatching { session.sites.update(site.copy(name = name, address = address)) }
                    .onFailure { error = it.message }
            }) { Text("Save") }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChangePasswordScreen(session: SiteSession) {
    val store = session.store ?: return
    var current by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var confirmation by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    Scaffold(topBar = { TopAppBar(title = { Text("Change Password") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(current, { current = it }, label = { Text("Current Password") }, visualTransformation = PasswordVisualTransformation())
            OutlinedTextField(password, { password = it }, label = { Text("New Password") }, visualTransformation = PasswordVisualTransformation())
            OutlinedTextField(confirmation, { confirmation = it }, label = { Text("Confirm") }, visualTransformation = PasswordVisualTransformation())
            PasswordRules.problem(password, confirmation)?.let { Text(it) }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            Button(onClick = {
                scope.launch { runCatching { store.auth.changePassword(current, password) }.onFailure { error = it.message } }
            }, enabled = PasswordRules.acceptable(password, confirmation)) { Text("Save") }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MaintenanceScreen(session: SiteSession, nav: NavController) {
    val store = session.store ?: return
    var settings by remember { mutableStateOf<com.rhbroberg.poolstatus.core.ServerSettings?>(null) }
    var jobs by remember { mutableStateOf(listOf<com.rhbroberg.poolstatus.core.MaintenanceJob>()) }
    var zip by remember { mutableStateOf("") }
    var message by remember { mutableStateOf<String?>(null) }
    var confirmReset by remember { mutableStateOf(false) }
    var confirmRestart by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(store) {
        runCatching { settings = store.serverSettings(); zip = settings?.location?.zipCode.orEmpty(); jobs = store.maintenanceJobs() }
            .onFailure { message = it.message }
    }
    Scaffold(topBar = { TopAppBar(title = { Text("Server Maintenance") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (store.auth.isAdmin) {
                Button(onClick = { nav.navigate("accounts") }) { Text("Accounts") }
                Text("Who can sign in, what each may do, and how they sign in.")
            }
            settings?.let { s ->
                Text("Location", style = MaterialTheme.typography.titleMedium)
                OutlinedTextField(zip, { zip = it }, label = { Text("ZIP Code") })
                Button(onClick = {
                    scope.launch {
                        runCatching { settings = store.updateServerSettings("""{"zipCode":"$zip"}""") }.onFailure { message = it.message }
                    }
                }) { Text("Save ZIP") }
                Text("Time Zone  ${s.timeZone}")
                Text("Keep Raw History  ${s.rawRetentionDays} days")
                s.heatingEstimateDisplay?.let { Text("Show Heating As  ${it.title}") }
            }
            Text("Jobs", style = MaterialTheme.typography.titleMedium)
            jobs.forEach { job ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(job.title)
                    TextButton(onClick = { scope.launch { runCatching { store.runJob(job.name); jobs = store.maintenanceJobs() } } }) { Text("Run") }
                }
            }
            Button(onClick = { nav.navigate("estimates") }) { Text("Heating Estimates") }
            Button(onClick = { nav.navigate("reprocess") }) { Text("Reprocess History") }
            Button(onClick = { nav.navigate("signin-settings") }) { Text("Sign-In Settings") }
            Button(onClick = { confirmRestart = true }) { Text("Restart Server") }
            Button(onClick = { confirmReset = true }) { Text("Factory Reset") }
            Text("Factory Reset erases history and accounts.")
            message?.let { Text(it) }
        }
    }
    if (confirmRestart) AlertDialog(onDismissRequest = { confirmRestart = false }, confirmButton = {
        TextButton(onClick = { scope.launch { runCatching { store.restartServer() }; confirmRestart = false } }) { Text("Restart") }
    }, title = { Text("Restart the server?") }, text = { Text("The server will go away for a moment.") })
    if (confirmReset) AlertDialog(onDismissRequest = { confirmReset = false }, confirmButton = {
        TextButton(onClick = { scope.launch { runCatching { message = store.factoryReset() }; confirmReset = false } }) { Text("Factory Reset") }
    }, title = { Text("Factory reset?") }, text = { Text("This erases history and accounts.") })
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountsScreen(session: SiteSession) {
    val store = session.store ?: return
    var accounts by remember { mutableStateOf(listOf<com.rhbroberg.poolstatus.core.AccountInfo>()) }
    var name by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var role by remember { mutableStateOf(AccountRole.USER) }
    var guestQr by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(store) { runCatching { accounts = store.auth.listAccounts() }.onFailure { error = it.message } }
    Scaffold(topBar = { TopAppBar(title = { Text("Accounts") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            accounts.forEach { account ->
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(8.dp)) {
                        Text("${account.name} · ${account.role.title}${if (account.isGuest) " · Guest" else ""}")
                        Row {
                            AccountRole.entries.forEach { r ->
                                TextButton(onClick = { scope.launch { store.auth.updateAccount(account.name, r, null, null); accounts = store.auth.listAccounts() } }) { Text(r.title) }
                            }
                            TextButton(onClick = { scope.launch { store.auth.deleteAccount(account.name); accounts = store.auth.listAccounts() } }) { Text("Remove") }
                        }
                    }
                }
            }
            OutlinedTextField(name, { name = it }, label = { Text("Account Name") })
            OutlinedTextField(password, { password = it }, label = { Text("Password") }, visualTransformation = PasswordVisualTransformation())
            Row { AccountRole.entries.forEach { r -> FilterChip(selected = role == r, onClick = { role = r }, label = { Text(r.title) }, modifier = Modifier.padding(end = 4.dp)) } }
            Button(onClick = {
                scope.launch {
                    runCatching { store.auth.createAccount(name, password, role, null); accounts = store.auth.listAccounts() }.onFailure { error = it.message }
                }
            }) { Text("Add Account") }
            Button(onClick = {
                scope.launch {
                    runCatching {
                        val guest = store.auth.createGuest(AccountExpiry.Never)
                        guestQr = GuestLink.url(store.state.value.serverAddress, guest)
                        accounts = store.auth.listAccounts()
                    }.onFailure { error = it.message }
                }
            }) { Text("Add Guest") }
            guestQr?.let { Text(it) }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HeatingEstimatesScreen(session: SiteSession) {
    val store = session.store ?: return
    var state by remember { mutableStateOf<com.rhbroberg.poolstatus.core.HeatingModelState?>(null) }
    var settings by remember { mutableStateOf<com.rhbroberg.poolstatus.core.ServerSettings?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(store) {
        runCatching { state = store.heatingModel(); settings = store.serverSettings() }.onFailure { message = it.message }
    }
    Scaffold(topBar = { TopAppBar(title = { Text("Heating Estimates") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("How the Pool Is Timed", style = MaterialTheme.typography.titleMedium)
            WaterBody.entries.forEach { body ->
                HeatingDevice.entries.forEach { device ->
                    when (val basis = HeatingRules.basis(device, body, state?.model)) {
                        is HeatingRules.Basis.Learned -> Text("${body.title} ${device.title}: Learned from history (${basis.perHour} °F/h)")
                        is HeatingRules.Basis.Rule -> Text("${body.title} ${device.title}: By rule · ${basis.why}")
                    }
                }
            }
            settings?.heatingRules?.let { rules ->
                Text("Heating rules: pool heater ${rules.pool.heater}, spa heater ${rules.spa.heater}")
            }
            Button(onClick = {
                scope.launch {
                    val range = state?.defaultRange ?: return@launch
                    runCatching { store.startHeatingScan(range.from, range.to) }.onFailure { message = it.message }
                }
            }) { Text("Find Windows") }
            message?.let { Text(it) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReprocessScreen(session: SiteSession) {
    val store = session.store ?: return
    var message by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    Scaffold(topBar = { TopAppBar(title = { Text("Reprocess History") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Read stored controller frames again. Preview counts changes without making them.")
            Button(onClick = {
                scope.launch {
                    runCatching { store.startReprocess(Instant.now().minusSeconds(30L * 86400), Instant.now(), listOf("failed", "unrecognized"), true) }
                        .onSuccess { message = "Preview started" }
                        .onFailure { message = it.message }
                }
            }) { Text("Preview") }
            Button(onClick = {
                scope.launch {
                    runCatching { store.startReprocess(Instant.now().minusSeconds(30L * 86400), Instant.now(), listOf("failed", "unrecognized"), false) }
                        .onSuccess { message = "Reprocessing started" }
                        .onFailure { message = it.message }
                }
            }) { Text("Reprocess") }
            message?.let { Text(it) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SignInSettingsScreen(session: SiteSession) {
    val store = session.store ?: return
    var settings by remember { mutableStateOf<com.rhbroberg.poolstatus.core.SignInSettings?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(store) { runCatching { settings = store.auth.signInSettings() }.onFailure { message = it.message } }
    Scaffold(topBar = { TopAppBar(title = { Text("Sign-In Settings") }) }) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            settings?.let { s ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Password Sign-In", Modifier.weight(1f))
                    Switch(s.passwordSignIn, {
                        scope.launch { runCatching { settings = store.auth.updateSignInSettings(it, null) }.onFailure { e -> message = e.message } }
                    })
                }
                Text("Newcomers: ${s.signInRequests}")
                s.providers.forEach { Text("${it.displayName} (${it.id})") }
            }
            message?.let { Text(it) }
        }
    }
}
